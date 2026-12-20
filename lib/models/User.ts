import { ObjectId } from 'mongodb'
import type { CurrencyCode } from '@/lib/currency'
import type { SessionIdleHours } from '@/lib/session-policy'

export interface IConversationMessage {
  role: string
  content: string
  createdAt: Date
}

export type OnboardingStepId =
  | 'accounts'
  | 'dashboard'
  | 'transactions'
  | 'categories'
  | 'goals'
  | 'reports'

export interface IOnboarding {
  completedAt: Date | null
  stepsCompleted: OnboardingStepId[]
  dismissed: boolean
}

export type InactivityStage = 'week' | 'month' | 'quarter' | 'deactivated' | 'deletion'

/** Where an inactive user has got to. Removed when they use the app again (lib/services/inactivity.ts). */
export interface IInactivity {
  stage: InactivityStage
  /** When a job run started on this stage. Stops another run from doing the same. */
  claimedAt: Date
  /** When the stage was finished. Missing while it's being sent, or if that was cut off. */
  notifiedAt?: Date
  /** Set from the deactivated stage on. From then, the user only gets emails about their account. */
  deactivatedAt?: Date
  /** When an admin may delete the account. Only set once the warning email is accepted. */
  deletionDueAt?: Date
  /** When admins were told the account can be deleted. */
  adminAlertedAt?: Date
  /** The latest backup. Deleting the account needs its id. */
  backup?: { id: string; adminId: string; createdAt: Date }
  /** Deletion has started: sign-in is blocked, and the deletion can only be finished. */
  deletingAt?: Date
}

export interface IUser {
  _id: ObjectId
  name: string
  email: string
  password: string
  avatar?: string
  role: 'user' | 'admin'
  isVerified: boolean
  tier: 'free' | 'premium'
  premiumOverride: boolean
  isAdmin: boolean
  preferences: {
    currency: CurrencyCode
    currencySymbol: string
    theme?: 'light' | 'dark'
    /** Account pre-selected on the transaction form. Null/unset falls back to the oldest debit account, if any. */
    defaultAccountId?: string | null
    /** Accounts excluded from the transactions-page balance strip. Exclusion list - empty/unset shows all non-archived accounts. */
    transactionsHiddenAccountIds?: string[]
    /** Whether the transactions-page balance strip is collapsed. */
    transactionsAccountStripCollapsed?: boolean
    /** Pay-cutoff schedule used to compute the dashboard's "safe to spend per day" period. */
    cutoffMode?: 'semi-monthly' | 'monthly' | 'custom'
    /** Day-of-month cutoffs, e.g. [15, 30] for semi-monthly. A value >=30 stands for "end of month". */
    cutoffDays?: number[]
    cutoffAnchorDate?: string
    /** Per-currency cutoff schedules. A currency without an entry uses cutoffMode/cutoffDays above. */
    cutoffByCurrency?: Partial<Record<CurrencyCode, { mode: 'semi-monthly' | 'monthly' | 'custom'; days: number[]; anchorDate?: string }>>
    /** Default view shown on the monthly reports page. */
    reportsDefaultView?: 'chart' | 'table'
    /** Custom voice-input keywords mapping a spoken word to a category (and optionally a transaction type). */
    voiceKeywords?: { keyword: string; category: string; type?: 'income' | 'expense' | 'savings' }[]
  }
  onboarding: IOnboarding
  ai: {
    enabled: boolean
    queriesUsed: number
    queriesCapOverride: number | null
    resetDate: Date
    conversations: IConversationMessage[]
  }
  notifications: {
    email: {
      enabled: boolean
      frequency: 'daily' | 'weekly' | 'monthly'
      count?: number
      /** @deprecated use lastSentBudget / lastSentReEngage / lastSentMonthly */
      lastSent?: Date
      lastSentBudget?: Date
      lastSentReEngage?: Date
      lastSentMonthly?: Date
    }
    /** @deprecated not used. Push is on when the user has a device in `pushSubscriptions`. */
    push: {
      frequency: 'daily' | 'weekly' | 'monthly'
      lastSent?: Date
    }
    lastSeen: Date
  }
  mfa?: {
    enabled: boolean
    secret: string        // TOTP secret, encrypted - see lib/mfa-secret.ts
    backupCodes: string[] // hashed - see lib/backup-codes.ts
    enabledAt: Date
    /** One-time proof of a passed MFA step - see lib/mfa-ticket.ts. */
    pendingTicket?: { tokenHash: string; expiresAt: Date }
    /** TOTP time step of the last accepted code, so a code can't be replayed - see lib/totp.ts. */
    lastTimeStep?: number
  }
  importUsage?: {
    count: number
    resetAt: Date
  }
  passwordChangedAt?: Date
  security?: {
    /** "Stay signed in" (Settings → Security): idle hours before sign-out. Unset = the default - see lib/session-policy.ts. */
    sessionIdleHours?: SessionIdleHours
  }
  /** Sessions signed in before this are rejected (MFA turned on, or reset by an admin) - see auth.ts. */
  sessionsRevokedAt?: Date
  lastLogin?: Date
  inactivity?: IInactivity
  createdAt: Date
  updatedAt: Date
}

export const CURRENCY_SYMBOL_MAP: Record<string, string> = { PHP: '₱', QAR: '﷼', USD: '$' }
