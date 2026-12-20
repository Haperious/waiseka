# WaiseKa - Personal Budgeting App

WaiseKa is a full-stack personal finance app built with Next.js, MongoDB, and an AI financial assistant. It helps users track transactions, manage budgets and goals, get AI-powered insights, and stay on top of their finances through an intelligent, context-aware chat interface.

---

## Tech Stack

| Layer        | Technology                                                  |
| ------------ | ----------------------------------------------------------- |
| Frontend     | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS |
| Auth         | NextAuth v5 (credentials + session)                         |
| Database     | MongoDB                                                     |
| AI           | Anthropic Claude SDK                                        |
| OCR / Import | AWS Textract, Tesseract.js, pdfjs-dist                      |
| Email        | Nodemailer                                                  |
| Scheduling   | node-cron                                                   |
| Hosting      | Netlify                                                     |

---

## Features

- **Dashboard** - health score, stat cards, budget bars, goal progress, and a yearly spending chart
- **Transactions** - full CRUD with category tagging, search, and filtering
- **Budgets** - create and monitor category budgets with real-time progress tracking
- **Goals** - savings goals with target dates and contribution tracking
- **AI Assistant** - chat-based financial advice powered by Claude, with voice keyword support and context-aware recommendations
- **Reports** - spending breakdowns and trend analysis
- **Import** - CSV and receipt import (OCR via AWS Textract / Tesseract), with monthly usage caps
- **Premium Tier** - free plan includes limited history, budgets (3), goals (3), and imports (3/month); premium unlocks full access
- **Notifications** - scheduled email reminders via node-cron, and push notifications (Web Push)
- **Settings** - currency preference, theme, notification toggles, password management
- **Multi-language & Multi-currency** - locale and currency context throughout

---

## Project Structure

```
waiseka/
├── app/
│   ├── (auth)/           # Login / register pages
│   ├── (protected)/      # Authenticated routes (dashboard, transactions, budgets, goals, ai, reports, settings)
│   └── api/              # API routes (auth, budgets, categories, goals, import, notifications, summary, transactions, users, ai)
├── components/           # Shared UI components (MicrophoneButton, PremiumGate, VoiceKeywordManager)
├── context/              # React contexts (Currency, Language, Theme)
├── hooks/                # Custom hooks
├── lib/                  # Core utilities
│   ├── models/           # Mongoose models (User, Transaction, Budget, Goal, Category)
│   ├── ai.ts             # Claude integration
│   ├── ai-gate.ts        # AI request gating
│   ├── mongodb.ts        # DB connection
│   ├── tier.ts           # isPremium() tier checks
│   ├── currency.ts       # Currency formatting
│   ├── email.ts          # Email sending
│   ├── scheduler.ts      # Cron jobs
│   ├── notifications.ts  # Notification logic
│   ├── importUsage.ts    # Monthly import cap tracking
│   └── translations.ts   # i18n strings
├── types/                # TypeScript type definitions
├── auth.ts               # NextAuth config
└── auth.config.ts        # NextAuth edge config
```

---

## Getting Started

### Prerequisites

- Node.js 18+
- MongoDB instance (local or Atlas)
- Anthropic API key
- AWS account (for Textract OCR, optional)
- SMTP credentials (for email notifications)

### Installation

```bash
git clone https://github.com/your-username/waiseka.git
cd waiseka
yarn install
```

### Environment Variables

Create a `.env.local` file in the root:

```env
# App
NEXTAUTH_URL=http://localhost:3000
NEXTAUTH_SECRET=your-secret-here

# Encrypts two-factor secrets (openssl rand -base64 32). Back it up and never change it.
MFA_ENCRYPTION_KEY=

# MongoDB
MONGODB_URI=mongodb+srv://...

# Anthropic
ANTHROPIC_API_KEY=sk-ant-...

# AWS Textract (optional, for receipt OCR)
AWS_ACCESS_KEY_ID=
AWS_SECRET_ACCESS_KEY=
AWS_REGION=

# Email (Nodemailer)
SMTP_HOST=
SMTP_PORT=
SMTP_USER=
SMTP_PASS=
EMAIL_FROM=
```

#### Push notifications

Optional. Push uses the browser's own Web Push through the `web-push` package, so it needs no Firebase or other account. It stays off until all three `VAPID_*` vars in `.env.example` are set.

