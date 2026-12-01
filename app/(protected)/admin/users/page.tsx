'use client'

import { useState, useEffect, useCallback } from 'react'
import { useSession } from 'next-auth/react'
import { useRouter } from 'next/navigation'
import { RefreshCw, CheckCircle, XCircle, Users, Crown, Bot, Mail, Bell, ShieldCheck } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/Card'
import Button from '@/components/ui/Button'
import Modal from '@/components/ui/Modal'
import PasswordInput from '@/components/ui/PasswordInput'
import { useToast } from '@/components/ui/Toast'
import { cn } from '@/lib/utils'
import { useResource } from '@/hooks/useFetch'
import PendingDeletions, { type PendingDeletion } from './PendingDeletions'

// ─── Types ────────────────────────────────────────────────────────────────────

interface Stats {
  totalUsers: number
  freeUsers: number
  premiumUsers: number
  totalAiQueriesThisMonth: number
  emailNotificationsEnabled: number
  pushNotificationsEnabled: number
}

interface AdminUser {
  _id: string
  name: string
  email: string
  tier: 'free' | 'premium'
  premiumOverride: boolean
  isVerified: boolean
  lastLogin: string | null
  inactivity?: { deactivatedAt?: string }
  mfa?: { enabled?: boolean }
  ai: {
    enabled: boolean
    queriesUsed: number
    queriesCapOverride: number | null
    resetDate: string
  }
  createdAt: string
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function relativeTime(dateStr: string | null): string {
  if (!dateStr) return 'Never'
  const diff = Date.now() - new Date(dateStr).getTime()
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return 'Just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days === 1) return 'Yesterday'
  if (days < 30) return `${days}d ago`
  return new Date(dateStr).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

// ─── Stat Cards ───────────────────────────────────────────────────────────────

const STAT_CONFIG = [
  { key: 'totalUsers',                label: 'Total Users',         icon: Users,  color: 'var(--color-accent)',   bg: 'var(--color-pale)'     },
  { key: 'freeUsers',                 label: 'Free',                icon: Users,  color: 'var(--color-text-muted)', bg: 'var(--color-elevated)' },
  { key: 'premiumUsers',              label: 'Premium',             icon: Crown,  color: '#d97706',               bg: '#fef3c7'               },
  { key: 'totalAiQueriesThisMonth',   label: 'AI Queries (month)',  icon: Bot,    color: '#7c3aed',               bg: '#ede9fe'               },
  { key: 'emailNotificationsEnabled', label: 'Email Notifs On',     icon: Mail,   color: '#059669',               bg: '#d1fae5'               },
  { key: 'pushNotificationsEnabled',  label: 'Push Notifs On',      icon: Bell,   color: '#ea580c',               bg: '#ffedd5'               },
] as const

function StatCards({ stats, loading }: { stats: Stats | null; loading: boolean }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
      {STAT_CONFIG.map(({ key, label, icon: Icon, color, bg }) => (
        <Card key={key}>
          <CardContent className="p-3 flex flex-col gap-2">
            <div className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ backgroundColor: bg }}>
              <Icon className="h-4 w-4" style={{ color }} />
            </div>
            {loading || !stats ? (
              <div className="h-6 w-12 rounded animate-pulse" style={{ backgroundColor: 'var(--color-border)' }} />
            ) : (
              <p className="text-xl font-bold" style={{ color: 'var(--color-text-primary)', fontFamily: "'Sora', sans-serif" }}>
                {stats[key].toLocaleString()}
              </p>
            )}
            <p className="text-xs leading-tight" style={{ color: 'var(--color-text-muted)', fontFamily: "'Sora', sans-serif" }}>
              {label}
            </p>
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

// ─── Toggle ───────────────────────────────────────────────────────────────────

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className="relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none"
      style={{ backgroundColor: checked ? 'var(--color-accent)' : 'var(--color-border)' }}
      role="switch"
      aria-checked={checked}
    >
      <span
        className={cn(
          'inline-block h-3 w-3 transform rounded-full bg-white shadow-sm transition-transform',
          checked ? 'translate-x-5' : 'translate-x-1'
        )}
      />
    </button>
  )
}

// ─── MFA ──────────────────────────────────────────────────────────────────────

function MfaCell({ user, onReset }: { user: AdminUser; onReset: (u: AdminUser) => void }) {
  if (!user.mfa?.enabled) {
    return <span className="text-xs" style={{ color: 'var(--color-text-muted)', fontFamily: "'Sora', sans-serif" }}>Off</span>
  }
  return (
    <div className="flex items-center gap-2">
      <span
        className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full"
        style={{ backgroundColor: 'var(--color-income-bg)', color: 'var(--color-income)', fontFamily: "'Sora', sans-serif" }}
      >
        <ShieldCheck className="h-3 w-3" /> On
      </span>
      <button
        onClick={() => onReset(user)}
        className="text-xs px-2 py-1 rounded"
        style={{ border: '1px solid var(--color-border)', color: 'var(--color-expense)', fontFamily: "'Sora', sans-serif" }}
      >
        Reset
      </button>
    </div>
  )
}

/** Confirms an MFA reset with the admin's own password. */
function ResetMfaDialog({ user, onClose, onDone }: { user: AdminUser | null; onClose: () => void; onDone: (id: string) => void }) {
  const { toast } = useToast()
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)

  const close = () => {
    setPassword('')
    setError('')
    onClose()
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!user || !password) return
    setWorking(true)
    setError('')
    try {
      const res = await fetch(`/api/admin/users/${user._id}/reset-mfa`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error ?? 'Reset failed')
        return
      }
      toast(`Two-factor reset for ${user.email}. They've been emailed and signed out.`, 'success')
      onDone(user._id)
      close()
    } catch {
      setError('Something went wrong')
    } finally {
      setWorking(false)
    }
  }

  return (
    <Modal open={user !== null} onClose={close} title="Reset two-factor authentication">
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm" style={{ color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
          This removes two-factor from <strong>{user?.email}</strong> and signs them out on every device. They can then
          sign in with just their password and set it up again. Only do this after confirming the request really comes
          from the account owner (for example, from the email address on the account).
        </p>
        <PasswordInput
          label="Your admin password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          autoFocus
          error={error || undefined}
        />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
          <Button type="submit" variant="danger" loading={working} disabled={!password}>Reset MFA</Button>
        </div>
      </form>
    </Modal>
  )
}

