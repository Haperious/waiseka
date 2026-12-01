import cron from 'node-cron'
import { ObjectId } from 'mongodb'
import { getDb } from '@/lib/mongodb'
import { getSettings } from '@/lib/models/GlobalSettings'
import { getPushPublicKey, listPushUserIds, sendPush, type PushMessage } from '@/lib/push'
import {
  sendBudgetReminderEmail,
  sendReEngageEmail,
  sendMonthlyReportEmail,
} from '@/lib/email'
import type { IUser } from '@/lib/models/User'
import type { IBudget } from '@/lib/models/Budget'
import type { IGoal } from '@/lib/models/Goal'
import type { ITransaction } from '@/lib/models/Transaction'
import { logEmail } from '@/lib/models/EmailLog'
import { claimUserEmail, claimUserPush, sendClaimed } from '@/lib/emailClaims'
import { isPremium } from '@/lib/tier'
import { MONTH_NAMES } from '@/lib/constants'
import { formatCurrency as fmt } from '@/lib/utils'
import { getCurrencySymbol, type CurrencyCode } from '@/lib/currency'
import { currencyScope, getUserCurrencies, primaryCurrencyOf, sortCurrencies } from '@/lib/services/currencyScope'
import type { BudgetReminderSection, MonthlyReportSection } from '@/lib/email'

// ─── Helpers ──────────────────────────────────────────────────────────────────

const FREQUENCY_DAYS: Record<string, number> = { daily: 1, weekly: 7, monthly: 30 }

function frequencyDays(frequency: string | undefined): number {
  return FREQUENCY_DAYS[frequency ?? 'weekly'] ?? 7
}

/**
 * An email or push sent at or after this is too recent to send another at the user's
 * chosen frequency. Jobs run at a set hour, not an exact time, so the period is an hour
 * short: otherwise a run slightly earlier than the last one would skip its turn.
 */
function frequencyCutoff(frequency: string | undefined): Date {
  return new Date(Date.now() - (frequencyDays(frequency) * 24 - 1) * 60 * 60 * 1000)
}

type CategoryTotal = { _id: string; total: number; count?: number }

/** Total per key. A Map, not an object: a category named "constructor" read Object's own function back. */
function toTotalMap(rows: CategoryTotal[]): Map<string, number> {
  return new Map(rows.map((r) => [r._id, r.total]))
}

// ─── AI Query Reset (daily midnight) ─────────────────────────────────────────

export async function resetAiQueries() {
  try {
    const db = await getDb()
    const now = new Date()
    // Every due user resets to the 1st of next month (same convention as registration).
    // Computed from `now` rather than each user's old resetDate, so a missed run can't
    // leave a user with a resetDate that's still in the past.
    const nextReset = new Date(now.getFullYear(), now.getMonth() + 1, 1)
    await db.collection<IUser>('users').updateMany(
      { 'ai.resetDate': { $lte: now } },
      { $set: { 'ai.queriesUsed': 0, 'ai.resetDate': nextReset, updatedAt: now } }
    )
  } catch (err) {
    console.error('[scheduler] AI reset error:', err)
    // Rethrown so /api/cron reports the job as failed and the failure alert goes out
    throw err
  }
}

// ─── Budget Reminder (15th of each month at 9 AM) ────────────────────────────

