'use client'

import { useState, useCallback } from 'react'
import { useSearchParams } from 'next/navigation'
import { signOut } from 'next-auth/react'
import { ShieldCheck, ShieldOff, Copy, Eye, EyeOff, LogOut } from 'lucide-react'
import Button from '@/components/ui/Button'
import PasswordInput from '@/components/ui/PasswordInput'
import Segmented from '@/components/ui/Segmented'
import { DEFAULT_SESSION_IDLE_HOURS, SESSION_IDLE_HOUR_OPTIONS, type SessionIdleHours } from '@/lib/session-policy'
import { useToast } from '@/components/ui/Toast'
import { useLanguage } from '@/context/LanguageContext'
import { useResource } from '@/hooks/useFetch'
import { cn } from '@/lib/utils'
import type { SettingsTabProps } from './shared'
import styles from './settings.module.css'

const tokenInputStyle: React.CSSProperties = {
  width: '100%', borderRadius: 10, padding: '10px 16px', textAlign: 'center',
  fontFamily: 'monospace', letterSpacing: '0.2em', fontSize: '1.2rem', outline: 'none',
  backgroundColor: 'var(--color-elevated)', border: '1px solid var(--color-border)', color: 'var(--color-text-primary)',
}

export default function SecurityTab({ hidden }: SettingsTabProps) {
  return (
    <div className={styles.panelBody} hidden={hidden}>
      <PasswordSection />
      <MfaSection />
      <SessionSection />
    </div>
  )
}

// ── Password ─────────────────────────────────────────────────────────────────
function PasswordSection() {
  const { t } = useLanguage()
  const { toast } = useToast()
  const [passwords, setPasswords] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' })
  const [passwordErrors, setPasswordErrors] = useState<Record<string, string>>({})
  const [passwordLoading, setPasswordLoading] = useState(false)

  const validatePasswords = () => {
    const e: Record<string, string> = {}
    if (!passwords.currentPassword) e.currentPassword = 'Current password is required'
    if (!passwords.newPassword) e.newPassword = 'New password is required'
    else if (passwords.newPassword.length < 8) e.newPassword = 'Must be at least 8 characters'
    if (!passwords.confirmPassword) e.confirmPassword = 'Please confirm new password'
    else if (passwords.newPassword !== passwords.confirmPassword) e.confirmPassword = 'Passwords do not match'
    setPasswordErrors(e)
    return Object.keys(e).length === 0
  }

  const handlePasswordSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!validatePasswords()) return
    setPasswordLoading(true)
    try {
      const res = await fetch('/api/users/me/password', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(passwords),
      })
      const data = await res.json()
      if (res.ok) {
        toast('Password updated. Please log in again.', 'success')
        // Force re-login so the old JWT (potentially stolen) is invalidated
        setTimeout(() => signOut({ callbackUrl: '/login' }), 1500)
      } else {
        toast(data.error ?? 'Failed to update password', 'error')
      }
    } catch {
      toast('Something went wrong', 'error')
    } finally {
      setPasswordLoading(false)
    }
  }

  return (
    <div className={styles.fieldGroup}>
      <p className={styles.groupLabel}>{t('settings.password')}</p>
      <form onSubmit={handlePasswordSave} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className={cn(styles.fieldGrid, styles.passwordStack)} style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
          <PasswordInput
            label={t('settings.currentPassword')}
            value={passwords.currentPassword}
            onChange={(e) => setPasswords({ ...passwords, currentPassword: e.target.value })}
            error={passwordErrors.currentPassword}
            autoComplete="current-password"
          />
          <PasswordInput
            label={t('settings.newPassword')}
            value={passwords.newPassword}
            onChange={(e) => setPasswords({ ...passwords, newPassword: e.target.value })}
            error={passwordErrors.newPassword}
            autoComplete="new-password"
          />
          <PasswordInput
            label={t('settings.confirmPassword')}
            value={passwords.confirmPassword}
            onChange={(e) => setPasswords({ ...passwords, confirmPassword: e.target.value })}
            error={passwordErrors.confirmPassword}
            autoComplete="new-password"
          />
        </div>
        <div>
          <Button type="submit" loading={passwordLoading}>
            {t('settings.updatePassword')}
          </Button>
        </div>
      </form>
    </div>
  )
}

