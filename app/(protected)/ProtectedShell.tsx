'use client'

import { useEffect, useState } from 'react'
import { SessionProvider } from 'next-auth/react'
import Sidebar from '@/components/layout/Sidebar'
import Navbar from '@/components/layout/Navbar'
import BottomNav from '@/components/layout/BottomNav'
import QuickAddSheet from '@/components/quick-add/QuickAddSheet'
import CommandPalette from '@/components/quick-add/CommandPalette'
import BulkAddSheet from './transactions/BulkAddSheet'
import OnboardingProvider from '@/components/onboarding/OnboardingProvider'
import { AccountsProvider } from '@/hooks/useAccounts'
import { CategoriesProvider } from '@/hooks/useCategories'
import { PreferencesProvider } from '@/hooks/usePreferences'
import { ViewCurrencyProvider } from '@/context/ViewCurrencyContext'
import { dropOtherUsersPush } from '@/lib/pushClient'
import { SESSION_ENDED_PATH } from '@/lib/session-policy'

/**
 * Sends a tab that comes back after its session ended to the sign-in page, instead of leaving
 * it open with every request failing. Asks the server rather than useSession(), which reports
 * signed out when it's only offline and then stops checking.
 */
function useSessionEndedRedirect() {
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== 'visible') return
      fetch('/api/users/me/sessions')
        .then((res) => { if (res.status === 401) window.location.assign(SESSION_ENDED_PATH) })
        .catch(() => { /* offline: nothing to tell yet */ })
    }
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [])
}

export default function ProtectedShell({ children }: { children: React.ReactNode }) {
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [quickAddOpen, setQuickAddOpen] = useState(false)
  const [bulkAddOpen, setBulkAddOpen] = useState(false)
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  useSessionEndedRedirect()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCommandPaletteOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    dropOtherUsersPush().catch((err) => console.error('[push] device check failed:', err))
  }, [])

  return (
    <SessionProvider>
      <AccountsProvider>
        <ViewCurrencyProvider>
          <PreferencesProvider>
            <CategoriesProvider>
              <div className="flex h-screen overflow-hidden" style={{ backgroundColor: 'var(--color-bg)' }}>
                <Sidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
                <div className="flex flex-col flex-1 min-w-0" style={{ overflow: 'visible', minHeight: 0 }}>
                  <Navbar onSearchClick={() => setCommandPaletteOpen(true)} />
                  <main className="flex-1 overflow-y-auto px-3 py-4 sm:px-4 sm:py-6 md:px-6 pb-20 lg:pb-6">
                    {children}
                  </main>
                </div>
                <BottomNav onMoreClick={() => setSidebarOpen(true)} onAddClick={() => setQuickAddOpen(true)} />
                <QuickAddSheet
                  open={quickAddOpen}
                  onClose={() => setQuickAddOpen(false)}
                  onAddMultiple={() => setBulkAddOpen(true)}
                />
                {/* Opened from the quick-add sheet; saving emits transaction-saved so pages refetch */}
                <div className="lg:hidden">
                  <BulkAddSheet
                    open={bulkAddOpen}
                    onSuccess={() => setBulkAddOpen(false)}
                    onCancel={() => setBulkAddOpen(false)}
                  />
                </div>
                <CommandPalette open={commandPaletteOpen} onClose={() => setCommandPaletteOpen(false)} />
              </div>
              {/* Onboarding checklist - renders for new users only, self-dismisses */}
              <OnboardingProvider />
            </CategoriesProvider>
          </PreferencesProvider>
        </ViewCurrencyProvider>
      </AccountsProvider>
    </SessionProvider>
  )
}
