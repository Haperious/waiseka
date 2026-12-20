import NextAuth from 'next-auth'
import { authConfig } from './auth.config'
import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server'
import { resolveProxyRedirect } from '@/lib/proxy-routing'

const { auth } = NextAuth(authConfig)

// Internal marker between the two functions below; never leaves this file
const KEEP_COOKIE_HEADER = 'x-wk-keep-session-cookie'

const handleRequest = auth((req) => {
  const { nextUrl, auth: session } = req

  // Route rules live in lib/proxy-routing.ts so they can be unit tested
  const redirectPath = resolveProxyRedirect({
    pathname: nextUrl.pathname,
    isLoggedIn: !!session,
    mfaVerified: session?.user?.mfaVerified,
    isAdmin: (session as { user?: { isAdmin?: boolean } } | null)?.user?.isAdmin,
  })

  const response = redirectPath ? NextResponse.redirect(new URL(redirectPath, nextUrl)) : NextResponse.next()
  if (session?.idleUnconfirmed) response.headers.set(KEEP_COOKIE_HEADER, '1')
  return response
}) as unknown as (req: NextRequest, event: NextFetchEvent) => Promise<Response>

export default async function proxy(req: NextRequest, event: NextFetchEvent) {
  const response = await handleRequest(req, event)
  // next-auth re-signs the cookie on every request. While only the database can say whether the
  // session is still good (lib/session-policy.ts), that would overwrite auth.ts's answer.
  if (response.headers.has(KEEP_COOKIE_HEADER)) {
    response.headers.delete(KEEP_COOKIE_HEADER)
    response.headers.delete('set-cookie')
  }
  return response
}

export const config = {
  matcher: ['/((?!api/auth|_next/static|_next/image|favicon.ico).*)'],
}
