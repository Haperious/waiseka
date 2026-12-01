/* Browser side of push notifications: this device's subscription. The server side is lib/push.ts. */

const DEVICES_API = '/api/push/devices'
/** Logging out shouldn't wait longer than this for push to turn off. */
const SIGN_OUT_WAIT_MS = 2_000

export interface PushStatus {
  /** False when push isn't set up, or an admin has turned notifications off. */
  available: boolean
  deviceIds: string[]
  publicKey: string | null
}

/** 'needs-install' = iPhone or iPad, where push only works once the site is on the Home Screen. */
export type PushSupport = 'supported' | 'needs-install' | 'unsupported'

export function getPushSupport(): PushSupport {
  if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return 'supported'
  // iPads say they're Macs, but Macs have no touchscreen
  const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1)
  // Already installed but still no push: the iOS version is too old
  const isInstalled = window.matchMedia('(display-mode: standalone)').matches
  return isIos && !isInstalled ? 'needs-install' : 'unsupported'
}

async function getSubscription(): Promise<PushSubscription | null> {
  if (getPushSupport() !== 'supported') return null
  const registration = await navigator.serviceWorker.getRegistration('/')
  return (await registration?.pushManager.getSubscription()) ?? null
}

/** Same value as pushDeviceId() in lib/push.ts. */
async function deviceIdOf(endpoint: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

function keyBytes(publicKey: string): Uint8Array<ArrayBuffer> {
  const text = atob(publicKey.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(text, (c) => c.charCodeAt(0))
}

/** False when the server's key has changed, which makes the subscription useless. */
function usesKey(subscription: PushSubscription, publicKey: string): boolean {
  const current = subscription.options.applicationServerKey
  // Browsers that don't say which key was used get the benefit of the doubt
  if (!current) return true
  const bytes = new Uint8Array(current)
  const expected = keyBytes(publicKey)
  return bytes.length === expected.length && bytes.every((b, i) => b === expected[i])
}

export async function fetchPushStatus(): Promise<PushStatus> {
  const res = await fetch(DEVICES_API)
  if (!res.ok) throw new Error(`push devices ${res.status}`)
  return res.json()
}

/** Whether this device gets the signed-in user's notifications. */
export async function isPushOn({ deviceIds, publicKey }: PushStatus): Promise<boolean> {
  const subscription = await getSubscription()
  if (!subscription || !publicKey || Notification.permission !== 'granted') return false
  return usesKey(subscription, publicKey) && deviceIds.includes(await deviceIdOf(subscription.endpoint))
}

/**
 * Turn push on for this device. Call it straight from a click: Safari only shows the
 * permission prompt then, so asking must come before anything else that waits.
 * Returns false when permission isn't given.
 */
export async function turnOnPush(publicKey: string): Promise<boolean> {
  if (await Notification.requestPermission() !== 'granted') return false

  await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
  // Subscribing needs an active service worker
  const { pushManager } = await navigator.serviceWorker.ready

  let subscription = await pushManager.getSubscription()
  if (subscription && !usesKey(subscription, publicKey)) {
    await subscription.unsubscribe()
    subscription = null
  }
  subscription ??= await pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyBytes(publicKey),
  })

  try {
    const res = await fetch(DEVICES_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(subscription),
    })
    if (!res.ok) throw new Error(`push device save ${res.status}`)
  } catch (err) {
    // Not saved, so nothing would be sent to it
    await subscription.unsubscribe().catch(() => {})
    throw err
  }
  return true
}

/** Turn push off for this device. */
export async function turnOffPush(): Promise<void> {
  const subscription = await getSubscription()
  if (!subscription) return
  // Started first, while still signed in. If it fails, the server removes the device the
  // next time it sends to it. keepalive lets it finish after the page has gone.
  const removed = fetch(DEVICES_API, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: subscription.endpoint }),
    keepalive: true,
  }).catch(() => {})
  await subscription.unsubscribe()
  await removed
}

/** Turn push off before logging out, so the next person on this device doesn't see the alerts. */
export async function turnOffPushForSignOut(): Promise<void> {
  await Promise.race([
    turnOffPush().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, SIGN_OUT_WAIT_MS)),
  ])
}

/**
 * Unsubscribe this device if it isn't one of the signed-in user's. Covers sessions that
 * ended without logging out: the device could still get the previous user's alerts.
 */
export async function dropOtherUsersPush(): Promise<void> {
  const subscription = await getSubscription()
  if (!subscription) return
  const { deviceIds } = await fetchPushStatus()
  if (!deviceIds.includes(await deviceIdOf(subscription.endpoint))) await subscription.unsubscribe()
}

/** Send a test notification to this device. Returns an error message, or null when it was sent. */
export async function sendTestPush(): Promise<string | null> {
  const subscription = await getSubscription()
  const res = await fetch('/api/push/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: subscription?.endpoint }),
  })
  if (res.ok) return null
  const data = await res.json().catch(() => null)
  return data?.error ?? `Request failed: ${res.status}`
}
