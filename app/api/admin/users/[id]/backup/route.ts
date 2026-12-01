import { NextRequest, NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import { requireAdminSession } from '@/lib/auth-helpers'
import { getDb } from '@/lib/mongodb'
import { getClientIp } from '@/lib/rate-limit'
import { confirmPassword } from '@/lib/reauth'
import { readJsonBody } from '@/lib/request'
import { objectIdParam } from '@/lib/route-params'
import { createUserBackup } from '@/lib/services/userDeletion'
import type { IUser } from '@/lib/models/User'

/**
 * POST /api/admin/users/:id/backup  { password }
 *
 * The backup file for an inactive account that's ready to be deleted. It holds someone's
 * finances, so it asks for the admin's own password and is refused for any other account.
 * Deleting the account needs the backupId inside.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireAdminSession()
  if (session instanceof NextResponse) return session

  const _id = await objectIdParam(params)
  if (_id instanceof NextResponse) return _id
  const body = await readJsonBody(req)
  if (body instanceof NextResponse) return body

  const db = await getDb()
  const adminId = session.user.id
  const admin = await db.collection<IUser>('users').findOne({ _id: new ObjectId(adminId) }, { projection: { password: 1 } })
  const reauthError = await confirmPassword(adminId, admin?.password, body.password)
  if (reauthError) return reauthError

  const backup = await createUserBackup(db, _id, adminId)
  if (!backup) {
    return NextResponse.json({ error: "This account can't be deleted. The user may have come back." }, { status: 409 })
  }

  await db.collection('adminAudit').insertOne({
    action: 'user_backup',
    adminId,
    targetUserId: _id.toString(),
    ip: getClientIp(req),
    at: new Date(),
  })

  return new NextResponse(backup, {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store' },
  })
}
