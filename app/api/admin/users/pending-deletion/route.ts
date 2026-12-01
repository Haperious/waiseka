import { NextResponse } from 'next/server'
import { requireAdminSession } from '@/lib/auth-helpers'
import { getDb } from '@/lib/mongodb'
import { lastActiveAt } from '@/lib/userActivity'
import type { IUser } from '@/lib/models/User'

const MAX_LISTED = 100

/** Accounts that have been sent a deletion warning, soonest deadline first. */
export async function GET() {
  const session = await requireAdminSession()
  if (session instanceof NextResponse) return session

  const now = new Date()
  const db = await getDb()
  const users = await db.collection<IUser>('users')
    .find(
      { 'inactivity.deletionDueAt': { $exists: true } },
      {
        projection: {
          name: 1, email: 1, lastLogin: 1, 'notifications.lastSeen': 1,
          'inactivity.deletionDueAt': 1, 'inactivity.deletingAt': 1,
        },
      },
    )
    .sort({ 'inactivity.deletionDueAt': 1 })
    .limit(MAX_LISTED)
    .toArray()

  return NextResponse.json(users.map((user) => {
    const dueAt = user.inactivity?.deletionDueAt
    return {
      _id: user._id.toString(),
      name: user.name,
      email: user.email,
      lastActive: lastActiveAt(user),
      dueAt,
      isDue: !!dueAt && dueAt <= now,
      // The deletion stopped partway and only needs to be finished
      isDeleting: !!user.inactivity?.deletingAt,
    }
  }))
}
