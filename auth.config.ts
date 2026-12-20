import type { NextAuthConfig } from 'next-auth'
import { isIdleUnconfirmed, isSessionExpired, MAX_SESSION_IDLE_HOURS } from '@/lib/session-policy'

export const authConfig: NextAuthConfig = {
  trustHost: true,
  pages: {
    signIn: '/login',
    error: '/login',
  },
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        const u = user as typeof user & {
          id: string
          role: string
          currency: string
          currencySymbol: string
          isAdmin: boolean
          tier: string
          premiumOverride: boolean
          isVerified: boolean
          createdAt: string
          mfaEnabled: boolean
          passwordChangedAt: number | null
        }
        token.id = u.id
        token.role = u.role
        token.currency = u.currency
        token.currencySymbol = u.currencySymbol
        token.isAdmin = u.isAdmin
        token.tier = u.tier
        token.premiumOverride = u.premiumOverride
        token.isVerified = u.isVerified
        token.createdAt = u.createdAt
        // auth.ts drops the session once the stored value moves past this one
        token.passwordChangedAt = u.passwordChangedAt ?? null
        // When this session signed in (ms). auth.ts drops it once sessionsRevokedAt passes it.
        token.authTime = Date.now()
        // MFA-enabled accounts start every new session unverified. Only the jwt callback
        // in auth.ts flips this to true, after consuming a server-issued MFA ticket -
        // never trust an `update` payload here, the browser can send one too.
        token.mfaVerified = !u.mfaEnabled
        // Admin tools need MFA on (lib/admin-gate.ts). auth.ts keeps this current from the DB.
        token.mfaEnabled = u.mfaEnabled === true
      }

      // The idle timer (lib/session-policy.ts). This also runs in proxy.ts, which can't read the
      // user's setting, so it only ends what no setting allows and only restarts the timer when
      // every setting would. auth.ts decides the rest.
      const now = Date.now()
      if (isSessionExpired(token, MAX_SESSION_IDLE_HOURS, now)) return null
      if (!isIdleUnconfirmed(token.lastActiveAt, now)) token.lastActiveAt = now

      return token
    },
    session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string
        session.user.role = token.role as string
        session.user.currency = token.currency as string
        session.user.currencySymbol = token.currencySymbol as string
        session.user.isAdmin = token.isAdmin as boolean
        session.user.tier = token.tier as string
        session.user.premiumOverride = token.premiumOverride as boolean
        session.user.isVerified = token.isVerified as boolean
        session.user.createdAt = token.createdAt as string
        session.user.mfaVerified = token.mfaVerified as boolean
        session.user.mfaEnabled = token.mfaEnabled === true
        session.unchecked = token.unchecked === true
        session.idleUnconfirmed = isIdleUnconfirmed(token.lastActiveAt)
      }
      return session
    },
  },
  providers: [],
  session: {
    strategy: 'jwt',
    // The cookie's own lifetime: the longest "stay signed in" choice. Each user's shorter
    // choice is enforced in auth.ts, and the 30-day limit from sign-in in the jwt callback above.
    maxAge: MAX_SESSION_IDLE_HOURS * 60 * 60,
    updateAge: 5 * 60,
  },
}
