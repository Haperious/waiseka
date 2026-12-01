import { NextRequest, NextResponse } from 'next/server'
import { requireAdminSession } from '@/lib/auth-helpers'
import { getDb } from '@/lib/mongodb'
import { objectIdParam } from '@/lib/route-params'
import { sendReEngageEmail } from '@/lib/email'
import type { IUser } from '@/lib/models/User'
import type { IGoal } from '@/lib/models/Goal'
import { logEmail } from '@/lib/models/EmailLog'
import { claimUserEmail, sendClaimed } from '@/lib/emailClaims'
import { MONTH_NAMES } from '@/lib/constants'
import { formatCurrency } from '@/lib/utils'
import { getCurrencySymbol } from '@/lib/currency'
import { primaryCurrencyOf } from '@/lib/services/currencyScope'
import { lastActiveAt } from '@/lib/userActivity'

// An admin can send one whatever the user's frequency, but not twice in a row by accident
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
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999))
  const daysRemaining = monthEnd.getUTCDate() - now.getUTCDate()
  const monthName = MONTH_NAMES[now.getUTCMonth()]

  const lastActive = lastActiveAt(user)
  const daysSinceLogin = lastActive
    ? Math.floor((now.getTime() - lastActive.getTime()) / (1000 * 60 * 60 * 24))
    : 0

  const userId = user._id.toString()
  const topGoal = await db.collection<IGoal>('goals')
    .find({ userId, status: 'active' })
    .sort({ savedAmount: -1 })
    .limit(1)
    .next()

  // Use a placeholder goal message if user has no active goals
  const goalName = topGoal?.title ?? 'your savings goal'
  const goalPercent = topGoal && topGoal.targetAmount > 0
    ? Math.round((topGoal.savedAmount / topGoal.targetAmount) * 100)
    : 0
  // The goal's own currency (missing = primary)
  const sym = getCurrencySymbol(topGoal?.currency ?? primaryCurrencyOf(user))
  const goalTarget = formatCurrency(topGoal?.targetAmount ?? 0, sym)

  try {
    const cooldownStart = new Date(now.getTime() - RESEND_COOLDOWN_MINUTES * 60 * 1000)
    const claim = await claimUserEmail(db, user._id, 'lastSentReEngage', cooldownStart)
    if (!claim) {
      return NextResponse.json(
        { error: `This user was just sent this email. Please wait ${RESEND_COOLDOWN_MINUTES} minutes before sending another.` },
        { status: 409 }
      )
    }

    await sendClaimed(claim, () => sendReEngageEmail({
      firstName: user.name.split(' ')[0],
      email: user.email,
      daysSinceLogin,
      monthName,
      daysRemaining,
      topGoalName: goalName,
      topGoalPercent: goalPercent,
      topGoalTarget: goalTarget,
    }))

    // The email has gone out, so a failed log write mustn't show as a failed send
    await logEmail(db, { userId, type: 're_engage' })
      .catch((err) => console.error('[admin] re-engage email log error:', err))

    return NextResponse.json({ ok: true, sentTo: user.email })
  } catch (err) {
    console.error('[admin] manual re-engage email error:', err)
    return NextResponse.json({ error: 'Failed to send email' }, { status: 500 })
  }
}
