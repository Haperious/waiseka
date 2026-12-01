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
