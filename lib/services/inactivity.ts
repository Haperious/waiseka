import { subDays, subMonths } from 'date-fns'
import type { Db } from 'mongodb'
import { MONTH_NAMES } from '@/lib/constants'
import { getCurrencySymbol } from '@/lib/currency'
import {
  sendAccountDeactivatedEmail, sendDeletionsDueEmail, sendDeletionWarningEmail, sendReEngageEmail,
  type ReEngageEmailData,
} from '@/lib/email'
import { claimEmailKey, claimUserEmail, sendClaimed } from '@/lib/emailClaims'
import { logEmail, type EmailLogType } from '@/lib/models/EmailLog'
import type { IGoal } from '@/lib/models/Goal'
import type { InactivityStage, IUser } from '@/lib/models/User'
import { isPushAvailable, listPushUserIds, sendAlertPush, sendPush, type PushMessage } from '@/lib/push'
import { primaryCurrencyOf } from '@/lib/services/currencyScope'
import { inactiveSince, lastActiveAt } from '@/lib/userActivity'
import { formatCurrency } from '@/lib/utils'

/*
 * What happens as a user stays away: a check-in after 1 week, 1 month and 3 months,
 * deactivation after 6 months, and a deletion warning after 12. Nothing here deletes data:
 * once the time to come back is over, admins are told, and one of them backs up and deletes
 * the account (lib/services/userDeletion.ts). Using the app starts it all over (see
 * recordActivity). The Privacy Policy (section 7) and Terms (section 10) promise these
 * times, so change them together.
 */

const DAY_MS = 24 * 60 * 60 * 1000
const DEACTIVATE_MONTHS = 6
const DELETE_MONTHS = 12
/** How long a user has to come back after the deletion warning. */
const DELETION_GRACE_DAYS = 3
/** A step still not marked as sent after this was cut off partway, so it's tried again. */
const UNFINISHED_AFTER_MS = 12 * 60 * 60 * 1000
/** The job shares a short function time limit. Anyone left over gets theirs on the next run. */
const MAX_SENDS_PER_RUN = 50

interface Step {
  stage: InactivityStage
  /** The step applies to users last active before this. */
  cutoff: (now: Date) => Date
}

/** In order. */
const STEPS: Step[] = [
  { stage: 'week', cutoff: (now) => subDays(now, 7) },
  { stage: 'month', cutoff: (now) => subMonths(now, 1) },
  { stage: 'quarter', cutoff: (now) => subMonths(now, 3) },
  { stage: 'deactivated', cutoff: (now) => subMonths(now, DEACTIVATE_MONTHS) },
  { stage: 'deletion', cutoff: (now) => subMonths(now, DELETE_MONTHS) },
]

const CHECK_IN_PUSH = {
  title: 'WaiseKa',
  url: '/transactions',
  tag: 'reminder',
  // Still useful later that day, but not the next morning
  ttlSeconds: 12 * 60 * 60,
}
const ACCOUNT_PUSH = { url: '/dashboard', tag: 'account-status', ttlSeconds: DELETION_GRACE_DAYS * 24 * 60 * 60 }

const PUSHES: Record<InactivityStage, PushMessage> = {
  week: { ...CHECK_IN_PUSH, body: 'Time to log your expenses!' },
  month: { ...CHECK_IN_PUSH, body: "It's been a while - come back and update your budget!" },
  quarter: { ...CHECK_IN_PUSH, body: 'Your budget is still here. Come back anytime to pick it up again.' },
  deactivated: {
    ...ACCOUNT_PUSH,
    title: 'Your account was deactivated',
    body: "You haven't used WaiseKa for at least 6 months. Sign in to reactivate it.",
  },
  // No "in 3 days": it can arrive late. The email gives the exact deadline.
  deletion: {
    ...ACCOUNT_PUSH,
    title: 'Your account is due to be deleted',
    body: 'Sign in now to keep it. Check your email for the deadline.',
  },
}

const LOG_TYPES: Record<InactivityStage, EmailLogType> = {
  week: 're_engage',
  month: 're_engage',
  quarter: 're_engage',
  deactivated: 'account_deactivated',
  deletion: 'deletion_warning',
}

/** Admins are never deactivated or deleted: that could leave nobody to run the app. */
const NOT_ADMIN = { isAdmin: { $ne: true }, role: { $ne: 'admin' as const } }

const USER_FIELDS = { name: 1, email: 1, preferences: 1, lastLogin: 1, notifications: 1, inactivity: 1 }
type EmailUser = Pick<IUser, '_id' | 'name' | 'email' | 'preferences' | 'lastLogin' | 'notifications'>
type InactiveUser = EmailUser & Pick<IUser, 'inactivity'>

