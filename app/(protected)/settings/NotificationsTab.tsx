'use client'

import { useState, useCallback } from 'react'
import Button from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import { useLanguage } from '@/context/LanguageContext'
import { useResource } from '@/hooks/useFetch'
import { usePush } from '@/hooks/usePush'
import { Toggle, type SettingsTabProps } from './shared'
import styles from './settings.module.css'

type Frequency = 'daily' | 'weekly' | 'monthly'

interface NotificationSettings {
  emailEnabled: boolean
  frequency: Frequency
  emailCount: number
}

const DEFAULT_SETTINGS: NotificationSettings = { emailEnabled: false, frequency: 'weekly', emailCount: 1 }

const maxCountFor = (frequency: Frequency) => (frequency === 'daily' ? 5 : frequency === 'weekly' ? 7 : 30)

const stepButtonStyle = (disabled: boolean): React.CSSProperties => ({
  width: 32, height: 32, borderRadius: 8, border: '1px solid var(--color-border)',
  backgroundColor: 'var(--color-card)', color: 'var(--color-text-primary)',
  fontSize: '1.1rem', fontWeight: 600, cursor: disabled ? 'not-allowed' : 'pointer',
  opacity: disabled ? 0.35 : 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
})

const reminderBoxStyle: React.CSSProperties = {
  marginTop: 4, padding: '14px 16px', borderRadius: 12,
  backgroundColor: 'var(--color-elevated)', border: '1px solid var(--color-border)',
  display: 'flex', flexDirection: 'column', gap: 10,
}

function FrequencyPicker({ value, onChange }: { value: Frequency; onChange: (frequency: Frequency) => void }) {
  const { t } = useLanguage()
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {(['daily', 'weekly', 'monthly'] as Frequency[]).map((freq) => (
        <button
          key={freq}
          type="button"
          aria-pressed={value === freq}
          onClick={() => onChange(freq)}
          style={{
            padding: '6px 12px', borderRadius: 8, fontSize: '0.76rem', fontWeight: 600,
            border: value === freq ? '1px solid var(--color-accent)' : '1px solid var(--color-border)',
            backgroundColor: value === freq ? 'var(--color-sage)' : 'transparent',
            color: value === freq ? 'var(--color-accent)' : 'var(--color-text-secondary)',
            cursor: 'pointer',
          }}
        >
          {t(`settings.${freq}`)}
        </button>
      ))}
    </div>
  )
}

export default function NotificationsTab({ hidden }: SettingsTabProps) {
  const fetchSettings = useCallback(async (): Promise<NotificationSettings> => {
    const res = await fetch('/api/notifications')
    if (!res.ok) throw new Error(`notifications ${res.status}`)
    const d = await res.json()
    return {
      emailEnabled: d?.email?.enabled ?? false,
      frequency: d?.email?.frequency ?? d?.push?.frequency ?? 'weekly',
      emailCount: d?.email?.count || 1,
    }
  }, [])
  const { data } = useResource(fetchSettings)
  // Kept out of the form, which remounts when the settings load
  const push = usePush(!hidden)

  // Remounts once the saved settings load, so the form starts from them
  return <NotificationsForm key={data ? 'loaded' : 'loading'} initial={data ?? DEFAULT_SETTINGS} push={push} hidden={hidden} />
}

