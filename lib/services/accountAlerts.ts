import type { Db } from 'mongodb'
import type { IAccount } from '@/lib/models/Account'
import type { INotification } from '@/lib/models/Notification'
import type { IUser } from '@/lib/models/User'
import { getAccountActivityMap, computeAssetBalance, computeOutstanding } from '@/lib/services/accountBalance'
import { claimEmailKey, sendClaimed } from '@/lib/emailClaims'
import { sendAlertPush, type PushMessage } from '@/lib/push'

/**
 * Scheduler-agnostic account alert check.
 *
 * Writes in-app notifications (into the existing `notifications` collection, so
 * they surface in the notification bell) when:
 *   - an asset account's derived balance drops below its opt-in lowBalanceThreshold
 *   - a credit account's utilization crosses 70% (warning) or 90% (critical)
 *
 * Each run also sends a user at most one push per type of alert, however many accounts it covers.
 *
 * Deduped to one notification per account per alertKey per calendar month, matching
 * the spending-alert dedup philosophy. The 70% and 90% credit thresholds use distinct
 * alertKeys so a card that climbs from 70% to 90% in one month still gets the critical
 * alert (it isn't suppressed by the earlier warning).
 *
 * This is a plain callable with no scheduling of its own. It is invoked by whatever
 * scheduler runs it (see the Netlify Scheduled Functions migration). Returns a summary
 * so the caller can log how many alerts were created.
 */

const CREDIT_WARN_PCT = 70
const CREDIT_CRITICAL_PCT = 90

type AccountAlertType = Extract<INotification['type'], 'low_balance' | 'credit_utilization'>

/** No account names or amounts: these can show on a locked screen. */
const ALERT_PUSHES: Record<AccountAlertType, PushMessage> = {
  low_balance: {
    title: 'Low balance',
    body: 'An account is below the minimum you set. Tap to review it.',
    url: '/accounts',
    tag: 'low-balance',
    ttlSeconds: 24 * 60 * 60,
  },
  credit_utilization: {
    title: 'High credit card use',
    body: 'A card has used much of its credit limit. Tap to review it.',
    url: '/accounts',
    tag: 'credit-use',
    ttlSeconds: 24 * 60 * 60,
  },
}

export async function runAccountAlerts(db: Db): Promise<{ usersChecked: number; alertsCreated: number }> {
  const accountsCol = db.collection<IAccount>('accounts')

  const now = new Date()
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))

  // Group active accounts by user so we run one activity aggregation per user.
  const [activeAccounts, deactivatedUsers] = await Promise.all([
    accountsCol.find({ isArchived: { $ne: true } }).toArray(),
    db.collection<IUser>('users')
      .find({ 'inactivity.deactivatedAt': { $exists: true } }, { projection: { _id: 1 } })
      .toArray(),
  ])
  const deactivatedIds = new Set(deactivatedUsers.map(({ _id }) => _id.toString()))
  const byUser = new Map<string, IAccount[]>()
  for (const account of activeAccounts) {
    if (deactivatedIds.has(account.userId)) continue
    const list = byUser.get(account.userId) ?? []
    list.push(account)
    byUser.set(account.userId, list)
  }

  let alertsCreated = 0

  // These never reject. They're awaited even if a later user fails: on Netlify a send
  // still in flight when the function ends may never go out.
  const pushes: Promise<void>[] = []

  try {
    for (const [userId, accounts] of byUser) {
      const activityMap = await getAccountActivityMap(db, userId)
      const pushedTypes = new Set<AccountAlertType>()
      const addAlert = async (alert: AccountAlert) => {
        if (!(await createIfNew(db, monthStart, alert))) return
        alertsCreated++
        if (pushedTypes.has(alert.type)) return
        pushedTypes.add(alert.type)
        pushes.push(sendAlertPush(db, userId, ALERT_PUSHES[alert.type]))
      }

      for (const account of accounts) {
        const activity = activityMap.get(account._id.toString())

        if (account.type === 'credit') {
          if (account.creditLimit == null || account.creditLimit <= 0) continue
          const outstanding = computeOutstanding(account.openingBalance ?? 0, activity)
          const utilization = (outstanding / account.creditLimit) * 100

          if (utilization >= CREDIT_CRITICAL_PCT) {
            await addAlert({
              userId,
              type: 'credit_utilization',
              category: '',
              accountId: account._id.toString(),
              alertKey: 'util_90',
              color: 'var(--color-expense)',
              message: `${account.name} is at ${Math.round(utilization)}% of its credit limit. Consider paying it down.`,
            })
          } else if (utilization >= CREDIT_WARN_PCT) {
            await addAlert({
              userId,
              type: 'credit_utilization',
              category: '',
              accountId: account._id.toString(),
              alertKey: 'util_70',
              color: 'var(--color-warning)',
              message: `${account.name} is at ${Math.round(utilization)}% of its credit limit.`,
            })
          }
        } else {
          // Asset accounts: opt-in low-balance threshold only
          if (account.lowBalanceThreshold == null) continue
          const balance = computeAssetBalance(account.openingBalance, activity)
          if (balance < account.lowBalanceThreshold) {
            await addAlert({
              userId,
              type: 'low_balance',
              category: '',
              accountId: account._id.toString(),
              alertKey: 'low_balance',
              color: 'var(--color-warning)',
              message: `${account.name} is running low. Balance is below your set threshold.`,
            })
          }
        }
      }
    }
  } finally {
    await Promise.all(pushes)
  }

  return { usersChecked: byUser.size, alertsCreated }
}

type AccountAlert = Pick<INotification, 'userId' | 'category' | 'color' | 'message'> & {
  type: AccountAlertType
  accountId: string
  alertKey: string
}

/**
 * Adds a notification unless this account and alertKey already had one this calendar month.
 * Returns whether it was added. The claim is what remembers that, not the notification:
 * users can delete those, and an account that's still low would then alert them again the
 * next day. The claim also stops overlapping runs from both adding one.
 */
async function createIfNew(db: Db, monthStart: Date, alert: AccountAlert): Promise<boolean> {
  const { userId, accountId, alertKey } = alert
  const notifications = db.collection<INotification>('notifications')

  // Covers alerts from before claims were used
  const existing = await notifications.findOne({ userId, accountId, alertKey, createdAt: { $gte: monthStart } })
  if (existing) return false

  const nextMonth = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 1))
  const month = monthStart.toISOString().slice(0, 7)
  const claim = await claimEmailKey(db, `account_alert:${userId}:${month}:${accountId}:${alertKey}`, nextMonth)
  if (!claim) return false

  await sendClaimed(claim, () => notifications.insertOne({
    ...alert,
    read: false,
    createdAt: new Date(),
  } as unknown as INotification))
  return true
}
