'use client'

import { useCallback, useState } from 'react'
import { useClientValue } from '@/hooks/useClientValue'
import { useResource } from '@/hooks/useFetch'
import { useToast } from '@/components/ui/Toast'
import { useLanguage } from '@/context/LanguageContext'
import {
  fetchPushStatus, getPushSupport, isPushOn, sendTestPush, turnOffPush, turnOnPush,
  type PushStatus, type PushSupport,
} from '@/lib/pushClient'

interface PushState extends PushStatus {
  isOn: boolean
}

/**
 * Push notifications on this device. Checked again each time `active` becomes true, since
 * changing the password or turning on MFA in another settings tab turns push off.
 */
export function usePush(active: boolean) {
  const { t } = useLanguage()
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  const support = useClientValue<PushSupport | null>(getPushSupport, null)

  const fetchState = useCallback(async (): Promise<PushState> => {
    const status = await fetchPushStatus()
    return { ...status, isOn: await isPushOn(status) }
  }, [])
  const { data, error, mutate } = useResource(fetchState, { enabled: active && support === 'supported' })

  const setIsOn = (isOn: boolean) => mutate((prev) => prev && { ...prev, isOn })

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    try {
      await action()
    } catch (err) {
      console.error('[push]', err)
      toast(t('settings.pushError'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const toggle = (on: boolean) => run(async () => {
    if (!on) {
      await turnOffPush()
      setIsOn(false)
      toast(t('settings.pushTurnedOff'), 'success')
    } else if (data?.publicKey) {
      const allowed = await turnOnPush(data.publicKey)
      if (allowed) setIsOn(true)
      toast(t(allowed ? 'settings.pushTurnedOn' : 'settings.pushDenied'), allowed ? 'success' : 'error')
    }
  })

  const sendTest = () => run(async () => {
    const failure = await sendTestPush()
    toast(failure ?? t('settings.pushTestSent'), failure ? 'error' : 'success')
  })

  const isOn = data?.isOn ?? false
  return {
    support,
    /** False only once it's known that push can't be used at the moment. */
    available: data?.available ?? true,
    failed: !data && !!error,
    isOn,
    busy,
    // Turning it off is always allowed, even when push is unavailable
    canToggle: !!data && !busy && (isOn || data.available),
    toggle,
    sendTest,
  }
}
