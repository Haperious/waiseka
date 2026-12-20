import { randomUUID } from 'crypto'
import { BSON, type Db, type ObjectId } from 'mongodb'
import type { IUser } from '@/lib/models/User'
import { dueForDeletion } from '@/lib/services/inactivity'
import { PLANNER_COLLECTION } from '@/lib/services/plannerScenarios'

/*
 * Backing up and permanently deleting an inactive account. An admin starts both, and they
 * only work on accounts that dueForDeletion() allows. A new collection that stores user
 * data must be added to one of the lists below, or its data is left behind.
 */

/** Saved in the backup, then deleted. */
const BACKED_UP = [
  'accounts', 'transactions', 'budgets', 'goals', 'categories', 'plannedTransfers', PLANNER_COLLECTION,
  'notifications', 'surveys', 'announcementViews', 'email_logs',
]
/** Only deleted: sign-in links and device keys are secrets, and no use in a restore. */
const NOT_BACKED_UP = ['pushSubscriptions', 'emailVerificationTokens', 'passwordResetTokens']

/** Left out of the backup file. A restored user would set a new password. */
const USER_FIELDS_LEFT_OUT = { password: 0, mfa: 0, inactivity: 0 }

const DAY_MS = 24 * 60 * 60 * 1000
/** How long a backup can be used to delete the account, so an old one can't be. */
const BACKUP_VALID_MS = 60 * 60 * 1000

/** Surveys store the user's id as an ObjectId, everything else as text. */
const ownedBy = (userId: ObjectId) => ({ userId: { $in: [userId.toString(), userId] } })

/** The Privacy Policy promises that backups are deleted within this many days. */
const backupRetentionDays = () => Number.parseInt(process.env.LEGAL_BACKUP_RETENTION_DAYS ?? '', 10) || 35

/**
 * A backup of everything the account owns, as MongoDB Extended JSON, which keeps ids and
 * dates intact for a restore. Null when the account can't be deleted.
 *
 * Deleting the account needs the backupId inside this file. Only someone who received the
 * whole file has it, so a download that failed partway can't lead to a deletion.
 */
export async function createUserBackup(db: Db, userId: ObjectId, adminId: string): Promise<string | null> {
  const users = db.collection<IUser>('users')
  const now = new Date()
  const allowed = { _id: userId, ...dueForDeletion(now), 'inactivity.deletingAt': { $exists: false } }

  const user = await users.findOne(allowed, { projection: USER_FIELDS_LEFT_OUT })
  if (!user) return null

  const collections = await Promise.all(BACKED_UP.map(async (name) =>
    [name, await db.collection(name).find(ownedBy(userId)).toArray()] as const))

  const backupId = randomUUID()
  // Checked again: they may have signed in while this was reading
  const saved = await users.updateOne(
    allowed,
    { $set: { 'inactivity.backup': { id: backupId, adminId, createdAt: now } } },
  )
  if (saved.matchedCount === 0) return null

  return BSON.EJSON.stringify({
    format: 'waiseka-user-backup',
    version: 1,
    backupId,
    createdAt: now.toISOString(),
    deleteFileBy: new Date(now.getTime() + backupRetentionDays() * DAY_MS).toISOString(),
    data: { users: [user], ...Object.fromEntries(collections) },
  })
}

interface DeleteOptions {
  adminId: string
  /** From this admin's backup file. Only a deletion that has already started can go without. */
  backupId: string | null
  ip: string
}

/**
 * Permanently delete the account and everything it owns. Returns false when that isn't
 * allowed: the user came back, or this admin has no recent backup with this id.
 *
 * Marking the account first blocks sign-in (see recordActivity). The user document goes
 * last, so if this fails partway the account is still listed, and calling it again
 * finishes the job.
 */
export async function deleteUserData(
  db: Db,
  userId: ObjectId,
  { adminId, backupId, ip }: DeleteOptions,
): Promise<boolean> {
  const users = db.collection<IUser>('users')
  const now = new Date()

  const alreadyStarted = { 'inactivity.deletingAt': { $exists: true } }
  const hasBackup = {
    'inactivity.backup.id': backupId ?? '',
    'inactivity.backup.adminId': adminId,
    'inactivity.backup.createdAt': { $gte: new Date(now.getTime() - BACKUP_VALID_MS) },
  }
  const started = await users.updateOne(
    // $and, because both parts have their own $or
    { _id: userId, $and: [dueForDeletion(now), { $or: [alreadyStarted, hasBackup] }] },
    { $set: { 'inactivity.deletingAt': now } },
  )
  if (started.matchedCount === 0) return false

  // One record per deletion, even if it takes more than one try. It shares the user's id, so
  // two requests at once can't both insert one.
  await db.collection('adminAudit').updateOne(
    { _id: userId },
    { $setOnInsert: { action: 'user_deleted', targetUserId: userId.toString(), adminId, ip, at: now } },
    { upsert: true },
  )
  await Promise.all([...BACKED_UP, ...NOT_BACKED_UP].map((name) => db.collection(name).deleteMany(ownedBy(userId))))
  await users.deleteOne({ _id: userId, ...alreadyStarted })
  return true
}
