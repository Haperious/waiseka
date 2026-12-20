import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { DASHBOARD_PATH, LOGIN_PATH } from '@/lib/proxy-routing'

const SESSION_COOKIE = /^(__Secure-)?authjs\.session-token(\.\d+)?$/

// Relative, so it stays on whichever address the browser is using
const redirectTo = (path: string) =>
  new NextResponse(null, { status: 307, headers: { Location: path, 'Cache-Control': 'no-store' } })

/**
 * GET /api/auth/session-ended
 *
 * Where a page goes when auth.ts refuses its session (idle too long, revoked, account deleted).
 * Removes the dead cookie so proxy.ts stops treating the browser as signed in, then opens the
 * sign-in page. Does nothing to a session that still works, so a link here can't sign anyone out.
 */
export async function GET(req: NextRequest) {
  if (await auth()) return redirectTo(DASHBOARD_PATH)

  const response = redirectTo(LOGIN_PATH)
  for (const { name } of req.cookies.getAll()) {
    if (SESSION_COOKIE.test(name)) {
      response.cookies.set(name, '', { path: '/', maxAge: 0, httpOnly: true, sameSite: 'lax', secure: name.startsWith('__Secure-') })
    }
  }
  return response
}
