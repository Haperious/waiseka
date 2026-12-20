/*
 * How long a session lasts. Imported by proxy.ts (via auth.config.ts), so it must stay free of
 * database and Node-only imports.
 *
 * Two limits:
 *   - idle: the user's own choice (Settings → Security), from 1 hour to 1 week. Any request
 *     counts as activity and restarts it.
 *   - absolute: 30 days from sign-in, whatever the idle setting, so everyone enters their
 *     password (and MFA code) again at least monthly.
 *
 * The idle choice lives only in the database, never in the cookie: proxy.ts re-signs the cookie
 * on every request, so a slow response could put an old copy back. proxy.ts therefore only
 * extends a session idle for less than the shortest choice, which every setting allows. Past
 * that (isIdleUnconfirmed) it lets the request through without touching the cookie, and auth.ts
 * - which every signed-in page and API route goes through - decides from the stored setting.
 */

const HOUR_MS = 60 * 60 * 1000

/** The choices Settings offers, in hours: 1 hour, 8 hours, 1 day, 3 days, 1 week. */
export const SESSION_IDLE_HOUR_OPTIONS = [1, 8, 24, 72, 168] as const
export type SessionIdleHours = (typeof SESSION_IDLE_HOUR_OPTIONS)[number]

export const DEFAULT_SESSION_IDLE_HOURS: SessionIdleHours = 1
export const MIN_SESSION_IDLE_HOURS: SessionIdleHours = 1
/** The longest idle setting. Also the session cookie's own lifetime (auth.config.ts). */
export const MAX_SESSION_IDLE_HOURS: SessionIdleHours = 168
export const SESSION_ABSOLUTE_MAX_MS = 30 * 24 * HOUR_MS

export function isSessionIdleHours(value: unknown): value is SessionIdleHours {
  return SESSION_IDLE_HOUR_OPTIONS.includes(value as SessionIdleHours)
}

/** A stored value as a valid setting; anything else (unset, retired) is the default. */
export function readSessionIdleHours(value: unknown): SessionIdleHours {
  return isSessionIdleHours(value) ? value : DEFAULT_SESSION_IDLE_HOURS
}

/** Clears a dead session's cookie, then goes to the sign-in page. */
export const SESSION_ENDED_PATH = '/api/auth/session-ended'

export interface SessionTimes {
  /** When the session signed in (ms). Missing means it can't be dated, so it is treated as expired. */
  authTime?: number
  /** When the session was last used (ms). Missing on sessions from before idle tracking: not idle. */
  lastActiveAt?: number
}

/** True once the session has been idle too long, or signed in too long ago. */
export function isSessionExpired({ authTime, lastActiveAt }: SessionTimes, idleHours: SessionIdleHours, now = Date.now()): boolean {
  if (typeof authTime !== 'number' || now - authTime > SESSION_ABSOLUTE_MAX_MS) return true
  if (typeof lastActiveAt !== 'number') return false
  return now - lastActiveAt > idleHours * HOUR_MS
}

/** Idle for longer than the shortest choice, so only the stored setting can say if it's over. */
export function isIdleUnconfirmed(lastActiveAt: unknown, now = Date.now()): boolean {
  return typeof lastActiveAt === 'number' && now - lastActiveAt > MIN_SESSION_IDLE_HOURS * HOUR_MS
}
