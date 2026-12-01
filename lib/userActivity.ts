import type { Db, ObjectId } from 'mongodb'
import type { INotification } from '@/lib/models/Notification'
import type { IUser } from '@/lib/models/User'

/**
 * When the user last used the app. lastLogin is kept up to date while the app is in use.
 * lastSeen is only set at sign-up, so on its own it makes active users look inactive. It's
 * only for someone who signed up but never signed in.
 */
export function lastActiveAt(user: Pick<IUser, 'lastLogin' | 'notifications'>): Date | null {
  const date = user.lastLogin ?? user.notifications?.lastSeen
  return date ? new Date(date) : null
}

/** MongoDB filter for users last active before `cutoff`, by the same rule as lastActiveAt(). */
export function inactiveSince(cutoff: Date) {
  return {
    $or: [
      { lastLogin: { $lt: cutoff } },
      // Same as "no lastLogin": a type check, so a saved null counts too
      { lastLogin: { $not: { $type: 'date' as const } }, 'notifications.lastSeen': { $lt: cutoff } },
    ],
  }
}

/** MongoDB filter that leaves out deactivated users, who only get emails about their account. */
export const NOT_DEACTIVATED = { 'inactivity.deactivatedAt': { $exists: false } }

/**
 * Record that the user is using the app. This also clears their inactivity steps, which
 * reactivates a deactivated account and cancels a planned deletion. It's all one write, so
 * it can't overlap with a deletion starting. Returns false when the account is gone or
 * being deleted: it must not be signed in.
 */
export async function recordActivity(db: Db, userId: ObjectId): Promise<boolean> {
  const now = new Date()
  const before = await db.collection<IUser>('users').findOneAndUpdate(
    { _id: userId, 'inactivity.deletingAt': { $exists: false } },
    { $set: { lastLogin: now }, $unset: { inactivity: '' } },
    { returnDocument: 'before', projection: { inactivity: 1 } },
  )
  if (!before) return false

  if (before.inactivity?.deactivatedAt) {
    // Already reactivated, so failing to say so mustn't stop the sign-in
    await db.collection<Omit<INotification, '_id'>>('notifications').insertOne({
      userId: userId.toString(),
      type: 'account_reactivated',
      category: '',
      message: 'Welcome back! Your account is active again, and all your data is here.',
      color: 'var(--color-income)',
      read: false,
      createdAt: now,
    }).catch((err) => console.error('[activity] reactivation notice failed:', err))
  }
  return true
}
