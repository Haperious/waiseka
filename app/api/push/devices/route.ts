import { NextRequest, NextResponse } from 'next/server'
import { requireVerifiedSession } from '@/lib/auth-helpers'
import { getDb } from '@/lib/mongodb'
import {
  getPushBlock, getPushPublicKey, isPushEndpoint, listPushDeviceIds, PUSH_BLOCK_MESSAGES,
  readPushSubscription, removePushDevice, savePushDevice,
} from '@/lib/push'
import { rateLimit, tooManyRequests } from '@/lib/rate-limit'
import { badRequest, readJsonBody } from '@/lib/request'

const HOUR_MS = 60 * 60 * 1000

/** What Settings needs: whether the user can use push, and which devices it's on for. */
export async function GET() {
  const session = await requireVerifiedSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const db = await getDb()
  const [block, deviceIds] = await Promise.all([
    getPushBlock(db, session.user.id),
    listPushDeviceIds(db, session.user.id),
  ])
  return NextResponse.json({ block, deviceIds, publicKey: getPushPublicKey() })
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

  const db = await getDb()
  const block = await getPushBlock(db, session.user.id)
  if (block) return NextResponse.json({ error: PUSH_BLOCK_MESSAGES[block] }, { status: 403 })

  await savePushDevice(db, session.user.id, subscription)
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
