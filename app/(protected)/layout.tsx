import { redirect } from 'next/navigation'
import { getCheckedSession } from '@/lib/auth-helpers'
import { CurrencyProvider } from '@/context/CurrencyContext'
import type { CurrencyCode } from '@/lib/currency'
import { MFA_STEP_PATH } from '@/lib/proxy-routing'
import { SESSION_ENDED_PATH } from '@/lib/session-policy'
import ProtectedShell from './ProtectedShell'

// The session is read here rather than in the root layout, so only signed-in pages
// pay for it and the public pages stay static
export default async function ProtectedLayout({ children }: { children: React.ReactNode }) {
  const session = await getCheckedSession()

  // proxy.ts can't see the database, so it lets through a session that was revoked or idled
  // past the user's setting. It would also bounce /login straight back here while the cookie
  // is still there, so the cookie goes first.
  if (!session) redirect(SESSION_ENDED_PATH)
  // Already redirected by proxy.ts; a backstop in case a page is added without updating
  // PROTECTED_ROUTE_PREFIXES
  if (session.user?.mfaVerified === false) redirect(MFA_STEP_PATH)

  const initialCurrency = (session.user?.currency ?? 'PHP') as CurrencyCode

  return (
    <CurrencyProvider initialCurrency={initialCurrency}>
      <ProtectedShell>{children}</ProtectedShell>
    </CurrencyProvider>
  )
}
