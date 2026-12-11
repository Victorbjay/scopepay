# ScopePay

AI deal and milestone payment agent built for the **Ilorin Stripe Buildathon 2026 (Track 2 — Agentic Commerce & Payments)**. ScopePay turns messy client briefs into structured multi-currency (`USD` and `NGN`) Stripe Checkout milestones, pauses at an explicit **Human Approval Gate** before creating any payment link, verifies payment state strictly via signed, idempotent Stripe webhooks, and automatically generates declined-payment recovery drafts.

---

## Mandatory Disclosures (Test Mode, Simulated & AI Components)

| Area | Disclosure | Implementation Reference |
| --- | --- | --- |
| **Stripe Test Mode Only** | ScopePay operates strictly in **Stripe Test Mode** targeting account `acct_1TvyxF8l3q18LT8a`. Server-side validation enforces `sk_test_` keys and rejects `sk_live_` keys. No live charges or real money movements occur. | [`src/lib/env.ts`](./src/lib/env.ts), [`src/lib/stripe/client.ts`](./src/lib/stripe/client.ts) |
| **Simulated / Out-of-Scope** | Declined-payment follow-ups are stored in local SQLite (`RecoveryFollowUp`) with `deliveryMode = "SIMULATED_OUTBOX"` and rendered in the in-app **Payment Recovery Timeline**. No live outbound email (SMTP), WhatsApp, or SMS notifications are sent. Live FX conversion (`USD` ↔ `NGN`), Stripe Connect onboarding, and automated payouts are out of scope. | [`src/lib/domain/recovery.ts`](./src/lib/domain/recovery.ts), [`src/components/PaymentRecoveryTimeline.tsx`](./src/components/PaymentRecoveryTimeline.tsx) |
| **AI-Assisted Components** | Client brief parsing and declined-payment recovery drafting use server-side `AI_API_KEY` with strict Zod validation. If AI is unconfigured, times out, or fails validation, recovery falls back to a deterministic decline-code template (`aiGenerated: false`). All pricing totals are computed deterministically server-side in integer minor units (`USD` cents `>= 50`, `NGN` kobo `>= 50000`), and the Human Approval Gate blocks Checkout until explicitly approved. | [`src/lib/ai/parse-brief.ts`](./src/lib/ai/parse-brief.ts), [`src/lib/ai/recovery-draft.ts`](./src/lib/ai/recovery-draft.ts), [`src/lib/pricing.ts`](./src/lib/pricing.ts) |

---

## End-to-End Architecture & Workflow

1. **Workspace Authentication (`/register`, `/login`)**: Scrypt password hashing and HMAC-SHA256 signed `HttpOnly` session cookies backed by Prisma `Session` records protect all workspace pages and API mutations.
2. **AI Brief Intake & Server Pricing (`/dashboard`, `POST /api/deals`)**: Submits raw client briefs to `parseBriefWithAI`, validates structured JSON output with Zod, and computes all milestone amounts and `totalAmountMinor` strictly server-side in integer minor units (ignoring/rejecting client-tampered totals).
3. **Human Approval Gate (`/deals/[dealId]`, `PATCH /api/deals/[dealId]`, `POST /api/deals/[dealId]/approve`)**: New or edited deals remain in `PENDING_APPROVAL` (edits trigger `EDITED_RESET`), blocking Checkout creation (`409`) until the operator reviews the server-computed breakdown and confirms approval in the accessible approval dialog.
4. **Approval-Gated Stripe Checkout (`POST /api/milestones/[milestoneId]/checkout`)**: Creates a Test Mode Stripe Checkout Session only for approved, payable milestones (`UNPAID`, `FAILED`, `EXPIRED`), attaching `{ dealId, milestoneId, userId }` metadata to both the Checkout Session and `payment_intent_data.metadata`.
5. **Signed, Idempotent Webhooks (`POST /api/webhooks/stripe`)**: Reads raw request body text (`runtime = 'nodejs'`), verifies signatures via `stripe.webhooks.constructEvent`, atomically deduplicates `WebhookEvent.stripeEventId`, updates milestone/deal state (`PAID`, `FAILED`, `EXPIRED`, `COMPLETED`), and guards against stale sessions (`isLatestSession`).
6. **Automated Declined-Payment Recovery (`src/lib/domain/recovery.ts`)**: On `payment_intent.payment_failed` or `checkout.session.async_payment_failed`, generates an AI or deterministic template recovery draft, persists `RecoveryFollowUp` (`SIMULATED_OUTBOX`) + `AuditLog` (`RECOVERY_FOLLOWUP_CREATED`), surfaces it in `PaymentRecoveryTimeline`, and enables **Retry Payment Link** on `FAILED` milestones.

---

## Tech Stack

