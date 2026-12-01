import { createHash, ECDH } from 'crypto'
import type { Db } from 'mongodb'
// Named imports only: web-push 4 has no default export
import { sendNotification, WebPushError } from 'web-push'
import { getSettings } from '@/lib/models/GlobalSettings'
import type { IPushSubscription } from '@/lib/models/PushSubscription'

/*
 * Web Push: notifications go straight from this server to the browser's own push service
 * (Google, Apple, Mozilla or Microsoft), encrypted so only the device can read them.
 */

/** The oldest devices are dropped past this. */
export const MAX_PUSH_DEVICES = 10
/** A slow push service mustn't use up the scheduled function's time. */
const SEND_TIMEOUT_MS = 5_000

const MAX_ENDPOINT_LENGTH = 2048
/** Uncompressed P-256 public key. */
const P256DH_BYTES = 65
const AUTH_BYTES = 16

export interface PushMessage {
  title: string
  /** Can show on a locked screen, so leave out amounts and account names. */
  body: string
  /** The page a tap opens, as a path on this site. */
  url: string
  /** Replaces an older notification with the same tag. Up to 32 letters, digits, - or _. */
  tag: string
  /** How long the push service keeps trying an unreachable device before dropping the message. */
  ttlSeconds: number
}

// ── Availability ─────────────────────────────────────────────────────────────

/** The keys that identify this server to push services, or null when push isn't set up. */
function getVapidDetails() {
  const { VAPID_SUBJECT: subject, VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey } = process.env
  return subject && publicKey && privateKey ? { subject, publicKey, privateKey } : null
}

/** The public key browsers need to subscribe, or null when push isn't set up. */
export function getPushPublicKey(): string | null {
  return getVapidDetails()?.publicKey ?? null
}

/** False when push isn't set up, or an admin has turned notifications off. */
export async function isPushAvailable(): Promise<boolean> {
  return !!getVapidDetails() && (await getSettings()).notificationsEnabled
}

export const PUSH_UNAVAILABLE_MESSAGE = 'Push notifications are currently unavailable'

// ── Checking what the browser sends ──────────────────────────────────────────

/** The push services browsers use. A leading dot means any subdomain. */
const PUSH_HOSTS = [
  'fcm.googleapis.com', // Chrome, Edge on Android, Samsung Internet, Opera, Brave
  'jmt17.google.com', // Some Chrome versions
  '.push.services.mozilla.com', // Firefox
  '.push.apple.com', // Safari, and every browser on iPhone and iPad
  '.notify.windows.com', // Edge on Windows
]

/**
 * True for a real push service's URL. The server sends requests to this URL, so accepting
 * any other would let someone aim them at internal or third-party systems.
 */
export function isPushEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_ENDPOINT_LENGTH) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false
  return PUSH_HOSTS.some((host) => (host.startsWith('.') ? url.hostname.endsWith(host) : url.hostname === host))
}

function isKey(value: unknown, bytes: number): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
    && Buffer.from(value, 'base64url').length === bytes
}

type SubscriptionDetails = Pick<IPushSubscription, 'endpoint' | 'keys'>

/** The endpoint and keys from a browser's PushSubscription, or null when any part is invalid. */
export function readPushSubscription(value: unknown): SubscriptionDetails | null {
  const { endpoint, keys } = (value ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } | null }
  const p256dh = keys?.p256dh
  const auth = keys?.auth
  if (!isPushEndpoint(endpoint) || !isKey(p256dh, P256DH_BYTES) || !isKey(auth, AUTH_BYTES)) return null
  try {
    // Throws unless it's a real point on the curve; otherwise every send to it would fail
    ECDH.convertKey(p256dh, 'prime256v1', 'base64url')
  } catch {
    return null
  }
  return { endpoint, keys: { p256dh, auth } }
}

// ── Devices ──────────────────────────────────────────────────────────────────

const devices = (db: Db) => db.collection<IPushSubscription>('pushSubscriptions')

/** Identifies a device without revealing its endpoint. lib/pushClient.ts computes the same value. */
export function pushDeviceId(endpoint: string): string {
  return createHash('sha256').update(endpoint).digest('hex')
}

/** Save a device for this user, taking it over from whoever used that browser before. */
export async function savePushDevice(db: Db, userId: string, { endpoint, keys }: SubscriptionDetails): Promise<void> {
  await devices(db).updateOne(
    { _id: pushDeviceId(endpoint) },
    { $set: { userId, endpoint, keys, createdAt: new Date() } },
    { upsert: true },
  )

  const extra = await devices(db)
    .find({ userId }, { projection: { _id: 1 } })
    .sort({ createdAt: -1 })
    .skip(MAX_PUSH_DEVICES)
    .toArray()
  if (extra.length > 0) await devices(db).deleteMany({ _id: { $in: extra.map((d) => d._id) }, userId })
}

