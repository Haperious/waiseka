import { NextRequest, NextResponse } from 'next/server'
import { requireVerifiedSession } from '@/lib/auth-helpers'
import { getDb } from '@/lib/mongodb'
import { getPushBlock, isPushEndpoint, PUSH_BLOCK_MESSAGES, pushDeviceId, sendPush } from '@/lib/push'
import { rateLimit, tooManyRequests } from '@/lib/rate-limit'
import { badRequest, readJsonBody } from '@/lib/request'

/** Send a test notification to one of the user's own devices: { endpoint }. */
export async function POST(req: NextRequest) {
  const session = await requireVerifiedSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const limit = await rateLimit(`push-test:${session.user.id}`, 5, 10 * 60 * 1000)
  if (!limit.allowed) return tooManyRequests(limit, 'Too many test notifications. Please try again later.')

  const body = await readJsonBody(req)
  if (body instanceof NextResponse) return body
  if (!isPushEndpoint(body.endpoint)) return badRequest('Invalid push subscription')

  const db = await getDb()
  const block = await getPushBlock(db, session.user.id)
  if (block) return NextResponse.json({ error: PUSH_BLOCK_MESSAGES[block] }, { status: 403 })

  const sent = await sendPush(db, session.user.id, {
    title: 'WaiseKa',
    body: 'Notifications are working on this device.',
    url: '/settings?tab=notifs',
    tag: 'test',
    ttlSeconds: 10 * 60,
  }, pushDeviceId(body.endpoint))

  if (sent === 0) {
    return NextResponse.json(
      { error: "Couldn't send to this device. Turn push notifications off and on again." },
      { status: 502 },
    )
  }
  return NextResponse.json({ success: true })
}
