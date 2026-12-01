import { NextRequest, NextResponse } from 'next/server'
import { requireVerifiedSession } from '@/lib/auth-helpers'
import { getDb } from '@/lib/mongodb'
import {
  getPushPublicKey, isPushAvailable, isPushEndpoint, listPushDeviceIds, PUSH_UNAVAILABLE_MESSAGE,
  readPushSubscription, removePushDevice, savePushDevice,
} from '@/lib/push'
import { rateLimit, tooManyRequests } from '@/lib/rate-limit'
import { badRequest, readJsonBody } from '@/lib/request'

const HOUR_MS = 60 * 60 * 1000

/** What Settings needs: whether push is available, and which of the user's devices it's on for. */
export async function GET() {
  const session = await requireVerifiedSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const db = await getDb()
  const [available, deviceIds] = await Promise.all([
    isPushAvailable(),
    listPushDeviceIds(db, session.user.id),
  ])
  return NextResponse.json({ available, deviceIds, publicKey: getPushPublicKey() })
}

/** Turn push on for a device. The body is the browser's PushSubscription as JSON. */
export async function POST(req: NextRequest) {
  const session = await requireVerifiedSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const limit = await rateLimit(`push-device:${session.user.id}`, 20, HOUR_MS)
  if (!limit.allowed) return tooManyRequests(limit)

  const body = await readJsonBody(req)
  if (body instanceof NextResponse) return body
  const subscription = readPushSubscription(body)
  if (!subscription) return badRequest('Invalid push subscription')

  if (!(await isPushAvailable())) return NextResponse.json({ error: PUSH_UNAVAILABLE_MESSAGE }, { status: 403 })

  await savePushDevice(await getDb(), session.user.id, subscription)
  return NextResponse.json({ success: true }, { status: 201 })
}

/** Turn push off for a device: { endpoint }. Always allowed, even when push can't be turned on. */
export async function DELETE(req: NextRequest) {
  const session = await requireVerifiedSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await readJsonBody(req)
  if (body instanceof NextResponse) return body
  if (!isPushEndpoint(body.endpoint)) return badRequest('Invalid push subscription')

  await removePushDevice(await getDb(), session.user.id, body.endpoint)
  return NextResponse.json({ success: true })
}