// ─── Mobile User Card ─────────────────────────────────────────────────────────

function UserCard({
  user,
  onUpdate,
  onResetConfirm,
  onReminderConfirm,
  confirmReset,
  confirmReminder,
  sendingReminder,
  onResetCancel,
  onReminderCancel,
  onReset,
  onReminder,
  onResetMfa,
}: {
  user: AdminUser
  onResetMfa: (u: AdminUser) => void
  onUpdate: (id: string, patch: Record<string, unknown>) => void
  onResetConfirm: (id: string) => void
  onReminderConfirm: (id: string) => void
  confirmReset: string | null
  confirmReminder: string | null
  sendingReminder: string | null
  onResetCancel: () => void
  onReminderCancel: () => void
  onReset: (id: string) => void
  onReminder: (id: string) => void
}) {
  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        {/* Name + email + badges */}
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="font-semibold text-sm" style={{ color: 'var(--color-text-primary)', fontFamily: "'Sora', sans-serif" }}>
              {user.name}
            </p>
            <p className="text-xs mt-0.5" style={{ color: 'var(--color-text-muted)', fontFamily: "'DM Mono', monospace" }}>
              {user.email}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {user.isVerified
              ? <CheckCircle className="h-4 w-4" style={{ color: 'var(--color-income)' }} />
              : <XCircle className="h-4 w-4" style={{ color: 'var(--color-expense)' }} />
            }
            <select
              value={user.tier}
              onChange={(e) => onUpdate(user._id, { tier: e.target.value })}
              className="text-xs px-2 py-0.5 rounded-full font-semibold border-0 cursor-pointer focus:outline-none"
              style={{
                fontFamily: "'Sora', sans-serif",
                backgroundColor: user.tier === 'premium' ? 'var(--color-pale)' : 'var(--color-elevated)',
                color: user.tier === 'premium' ? 'var(--color-active)' : 'var(--color-text-secondary)',
              }}
            >
              <option value="free">Free</option>
              <option value="premium">Premium</option>
            </select>
          </div>
        </div>

        {/* Stats row */}
        <div className="flex items-center gap-4 text-xs" style={{ color: 'var(--color-text-secondary)' }}>
          <span style={{ fontFamily: "'DM Mono', monospace" }}>Last: {relativeTime(user.lastLogin ?? null)}{user.inactivity?.deactivatedAt && ' (deactivated)'}</span>
          <span style={{ fontFamily: "'DM Mono', monospace" }}>Queries: {user.ai.queriesUsed}/{user.ai.queriesCapOverride ?? 15}</span>
          <div className="flex items-center gap-1.5">
            <span style={{ fontFamily: "'Sora', sans-serif" }}>MFA</span>
            <MfaCell user={user} onReset={onResetMfa} />
          </div>
          <div className="flex items-center gap-1.5 ml-auto">
            <span style={{ fontFamily: "'Sora', sans-serif" }}>AI</span>
            <Toggle checked={user.ai.enabled} onChange={(v) => onUpdate(user._id, { 'ai.enabled': v })} />
          </div>
        </div>

        {/* Actions */}
        <div className="flex gap-2">
          {confirmReset === user._id ? (
            <>
              <button onClick={() => onReset(user._id)} className="text-xs px-2 py-1 rounded" style={{ backgroundColor: 'var(--color-expense)', color: '#fff' }}>Confirm</button>
              <button onClick={onResetCancel} className="text-xs px-2 py-1 rounded" style={{ backgroundColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}>Cancel</button>
            </>
          ) : (
            <button
              onClick={() => onResetConfirm(user._id)}
              className="text-xs px-2 py-1 rounded"
              style={{ border: '1px solid var(--color-border)', color: 'var(--color-text-secondary)', fontFamily: "'Sora', sans-serif" }}
            >
              Reset Queries
            </button>
          )}

          {confirmReminder === user._id ? (
            <>
              <button
                onClick={() => onReminder(user._id)}
                disabled={sendingReminder === user._id}
                className="text-xs px-2 py-1 rounded"
                style={{ backgroundColor: 'var(--color-accent)', color: '#fff', opacity: sendingReminder === user._id ? 0.6 : 1 }}
              >
                {sendingReminder === user._id ? 'Sending…' : 'Send'}
              </button>
              <button
                onClick={onReminderCancel}
                disabled={sendingReminder === user._id}
                className="text-xs px-2 py-1 rounded"
                style={{ backgroundColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              onClick={() => onReminderConfirm(user._id)}
              className="text-xs px-2 py-1 rounded"
              style={{ border: '1px solid var(--color-border)', color: 'var(--color-text-secondary)', fontFamily: "'Sora', sans-serif" }}
            >
              Send Reminder
            </button>
          )}
        </div>
      </CardContent>
    </Card>
  )
}

// ─── Page ─────────────────────────────────────────────────────────────────────

const NO_USERS: AdminUser[] = []
const NO_DELETIONS: PendingDeletion[] = []

export default function AdminUsersPage() {
  const { data: session, status } = useSession()
  const router = useRouter()
  const { toast } = useToast()

  const [page, setPage] = useState(1)
  const [confirmReset, setConfirmReset] = useState<string | null>(null)
  const [confirmReminder, setConfirmReminder] = useState<string | null>(null)
  const [sendingReminder, setSendingReminder] = useState<string | null>(null)
  const [resetMfaUser, setResetMfaUser] = useState<AdminUser | null>(null)
  const limit = 20

  useEffect(() => {
    if (status === 'loading') return
    if (!session?.user?.isAdmin) router.replace('/dashboard')
  }, [session, status, router])

  const isAdmin = session?.user?.isAdmin === true

  const fetchStats = useCallback(async () => {
    const res = await fetch('/api/admin/monitoring')
    if (!res.ok) throw new Error(`monitoring ${res.status}`)
    return res.json() as Promise<Stats>
  }, [])

  const fetchUsers = useCallback(async () => {
    const res = await fetch(`/api/admin/users?page=${page}&limit=${limit}`)
    if (!res.ok) throw new Error(`users ${res.status}`)
    return res.json() as Promise<{ users?: AdminUser[]; total?: number }>
  }, [page])

  const fetchDeletions = useCallback(async () => {
    const res = await fetch('/api/admin/users/pending-deletion')
    if (!res.ok) throw new Error(`pending deletions ${res.status}`)
    return res.json() as Promise<PendingDeletion[]>
  }, [])

  const { data: stats = null, loading: statsLoading, refetch: refetchStats } = useResource(fetchStats, {
    enabled: isAdmin,
    onError: () => toast('Failed to load stats', 'error'),
  })
  const { data: usersPage, loading: usersLoading, refetch: refetchUsers, mutate: mutateUsers } = useResource(fetchUsers, {
    enabled: isAdmin,
    onError: () => toast('Failed to load users', 'error'),
  })
  const { data: deletions = NO_DELETIONS, refetch: refetchDeletions } = useResource(fetchDeletions, {
    enabled: isAdmin,
    onError: () => toast('Failed to load pending deletions', 'error'),
  })
  const users = usersPage?.users ?? NO_USERS
  const total = usersPage?.total ?? 0

  // Local list update for optimistic edits - accepts a new list or an updater
  const setUsers = (next: AdminUser[] | ((us: AdminUser[]) => AdminUser[])) =>
    mutateUsers((prev) => ({ ...prev, users: typeof next === 'function' ? next(prev?.users ?? []) : next }))

  const refreshAll = () => {
    refetchStats()
    refetchUsers()
    refetchDeletions()
  }

  const updateUser = async (id: string, patch: Record<string, unknown>) => {
    const prev = users
    if ('ai.enabled' in patch) {
      setUsers(us => us.map(u => u._id === id ? { ...u, ai: { ...u.ai, enabled: patch['ai.enabled'] as boolean } } : u))
    }
    const res = await fetch(`/api/admin/users/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    if (res.ok) {
      const updated = await res.json()
      setUsers(us => us.map(u => u._id === id ? { ...u, ...updated } : u))
      toast('User updated', 'success')
    } else {
      setUsers(prev)
      toast('Update failed', 'error')
    }
  }

  const resetQueries = async (id: string) => {
    const res = await fetch(`/api/admin/users/${id}/reset-queries`, { method: 'POST' })
    if (res.ok) {
      setUsers(us => us.map(u => u._id === id ? { ...u, ai: { ...u.ai, queriesUsed: 0 } } : u))
      toast('Queries reset', 'success')
    } else {
      toast('Reset failed', 'error')
    }
    setConfirmReset(null)
  }

  const sendReminder = async (id: string) => {
    setSendingReminder(id)
    try {
      const res = await fetch(`/api/admin/users/${id}/send-reengage`, { method: 'POST' })
      if (res.ok) {
        toast('Reminder email sent', 'success')
      } else {
        const body = await res.json()
        toast(body.error ?? 'Failed to send email', 'error')
      }
    } catch {
      toast('Failed to send email', 'error')
    } finally {
      setSendingReminder(null)
      setConfirmReminder(null)
    }
  }

  if (status === 'loading' || !session?.user?.isAdmin) return null

  const totalPages = Math.ceil(total / limit)
  const loading = usersLoading

  return (
    <div className="p-4 md:p-6 space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold" style={{ color: 'var(--color-text-primary)', fontFamily: "'Sora', sans-serif" }}>
            Users
          </h1>
          <p className="text-sm mt-0.5" style={{ color: 'var(--color-text-muted)' }}>
            {total} registered · live stats below
          </p>
        </div>
        <Button variant="outline" onClick={refreshAll} disabled={loading || statsLoading}>
          <RefreshCw className={cn('h-4 w-4 mr-2', (loading || statsLoading) && 'animate-spin')} />
          Refresh
        </Button>
      </div>

      {/* Stat cards */}
      <StatCards stats={stats} loading={statsLoading} />

      <PendingDeletions accounts={deletions} onChange={refreshAll} />

      {/* Desktop: table */}
      <div className="hidden md:block">
        <Card>
          <CardContent className="p-0 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr style={{ borderBottom: '1px solid var(--color-border)' }}>
                  {['User', 'Last Login', 'Verified', 'MFA', 'Tier', 'AI', 'Queries', 'Actions', ''].map(h => (
                    <th
                      key={h}
                      className="px-4 py-3 text-left text-xs font-semibold"
                      style={{ color: 'var(--color-text-muted)', fontFamily: "'Sora', sans-serif" }}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {loading
                  ? Array.from({ length: 5 }).map((_, i) => (
                      <tr key={i} style={{ borderBottom: '1px solid var(--color-border)' }}>
                        {Array.from({ length: 9 }).map((_, j) => (
                          <td key={j} className="px-4 py-3">
                            <div className="h-4 rounded animate-pulse" style={{ backgroundColor: 'var(--color-border)', width: j === 0 ? '120px' : '60px' }} />
                          </td>
                        ))}
                      </tr>
                    ))
                  : users.map((user) => (
                      <tr
                        key={user._id}
                        className="transition-colors"
                        style={{ borderBottom: '1px solid var(--color-border)' }}
                        onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--color-elevated)')}
                        onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                      >
                        {/* User */}
                        <td className="px-4 py-3">
                          <p className="font-semibold" style={{ color: 'var(--color-text-primary)', fontFamily: "'Sora', sans-serif" }}>
                            {user.name}
                          </p>
                          <p className="text-xs mt-0.5" style={{ color: 'var(--color-text-muted)', fontFamily: "'DM Mono', monospace" }}>
                            {user.email}
                          </p>
                        </td>

                        {/* Last Login */}
                        <td className="px-4 py-3">
                          <span className="text-xs" style={{ color: 'var(--color-text-secondary)', fontFamily: "'DM Mono', monospace" }}>
                            {relativeTime(user.lastLogin ?? null)}
                            {user.inactivity?.deactivatedAt && <><br />Deactivated</>}
                          </span>
                        </td>

                        {/* Verified */}
                        <td className="px-4 py-3">
                          {user.isVerified
                            ? <CheckCircle className="h-4 w-4" style={{ color: 'var(--color-income)' }} />
                            : <XCircle className="h-4 w-4" style={{ color: 'var(--color-expense)' }} />
                          }
                        </td>

                        {/* MFA */}
                        <td className="px-4 py-3">
                          <MfaCell user={user} onReset={setResetMfaUser} />
                        </td>

                        {/* Tier */}
                        <td className="px-4 py-3">
                          <select
                            value={user.tier}
                            onChange={(e) => updateUser(user._id, { tier: e.target.value })}
                            className="text-xs px-2 py-1 rounded-full font-semibold border-0 cursor-pointer focus:outline-none"
                            style={{
                              fontFamily: "'Sora', sans-serif",
                              backgroundColor: user.tier === 'premium' ? 'var(--color-pale)' : 'var(--color-elevated)',
                              color: user.tier === 'premium' ? 'var(--color-active)' : 'var(--color-text-secondary)',
                            }}
                          >
                            <option value="free">Free</option>
                            <option value="premium">Premium</option>
                          </select>
                        </td>

                        {/* AI toggle */}
                        <td className="px-4 py-3">
                          <Toggle
                            checked={user.ai.enabled}
                            onChange={(v) => updateUser(user._id, { 'ai.enabled': v })}
                          />
                        </td>

                        {/* Queries */}
                        <td className="px-4 py-3">
                          <span className="text-xs" style={{ color: 'var(--color-text-secondary)', fontFamily: "'DM Mono', monospace" }}>
                            {user.ai.queriesUsed} / {user.ai.queriesCapOverride ?? '15'}
                          </span>
                        </td>

                        {/* Reset Queries */}
                        <td className="px-4 py-3">
                          {confirmReset === user._id ? (
                            <div className="flex items-center gap-2">
                              <button onClick={() => resetQueries(user._id)} className="text-xs px-2 py-1 rounded" style={{ backgroundColor: 'var(--color-expense)', color: '#fff' }}>Confirm</button>
                              <button onClick={() => setConfirmReset(null)} className="text-xs px-2 py-1 rounded" style={{ backgroundColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}>Cancel</button>
                            </div>
                          ) : (
                            <button
                              onClick={() => setConfirmReset(user._id)}
                              className="text-xs px-2 py-1 rounded"
                              style={{ border: '1px solid var(--color-border)', color: 'var(--color-text-secondary)', fontFamily: "'Sora', sans-serif" }}
                              onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--color-elevated)')}
                              onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                            >
                              Reset Queries
                            </button>
                          )}
                        </td>

                        {/* Send Reminder */}
                        <td className="px-4 py-3">
                          {confirmReminder === user._id ? (
                            <div className="flex items-center gap-2">
                              <button
                                onClick={() => sendReminder(user._id)}
                                disabled={sendingReminder === user._id}
                                className="text-xs px-2 py-1 rounded"
                                style={{ backgroundColor: 'var(--color-accent)', color: '#fff', opacity: sendingReminder === user._id ? 0.6 : 1 }}
                              >
                                {sendingReminder === user._id ? 'Sending…' : 'Send'}
                              </button>
                              <button
                                onClick={() => setConfirmReminder(null)}
                                disabled={sendingReminder === user._id}
                                className="text-xs px-2 py-1 rounded"
                                style={{ backgroundColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              onClick={() => setConfirmReminder(user._id)}
                              className="text-xs px-2 py-1 rounded"
                              style={{ border: '1px solid var(--color-border)', color: 'var(--color-text-secondary)', fontFamily: "'Sora', sans-serif" }}
                              onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--color-elevated)')}
                              onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                            >
                              Send Reminder
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}

                {!loading && users.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-4 py-10 text-center text-sm" style={{ color: 'var(--color-text-muted)' }}>
                      No users found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </CardContent>
        </Card>
      </div>

      {/* Mobile: stacked cards */}
      <div className="md:hidden space-y-2">
        {loading
          ? Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-32 rounded-xl animate-pulse" style={{ backgroundColor: 'var(--color-elevated)' }} />
            ))
          : users.length === 0
            ? <p className="py-10 text-center text-sm" style={{ color: 'var(--color-text-muted)' }}>No users found.</p>
            : users.map((user) => (
                <UserCard
                  key={user._id}
                  user={user}
                  onUpdate={updateUser}
                  onResetConfirm={setConfirmReset}
                  onReminderConfirm={setConfirmReminder}
                  confirmReset={confirmReset}
                  confirmReminder={confirmReminder}
                  sendingReminder={sendingReminder}
                  onResetCancel={() => setConfirmReset(null)}
                  onReminderCancel={() => setConfirmReminder(null)}
                  onReset={resetQueries}
                  onReminder={sendReminder}
                  onResetMfa={setResetMfaUser}
                />
              ))}
      </div>

      <ResetMfaDialog
        user={resetMfaUser}
        onClose={() => setResetMfaUser(null)}
        onDone={(id) => setUsers((us) => us.map((u) => (u._id === id ? { ...u, mfa: { enabled: false } } : u)))}
      />

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between text-sm">
          <p style={{ color: 'var(--color-text-muted)' }}>Page {page} of {totalPages}</p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setPage(p => p - 1)} disabled={page <= 1}>Previous</Button>
            <Button variant="outline" onClick={() => setPage(p => p + 1)} disabled={page >= totalPages}>Next</Button>
          </div>
        </div>
      )}
    </div>
  )
}