function NotificationsForm({ initial, push, hidden }: {
  initial: NotificationSettings
  push: ReturnType<typeof usePush>
  hidden: boolean
}) {
  const { t } = useLanguage()
  const { toast } = useToast()
  const [emailEnabled, setEmailEnabled] = useState(initial.emailEnabled)
  const [frequency, setFrequency] = useState(initial.frequency)
  const [emailCount, setEmailCount] = useState(initial.emailCount)
  const [saving, setSaving] = useState(false)

  const maxEmailCount = maxCountFor(frequency)

  const handleFrequencyChange = (newFreq: Frequency) => {
    setFrequency(newFreq)
    setEmailCount((v) => Math.min(v, maxCountFor(newFreq)))
  }

  const saveNotifications = async () => {
    setSaving(true)
    try {
      const res = await fetch('/api/notifications', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: { enabled: emailEnabled, frequency, count: emailCount },
          push: { frequency },
        }),
      })
      if (res.ok) {
        toast('Notification preferences saved', 'success')
      } else {
        const data = await res.json()
        toast(data.error ?? 'Failed to save notifications', 'error')
      }
    } catch {
      toast('Something went wrong', 'error')
    } finally {
      setSaving(false)
    }
  }

  const pushNote = push.support === 'needs-install' ? t('settings.pushNeedsInstall')
    : push.support === 'unsupported' ? t('settings.pushUnsupported')
    : push.block === 'premium' ? t('settings.pushPremium')
    : push.block === 'off' ? t('settings.pushOff')
    : push.failed ? t('settings.pushLoadError')
    : null

  return (
    <>
      <div className={styles.panelBody} hidden={hidden}>
        <div className={styles.fieldGroup}>
          <div className={styles.row}>
            <div>
              <p className={styles.rowLabel}>{t('settings.emailReminders')}</p>
              <p className={styles.rowSub}>{t('settings.emailRemindersSub')}</p>
            </div>
            <div className={styles.rowControl}>
              <Toggle checked={emailEnabled} onChange={setEmailEnabled} />
            </div>
          </div>

          {emailEnabled && (
            <div style={reminderBoxStyle}>
              <p style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--color-text-secondary)' }}>
                {t('settings.remindMe')}
              </p>
              <FrequencyPicker value={frequency} onChange={handleFrequencyChange} />
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => setEmailCount((v) => Math.max(1, v - 1))}
                    disabled={emailCount <= 1}
                    style={stepButtonStyle(emailCount <= 1)}
                  >
                    &minus;
                  </button>
                  <span style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--color-text-primary)', minWidth: 24, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                    {emailCount}
                  </span>
                  <button
                    type="button"
                    onClick={() => setEmailCount((v) => Math.min(maxEmailCount, v + 1))}
                    disabled={emailCount >= maxEmailCount}
                    style={stepButtonStyle(emailCount >= maxEmailCount)}
                  >
                    +
                  </button>
                </div>
                <span style={{ fontSize: '0.78rem', color: 'var(--color-text-secondary)' }}>
                  {t('settings.timesPerFreq')}
                </span>
              </div>
            </div>
          )}
        </div>

        <div className={styles.fieldGroup}>
          <div className={styles.row}>
            <div>
              <p className={styles.rowLabel}>{t('settings.pushNotifs')}</p>
              <p className={styles.rowSub}>{t('settings.pushNotifsSub')}</p>
              {pushNote && <p className={styles.rowSub} role="status" style={{ marginTop: 6 }}>{pushNote}</p>}
            </div>
            <div className={styles.rowControl}>
              <Toggle
                checked={push.isOn}
                onChange={push.toggle}
                disabled={!push.canToggle}
                label={t('settings.pushNotifs')}
              />
            </div>
          </div>

          {push.isOn && (
            <div style={reminderBoxStyle}>
              {/* Email shows the same setting above when it's on */}
              {!emailEnabled && (
                <>
                  <p style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--color-text-secondary)' }}>
                    {t('settings.remindMe')}
                  </p>
                  <FrequencyPicker value={frequency} onChange={handleFrequencyChange} />
                </>
              )}
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                onClick={push.sendTest}
                disabled={push.busy || !!push.block}
              >
                {t('settings.pushTest')}
              </Button>
            </div>
          )}
        </div>
      </div>

      {!hidden && (
        <div className={styles.footer}>
          <p className={styles.footerHelper}>Applies to both email and push reminders.</p>
          <Button onClick={() => saveNotifications()} loading={saving}>
            {t('settings.saveNotifs')}
          </Button>
        </div>
      )}
    </>
  )
}