export async function listPushDeviceIds(db: Db, userId: string): Promise<string[]> {
  const found = await devices(db).find({ userId }, { projection: { _id: 1 } }).toArray()
  return found.map((d) => d._id)
}

/** The ids of all users with at least one device. */
export function listPushUserIds(db: Db): Promise<string[]> {
  return devices(db).distinct('userId')
}

export async function removePushDevice(db: Db, userId: string, endpoint: string): Promise<void> {
  await devices(db).deleteOne({ _id: pushDeviceId(endpoint), userId })
}

/**
 * Stop notifications on all of a user's devices. Call this wherever they're signed out
 * everywhere, so a lost or shared device stops getting them too. A failure is only logged:
 * the password or MFA change before it has already been saved.
 * Returns the removed devices, so one last sendAlertPush() can tell them why.
 */
export async function removeAllPushDevices(db: Db, userId: string): Promise<IPushSubscription[]> {
  // Read separately: failing to list them mustn't stop them being removed
  const removed = await devices(db).find({ userId }).toArray().catch((err) => {
    console.error(`[push] could not list devices for user ${userId}:`, err)
    return []
  })
  try {
    await devices(db).deleteMany({ userId })
  } catch (err) {
    console.error(`[push] could not remove devices for user ${userId}:`, err)
  }
  return removed
}

// ── Sending ──────────────────────────────────────────────────────────────────

/**
 * web-push's own timeout only covers an idle connection. A reply that's cut off partway or
 * keeps trickling in would leave its promise pending forever, so this always settles it.
 */
async function withDeadline<T>(send: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), SEND_TIMEOUT_MS)
  })
  try {
    return await Promise.race([send, deadline])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Send to all of a user's devices (or just `deviceId`) and return how many sends the push
 * services accepted. That doesn't prove it was shown: a device can be offline or silenced.
 * Devices that no longer exist are removed. Check isPushAvailable() before calling this.
 */
export async function sendPush(db: Db, userId: string, message: PushMessage, deviceId?: string): Promise<number> {
  const targets = await devices(db).find({ userId, ...(deviceId ? { _id: deviceId } : {}) }).toArray()
  return sendToDevices(db, userId, targets, message)
}

/**
 * Send an alert that's also emailed or shown in the app. Never throws, so a push problem
 * can't stop the rest. Goes to all of the user's devices unless `targets` is given.
 */
export async function sendAlertPush(
  db: Db,
  userId: string,
  message: PushMessage,
  targets?: IPushSubscription[],
): Promise<void> {
  try {
    if (!(await isPushAvailable())) return
    if (targets) await sendToDevices(db, userId, targets, message)
    else await sendPush(db, userId, message)
  } catch (err) {
    console.error(`[push] alert failed for user ${userId}:`, err)
  }
}

async function sendToDevices(
  db: Db,
  userId: string,
  targets: IPushSubscription[],
  message: PushMessage,
): Promise<number> {
  const vapidDetails = getVapidDetails()
  if (!vapidDetails) return 0

  const { ttlSeconds, ...content } = message
  const payload = JSON.stringify(content)

  const results = await Promise.all(targets.map(async ({ _id, endpoint, keys }) => {
    try {
      await withDeadline(sendNotification({ endpoint, keys }, payload, {
        vapidDetails,
        TTL: ttlSeconds,
        // While a device is offline, only the newest message with this tag is kept for it
        topic: message.tag,
        // Also closes a connection that goes quiet
        timeout: SEND_TIMEOUT_MS,
      }))
      return true
    } catch (err) {
      const status = err instanceof WebPushError ? err.statusCode : undefined
      if (status === 404 || status === 410) {
        // Unsubscribed or uninstalled. Any other error keeps the device: a wrong VAPID key
        // is refused for every device, and that mustn't delete them all. Matching the keys
        // too keeps a device that has subscribed again in the meantime.
        await devices(db).deleteOne({ _id, userId, 'keys.auth': keys.auth })
          .catch((e) => console.error('[push] could not remove an expired device:', e))
      } else {
        // Not the error itself: it contains the endpoint
        const reason = status ?? (err as { code?: string }).code ?? (err as Error).message
        console.error(`[push] send failed for user ${userId}: ${reason}`)
      }
      return false
    }
  }))
  return results.filter(Boolean).length
}