/** MongoDB filter for accounts an admin may delete: warned, out of time, and still unused. */
export function dueForDeletion(now: Date) {
  return {
    ...NOT_ADMIN,
    'inactivity.deletionDueAt': { $lte: now },
    ...inactiveSince(subMonths(now, DELETE_MONTHS)),
  }
}

/**
 * The step to take for this user now, or null. Only the latest one that applies, so someone
 * already away for months when this starts doesn't get every earlier message at once.
 */
function nextStep({ inactivity, ...user }: InactiveUser, now: Date): Step | null {
  const lastActive = lastActiveAt(user)
  if (!lastActive) return null

  let reached = STEPS.filter(({ cutoff }) => lastActive < cutoff(now)).length - 1
  // Nobody is warned about deletion until 6 months after being told their account was
  // deactivated, including people already away for over a year when this starts
  const deactivatedAt = inactivity?.deactivatedAt
  if (STEPS[reached]?.stage === 'deletion' && !(deactivatedAt && deactivatedAt < subMonths(now, DEACTIVATE_MONTHS))) {
    reached--
  }

  const current = STEPS.findIndex(({ stage }) => stage === inactivity?.stage)
  const unfinished = !!inactivity && !inactivity.notifiedAt
    && now.getTime() - inactivity.claimedAt.getTime() > UNFINISHED_AFTER_MS
  return reached > current || (reached === current && unfinished) ? STEPS[reached] : null
}

/** The details in a check-in email. */
export async function buildReEngageEmail(db: Db, user: EmailUser, now: Date): Promise<ReEngageEmailData> {
  const lastActive = lastActiveAt(user)
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0))
  const [topGoal] = await db.collection<IGoal>('goals')
    .find({ userId: user._id.toString(), status: 'active' })
    .sort({ savedAmount: -1 })
    .limit(1)
    .toArray()

  return {
    firstName: user.name.split(' ')[0],
    email: user.email,
    daysSinceLogin: lastActive ? Math.floor((now.getTime() - lastActive.getTime()) / DAY_MS) : 0,
    monthName: MONTH_NAMES[now.getUTCMonth()],
    daysRemaining: monthEnd.getUTCDate() - now.getUTCDate(),
    topGoal: topGoal && {
      name: topGoal.title,
      percent: topGoal.targetAmount > 0 ? Math.round((topGoal.savedAmount / topGoal.targetAmount) * 100) : 0,
      // The goal's own currency (missing = primary)
      target: formatCurrency(topGoal.targetAmount, getCurrencySymbol(topGoal.currency ?? primaryCurrencyOf(user))),
    },
  }
}

async function sendStepEmail(db: Db, user: InactiveUser, stage: InactivityStage, now: Date, deletionDueAt: Date) {
  const recipient = { firstName: user.name.split(' ')[0], email: user.email }
  if (stage === 'deactivated') await sendAccountDeactivatedEmail(recipient)
  else if (stage === 'deletion') await sendDeletionWarningEmail({ ...recipient, deadline: deletionDueAt })
  else {
    // An admin may have just sent the same email from the Users page
    const claim = await claimUserEmail(db, user._id, 'lastSentReEngage', new Date(now.getTime() - DAY_MS))
    if (!claim) return
    await sendClaimed(claim, async () => sendReEngageEmail(await buildReEngageEmail(db, user, now)))
  }

  // The email has gone out, so a failed log write mustn't send it again
  await logEmail(db, { userId: user._id.toString(), type: LOG_TYPES[stage] })
    .catch((err) => console.error('[inactivity] email log error:', err))
}

/**
 * Take one step for one user. It's claimed first so overlapping runs can't both send it, and
 * only marked as sent, which starts the deletion countdown, once the email is accepted. So a
 * failed or cut-off send never counts as a warning.
 */