- **Framework:** Next.js 15 (App Router, TypeScript) & Tailwind CSS v4
- **Database:** SQLite with Prisma 6 ([`prisma/schema.prisma`](./prisma/schema.prisma))
- **Payments:** Stripe Node SDK (`stripe`, Test Mode only) & Stripe CLI `v1.56.0`
- **Validation & Testing:** Zod, Vitest, React Testing Library

---

## Environment Variables

Copy [`.env.example`](./.env.example) to `.env.local` (never commit `.env.local`). Secret keys are read strictly on the server and are never exposed via `NEXT_PUBLIC_*` variables or client bundles.

| Variable | Required | Description | Example / Notes |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | SQLite file URL relative to `prisma/schema.prisma` | `"file:./dev.db"` |
| `AUTH_SECRET` | Recommended | HMAC secret for signing session cookies (`>= 16` chars; `>= 32` recommended; ephemeral fallback in dev if omitted) | `"change-in-env-local"` |
| `STRIPE_SECRET_KEY` | Yes (Checkout) | Stripe **Test Mode** secret key (`acct_1TvyxF8l3q18LT8a`). Must start with `sk_test_`; `sk_live_` is rejected. | `"sk_test_..."` |
| `STRIPE_WEBHOOK_SECRET` | Yes (Webhooks) | Stripe webhook signing secret from `stripe listen` or Dashboard | `"whsec_..."` |
| `AI_API_KEY` | Yes (Brief AI) | Server-only LLM API key (auto-detects `AIza` or `AQ.` → Gemini, `sk-ant-` → Anthropic, else OpenAI-compatible). Recovery drafts fall back deterministically if omitted. | `"your-ai-key"` |
| `AI_PROVIDER` | Optional | Explicit provider override: `gemini`, `anthropic`, or `openai` | `"openai"` |
| `AI_MODEL` | Optional | Override default model (`gemini-3.5-flash-lite`, `claude-3-5-haiku-latest`, `gpt-4o-mini`) | `"gpt-4o-mini"` |
| `AI_BASE_URL` | Optional | Custom OpenAI/Gemini/Anthropic HTTP base URL | `"http://127.0.0.1:4000/v1"` |
| `NEXT_PUBLIC_APP_URL` | Optional | Public origin used for Checkout `success_url` / `cancel_url` (defaults to `http://localhost:3000`) | `"http://localhost:3000"` |

---

## Local Setup & Running the App

### Prerequisites

- **Node.js** `v20.18.1` (Node 20+)
- **Stripe CLI** `v1.56.0` authenticated to Test Mode account `acct_1TvyxF8l3q18LT8a`

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure `.env.local`

```bash
cp .env.example .env.local
```

Update `.env.local` with your `STRIPE_SECRET_KEY` (`sk_test_...`), `STRIPE_WEBHOOK_SECRET` (`whsec_...`), `AI_API_KEY`, and `AUTH_SECRET`.

### 3. Apply SQLite Database Migrations

Run Prisma migrations and generate the Prisma client:

```bash
npx prisma migrate deploy
# or via npm script:
npm run db:deploy
```

For local development when creating or iterating on migrations:

```bash
npx prisma migrate dev
# or via npm script:
npm run db:migrate
```

*(Note: ScopePay does not use a database seed script; register your operator account directly via `/register` once the app starts.)*

### 4. Start the Application

Development server:

```bash
npm run dev
```

Or production build & start:

```bash
npm run build
npm run start
```

Open `http://localhost:3000/register` to create your operator account, then navigate to `/dashboard` to submit a client brief.

---

## Testing Stripe Test Mode Checkout & Declined-Payment Recovery

1. **Forward Stripe webhooks locally (Stripe CLI `v1.56.0`):**

   ```bash
   stripe listen --forward-to localhost:3000/api/webhooks/stripe --all-snapshot
   ```

   Copy the printed `whsec_...` signing secret into `.env.local` as `STRIPE_WEBHOOK_SECRET` and restart the server.

2. **Test Checkout & Declined Card Flow:**
   - Create a deal from `/dashboard`, review and approve milestones via the **Human Approval Gate** on `/deals/[dealId]`, and click **Generate Payment Link**.
   - Open the Stripe Checkout URL and test either a successful Test Mode card or a declined Test Mode card (such as Stripe's insufficient funds / declined test cards) to observe `payment_intent.payment_failed`.
   - Alternatively, trigger sample events via the Stripe CLI:

     ```bash
     stripe trigger checkout.session.completed
     stripe trigger payment_intent.payment_failed
     ```

   - Reload `/deals/[dealId]` to inspect the **Payment Recovery Timeline** (`SIMULATED_OUTBOX` badge, decline details, AI or template recovery draft, copy action) and click **Retry Payment Link** on the `FAILED` milestone to issue a new Checkout Session.

---

## Verification Commands

Run the full verification suite from the project root:

```bash
npx prisma validate
npm run typecheck
npm run lint
npm test
npm run build
```
