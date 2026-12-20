import type { Db } from 'mongodb'
import { sendPasswordChangedEmail, type PasswordChange } from '@/lib/email'
import { sendSecurityAlert, type SecurityAlertDetails, type SecurityAlertUser } from '@/lib/security-alert'

/** Tell the account owner their password was changed (in Settings) or reset (from an emailed link). */
export function notifyPasswordChange(
  db: Db,
  user: SecurityAlertUser,
  change: PasswordChange,
  details: SecurityAlertDetails = {},
): void {
  sendSecurityAlert(db, user, {
    ...details,
    label: 'password change',
    pushTitle: change === 'reset' ? 'Your password was reset' : 'Your password was changed',
    pushTag: 'password-changed',
    emailType: 'password_changed',
    sendEmail: (to) => sendPasswordChangedEmail({ ...to, change }),
  })
}