// ── Two-factor authentication ────────────────────────────────────────────────
function MfaSection() {
  const { toast } = useToast()
  // admin/layout.tsx sends an admin without MFA here
  const adminMfaRequired = useSearchParams().get('reason') === 'admin-mfa'

  const fetchMfaStatus = useCallback(async () => {
    const res = await fetch('/api/auth/mfa/status')
    if (!res.ok) throw new Error(`mfa status ${res.status}`)
    const d: { enabled?: boolean } = await res.json()
    return d.enabled ?? false
  }, [])
  const { data: mfaEnabled = false, loading: mfaLoading, mutate: setMfaStatus } = useResource(fetchMfaStatus)

  const [mfaStep, setMfaStep] = useState<'idle' | 'confirm-enable' | 'setup' | 'backup-codes' | 'disable'>('idle')
  const [mfaPassword, setMfaPassword] = useState('')
  // This device was signed out along with the others - sign in again after the codes
  const [mfaSignedOut, setMfaSignedOut] = useState(false)
  const [mfaQr, setMfaQr] = useState('')
  const [mfaSecret, setMfaSecret] = useState('')
  const [mfaToken, setMfaToken] = useState('')
  const [mfaError, setMfaError] = useState('')
  const [mfaWorking, setMfaWorking] = useState(false)
  const [mfaBackupCodes, setMfaBackupCodes] = useState<string[]>([])
  const [showSecret, setShowSecret] = useState(false)
  const [copiedCodes, setCopiedCodes] = useState(false)

  const handleMfaSetupStart = async () => {
    setMfaError('')
    setMfaWorking(true)
    try {
      const res = await fetch('/api/auth/mfa/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: mfaPassword }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to start MFA setup')
      setMfaPassword('')
      setMfaQr(data.qrDataUrl)
      setMfaSecret(data.manualEntryKey)
      setMfaToken('')
      setMfaStep('setup')
    } catch (err: unknown) {
      setMfaError(err instanceof Error ? err.message : 'Something went wrong')
    } finally {
      setMfaWorking(false)
    }
  }

  const handleMfaVerify = async () => {
    if (!mfaToken || mfaToken.length !== 6) {
      setMfaError('Enter the 6-digit code from your authenticator app')
      return
    }
    setMfaError('')
    setMfaWorking(true)
    try {
      const res = await fetch('/api/auth/mfa/verify-setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: mfaToken }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Verification failed')
      setMfaBackupCodes(data.backupCodes)
      setMfaSignedOut(data.signedOut === true)
      setMfaStatus(() => true)
      setMfaStep('backup-codes')
    } catch (err: unknown) {
      setMfaError(err instanceof Error ? err.message : 'Something went wrong')
    } finally {
      setMfaWorking(false)
    }
  }

  const handleMfaDisable = async () => {
    if (!mfaPassword || !mfaToken) {
      setMfaError('Enter your password and your current 6-digit code to disable MFA')
      return
    }
    setMfaError('')
    setMfaWorking(true)
    try {
      const res = await fetch('/api/auth/mfa/disable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: mfaPassword, token: mfaToken }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to disable MFA')
      setMfaPassword('')
      setMfaStatus(() => false)
      setMfaStep('idle')
      setMfaToken('')
      toast('Two-factor authentication disabled', 'success')
    } catch (err: unknown) {
      setMfaError(err instanceof Error ? err.message : 'Something went wrong')
    } finally {
      setMfaWorking(false)
    }
  }

  const handleCopyBackupCodes = () => {
    navigator.clipboard.writeText(mfaBackupCodes.join('\n'))
    setCopiedCodes(true)
    setTimeout(() => setCopiedCodes(false), 2000)
  }

  return (
    <div className={styles.fieldGroup}>
      <p className={styles.groupLabel}>Two-factor authentication</p>
      {mfaLoading ? (
        <div style={{ height: 32, width: 128, borderRadius: 8, backgroundColor: 'var(--color-border)' }} />
      ) : mfaStep === 'idle' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className={styles.row}>
            <div>
              <p className={styles.rowLabel}>Authenticator App (TOTP)</p>
              <p className={styles.rowSub}>
                {mfaEnabled
                  ? 'Two-factor authentication is enabled on your account.'
                  : 'Use Google Authenticator, Microsoft Authenticator, or any TOTP app.'}
              </p>
            </div>
            <div className={styles.rowControl}>
              {mfaEnabled ? (
                <span style={{
                  display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.72rem', fontWeight: 600,
                  padding: '4px 10px', borderRadius: 999, backgroundColor: 'var(--color-income-bg)', color: 'var(--color-income)',
                }}>
                  <ShieldCheck size={13} /> Enabled
                </span>
              ) : null}
            </div>
          </div>
          {adminMfaRequired && !mfaEnabled && (
            <p role="alert" style={{
              fontSize: '0.82rem', lineHeight: 1.6, padding: '10px 14px', borderRadius: 10,
              backgroundColor: 'var(--color-elevated)', border: '1px solid var(--color-border)', color: 'var(--color-text-primary)',
            }}>
              Admin tools can see every user&apos;s finances, so they need two-factor authentication.
              Turn it on below, then open the admin pages again.
            </p>
          )}
          {mfaError && (
            <p style={{ fontSize: '0.82rem', color: 'var(--color-expense)' }}>{mfaError}</p>
          )}
          {mfaEnabled ? (
            <div>
              <Button
                variant="danger"
                size="sm"
                onClick={() => { setMfaStep('disable'); setMfaToken(''); setMfaPassword(''); setMfaError('') }}
              >
                <ShieldOff size={14} style={{ marginRight: 6 }} />
                Disable MFA
              </Button>
            </div>
          ) : (
            <div>
              <Button size="sm" onClick={() => { setMfaStep('confirm-enable'); setMfaPassword(''); setMfaError('') }}>
                <ShieldCheck size={14} style={{ marginRight: 6 }} />
                Enable MFA
              </Button>
            </div>
          )}
        </div>
      ) : mfaStep === 'confirm-enable' ? (
        <form
          onSubmit={(e) => { e.preventDefault(); if (mfaPassword) handleMfaSetupStart() }}
          style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
        >
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
            Confirm your password to set up two-factor authentication. Once it&apos;s on, your other devices
            will be signed out and will need a code to sign back in.
          </p>
          <PasswordInput
            label="Your password"
            value={mfaPassword}
            onChange={(e) => setMfaPassword(e.target.value)}
            autoComplete="current-password"
            autoFocus
          />
          {mfaError && <p style={{ fontSize: '0.82rem', color: 'var(--color-expense)' }}>{mfaError}</p>}
          <div style={{ display: 'flex', gap: 8 }}>
            <Button type="submit" size="sm" loading={mfaWorking} disabled={!mfaPassword}>
              Continue
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { setMfaStep('idle'); setMfaError(''); setMfaPassword('') }}>
              Cancel
            </Button>
          </div>
        </form>
      ) : mfaStep === 'setup' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
            Scan the QR code with your authenticator app, then enter the 6-digit code to confirm.
          </p>
          {mfaQr && (
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={mfaQr} alt="MFA QR Code" width={180} height={180} style={{ borderRadius: 12, border: '1px solid var(--color-border)' }} />
            </div>
          )}
          <div>
            <p style={{ fontSize: '0.72rem', fontWeight: 500, marginBottom: 6, color: 'var(--color-text-secondary)' }}>
              Can&apos;t scan? Enter this key manually:
            </p>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <code
                style={{
                  flex: 1, borderRadius: 10, padding: '8px 12px', fontSize: '0.72rem', fontFamily: 'monospace', letterSpacing: '0.15em',
                  backgroundColor: 'var(--color-elevated)', border: '1px solid var(--color-border)', color: 'var(--color-text-primary)',
                }}
              >
                {showSecret ? mfaSecret : '•'.repeat(mfaSecret.length)}
              </code>
              <button type="button" onClick={() => setShowSecret((v) => !v)} style={{ color: 'var(--color-text-muted)', background: 'none', border: 'none', cursor: 'pointer', display: 'flex' }}>
                {showSecret ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 500, marginBottom: 6, color: 'var(--color-text-primary)' }}>
              6-digit code
            </label>
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              placeholder="000000"
              value={mfaToken}
              onChange={(e) => setMfaToken(e.target.value.replace(/\D/g, ''))}
              style={tokenInputStyle}
            />
          </div>
          {mfaError && <p style={{ fontSize: '0.82rem', color: 'var(--color-expense)' }}>{mfaError}</p>}
          <div style={{ display: 'flex', gap: 8 }}>
            <Button size="sm" onClick={handleMfaVerify} loading={mfaWorking} disabled={mfaToken.length !== 6}>
              Verify &amp; Enable
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setMfaStep('idle'); setMfaError('') }}>
              Cancel
            </Button>
          </div>
        </div>
      ) : mfaStep === 'backup-codes' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ShieldCheck size={18} style={{ color: 'var(--color-income)' }} />
            <p style={{ fontWeight: 600, fontSize: '0.85rem', color: 'var(--color-text-primary)' }}>
              MFA enabled! Save your backup codes.
            </p>
          </div>
          <p style={{ fontSize: '0.78rem', color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
            These codes can be used to access your account if you lose your authenticator. Each code can only be used once. Store them somewhere safe.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8 }}>
            {mfaBackupCodes.map((code) => (
              <code key={code} style={{ borderRadius: 10, padding: '8px 12px', fontSize: '0.72rem', fontFamily: 'monospace', textAlign: 'center', backgroundColor: 'var(--color-elevated)', border: '1px solid var(--color-border)', color: 'var(--color-text-primary)' }}>
                {code}
              </code>
            ))}
          </div>
          <div>
            <Button size="sm" variant="outline" onClick={handleCopyBackupCodes}>
              <Copy size={13} style={{ marginRight: 6 }} />
              {copiedCodes ? 'Copied!' : 'Copy all codes'}
            </Button>
          </div>
          <div>
            <Button
              size="sm"
              onClick={() => {
                setMfaStep('idle')
                setMfaBackupCodes([])
                if (mfaSignedOut) signOut({ callbackUrl: '/login' })
              }}
            >
              {mfaSignedOut ? "I've saved these codes, sign me in again" : "I've saved these codes"}
            </Button>
          </div>
        </div>
      ) : mfaStep === 'disable' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
            Enter your password and the current 6-digit code from your authenticator app to turn two-factor off.
          </p>
          <PasswordInput
            label="Your password"
            value={mfaPassword}
            onChange={(e) => setMfaPassword(e.target.value)}
            autoComplete="current-password"
          />
          <input
            type="text"
            inputMode="numeric"
            maxLength={6}
            placeholder="000000"
            value={mfaToken}
            onChange={(e) => setMfaToken(e.target.value.replace(/\D/g, ''))}
            style={tokenInputStyle}
          />
          {mfaError && <p style={{ fontSize: '0.82rem', color: 'var(--color-expense)' }}>{mfaError}</p>}
          <div style={{ display: 'flex', gap: 8 }}>
            <Button size="sm" variant="danger" onClick={handleMfaDisable} loading={mfaWorking} disabled={mfaToken.length !== 6 || !mfaPassword}>
              Confirm Disable
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setMfaStep('idle'); setMfaError(''); setMfaToken(''); setMfaPassword('') }}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