export async function sendBudgetReminders() {
  try {
    const db = await getDb()
    const now = new Date()
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
    const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999))
    const daysInMonth = monthEnd.getUTCDate()
    const daysRemaining = daysInMonth - now.getUTCDate()
    const monthName = MONTH_NAMES[now.getUTCMonth()]

    const users = await db.collection<IUser>('users')
      .find({ 'notifications.email.enabled': true }, { projection: { name: 1, email: 1, preferences: 1, notifications: 1 } })
      .toArray()

    // Sends run side by side but are all awaited: on Netlify the function can be frozen
    // as soon as /api/cron responds, so a send still in flight then may never go out
    const pending: Promise<unknown>[] = []
    for (const user of users) {
      // "Monthly" means once per calendar month here. Counting 30 days would skip
      // March 15 (28 days after February 15), or the next one after a late run.
      const frequency = user.notifications?.email?.frequency
      const sentCutoff = frequency === 'monthly' ? monthStart : frequencyCutoff(frequency)
      const lastSent = user.notifications?.email?.lastSentBudget
      if (lastSent && new Date(lastSent) >= sentCutoff) continue

      const userId = user._id.toString()
      const primary = primaryCurrencyOf(user)

      const allBudgets = await db.collection<IBudget>('budgets').find({ userId }).toArray()
      if (allBudgets.length === 0) continue

      // One section per currency that has budgets (PRD D5), primary first. A budget
      // with no currency is the primary's. Single-currency users get exactly one.
      const budgetCurrencies = sortCurrencies(allBudgets.map((b) => b.currency ?? primary), primary)
      const sections: BudgetReminderSection[] = []
      for (const currency of budgetCurrencies) {
        const sym = getCurrencySymbol(currency)
        const budgets = allBudgets.filter((b) => (b.currency ?? primary) === currency)

        const [agg] = await db.collection<ITransaction>('transactions').aggregate<{
          spent: CategoryTotal[]
          income: { total: number }[]
        }>([
          {
            $match: {
              userId, type: { $in: ['income', 'expense'] }, date: { $gte: monthStart, $lte: monthEnd },
              ...currencyScope(currency, primary),
            },
          },
          {
            $facet: {
              spent: [
                { $match: { type: 'expense' } },
                { $group: { _id: '$category', total: { $sum: '$amount' } } },
              ],
              income: [
                { $match: { type: 'income' } },
                { $group: { _id: null, total: { $sum: '$amount' } } },
              ],
            },
          },
        ]).toArray()

        const spentMap = toTotalMap(agg?.spent ?? [])
        const totalIncome = agg?.income[0]?.total ?? 0
        const totalSpent = [...spentMap.values()].reduce((a, b) => a + b, 0)
        const totalLimit = budgets.reduce((a, b) => a + b.limit, 0)
        const usedPercent = totalLimit > 0 ? Math.round((totalSpent / totalLimit) * 100) : 0

        const categories = budgets.map((b) => {
          const spent = spentMap.get(b.category) ?? 0
          const pct = b.limit > 0 ? Math.round((spent / b.limit) * 100) : 0
          return { name: b.category, usedPercent: pct, spent: fmt(spent, sym), limit: fmt(b.limit, sym) }
        }).sort((a, b) => b.usedPercent - a.usedPercent)

        // Worst category for the alert block
        const worst = categories[0]
        const projectedSpent = totalLimit > 0 ? (totalSpent / (daysInMonth - daysRemaining)) * daysInMonth : 0
        const alertCategory = worst?.usedPercent >= 75 ? worst.name : undefined
        const projectedOverage = alertCategory && projectedSpent > totalLimit
          ? fmt(projectedSpent - totalLimit, sym)
          : undefined

        sections.push({
          currency,
          usedPercent,
          totalIncome: fmt(totalIncome, sym),
          totalSpent: fmt(totalSpent, sym),
          totalRemaining: fmt(Math.max(0, totalIncome - totalSpent), sym),
          categories,
          alertCategory,
          projectedOverage,
        })
      }

      // An overlapping run may have sent it since this user was loaded
      const claim = await claimUserEmail(db, user._id, 'lastSentBudget', sentCutoff)
      if (!claim) continue

      const [first, ...otherCurrencies] = sections
      pending.push(sendClaimed(claim, () => sendBudgetReminderEmail({
        firstName: user.name.split(' ')[0],
        email: user.email,
        monthName,
        daysRemaining,
        ...first,
        otherCurrencies,
      }))
        .then(() => logEmail(db, { userId, type: 'budget_reminder' }))
        .catch((err) => console.error(`[scheduler] budget reminder error for user ${userId}:`, err)))
    }
    await Promise.all(pending)
  } catch (err) {
    console.error('[scheduler] budget reminder job error:', err)
    // Rethrown so /api/cron reports the job as failed and the failure alert goes out
    throw err
  }
}

// ─── Re-Engage (daily at 10 AM, targets users inactive 14+ days) ─────────────

