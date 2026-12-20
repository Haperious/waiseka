import type { Db } from 'mongodb'
import { sendMfaChangedEmail, type MfaChange } from '@/lib/email'
import { sendSecurityAlert, type SecurityAlertDetails, type SecurityAlertUser } from '@/lib/security-alert'

const PUSH_TITLES: Record<MfaChange, string> = {
  enabled: 'Two-factor authentication is on',
  disabled: 'Two-factor authentication is off',
  reset_by_admin: 'Two-factor authentication was reset',
}

/** Tell the account owner their two-factor setting changed. Leave `userAgent` out for an admin reset. */
export function notifyMfaChange(
  db: Db,
  user: SecurityAlertUser,
  change: MfaChange,
  details: SecurityAlertDetails = {},
): void {
  sendSecurityAlert(db, user, {
    ...details,
    label: 'mfa change',
    pushTitle: PUSH_TITLES[change],
    pushTag: `mfa-${change}`,
    emailType: 'mfa_changed',
    sendEmail: (to) => sendMfaChangedEmail({ ...to, change }),
  })
}
