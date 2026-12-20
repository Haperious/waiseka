import NextAuth, { CredentialsSignin } from 'next-auth'
import Credentials from 'next-auth/providers/credentials'
import bcrypt from 'bcryptjs'
import { getDb } from '@/lib/mongodb'
import { ObjectId } from 'mongodb'
import type { IUser } from '@/lib/models/User'
import { checkLoginRateLimit } from '@/lib/auth-rate-limit'
import { getClientIp } from '@/lib/rate-limit'
import { LOGIN_RATE_LIMITED_CODE } from '@/lib/constants'
import { consumeMfaTicket } from '@/lib/mfa-ticket'
import { MAX_EMAIL_LENGTH } from '@/lib/request'
import { recordActivity } from '@/lib/userActivity'
import { isSessionExpired, readSessionIdleHours } from '@/lib/session-policy'

// Looser than the 128 a new password may have, so no account set before that cap is locked out
const MAX_SIGN_IN_PASSWORD_LENGTH = 1024
import { authConfig } from './auth.config'

/** Surfaces as `code` on the client's signIn() result so the login page can explain the lockout. */
class LoginRateLimitedError extends CredentialsSignin {
  code = LOGIN_RATE_LIMITED_CODE
}

// Compared against when the email has no account, so a miss costs the same bcrypt work as a
// wrong password and response timing doesn't reveal which emails are registered. A cost-12
// hash of random bytes nobody kept - precomputed so it adds nothing to cold starts.
const DUMMY_PASSWORD_HASH = '$2b$12$1GzCOv1bRAGT0aP/lgJGf.7/sRd00X0r1ayb0G2MnvAriL9.JfWGu'

