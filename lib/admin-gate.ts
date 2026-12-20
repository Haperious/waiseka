import type { Session } from 'next-auth'

/** Returned (as `code`) when an admin hasn't turned MFA on, so the UI can say why. */
export const ADMIN_MFA_REQUIRED_CODE = 'ADMIN_MFA_REQUIRED'

/**
 * Throws a 403 unless the session is an admin's with MFA turned on. Admin tools reach every
 * user's finances, so a password alone (phished, reused) must never be enough.
 */
export function adminGate(session: Session | null): void {
  if (!session || !session.user.isAdmin) {
    throw Object.assign(new Error('Forbidden'), { status: 403 })
  }
  if (session.user.mfaEnabled !== true) {
    throw Object.assign(new Error('Turn on two-factor authentication to use admin tools'), {
      status: 403,
      code: ADMIN_MFA_REQUIRED_CODE,
    })
  }
}
