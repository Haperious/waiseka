import { redirect } from 'next/navigation'
import { getCheckedSession } from '@/lib/auth-helpers'
import { DASHBOARD_PATH } from '@/lib/proxy-routing'

/**
 * Admin pages need an admin with MFA on, read fresh from the database (proxy.ts only knows what
 * the cookie says). The admin APIs check the same thing themselves in lib/admin-gate.ts.
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await getCheckedSession()
  if (!session?.user.isAdmin) redirect(DASHBOARD_PATH)
  // The Security tab explains why
  if (!session.user.mfaEnabled) redirect('/settings?tab=security&reason=admin-mfa')
  return children
}
