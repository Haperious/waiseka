import type { Db, ObjectId } from 'mongodb'
import type { IPushSubscription } from '@/lib/models/PushSubscription'
import { logEmail, type EmailLogType } from '@/lib/models/EmailLog'
import { runAfterResponse } from '@/lib/background'
import { sendAlertPush } from '@/lib/push'
import { describeUserAgent } from '@/lib/userAgent'

export interface SecurityAlertUser {
  _id: ObjectId
  name?: string
  email?: string
}

export interface SecurityAlertDetails {
  /** The request's. Leave it out when someone else made the change (it'd be their device). */
  userAgent?: string | null
  /** Devices this change turned push off for, so they still get the alert. Defaults to the user's current ones. */
  removedDevices?: IPushSubscription[]
}

interface SecurityAlert extends SecurityAlertDetails {
  /** For the log when a send fails. */
  label: string
  pushTitle: string
  /** One per kind of change, so a later change can't replace one that hasn't been seen. */
  pushTag: string
  emailType: EmailLogType
  sendEmail: (to: { firstName: string; email: string; occurredAt: string; deviceInfo?: string }) => Promise<void>
}

/**
 * Tell the account owner a security setting changed, after the response is sent.
 * Emails them and alerts their push devices, so a takeover can't happen silently.
 */
export function sendSecurityAlert(db: Db, user: SecurityAlertUser, alert: SecurityAlert): void {
  const userId = user._id.toString()

  // Apart from the email, so either one still goes out if the other fails
  runAfterResponse(`${alert.label} push`, () => sendAlertPush(db, userId, {
    title: alert.pushTitle,
    body: "If this wasn't you, check your email for what to do.",
    url: '/settings?tab=security',
    tag: alert.pushTag,
    ttlSeconds: 3 * 24 * 60 * 60,
  }, alert.removedDevices))

  const email = user.email
  if (!email) return
  const occurredAt = new Date().toLocaleString('en-US', {
    month: 'long', day: 'numeric', year: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short',
  })
  runAfterResponse(`${alert.label} email`, async () => {
    await alert.sendEmail({
      firstName: user.name?.split(' ')[0] || 'there',
      email,
      occurredAt,
      deviceInfo: alert.userAgent === undefined ? undefined : describeUserAgent(alert.userAgent),
    })
    await logEmail(db, { userId, type: alert.emailType })
  })
}