export const { handlers, auth, signIn, signOut, unstable_update } = NextAuth({
  ...authConfig,
  callbacks: {
    ...authConfig.callbacks,
    async jwt(params) {
      // Read before the shared callback stamps this request as the latest activity
      const previousActiveAt = params.token.lastActiveAt
      const token = await authConfig.callbacks!.jwt!(params)
      if (!token) return null
      // Set again below if this request can't be checked either
      delete token.unchecked

      // Complete the MFA step (or re-stamp the session that just turned MFA on). The update
      // payload is client-controllable, so it only carries a ticket; nothing changes unless
      // that ticket is consumed from the DB.
      if (params.trigger === 'update' && token.id) {
        const ticket = (params.session as { mfaTicket?: unknown } | undefined)?.mfaTicket
        if (typeof ticket === 'string') {
          try {
            const db = await getDb()
            if (await consumeMfaTicket(db, token.id as string, ticket)) {
              token.mfaVerified = true
              // Survives the sessionsRevokedAt cut-off checked below
              token.authTime = Date.now()
            }
          } catch (error) {
            // Fail closed: the session stays unverified and validate-session reports the failure
            console.error('[auth] MFA ticket check failed', error)
          }
        }
      }

      // Subsequent requests: verify the password hasn't changed since this token was issued
      // Also refresh lastLogin so the admin panel reflects active sessions
      if (!params.user && token.id) {
        try {
          const db = await getDb()
          const dbUser = await db
            .collection<IUser>('users')
            .findOne(
              { _id: new ObjectId(token.id as string) },
              {
                projection: {
                  passwordChangedAt: 1, sessionsRevokedAt: 1, isVerified: 1, isAdmin: 1, tier: 1, premiumOverride: 1,
                  'inactivity.deletingAt': 1, 'mfa.enabled': 1, 'security.sessionIdleHours': 1,
                },
              }
            )

          // Deleted, or being deleted. A database error throws instead, so it can't end up here.
          if (!dbUser || dbUser.inactivity?.deletingAt) return null

          const dbChangedAt = dbUser.passwordChangedAt?.getTime() ?? null
          const tokenChangedAt = (token.passwordChangedAt as number | null) ?? null

          if (dbChangedAt && dbChangedAt !== tokenChangedAt) {
            return null
          }

          // Signed out everywhere (MFA turned on, or reset by an admin). Sessions from
          // before authTime existed count as signed in at 0, so they're cut off too.
          const revokedAt = dbUser.sessionsRevokedAt?.getTime()
          if (revokedAt && (token.authTime ?? 0) < revokedAt) {
            return null
          }

          // The user's own "stay signed in" setting, so a change applies from the next request
          // on every device. Within it, this request restarts the idle timer.
          const idleHours = readSessionIdleHours(dbUser.security?.sessionIdleHours)
          if (isSessionExpired({ authTime: token.authTime, lastActiveAt: previousActiveAt }, idleHours)) return null
          token.lastActiveAt = Date.now()
          // Admin tools need MFA on; turning it off must take them away at once
          token.mfaEnabled = dbUser.mfa?.enabled === true

          // isVerified is snapshotted at login, so verifying via the email link (often opened in
          // another tab/browser) would otherwise never reach an already-open session.
          if (typeof dbUser.isVerified === 'boolean') {
            token.isVerified = dbUser.isVerified
          }

          // Same for admin rights and the plan: an active session keeps renewing, so a
          // login-time snapshot would let a revoked admin or a downgraded user keep access
          token.isAdmin = dbUser.isAdmin === true
          token.tier = dbUser.tier
          token.premiumOverride = dbUser.premiumOverride === true

          // Update lastLogin on each active session refresh (throttled to once per hour to
          // avoid excessive writes - we only care about day-level accuracy in the admin panel)
          const lastSeenHour = (token.lastSeenHour as number | undefined) ?? 0
          const currentHour = Math.floor(Date.now() / 3_600_000)
          if (currentHour > lastSeenHour) {
            if (!(await recordActivity(db, new ObjectId(token.id as string)))) return null
            token.lastSeenHour = currentHour
          }
        } catch (error) {
          // It may have been revoked, so it can't be trusted - but returning null would sign
          // everyone out over a brief outage. Marked instead: lib/auth-helpers.ts refuses the
          // request with an error, and the cookie works again once the database does.
          console.error('[auth] session check failed', error)
          token.unchecked = true
        }
      }

      return token
    },
  },
  providers: [
    Credentials({
      async authorize(credentials, request) {
        // Client-supplied: anything but short strings is refused before it reaches the
        // limiter, the query or bcrypt (which only reads 72 bytes of a password anyway)
        const { email, password } = (credentials ?? {}) as { email?: unknown; password?: unknown }
        if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) return null
        if (email.length > MAX_EMAIL_LENGTH || password.length > MAX_SIGN_IN_PASSWORD_LENGTH) return null

        // Checked before the DB lookup and bcrypt compare so a locked-out
        // attacker gets no timing signal and costs us no hashing work
        const rateLimitResult = await checkLoginRateLimit(email, getClientIp(request))
        if (!rateLimitResult.allowed) throw new LoginRateLimitedError()

        const db = await getDb()
        // Trimmed like sign-up and forgot-password, so a pasted " me@x.com " still signs in
        const user = await db.collection<IUser>('users').findOne({ email: email.trim().toLowerCase() })
        const passwordMatch = await bcrypt.compare(password, user?.password ?? DUMMY_PASSWORD_HASH)
        if (!user || !passwordMatch) return null

        // Also reactivates a deactivated account. False when the account is being deleted.
        if (!(await recordActivity(db, user._id))) return null

        return {
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          role: user.role,
          currency: user.preferences.currency,
          currencySymbol: user.preferences.currencySymbol,
          isAdmin: user.isAdmin,
          tier: user.tier,
          premiumOverride: user.premiumOverride,
          isVerified: user.isVerified,
          createdAt: user.createdAt.toISOString(),
          mfaEnabled: !!user.mfa?.enabled,
          passwordChangedAt: user.passwordChangedAt?.getTime() ?? null,
        }
      },
    }),
  ],
})