// ── Sessions ─────────────────────────────────────────────────────────────────
const IDLE_LABELS: Record<SessionIdleHours, string> = {
  1: '1 hour', 8: '8 hours', 24: '1 day', 72: '3 days', 168: '1 week',
}

function SessionSection() {
  const { toast } = useToast()

  const fetchIdleHours = useCallback(async () => {
    const res = await fetch('/api/users/me/sessions')
    if (!res.ok) throw new Error(`sessions ${res.status}`)
    const d: { idleHours?: SessionIdleHours } = await res.json()
    return d.idleHours ?? DEFAULT_SESSION_IDLE_HOURS
  }, [])
  const { data: idleHours = DEFAULT_SESSION_IDLE_HOURS, loading, mutate: setIdleHours } = useResource(fetchIdleHours)
  const [saving, setSaving] = useState(false)
  const [confirmSignOut, setConfirmSignOut] = useState(false)
  const [signingOut, setSigningOut] = useState(false)

  const handleIdleChange = async (value: string) => {
    const next = Number(value) as SessionIdleHours
    const previous = idleHours
    setIdleHours(() => next)
    setSaving(true)
    try {
      const res = await fetch('/api/users/me/sessions', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idleHours: next }),
      })
      if (!res.ok) throw new Error()
      toast(`You'll stay signed in for ${IDLE_LABELS[next]} without activity`, 'success')
    } catch {
      setIdleHours(() => previous)
      toast('Could not save. Please try again.', 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleSignOutEverywhere = async () => {
    setSigningOut(true)
    try {
      const res = await fetch('/api/users/me/sessions', { method: 'DELETE' })
      if (!res.ok) throw new Error()
      signOut({ callbackUrl: '/login' })
    } catch {
      toast('Could not sign out your devices. Please try again.', 'error')
      setSigningOut(false)
    }
  }

  return (
    <div className={styles.fieldGroup}>
      <p className={styles.groupLabel}>Sessions</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <p className={styles.rowLabel}>Stay signed in</p>
            <p className={styles.rowSub}>
              How long you can be away before you&apos;re signed out, on every device. You&apos;ll always be
              asked to sign in again after 30 days.
            </p>
          </div>
          {loading ? (
            <div style={{ height: 36, borderRadius: 10, backgroundColor: 'var(--color-border)' }} />
          ) : (
            <Segmented
              ariaLabel="Stay signed in"
              className={styles.sessionOptions}
              value={String(idleHours)}
              onChange={(v) => { if (!saving && v !== String(idleHours)) handleIdleChange(v) }}
              options={SESSION_IDLE_HOUR_OPTIONS.map((h) => ({ value: String(h), label: IDLE_LABELS[h] }))}
            />
          )}
        </div>

        <div className={styles.row}>
          <div>
            <p className={styles.rowLabel}>Sign out of all devices</p>
            <p className={styles.rowSub}>
              Lost a phone, or signed in somewhere you shouldn&apos;t have? This signs out everywhere,
              including here, and turns off push notifications.
            </p>
          </div>
        </div>
        {confirmSignOut ? (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <p style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', flexBasis: '100%' }}>
              Sign out of every device now?
            </p>
            <Button size="sm" variant="danger" loading={signingOut} onClick={handleSignOutEverywhere}>
              Yes, sign out everywhere
            </Button>
            <Button size="sm" variant="ghost" disabled={signingOut} onClick={() => setConfirmSignOut(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <div>
            <Button size="sm" variant="outline" onClick={() => setConfirmSignOut(true)}>
              <LogOut size={14} style={{ marginRight: 6 }} />
              Sign out of all devices
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