export async function sendReEngageEmails() {
  try {
    const db = await getDb()
    const now = new Date()
    const cutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
    const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999))
    const daysRemaining = monthEnd.getUTCDate() - now.getUTCDate()
    const monthName = MONTH_NAMES[now.getUTCMonth()]

    const users = await db.collection<IUser>('users')
      .find({
        'notifications.email.enabled': true,
        'notifications.lastSeen': { $lt: cutoff },
      }, { projection: { name: 1, email: 1, preferences: 1, notifications: 1 } })
      .toArray()

    // Sends run side by side but are all awaited: on Netlify the function can be frozen
    // as soon as /api/cron responds, so a send still in flight then may never go out
    const pending: Promise<unknown>[] = []
    for (const user of users) {
      const sentCutoff = frequencyCutoff(user.notifications?.email?.frequency)
      const lastSent = user.notifications?.email?.lastSentReEngage
      if (lastSent && new Date(lastSent) >= sentCutoff) continue

      const userId = user._id.toString()
      const daysSinceLogin = Math.floor(
        (now.getTime() - new Date(user.notifications.lastSeen).getTime()) / (1000 * 60 * 60 * 24)
      )

      const topGoal = await db.collection<IGoal>('goals')
        .find({ userId, status: 'active' })
        .sort({ savedAmount: -1 })
        .limit(1)
        .next()

      if (!topGoal) continue
      // The goal's own currency (missing = primary)
      const sym = getCurrencySymbol(topGoal.currency ?? primaryCurrencyOf(user))

      const goalPercent = topGoal.targetAmount > 0
        ? Math.round((topGoal.savedAmount / topGoal.targetAmount) * 100)
        : 0

      // An overlapping run, or an admin, may have sent it since this user was loaded
      const claim = await claimUserEmail(db, user._id, 'lastSentReEngage', sentCutoff)
      if (!claim) continue

      pending.push(sendClaimed(claim, () => sendReEngageEmail({
        firstName: user.name.split(' ')[0],
        email: user.email,
        daysSinceLogin,
        monthName,
        daysRemaining,
        topGoalName: topGoal.title,
        topGoalPercent: goalPercent,
        topGoalTarget: fmt(topGoal.targetAmount, sym),
      }))
        .then(() => logEmail(db, { userId, type: 're_engage' }))
        .catch((err) => console.error(`[scheduler] re-engage error for user ${userId}:`, err)))
    }
    await Promise.all(pending)
  } catch (err) {
    console.error('[scheduler] re-engage job error:', err)
    // Rethrown so /api/cron reports the job as failed and the failure alert goes out
    throw err
  }
}

// ─── Monthly Report (1st of each month at 8 AM) ───────────────────────────────

export async function sendMonthlyReports() {
  try {
    const db = await getDb()
    const now = new Date()
    const prevMonth = now.getUTCMonth() === 0 ? 11 : now.getUTCMonth() - 1
    const prevYear = now.getUTCMonth() === 0 ? now.getUTCFullYear() - 1 : now.getUTCFullYear()
    const monthStart = new Date(Date.UTC(prevYear, prevMonth, 1))
    const monthEnd = new Date(Date.UTC(prevYear, prevMonth + 1, 0, 23, 59, 59, 999))
    // The month before the reported one, for the insight comparison
    const compareStart = new Date(Date.UTC(prevYear, prevMonth - 1, 1))
    const monthName = MONTH_NAMES[prevMonth]
    const nextMonthName = MONTH_NAMES[now.getUTCMonth()]

    // The trigger can fire more than once (Dec 2026: two runs 7 seconds apart), so each
    // user gets one report per calendar month, however many times the job runs
    const runMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))

    const users = await db.collection<IUser>('users')
      .find(
        {
          'notifications.email.enabled': true,
          'notifications.email.lastSentMonthly': { $not: { $gte: runMonthStart } },
        },
        { projection: { name: 1, email: 1, preferences: 1 } },
      )
      .toArray()

    // Sends run side by side but are all awaited: on Netlify the function can be frozen
    // as soon as /api/cron responds, so a send still in flight then may never go out
    const pending: Promise<unknown>[] = []
    for (const user of users) {
      const userId = user._id.toString()
      const primary = primaryCurrencyOf(user)
      const [currencies, allBudgets] = await Promise.all([
        getUserCurrencies(db, userId, primary),
        db.collection<IBudget>('budgets').find({ userId }).toArray(),
      ])

      // One section per currency with activity last month (PRD D5), primary first.
      // Single-currency users get exactly one, identical to before.
      const sections: MonthlyReportSection[] = []
      for (const currency of currencies) {
        const section = await buildMonthlyReportSection(db, userId, currency, primary, allBudgets, {
          monthStart, monthEnd, compareStart, prevMonth,
        })
        if (section) sections.push(section)
      }
      if (sections.length === 0) continue // Skip users with no activity

      // An overlapping run may have sent it since this user was loaded
      const claim = await claimUserEmail(db, user._id, 'lastSentMonthly', runMonthStart)
      if (!claim) continue

      const [first, ...otherCurrencies] = sections
      pending.push(sendClaimed(claim, () => sendMonthlyReportEmail({
        firstName: user.name.split(' ')[0],
        email: user.email,
        monthName,
        year: String(prevYear),
        nextMonthName,
        ...first,
        otherCurrencies,
      }))
        .then(() => logEmail(db, { userId, type: 'monthly_report' }))
        .catch((err) => console.error(`[scheduler] monthly report error for user ${userId}:`, err)))
    }
    await Promise.all(pending)
  } catch (err) {
    console.error('[scheduler] monthly report job error:', err)
    // Rethrown so /api/cron reports the job as failed and the failure alert goes out
    throw err
  }
}

