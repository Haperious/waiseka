import { NextRequest, NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import { requireVerifiedSession } from '@/lib/auth-helpers'
import { getDb } from '@/lib/mongodb'
import { removeAllPushDevices } from '@/lib/push'
import { badRequest, readJsonBody } from '@/lib/request'
import { isSessionIdleHours, readSessionIdleHours, SESSION_IDLE_HOUR_OPTIONS } from '@/lib/session-policy'
import type { IUser } from '@/lib/models/User'

/**
 * GET    /api/users/me/sessions                 → { idleHours, options }
 * PUT    /api/users/me/sessions { idleHours }   → how long to stay signed in while idle
 * DELETE /api/users/me/sessions                 → sign out every device, this one included
 */

export async function GET() {
  const session = await requireVerifiedSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const user = await (await getDb()).collection<IUser>('users').findOne(
    { _id: new ObjectId(session.user.id) },
    { projection: { 'security.sessionIdleHours': 1 } },
  )
  if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

  return NextResponse.json({
    idleHours: readSessionIdleHours(user.security?.sessionIdleHours),
    options: SESSION_IDLE_HOUR_OPTIONS,
  })
}

/**
 * No password asked: a longer setting gives a stolen session nothing it doesn't already have
 * (it stays signed in by being used), and the 30-day limit from sign-in still applies.
 */
export async function PUT(req: NextRequest) {
  const session = await requireVerifiedSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await readJsonBody(req)
  if (body instanceof NextResponse) return body
  if (!isSessionIdleHours(body.idleHours)) {
    return badRequest(`idleHours must be one of ${SESSION_IDLE_HOUR_OPTIONS.join(', ')}`)
  }

  const result = await (await getDb()).collection<IUser>('users').updateOne(
    { _id: new ObjectId(session.user.id) },
    { $set: { 'security.sessionIdleHours': body.idleHours, updatedAt: new Date() } },
  )
  if (result.matchedCount === 0) return NextResponse.json({ error: 'User not found' }, { status: 404 })

  return NextResponse.json({ idleHours: body.idleHours })
}

/**
 * Every session signed in before now is refused by the jwt callback in auth.ts. Push is turned
 * off too, like a password change does: a lost phone shouldn't keep showing account alerts.
 */
export async function DELETE() {
  const session = await requireVerifiedSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const db = await getDb()
  const now = new Date()
  const result = await db.collection<IUser>('users').updateOne(
    { _id: new ObjectId(session.user.id) },
    { $set: { sessionsRevokedAt: now, updatedAt: now } },
  )
  if (result.matchedCount === 0) return NextResponse.json({ error: 'User not found' }, { status: 404 })
  await removeAllPushDevices(db, session.user.id)

  return NextResponse.json({ success: true })
}
