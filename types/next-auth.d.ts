import 'next-auth'
// Without this the JWT fields below are ignored, and the build fails
import 'next-auth/jwt'

declare module 'next-auth' {
  interface Session {
    user: {
      id: string
      name?: string | null
      email?: string | null
      image?: string | null
      role: string
      currency: string
      currencySymbol: string
      isAdmin: boolean
      tier: string
      premiumOverride: boolean
      isVerified: boolean
      createdAt: string
      /** False while an MFA-enabled account has signed in but not yet completed the TOTP step. */
      mfaVerified: boolean
      /** Whether the account has MFA turned on. Admin tools need it (lib/admin-gate.ts). */
      mfaEnabled: boolean
    }
    /** Only meaningful in proxy.ts: idle too long to extend without the user's setting (lib/session-policy.ts). */
    idleUnconfirmed?: boolean
    /** The database couldn't confirm this session is still good. Read sessions through lib/auth-helpers.ts, which refuses it. */
    unchecked?: boolean
    /**
     * Write-only: sent to `unstable_update()` by /api/auth/mfa/validate-session and
     * consumed in the jwt callback (see lib/mfa-ticket.ts). Never present on a read session.
     */
    mfaTicket?: string
  }
}

declare module 'next-auth/jwt' {
  interface JWT {
    id: string
    role: string
    currency: string
    currencySymbol: string
    isAdmin: boolean
    tier: string
    premiumOverride: boolean
    isVerified: boolean
    createdAt: string
    mfaVerified: boolean
    mfaEnabled?: boolean
    /** When this session signed in (ms) - see sessionsRevokedAt in auth.ts and lib/session-policy.ts. */
    authTime?: number
    /** When this session last made a request (ms) - the idle timer in lib/session-policy.ts. */
    lastActiveAt?: number
    /** The last check against the database failed - see auth.ts. */
    unchecked?: boolean
  }
}
