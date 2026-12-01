import type { Db, ObjectId } from 'mongodb'
import type { IUser } from '@/lib/models/User'

/*
 * Stops the same email, push or in-app alert going out twice. Cron runs, triggers and requests can all repeat
 * or overlap, and "check, send, then record it" lets two of them past the check. Instead
 * a sender claims it in one atomic write just before sending, and only one can win.
 */

export interface EmailClaim {
  /** Gives the claim back so the send can be tried again. */
  release: () => Promise<unknown>
}

type LastSentField = 'lastSentBudget' | 'lastSentReEngage' | 'lastSentMonthly'

/**
 * Claim an email tracked by a last-sent date on the user. Null when that date is already
 * at or after `blockedSince`, i.e. it was sent, or is being sent, by someone else.
 */
export function claimUserEmail(
  db: Db,
  userId: ObjectId,
  field: LastSentField,
  blockedSince: Date,
): Promise<EmailClaim | null> {
  return claimLastSent(db, userId, `notifications.email.${field}`, (n) => n?.email?.[field], blockedSince)
}

/** Claim a push notification. Works like claimUserEmail. */
export function claimUserPush(db: Db, userId: ObjectId, blockedSince: Date): Promise<EmailClaim | null> {
  return claimLastSent(db, userId, 'notifications.push.lastSent', (n) => n?.push?.lastSent, blockedSince)
}

async function claimLastSent(
  db: Db,
  userId: ObjectId,
  path: `notifications.email.${LastSentField}` | 'notifications.push.lastSent',
  /** Reads the date stored at `path`. */
  readDate: (notifications: IUser['notifications'] | undefined) => Date | undefined,
  blockedSince: Date,
): Promise<EmailClaim | null> {
  const users = db.collection<IUser>('users')
  const claimedAt = new Date()

  const before = await users.findOneAndUpdate(
    { _id: userId, [path]: { $not: { $gte: blockedSince } } },
    { $set: { [path]: claimedAt } },
    { returnDocument: 'before', projection: { [path]: 1 } },
  )
  if (!before) return null

  const previous = readDate(before.notifications)
  return {
    // Puts the old date back, unless a later send has replaced ours
    release: () => users.updateOne(
      { _id: userId, [path]: claimedAt },
      previous ? { $set: { [path]: previous } } : { $unset: { [path]: '' } },
    ),
  }
}

interface EmailClaimDoc {
  _id: string
  claimedAt: Date
  /** A TTL index (lib/indexes.ts) deletes the claim after this. */
  expiresAt: Date
}

/**
 * Claim a one-off email or alert by key; null when the key is already claimed. The key must name
 * everything that makes the email unique (type, user, month...). It is the document's
 * _id, so MongoDB itself refuses a second one.
 */
export async function claimEmailKey(db: Db, key: string, expiresAt: Date): Promise<EmailClaim | null> {
  const claims = db.collection<EmailClaimDoc>('emailClaims')
  try {
    await claims.insertOne({ _id: key, claimedAt: new Date(), expiresAt })
  } catch (err) {
    if ((err as { code?: number }).code === 11000) return null
    throw err
  }
  return { release: () => claims.deleteOne({ _id: key }) }
}

/**
 * Send a claimed email or push, giving the claim back if the send fails. Keep any log write
 * out of `send`: if only the log fails, the message has gone out and must stay claimed.
 */
export async function sendClaimed(claim: EmailClaim, send: () => Promise<unknown>): Promise<void> {
  try {
    await send()
  } catch (err) {
    await claim.release().catch((releaseErr) => console.error('[email-claims] release failed:', releaseErr))
    throw err
  }
}