1. Run `yarn web-push generate-vapid-keys` once per environment.
2. Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (your `https://` site URL or a `mailto:` address). In production, set them in the Netlify UI. Keep the private key secret.
3. Keep the same pair. Changing it stops push on every device until each user turns it on again.

- **Devices:** push is turned on per device in Settings > Notifications, for free and Premium users. It's turned off by logging out (on that device), and by changing the password or enabling or resetting MFA (on all devices).
- **iPhone and iPad:** needs iOS/iPadOS 16.4 or later, with WaiseKa added to the Home Screen and opened from there.
- **Local testing:** browsers only allow push on HTTPS or `localhost`. To test on a phone, use a deployed HTTPS site.
- **What's sent:** inactivity messages (see below), and alerts for going over budget, a low balance, high credit card use, password changes and two-factor authentication changes.
- **Adding an alert:** call `sendAlertPush()` in `lib/push.ts`. It checks that push is available and never throws. Messages can show on a locked screen, so leave out amounts and account names.

#### Inactive accounts

The daily `inactivity` job (10:00 UTC, `lib/services/inactivity.ts`) goes by when a user last used the app:

| Time away | What happens |
| --- | --- |
| 1 week, 1 month, 3 months | One check-in each, by email (if turned on) and push (if turned on) |
| 6 months | The account is deactivated and the user is told. Reminders, reports and alerts stop, but no data is deleted |
| 12 months, and at least 6 months after the deactivation email | The user gets a deletion warning. They have 3 days from when the email is accepted |
| After those 3 days | Admins are told by email and push. **Nothing is deleted automatically** |

- **Coming back:** signing in clears all of this, right up until an admin starts the deletion. Deactivation and deletion emails ignore the user's email setting.
- **Deleting:** in Admin > Users > Pending deletions, download the backup (needs your password), then delete within an hour. If it stops partway, choose **Finish deleting**. The `adminAudit` collection records backups and deletions.
- **Backups:** these are MongoDB Extended JSON without passwords, two-factor secrets or device keys. There's no restore tool. Store them privately and delete them by the `deleteFileBy` date inside, as the Privacy Policy promises.
- **Admins** are never deactivated or deleted.
- **New collections:** add any that store user data to the lists in `lib/services/userDeletion.ts`, or that data won't be backed up or deleted.

#### Legal pages

The Privacy Policy, Terms of Service and Security pages (`content/legal/*.md`) fill their contact details, regions and retention periods from `LEGAL_*` env vars. See `.env.example` for the full list.

- Every `LEGAL_*` var is required. `next build` and `next dev` fail with a list of what is missing.
- **Set them in the Netlify UI (Site configuration > Environment variables) before deploying**, or the Netlify build fails.
- `NEXT_PUBLIC_LEGAL_PAGES_PUBLIC=false` keeps the pages reachable by URL but `noindex` and unlinked. Only set it to `true` once the lawyer has signed off.

### Run Locally

```bash
yarn dev
```

Open [http://localhost:3000](http://localhost:3000).

### Build for Production

```bash
yarn build
yarn start
```

---

## Tier Model

| Feature             | Free     | Premium   |
| ------------------- | -------- | --------- |
| Transaction history | 3 years  | 7 years   |
| Budgets             | Up to 3  | Unlimited |
| Goals               | Up to 3  | Unlimited |
| Imports / month     | 3        | 20        |
| Reports             | Last 3 months | + Full year, Year-on-year |
| AI assistant        | Limited  | Full      |

Tier checks are enforced server-side via `lib/tier.ts → isPremium(user)`. The `PremiumGate` component handles UI-level upgrade prompts.

---

## Key Conventions

- **No Tailwind in new UI** - use CSS variables (`var(--color-card)`, `var(--color-accent)`) matching the existing inline style pattern
- **Tier logic** - always use `isPremium(user)` from `lib/tier.ts`, never hardcode tier checks
- **AI endpoints** - always wrap with `aiGate()` from `lib/ai-gate.ts`
- **Currency** - read from `user.preferences.currency`, format via `lib/currency.ts`
- **Auth** - session-based via NextAuth; protected routes live under `app/(protected)/`

---

## Deployment

The app is deployed on **Netlify**. Push to `main` to trigger a production build.

Ensure all environment variables above are set in the Netlify dashboard under Site Settings → Environment Variables.