async function takeStep(db: Db, user: InactiveUser, { stage, cutoff }: Step, now: Date, hasPush: boolean) {
  const users = db.collection<IUser>('users')
  const userId = user._id.toString()
  const previous = user.inactivity
  const claimedAt = new Date()

  const claimed = await users.updateOne(
    // Still inactive, and no other run has changed it since this user was loaded
    {
      _id: user._id,
      ...NOT_ADMIN,
      ...inactiveSince(cutoff(now)),
      'inactivity.claimedAt': previous ? previous.claimedAt : { $exists: false },
    },
    {
      $set: {
        inactivity: {
          stage,
          claimedAt,
          ...(previous?.deactivatedAt && { deactivatedAt: previous.deactivatedAt }),
        },
      },
    },
  )
  if (claimed.matchedCount === 0) return

  const ours = { _id: user._id, 'inactivity.claimedAt': claimedAt }
  const deletionDueAt = new Date(claimedAt.getTime() + DELETION_GRACE_DAYS * DAY_MS)
  try {
    // Check-ins are optional, but everyone is told when their account's status changes
    const wantsEmail = stage === 'deactivated' || stage === 'deletion' || user.notifications?.email?.enabled === true
    if (wantsEmail) {
      await sendStepEmail(db, user, stage, now, deletionDueAt)
      // After the email, so retrying a failed email doesn't repeat the push
      if (hasPush) await sendAlertPush(db, userId, PUSHES[stage])
    } else if (hasPush && (await sendPush(db, userId, PUSHES[stage])) === 0) {
      throw new Error('no device accepted it')
    }
  } catch (err) {
    // Put back as it was, so the next run tries again
    await users.updateOne(ours, previous ? { $set: { inactivity: previous } } : { $unset: { inactivity: '' } })
    throw err
  }

  const notifiedAt = new Date()
  // Matches nothing if the user came back in the meantime
  await users.updateOne(ours, {
    $set: {
      'inactivity.notifiedAt': notifiedAt,
      ...(stage === 'deactivated' && { 'inactivity.deactivatedAt': notifiedAt }),
      // From when the email was accepted, so a slow send doesn't shorten the 3 days
      ...(stage === 'deletion' && { 'inactivity.deletionDueAt': new Date(notifiedAt.getTime() + DELETION_GRACE_DAYS * DAY_MS) }),
    },
  })
}

/**
 * In random order. A failed step is put back as it was, so in a fixed order the same
 * failing users (a rejected address, say) would fill every run's limit and nobody else
 * would ever get their turn.
 */
function shuffle<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[items[i], items[j]] = [items[j], items[i]]
  }
  return items
}

/** Daily: take the next step for each inactive user, then tell admins which accounts can be deleted. */
export async function runInactivityJob(db: Db): Promise<void> {
  const now = new Date()
  const users = await db.collection<IUser>('users')
    .find(
      { ...NOT_ADMIN, ...inactiveSince(STEPS[0].cutoff(now)), 'inactivity.deletionDueAt': { $exists: false } },
      { projection: USER_FIELDS },
    )
    .toArray()

  const due = shuffle(users.flatMap((user) => {
    const step = nextStep(user, now)
    return step ? [{ user, step }] : []
  })).slice(0, MAX_SENDS_PER_RUN)

  const pushUserIds = new Set(due.length > 0 && (await isPushAvailable()) ? await listPushUserIds(db) : [])

  // All awaited: on Netlify the function can be frozen as soon as /api/cron responds, so a
  // send still in flight then may never go out
  await Promise.all(due.map(({ user, step }) =>
    takeStep(db, user, step, now, pushUserIds.has(user._id.toString()))
      .catch((err) => console.error(`[inactivity] ${step.stage} step failed for user ${user._id}:`, err))))

  await alertAdmins(db, now)
}

/** Email and push admins once about each account that's now ready to be backed up and deleted. */
async function alertAdmins(db: Db, now: Date): Promise<void> {
  const users = db.collection<IUser>('users')
  const notAlerted = { ...dueForDeletion(now), 'inactivity.adminAlertedAt': { $exists: false } }
  const accounts = await users.find(notAlerted, { projection: USER_FIELDS }).toArray()
  if (accounts.length === 0) return

  // Stops overlapping runs from both sending it. At most one alert a day.
  const claim = await claimEmailKey(
    db,
    `deletions_due:${now.toISOString().slice(0, 10)}`,
    new Date(now.getTime() + DAY_MS),
  )
  if (!claim) return

  await sendClaimed(claim, () => sendDeletionsDueEmail({
    accounts: accounts.map((user) => ({ name: user.name, email: user.email, lastActive: lastActiveAt(user) })),
  }))
  // Checked again: setting this on someone who has come back would bring back part of `inactivity`
  await users.updateMany(
    { ...notAlerted, _id: { $in: accounts.map(({ _id }) => _id) } },
    { $set: { 'inactivity.adminAlertedAt': now } },
  )

  const admins = await users.find({ isAdmin: true }, { projection: { _id: 1 } }).toArray()
  await Promise.all(admins.map(({ _id }) => sendAlertPush(db, _id.toString(), {
    title: 'Accounts ready for deletion',
    // No names: it can show on a locked screen
    body: 'Inactive accounts are ready to be backed up and deleted.',
    url: '/admin/users',
    tag: 'deletions-due',
    ttlSeconds: 3 * 24 * 60 * 60,
  })))
}