const DOT_COLORS = ['#f97316', '#3b82f6', '#8b5cf6', '#ec4899', '#22c55e']

/**
 * One currency's monthly-report figures: transactions in that currency's scope, and
 * that currency's budgets (missing currency = primary). Null when the currency had no
 * income or expenses in the reported month.
 */
async function buildMonthlyReportSection(
  db: Awaited<ReturnType<typeof getDb>>,
  userId: string,
  currency: CurrencyCode,
  primary: CurrencyCode,
  allBudgets: IBudget[],
  range: { monthStart: Date; monthEnd: Date; compareStart: Date; prevMonth: number },
): Promise<MonthlyReportSection | null> {
  const { monthStart, monthEnd, compareStart, prevMonth } = range
  const sym = getCurrencySymbol(currency)

  // One aggregation over both months: totals and categories for the reported month,
  // categories for the month before it.
  const [agg] = await db.collection<ITransaction>('transactions').aggregate<{
    totals: CategoryTotal[]
    categories: Required<CategoryTotal>[]
    prevCategories: CategoryTotal[]
  }>([
    {
      $match: {
        userId, type: { $in: ['income', 'expense'] }, date: { $gte: compareStart, $lte: monthEnd },
        ...currencyScope(currency, primary),
      },
    },
    {
      $facet: {
        totals: [
          { $match: { date: { $gte: monthStart } } },
          { $group: { _id: '$type', total: { $sum: '$amount' } } },
        ],
        categories: [
          { $match: { type: 'expense', date: { $gte: monthStart } } },
          { $group: { _id: '$category', total: { $sum: '$amount' }, count: { $sum: 1 } } },
          { $sort: { total: -1 } },
        ],
        prevCategories: [
          { $match: { type: 'expense', date: { $lt: monthStart } } },
          { $group: { _id: '$category', total: { $sum: '$amount' } } },
        ],
      },
    },
  ]).toArray()

  const totals = toTotalMap(agg?.totals ?? [])
  const totalIncome = totals.get('income') ?? 0
  const totalSpent = totals.get('expense') ?? 0
  const totalSaved = Math.max(0, totalIncome - totalSpent)

  if (totalIncome === 0 && totalSpent === 0) return null

  const budgets = allBudgets.filter((b) => (b.currency ?? primary) === currency)
  const categories = agg?.categories ?? []
  const topCategories = categories.slice(0, 5)
  // Use every category here, not just the top 5 - otherwise an over-budget category
  // outside the top 5 would be counted as on budget.
  const spentMap = toTotalMap(categories)
  const categoriesOnBudget = budgets.filter((b) => (spentMap.get(b.category) ?? 0) <= b.limit).length

  // Build insight: compare top category vs previous month
  const topCat = topCategories[0]
  const prevSpentMap = toTotalMap(agg?.prevCategories ?? [])
  const prevTopSpent = topCat ? (prevSpentMap.get(topCat._id) ?? 0) : 0
  const currTopSpent = topCat?.total ?? 0
  const changePercent = prevTopSpent > 0
    ? Math.abs(Math.round(((currTopSpent - prevTopSpent) / prevTopSpent) * 100))
    : 0
  const changeDirection = currTopSpent <= prevTopSpent ? 'dropped' : 'increased'
  const prevMonthName = MONTH_NAMES[prevMonth === 0 ? 11 : prevMonth - 1]
  const monthlySavingsFree = changeDirection === 'dropped' && changePercent > 0
    ? fmt(currTopSpent * (changePercent / 100), sym)
    : fmt(0, sym)

  return {
    currency,
    totalIncome: fmt(totalIncome, sym),
    totalSpent: fmt(totalSpent, sym),
    totalSaved: fmt(totalSaved, sym),
    categoriesOnBudget,
    totalCategories: budgets.length,
    topCategories: topCategories.map((c, i) => ({
      name: c._id,
      txnCount: c.count,
      totalSpent: fmt(c.total, sym),
      dotColor: DOT_COLORS[i % DOT_COLORS.length],
    })),
    insight: {
      comparedCategory: topCat?._id ?? 'spending',
      changePercent,
      changeDirection,
      comparedMonth: prevMonthName,
      monthlySavingsFree,
    },
  }
}

// ─── Push Notifications (daily at 9 AM) ──────────────────────────────────────

