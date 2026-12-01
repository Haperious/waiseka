import { cert, getApps, initializeApp } from 'firebase-admin/app'
import { getMessaging } from 'firebase-admin/messaging'
import { Db } from 'mongodb'
import { sendSpendingAlertEmail } from '@/lib/email'
import { isPremium } from '@/lib/tier'
import { formatCurrency } from '@/lib/utils'
import { getCurrencySymbol, type CurrencyCode } from '@/lib/currency'
import { currencyScope, primaryCurrencyOf } from '@/lib/services/currencyScope'
import type { IUser } from '@/lib/models/User'
import type { IBudget } from '@/lib/models/Budget'
import type { ITransaction } from '@/lib/models/Transaction'
import { logEmail, type IEmailLog } from '@/lib/models/EmailLog'
import { claimEmailKey, sendClaimed } from '@/lib/emailClaims'

type NotificationType = 'reminder' | 'inactivity'

const MESSAGES: Record<NotificationType, string> = {
  reminder: "Time to log your expenses!",
  inactivity: "It's been a while - come back and update your budget!",
}

function initFirebase() {
  if (getApps().length > 0) return

  const privateKey = (process.env.FIREBASE_PRIVATE_KEY ?? '').replace(/\\n/g, '\n')

  initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey,
    }),
  })
}

/**
 * Fire-and-forget spending alert: checks if a new expense crossed the budget
 * limit for its (category, currency) and sends a one-time email alert per
 * category, currency and calendar month. Must be called after the transaction is
 * persisted. For a batch insert, call once per (category, currency) with the
 * batch's combined amount as `triggerAmount`.
 *
 * Everything is scoped to `currency`: the budget it matches, the spending it sums,
 * the "surplus" budget it suggests, and the symbol it formats with. A PHP expense
 * can never trip a QAR budget.
 */
export async function checkSpendingAlert(
  userId: string,
  category: string,
  currency: CurrencyCode,
  merchantName: string,
  triggerAmount: number,
  db: Db,
  user: Pick<IUser, 'name' | 'email' | 'preferences'>,
): Promise<void> {
  const primary = primaryCurrencyOf(user)
  // Same field name on budgets and transactions, so the one scope rule serves both
  const scope = currencyScope(currency, primary)

  const budget = await db.collection<IBudget>('budgets').findOne({ userId, category, ...scope })
  if (!budget) return

  const now = new Date()
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999))

  const [spentAgg, recentTxns, allBudgetSpent] = await Promise.all([
    db.collection<ITransaction>('transactions').aggregate([
      { $match: { userId, category, type: 'expense', date: { $gte: monthStart, $lte: monthEnd }, ...scope } },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]).toArray(),
    db.collection<ITransaction>('transactions')
      .find({ userId, category, type: 'expense', date: { $gte: monthStart, $lte: monthEnd }, ...scope })
      .sort({ date: -1 }).limit(3).toArray(),
    db.collection<ITransaction>('transactions').aggregate([
      { $match: { userId, type: 'expense', date: { $gte: monthStart, $lte: monthEnd }, ...scope } },
      { $group: { _id: '$category', total: { $sum: '$amount' } } },
    ]).toArray(),
  ])

  const totalSpent = spentAgg[0]?.total ?? 0
  if (totalSpent <= budget.limit) return

  // Only fire on the transition from under → over limit
  const previousTotal = totalSpent - triggerAmount
  if (previousTotal >= budget.limit) return

  // Dedup: one alert per (category, currency) per calendar month. Logs from before
  // multi-currency have no currency and count as the primary's.
  const logMonthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
  const alreadyAlerted = await db.collection<IEmailLog>('email_logs').findOne({
    userId,
    type: 'spending_alert',
    category,
    sentAt: { $gte: monthStart, $lt: logMonthEnd },
    ...scope,
  })
  if (alreadyAlerted) return

  const sym = getCurrencySymbol(currency)
  const fmt = (n: number) => formatCurrency(n, sym)

  const allBudgets = await db.collection<IBudget>('budgets').find({ userId, ...scope }).toArray()
  // A Map, not an object: a category named "constructor" read Object's own function back
  const spentMap = new Map(
    allBudgetSpent.map((r) => [(r as { _id: string; total: number })._id, (r as { _id: string; total: number }).total])
  )
  const spentOn = (c: string) => spentMap.get(c) ?? 0
  const surplus = allBudgets
    .filter((b: IBudget) => b.category !== category && spentOn(b.category) < b.limit)
    .sort((a: IBudget, b: IBudget) => (b.limit - spentOn(b.category)) - (a.limit - spentOn(a.category)))[0]

  const daysRemaining = monthEnd.getUTCDate() - now.getUTCDate()
  const monthName = now.toLocaleString('en-US', { month: 'long' })

  // Two expenses saved at once can both get past the log check above; only one gets this.
  // The category goes last because it's free text and could contain the separator.
  const claim = await claimEmailKey(
    db,
    `spending_alert:${userId}:${monthStart.toISOString().slice(0, 7)}:${currency}:${category}`,
    logMonthEnd,
  )
  if (!claim) return

  await sendClaimed(claim, () => sendSpendingAlertEmail({
    firstName: user.name.split(' ')[0],
    email: user.email,
    categoryName: category,
    budgetLimit: fmt(budget.limit),
    totalSpent: fmt(totalSpent),
    overBy: fmt(totalSpent - budget.limit),
    triggerAmount: fmt(triggerAmount),
    triggerMerchant: merchantName,
    monthName,
    daysRemaining,
    recentTxns: recentTxns.map((t: ITransaction) => ({
      merchantName: t.description || t.category,
      date: new Date(t.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
      label: t.amount === triggerAmount ? 'exceeded limit' : '',
      amount: fmt(t.amount),
    })),
    surplusCategory: surplus?.category ?? 'Other',
    surplusCategoryRemaining: surplus ? fmt(surplus.limit - spentOn(surplus.category)) : fmt(0),
  }))

  await logEmail(db, { userId, type: 'spending_alert', category, currency, sentAt: now })
}

/**
 * Send an FCM push notification.
 * Silently skips if the user is not on the premium tier.
 * Free users can still configure email frequency in settings but FCM push is premium-only.
 */
export async function sendPushNotification({
  fcmToken,
  type,
  user,
}: {
  fcmToken: string
  type: NotificationType
  user: Pick<IUser, 'tier' | 'premiumOverride'>
}) {
  if (!isPremium(user)) {
    return
  }

  initFirebase()
  const message = MESSAGES[type]

  await getMessaging().send({
    token: fcmToken,
    notification: {
      title: 'WaiseKa',
      body: message,
    },
  })
}
