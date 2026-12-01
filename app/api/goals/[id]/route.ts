import { NextRequest, NextResponse } from "next/server"
import { badRequest, cleanText, readJsonBody } from "@/lib/request"
import { MAX_AMOUNT, readAmount, readNonNegativeAmount, roundMoney } from "@/lib/money"
import { parseDateInput } from "@/lib/transactionInput"
import { isPremium } from "@/lib/tier"
import { FREE_GOAL_LIMIT } from "@/lib/constants"
import { ObjectId, type Db } from "mongodb"
import { requireVerifiedSession } from "@/lib/auth-helpers"
import { getDb } from "@/lib/mongodb"
import { objectIdParam } from "@/lib/route-params"
import type { IGoal } from "@/lib/models/Goal"
import type { IUser } from "@/lib/models/User"
import { sendSavingsMilestoneEmail } from "@/lib/email"
import { claimEmailKey, sendClaimed } from "@/lib/emailClaims"
import { logEmail } from "@/lib/models/EmailLog"
import { runAfterResponse } from "@/lib/background"
import { getCurrencySymbol } from "@/lib/currency"
import { INVALID_CURRENCY_MESSAGE, isCurrencyCode, primaryCurrencyOf } from "@/lib/services/currencyScope"
import { formatCurrency } from "@/lib/utils"
import { computeGoalProjection } from "@/lib/utils/goalProjection"

const MILESTONES = [25, 50, 75, 100]
/** How long a milestone stays claimed, so moving savings out and back in doesn't email again. */
const MILESTONE_CLAIM_MS = 365 * 24 * 60 * 60 * 1000

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireVerifiedSession()
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const _id = await objectIdParam(params)
  if (_id instanceof NextResponse) return _id
  const body = await readJsonBody(req)
  if (body instanceof NextResponse) return body

  // Whitelist editable fields - never allow userId, _id, or system fields to be overwritten
  const update: Partial<IGoal> & { updatedAt: Date } = { updatedAt: new Date() }
  if (body.title !== undefined) {
    const title = cleanText(body.title, 100)
    if (!title) return badRequest("title must be 1-100 characters")
    update.title = title
  }
  if (body.targetAmount !== undefined) {
    const target = readAmount(body.targetAmount)
    if (target === null) {
      return NextResponse.json({ error: "targetAmount must be a positive number up to 1,000,000,000,000" }, { status: 400 })
    }
    update.targetAmount = target
  }
  if (body.savedAmount !== undefined) {
    const saved = readNonNegativeAmount(body.savedAmount)
    if (saved === null) {
      return NextResponse.json({ error: "savedAmount must be a non-negative number up to 1,000,000,000,000" }, { status: 400 })
    }
    update.savedAmount = saved
  }
  if (body.deadline !== undefined) {
    const deadline = parseDateInput(body.deadline)
    if (!deadline) return badRequest("deadline must be a valid date")
    update.deadline = deadline
  }
  if (body.currency !== undefined) {
    if (!isCurrencyCode(body.currency)) {
      return NextResponse.json({ error: INVALID_CURRENCY_MESSAGE }, { status: 400 })
    }
    update.currency = body.currency
  }
  if (body.priority !== undefined) {
    if (!["low", "medium", "high"].includes(body.priority)) {
      return NextResponse.json({ error: "priority must be low, medium, or high" }, { status: 400 })
    }
    update.priority = body.priority
  }
  if (body.status !== undefined) {
    if (!["active", "completed", "paused"].includes(body.status)) {
      return NextResponse.json({ error: "status must be active, completed, or paused" }, { status: 400 })
    }
    update.status = body.status
  }

  const db = await getDb()

  // Fetch before updating so we can accurately detect milestone crossings
  const beforeGoal = await db.collection<IGoal>("goals").findOne({
    _id,
    userId: session.user.id,
  })
  if (!beforeGoal) return NextResponse.json({ error: "Not found" }, { status: 404 })

  // Re-opening a paused or finished goal counts against the free plan's active-goal limit,
  // like adding one - otherwise pausing, adding and un-pausing got past it
  if (update.status === "active" && beforeGoal.status !== "active") {
    const user = await db.collection<IUser>("users").findOne({ _id: new ObjectId(session.user.id) })
    if (user && !isPremium(user)) {
      const active = await db.collection<IGoal>("goals").countDocuments({ userId: session.user.id, status: "active" })
      if (active >= FREE_GOAL_LIMIT) {
        return NextResponse.json(
          { error: `Free plan is limited to ${FREE_GOAL_LIMIT} active goals. Pause or finish another one, or upgrade to Premium.` },
          { status: 403 },
        )
      }
    }
  }

  // addAmount: atomic server-side increment - avoids client-side race conditions
  if (body.addAmount !== undefined) {
    const addAmount = readAmount(body.addAmount)
    if (addAmount === null) {
      return NextResponse.json({ error: "addAmount must be a positive number up to 1,000,000,000,000" }, { status: 400 })
    }

    const newSaved = roundMoney(beforeGoal.savedAmount + addAmount)
    if (newSaved > MAX_AMOUNT) {
      return NextResponse.json({ error: "That would take the saved amount past 1,000,000,000,000" }, { status: 400 })
    }
    const autoComplete = newSaved >= beforeGoal.targetAmount

    const goal = await db.collection<IGoal>("goals").findOneAndUpdate(
      { _id, userId: session.user.id },
      {
        $inc: { savedAmount: addAmount },
        $set: {
          ...(autoComplete ? { status: "completed" } : {}),
          updatedAt: new Date(),
        },
      },
      { returnDocument: "after" },
    )
    if (!goal) return NextResponse.json({ error: "Not found" }, { status: 404 })

    const crossed = highestMilestoneCrossed(beforeGoal, goal)
    if (crossed) {
      runAfterResponse("goals milestone email", () => checkMilestone(session.user.id, goal, crossed, db))
    }

    return NextResponse.json(goal)
  }

  const goal = await db
    .collection<IGoal>("goals")
    .findOneAndUpdate({ _id, userId: session.user.id }, { $set: update }, { returnDocument: "after" })

  if (!goal) return NextResponse.json({ error: "Not found" }, { status: 404 })

  // Check if savedAmount crossed a milestone using accurate before/after values
  if (body.savedAmount !== undefined) {
    const crossed = highestMilestoneCrossed(beforeGoal, goal)
    if (crossed) {
      runAfterResponse("goals milestone email", () => checkMilestone(session.user.id, goal, crossed, db))
    }
  }

  return NextResponse.json(goal)
}

