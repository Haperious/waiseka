import { NextRequest, NextResponse } from 'next/server'
import { requireAdminSession } from '@/lib/auth-helpers'
import { getDb } from '@/lib/mongodb'
import { objectIdParam } from '@/lib/route-params'
import { sendReEngageEmail } from '@/lib/email'
import type { IUser } from '@/lib/models/User'
import { logEmail } from '@/lib/models/EmailLog'
import { claimUserEmail, sendClaimed } from '@/lib/emailClaims'
import { buildReEngageEmail } from '@/lib/services/inactivity'

// An admin can send one at any time, but not twice in a row by accident
const RESEND_COOLDOWN_MINUTES = 5

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireAdminSession()
  if (session instanceof NextResponse) return session

  const _id = await objectIdParam(params)
  if (_id instanceof NextResponse) return _id

  const db = await getDb()
  const user = await db.collection<IUser>('users').findOne(
    { _id },
    { projection: { name: 1, email: 1, preferences: 1, lastLogin: 1, notifications: 1 } }
  )
  if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

  const now = new Date()
  try {
    const cooldownStart = new Date(now.getTime() - RESEND_COOLDOWN_MINUTES * 60 * 1000)
    const claim = await claimUserEmail(db, user._id, 'lastSentReEngage', cooldownStart)
    if (!claim) {
      return NextResponse.json(
        { error: `This user was just sent this email. Please wait ${RESEND_COOLDOWN_MINUTES} minutes before sending another.` },
        { status: 409 }
      )
    }

    // Built inside the send, so the claim is given back if that fails
    await sendClaimed(claim, async () => sendReEngageEmail(await buildReEngageEmail(db, user, now)))

    // The email has gone out, so a failed log write mustn't show as a failed send
    await logEmail(db, { userId: user._id.toString(), type: 're_engage' })
      .catch((err) => console.error('[admin] re-engage email log error:', err))

    return NextResponse.json({ ok: true, sentTo: user.email })
  } catch (err) {
    console.error('[admin] manual re-engage email error:', err)
    return NextResponse.json({ error: 'Failed to send email' }, { status: 500 })
  }
}
