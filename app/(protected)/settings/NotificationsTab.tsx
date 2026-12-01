'use client'

import { useState } from 'react'
import Button from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import { useLanguage } from '@/context/LanguageContext'
import { useResource } from '@/hooks/useFetch'
import { usePush } from '@/hooks/usePush'
import { Toggle, type SettingsTabProps } from './shared'
import styles from './settings.module.css'

const fetchEmailEnabled = async (): Promise<boolean> => {
  const res = await fetch('/api/notifications')
  if (!res.ok) throw new Error(`notifications ${res.status}`)
  const settings = await res.json()
  return settings?.email?.enabled ?? false
}

export default function NotificationsTab({ hidden }: SettingsTabProps) {
  const { toast } = useToast()
  const { data } = useResource(fetchEmailEnabled, {
    onError: () => toast('Failed to load notification settings. Reload the page to try again.', 'error'),
  })
  // Kept out of the form, which remounts when the settings load
  const push = usePush(!hidden)

  // Remounts once the saved settings load, so the form starts from them
  return <NotificationsForm key={data === undefined ? 'loading' : 'loaded'} savedEmailEnabled={data} push={push} hidden={hidden} />
}

function NotificationsForm({ savedEmailEnabled, push, hidden }: {
  /** Undefined until it loads. Email can't be changed before then, or Save could overwrite the real setting. */
  savedEmailEnabled: boolean | undefined
  push: ReturnType<typeof usePush>
  hidden: boolean
}) {
  const { t } = useLanguage()
  const { toast } = useToast()
  const [emailEnabled, setEmailEnabled] = useState(savedEmailEnabled ?? false)
  const [saving, setSaving] = useState(false)

  const loaded = savedEmailEnabled !== undefined

  const saveNotifications = async () => {
    setSaving(true)
    try {
      const res = await fetch('/api/notifications', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: { enabled: emailEnabled } }),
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
    : !push.available ? t('settings.pushOff')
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
              <Toggle
                checked={emailEnabled}
                onChange={setEmailEnabled}
                disabled={!loaded}
                label={t('settings.emailReminders')}
              />
            </div>
          </div>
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
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={push.sendTest}
              disabled={push.busy || !push.available}
            >
              {t('settings.pushTest')}
            </Button>
          )}
        </div>
      </div>

      {!hidden && (
        <div className={styles.footer}>
          <p className={styles.footerHelper}>{t('settings.notifsFooter')}</p>
          <Button onClick={() => saveNotifications()} loading={saving} disabled={!loaded}>
            {t('settings.saveNotifs')}
          </Button>
        </div>
      )}
    </>
  )
}
