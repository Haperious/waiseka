import type { Db, ObjectId } from 'mongodb'
import { sendMfaChangedEmail, type MfaChange } from '@/lib/email'
import type { IPushSubscription } from '@/lib/models/PushSubscription'
import { logEmail } from '@/lib/models/EmailLog'
import { runAfterResponse } from '@/lib/background'
import { sendAlertPush } from '@/lib/push'
import { describeUserAgent } from '@/lib/userAgent'

const PUSH_TITLES: Record<MfaChange, string> = {
  enabled: 'Two-factor authentication is on',
  disabled: 'Two-factor authentication is off',
  reset_by_admin: 'Two-factor authentication was reset',
}

interface MfaChangeDetails {
  /** The request's. Leave it out for an admin reset (it'd be the admin's device). */
  userAgent?: string | null
  /** Devices this change turned push off for, so they still get the alert. Defaults to the user's current ones. */
  removedDevices?: IPushSubscription[]
}

/**
 * Tell the account owner their two-factor setting changed, after the response is sent.
 * Every change emails them and alerts their push devices, so a takeover can't happen silently.
 */
export function notifyMfaChange(
  db: Db,
  user: { _id: ObjectId; name?: string; email?: string },
  change: MfaChange,
  { userAgent, removedDevices }: MfaChangeDetails = {},
): void {
  // Apart from the email, so either one still goes out if the other fails
  runAfterResponse('mfa change push', () => sendAlertPush(db, user._id.toString(), {
    title: PUSH_TITLES[change],
    body: "If this wasn't you, check your email for what to do.",
    url: '/settings?tab=security',
    // One tag per kind of change, so a later change can't replace one that hasn't been seen
    tag: `mfa-${change}`,
    ttlSeconds: 3 * 24 * 60 * 60,
  }, removedDevices))

  const email = user.email
  if (!email) return
  const occurredAt = new Date().toLocaleString('en-US', {
    month: 'long', day: 'numeric', year: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short',
  })
  runAfterResponse('mfa change email', async () => {
    await sendMfaChangedEmail({
      firstName: user.name?.split(' ')[0] || 'there',
      email,
      change,
      occurredAt,
      deviceInfo: userAgent === undefined ? undefined : describeUserAgent(userAgent),
    })
    await logEmail(db, { userId: user._id.toString(), type: 'mfa_changed' })
  })
}