/** The highest milestone crossed, so going straight from 0% to 100% counts as 100%, not 25%. */
function highestMilestoneCrossed(before: IGoal, after: IGoal): number | undefined {
  const beforePercent = Math.floor((before.savedAmount / before.targetAmount) * 100)
  const afterPercent = Math.floor((after.savedAmount / after.targetAmount) * 100)
  return MILESTONES.findLast((m) => beforePercent < m && afterPercent >= m)
}

async function checkMilestone(userId: string, goal: IGoal, reachedPercent: number, db: Db) {
  const user = await db
    .collection<IUser>("users")
    // _id is an ObjectId; the string id the old cast let through never matched, so no
    // milestone email was ever sent
    .findOne({ _id: new ObjectId(userId) }, { projection: { name: 1, email: 1, preferences: 1 } })
  if (!user) return

  // The goal's own currency (missing = primary)
  const sym = getCurrencySymbol(goal.currency ?? primaryCurrencyOf(user))
  const fmt = (n: number) => formatCurrency(n, sym)

  const projection = computeGoalProjection(goal)
  const monthsSaving = Math.max(
    1,
    Math.round((Date.now() - new Date(goal.createdAt).getTime()) / (1000 * 60 * 60 * 24 * 30)),
  )
  const avgPerMonth = projection.avgPerMonth
  const monthsToTarget = projection.monthsToComplete ?? 99
  const estCompletion = projection.estimatedCompletionDate
    ? projection.estimatedCompletionDate.toLocaleString("en-US", { month: "short", year: "2-digit" })
    : "Unknown"

  const nextMilestone = MILESTONES.find((m) => m > reachedPercent) ?? 100
  const nextMilestoneAmount = (goal.targetAmount * nextMilestone) / 100

  // Approximate rank: users at this milestone % or below / total users with goals
  const [totalGoalUsers, aheadCount] = await Promise.all([
    db
      .collection<IGoal>("goals")
      .distinct("userId", { status: "active" })
      .then((ids: string[]) => ids.length),
    db
      .collection<IGoal>("goals")
      .aggregate([
        { $match: { status: "active" } },
        {
          $group: {
            _id: "$userId",
            maxPct: { $max: { $multiply: [{ $divide: ["$savedAmount", "$targetAmount"] }, 100] } },
          },
        },
        { $match: { maxPct: { $gte: reachedPercent } } },
        { $count: "n" },
      ])
      .toArray()
      .then((r) => (r[0] as { n: number } | undefined)?.n ?? 0),
  ])
  const userRankPercent = totalGoalUsers > 0 ? Math.max(5, Math.round((aheadCount / totalGoalUsers) * 100)) : 20

  // One email per milestone. The target is part of the key because reaching the same
  // percentage of a new target is a new milestone.
  const claim = await claimEmailKey(
    db,
    `savings_milestone:${goal._id.toString()}:${reachedPercent}:${goal.targetAmount}`,
    new Date(Date.now() + MILESTONE_CLAIM_MS),
  )
  if (!claim) return

  await sendClaimed(claim, () => sendSavingsMilestoneEmail({
    firstName: user.name.split(" ")[0],
    email: user.email,
    goalName: goal.title,
    reachedPercent,
    monthsToTarget,
    targetAmount: fmt(goal.targetAmount),
    savedAmount: fmt(goal.savedAmount),
    monthsSaving,
    avgPerMonth: fmt(avgPerMonth),
    estCompletionMonthYear: estCompletion,
    userRankPercent,
    nextMilestoneAmount: fmt(nextMilestoneAmount),
  }))
  await logEmail(db, { userId, type: "savings_milestone" })
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireVerifiedSession()
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const _id = await objectIdParam(params)
  if (_id instanceof NextResponse) return _id
  const db = await getDb()
  const goal = await db.collection<IGoal>("goals").findOneAndDelete({
    _id,
    userId: session.user.id,
  })

  if (!goal) return NextResponse.json({ error: "Not found" }, { status: 404 })
  return NextResponse.json({ message: "Deleted successfully" })
}