const REMINDER_PUSH: Omit<PushMessage, 'body'> = {
  title: 'WaiseKa',
  url: '/transactions',
  tag: 'reminder',
  // Still useful later that day, but not the next morning
  ttlSeconds: 12 * 60 * 60,
}

export async function sendPushNotifications() {
  try {
    const settings = await getSettings()
    if (!settings.notificationsEnabled || !getPushPublicKey()) return

    const db = await getDb()
    // Only users with push on for a device, so nothing is recorded as sent to anyone else
    const userIds = await listPushUserIds(db)
    const users = await db.collection<IUser>('users')
      .find(
        { _id: { $in: userIds.map((id) => new ObjectId(id)) } },
        // isPremium needs tier and premiumOverride: without them everyone looks like a free user
        { projection: { tier: 1, premiumOverride: 1, lastLogin: 1, notifications: 1 } },
      )
      .toArray()

    const now = Date.now()

    // Sends run side by side but are all awaited: on Netlify the function can be frozen
    // as soon as /api/cron responds, so a send still in flight then may never go out
    const pending: Promise<unknown>[] = []
    for (const user of users) {
      if (!isPremium(user)) continue

      // lastLogin is kept up to date while the app is in use. lastSeen is only set at sign-up,
      // so on its own it would make every active user look inactive.
      const lastActive = user.lastLogin ?? user.notifications?.lastSeen
      const daysSince = (now - (lastActive ? new Date(lastActive).getTime() : 0)) / (1000 * 60 * 60 * 24)
      const frequency = user.notifications?.push?.frequency
      const threshold = frequencyDays(frequency)
      if (daysSince < threshold) continue

      const sentCutoff = frequencyCutoff(frequency)
      const lastSent = user.notifications?.push?.lastSent
      if (lastSent && new Date(lastSent) >= sentCutoff) continue

      // An overlapping run may have sent it since this user was loaded
      const claim = await claimUserPush(db, user._id, sentCutoff)
      if (!claim) continue

      const userId = user._id.toString()
      const body = daysSince >= threshold * 2
        ? "It's been a while - come back and update your budget!"
        : 'Time to log your expenses!'
      pending.push(sendClaimed(claim, async () => {
        const sent = await sendPush(db, userId, { ...REMINDER_PUSH, body })
        // Thrown so the claim is given back and the next run tries again
        if (sent === 0) throw new Error('no device accepted it')
      }).catch((err) => console.error(`[scheduler] push error for user ${userId}:`, err)))
    }
    await Promise.all(pending)
  } catch (err) {
    console.error('[scheduler] push notification error:', err)
    // Rethrown so /api/cron reports the job as failed and the failure alert goes out
    throw err
  }
}

// ─── Account alerts (daily 8 AM) - low balance & credit utilization ──────────

export async function runAccountAlertsJob() {
  try {
    const db = await getDb()
    const { runAccountAlerts } = await import('@/lib/services/accountAlerts')
    await runAccountAlerts(db)
  } catch (err) {
    console.error('[scheduler] account alerts error:', err)
    // Rethrown so /api/cron reports the job as failed and the failure alert goes out
    throw err
  }
}

// ─── Boot ─────────────────────────────────────────────────────────────────────

/**
 * In-process node-cron scheduling. This only works on a persistent Node host and
 * does NOT fire on Netlify's serverless functions - in production, scheduling is
 * handled by a Netlify Scheduled Function that calls /api/cron (see netlify/functions
 * and app/api/cron). Kept for local dev, where node-cron works fine.
 *
 * Set DISABLE_INPROCESS_CRON=true (do this in the Netlify environment) to skip this
 * entirely so the two mechanisms can never both fire.
 */
export function startSchedulers() {
  if (process.env.DISABLE_INPROCESS_CRON === 'true') return

  // Jobs rethrow (for /api/cron) after logging, so the rejection is just swallowed here
  const run = (job: () => Promise<void>) => () => { job().catch(() => {}) }
  cron.schedule('0 0 * * *', run(resetAiQueries))           // midnight daily
  cron.schedule('0 8 1 * *', run(sendMonthlyReports))        // 8 AM on 1st
  cron.schedule('0 9 15 * *', run(sendBudgetReminders))      // 9 AM on 15th
  cron.schedule('0 10 * * *', run(sendReEngageEmails))       // 10 AM daily
  cron.schedule('0 9 * * *', run(sendPushNotifications))     // 9 AM daily
  cron.schedule('0 8 * * *', run(runAccountAlertsJob))       // 8 AM daily
}
