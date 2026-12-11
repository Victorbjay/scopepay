import fs from 'node:fs/promises';
import path from 'node:path';
import { E2E_ROOT } from './config.mjs';

export const TEST_MANIFEST = [
  // Tier 1 — F01 (5)
  { id: 'T1-F01-01', tier: 1, feature: 'F01', file: 'tests/tier1/f01.test.mjs', title: 'TypeScript check (tsc --noEmit) passes' },
  { id: 'T1-F01-02', tier: 1, feature: 'F01', file: 'tests/tier1/f01.test.mjs', title: 'Next.js production build succeeds' },
  { id: 'T1-F01-03', tier: 1, feature: 'F01', file: 'tests/tier1/f01.test.mjs', title: 'Prisma migrate deploy applies cleanly to isolated SQLite DB' },
  { id: 'T1-F01-04', tier: 1, feature: 'F01', file: 'tests/tier1/f01.test.mjs', title: 'GET /api/health returns 200 JSON with zero secret fields' },
  { id: 'T1-F01-05', tier: 1, feature: 'F01', file: 'tests/tier1/f01.test.mjs', title: '.gitignore and .env.example follow secret hygiene rules' },

  // Tier 1 — F02 (5)
  { id: 'T1-F02-01', tier: 1, feature: 'F02', file: 'tests/tier1/f02.test.mjs', title: 'POST /api/auth/register creates user, sets HttpOnly cookie, omits passwordHash' },
  { id: 'T1-F02-02', tier: 1, feature: 'F02', file: 'tests/tier1/f02.test.mjs', title: 'POST /api/auth/login sets HttpOnly SameSite=Lax session cookie' },
  { id: 'T1-F02-03', tier: 1, feature: 'F02', file: 'tests/tier1/f02.test.mjs', title: 'GET /api/auth/me returns authenticated user without passwordHash' },
  { id: 'T1-F02-04', tier: 1, feature: 'F02', file: 'tests/tier1/f02.test.mjs', title: 'POST /api/auth/logout clears cookie and invalidates session' },
  { id: 'T1-F02-05', tier: 1, feature: 'F02', file: 'tests/tier1/f02.test.mjs', title: 'Playwright login redirects to /dashboard and displays user session' },

  // Tier 1 — F03 (5)
  { id: 'T1-F03-01', tier: 1, feature: 'F03', file: 'tests/tier1/f03.test.mjs', title: '/login and /register render labels, submit buttons, and TestModeBanner' },
  { id: 'T1-F03-02', tier: 1, feature: 'F03', file: 'tests/tier1/f03.test.mjs', title: 'TestModeBanner discloses acct_1TvyxF8l3q18LT8a, Test Mode, AI, and Simulated Outbox' },
  { id: 'T1-F03-03', tier: 1, feature: 'F03', file: 'tests/tier1/f03.test.mjs', title: 'Password input has autocomplete=current-password and permits paste' },
  { id: 'T1-F03-04', tier: 1, feature: 'F03', file: 'tests/tier1/f03.test.mjs', title: 'Navigation between /register and /login succeeds with zero console errors' },
  { id: 'T1-F03-05', tier: 1, feature: 'F03', file: 'tests/tier1/f03.test.mjs', title: 'Authenticated /dashboard renders semantic landmarks and title' },

  // Tier 1 — F04 (5)
  { id: 'T1-F04-01', tier: 1, feature: 'F04', file: 'tests/tier1/f04.test.mjs', title: 'POST /api/deals parses messy USD brief via server AI_API_KEY' },
  { id: 'T1-F04-02', tier: 1, feature: 'F04', file: 'tests/tier1/f04.test.mjs', title: 'POST /api/deals parses messy NGN brief into kobo milestones' },
  { id: 'T1-F04-03', tier: 1, feature: 'F04', file: 'tests/tier1/f04.test.mjs', title: 'POST /api/deals handles optional omitted clientEmail cleanly' },
  { id: 'T1-F04-04', tier: 1, feature: 'F04', file: 'tests/tier1/f04.test.mjs', title: 'POST /api/deals preserves sequenceOrder 1..N across multi-milestone brief' },
  { id: 'T1-F04-05', tier: 1, feature: 'F04', file: 'tests/tier1/f04.test.mjs', title: 'POST /api/deals without preferredCurrency defaults cleanly' },

  // Tier 1 — F05 (5)
  { id: 'T1-F05-01', tier: 1, feature: 'F05', file: 'tests/tier1/f05.test.mjs', title: 'Server converts USD decimal amounts to exact cents and totalAmountMinor' },
  { id: 'T1-F05-02', tier: 1, feature: 'F05', file: 'tests/tier1/f05.test.mjs', title: 'Server converts NGN decimal amounts to exact kobo and totalAmountMinor' },
  { id: 'T1-F05-03', tier: 1, feature: 'F05', file: 'tests/tier1/f05.test.mjs', title: 'GET /api/deals and GET /api/deals/[id] totalAmountMinor equals milestone sum' },
  { id: 'T1-F05-04', tier: 1, feature: 'F05', file: 'tests/tier1/f05.test.mjs', title: 'PATCH /api/deals/[id] recomputes totalAmountMinor server-side' },
  { id: 'T1-F05-05', tier: 1, feature: 'F05', file: 'tests/tier1/f05.test.mjs', title: 'UI formats USD ($) and NGN (₦) totals cleanly from minor units' },

  // Tier 1 — F06 (5)
  { id: 'T1-F06-01', tier: 1, feature: 'F06', file: 'tests/tier1/f06.test.mjs', title: 'Newly created deal and milestones start in PENDING_APPROVAL' },
  { id: 'T1-F06-02', tier: 1, feature: 'F06', file: 'tests/tier1/f06.test.mjs', title: 'POST /api/deals/[id]/approve with confirmGate=true transitions to APPROVED' },
  { id: 'T1-F06-03', tier: 1, feature: 'F06', file: 'tests/tier1/f06.test.mjs', title: 'GET /api/deals/[id] includes ApprovalEvent audit snapshot and notes' },
  { id: 'T1-F06-04', tier: 1, feature: 'F06', file: 'tests/tier1/f06.test.mjs', title: 'PATCH /api/deals/[id] after approval resets to PENDING_APPROVAL (EDITED_RESET)' },
  { id: 'T1-F06-05', tier: 1, feature: 'F06', file: 'tests/tier1/f06.test.mjs', title: 'Playwright ApprovalGateDialog opens modally and unlocks Checkout CTA on confirm' },

  // Tier 1 — F07 (5)
  { id: 'T1-F07-01', tier: 1, feature: 'F07', file: 'tests/tier1/f07.test.mjs', title: 'POST /api/milestones/[id]/checkout creates USD Checkout Session' },
  { id: 'T1-F07-02', tier: 1, feature: 'F07', file: 'tests/tier1/f07.test.mjs', title: 'POST /api/milestones/[id]/checkout sends ngn currency & kobo unit_amount' },
  { id: 'T1-F07-03', tier: 1, feature: 'F07', file: 'tests/tier1/f07.test.mjs', title: 'Checkout Session includes dealId/milestoneId/userId in session and payment_intent metadata' },
  { id: 'T1-F07-04', tier: 1, feature: 'F07', file: 'tests/tier1/f07.test.mjs', title: 'Checkout sends Bearer sk_test_... Authorization and non-empty Idempotency-Key' },
  { id: 'T1-F07-05', tier: 1, feature: 'F07', file: 'tests/tier1/f07.test.mjs', title: 'Playwright Create Test Checkout Link displays checkoutUrl & CHECKOUT_CREATED' },

  // Tier 1 — F08 (5)
  { id: 'T1-F08-01', tier: 1, feature: 'F08', file: 'tests/tier1/f08.test.mjs', title: 'Signed checkout.session.completed (paid) transitions milestone to PAID' },
  { id: 'T1-F08-02', tier: 1, feature: 'F08', file: 'tests/tier1/f08.test.mjs', title: 'Signed checkout.session.async_payment_succeeded transitions milestone to PAID' },
  { id: 'T1-F08-03', tier: 1, feature: 'F08', file: 'tests/tier1/f08.test.mjs', title: 'Signed checkout.session.expired transitions milestone to EXPIRED' },
  { id: 'T1-F08-04', tier: 1, feature: 'F08', file: 'tests/tier1/f08.test.mjs', title: 'Duplicate signed stripeEventId delivery is deduplicated idempotently (200)' },
  { id: 'T1-F08-05', tier: 1, feature: 'F08', file: 'tests/tier1/f08.test.mjs', title: 'Signed unrelated event (customer.created) returns 200 IGNORED safely' },

  // Tier 1 — F09 (5)
  { id: 'T1-F09-01', tier: 1, feature: 'F09', file: 'tests/tier1/f09.test.mjs', title: 'Signed payment_intent.payment_failed sets FAILED & creates SIMULATED_OUTBOX recovery' },
  { id: 'T1-F09-02', tier: 1, feature: 'F09', file: 'tests/tier1/f09.test.mjs', title: 'Signed checkout.session.async_payment_failed sets FAILED & creates recovery' },
  { id: 'T1-F09-03', tier: 1, feature: 'F09', file: 'tests/tier1/f09.test.mjs', title: 'GET /api/deals/[id] exposes recovery draftSubject, draftBody, suggestedAction, SIMULATED_OUTBOX' },
  { id: 'T1-F09-04', tier: 1, feature: 'F09', file: 'tests/tier1/f09.test.mjs', title: 'POST /api/milestones/[id]/checkout retries FAILED approved milestone cleanly' },
  { id: 'T1-F09-05', tier: 1, feature: 'F09', file: 'tests/tier1/f09.test.mjs', title: 'Playwright PaymentRecoveryTimeline displays failure reason, draft, Simulated Outbox, retry button' },

  // Tier 1 — F10 (5)
  { id: 'T1-F10-01', tier: 1, feature: 'F10', file: 'tests/tier1/f10.test.mjs', title: 'README.md exists and discloses Test Mode account acct_1TvyxF8l3q18LT8a' },
  { id: 'T1-F10-02', tier: 1, feature: 'F10', file: 'tests/tier1/f10.test.mjs', title: 'README.md discloses simulated outbox and AI-assisted components' },
  { id: 'T1-F10-03', tier: 1, feature: 'F10', file: 'tests/tier1/f10.test.mjs', title: 'README.md documents .env.local, prisma migrate, build/dev, and stripe listen commands' },
  { id: 'T1-F10-04', tier: 1, feature: 'F10', file: 'tests/tier1/f10.test.mjs', title: 'Deal detail page has zero horizontal overflow at 375x812 and 1280x800' },
  { id: 'T1-F10-05', tier: 1, feature: 'F10', file: 'tests/tier1/f10.test.mjs', title: 'StatusBadge elements convey state via visible text and SVG icon' },

  // Tier 2 — F01 (5)
  { id: 'T2-F01-01', tier: 2, feature: 'F01', file: 'tests/tier2/f01.test.mjs', title: 'src/components/ and use-client files contain zero server secret references' },
  { id: 'T2-F01-02', tier: 2, feature: 'F01', file: 'tests/tier2/f01.test.mjs', title: '.next/static/ JS bundles contain zero injected secret values' },
  { id: 'T2-F01-03', tier: 2, feature: 'F01', file: 'tests/tier2/f01.test.mjs', title: 'git ls-files tracks no .env.local, *.db, or .next/ artifacts' },
  { id: 'T2-F01-04', tier: 2, feature: 'F01', file: 'tests/tier2/f01.test.mjs', title: '.env.example contains zero real secret tokens' },
  { id: 'T2-F01-05', tier: 2, feature: 'F01', file: 'tests/tier2/f01.test.mjs', title: 'API 400/500 error responses never leak stack traces or secret strings' },

  // Tier 2 — F02 (5)
  { id: 'T2-F02-01', tier: 2, feature: 'F02', file: 'tests/tier2/f02.test.mjs', title: 'Unauthenticated API requests to protected routes all return 401' },
  { id: 'T2-F02-02', tier: 2, feature: 'F02', file: 'tests/tier2/f02.test.mjs', title: 'Unauthenticated browser visits to /dashboard and /deals/x redirect to /login' },
  { id: 'T2-F02-03', tier: 2, feature: 'F02', file: 'tests/tier2/f02.test.mjs', title: 'Duplicate email registration returns 409/400 without leaking user info' },
  { id: 'T2-F02-04', tier: 2, feature: 'F02', file: 'tests/tier2/f02.test.mjs', title: 'Wrong password, malformed email, and tampered session cookie are rejected' },
  { id: 'T2-F02-05', tier: 2, feature: 'F02', file: 'tests/tier2/f02.test.mjs', title: 'Cross-tenant User B access to User A deals/approve/checkout is rejected (403/404)' },

  // Tier 2 — F03 (5)
  { id: 'T2-F03-01', tier: 2, feature: 'F03', file: 'tests/tier2/f03.test.mjs', title: 'Invalid /login submission displays role=alert and preserves email input' },
  { id: 'T2-F03-02', tier: 2, feature: 'F03', file: 'tests/tier2/f03.test.mjs', title: 'Short/invalid /register password shows role=alert and stays on /register' },
  { id: 'T2-F03-03', tier: 2, feature: 'F03', file: 'tests/tier2/f03.test.mjs', title: 'Visiting /deals/non-existent-id renders graceful not-found state' },
  { id: 'T2-F03-04', tier: 2, feature: 'F03', file: 'tests/tier2/f03.test.mjs', title: '/login and /register have zero horizontal overflow at 375px viewport' },
  { id: 'T2-F03-05', tier: 2, feature: 'F03', file: 'tests/tier2/f03.test.mjs', title: 'Rapid double-click on login submit disables button safely without crash' },

  // Tier 2 — F04 (5)
  { id: 'T2-F04-01', tier: 2, feature: 'F04', file: 'tests/tier2/f04.test.mjs', title: 'Empty, whitespace, or <10-char rawBrief rejected (400/422) without AI call' },
  { id: 'T2-F04-02', tier: 2, feature: 'F04', file: 'tests/tier2/f04.test.mjs', title: 'Oversized rawBrief (>25,000 chars) rejected cleanly' },
  { id: 'T2-F04-03', tier: 2, feature: 'F04', file: 'tests/tier2/f04.test.mjs', title: 'Unsupported preferredCurrency EUR rejected (400/422)' },
  { id: 'T2-F04-04', tier: 2, feature: 'F04', file: 'tests/tier2/f04.test.mjs', title: 'Malformed AI JSON response fails cleanly with zero partial deal persisted' },
  { id: 'T2-F04-05', tier: 2, feature: 'F04', file: 'tests/tier2/f04.test.mjs', title: 'AI 500 or timeout returns clean 502/503/504 JSON error without crashing server' },

  // Tier 2 — F05 (6)
  { id: 'T2-F05-01', tier: 2, feature: 'F05', file: 'tests/tier2/f05.test.mjs', title: 'USD minimum boundary: 49 cents rejected, 50 cents accepted' },
  { id: 'T2-F05-02', tier: 2, feature: 'F05', file: 'tests/tier2/f05.test.mjs', title: 'NGN minimum boundary: 49999 kobo rejected, 50000 kobo accepted' },
  { id: 'T2-F05-03', tier: 2, feature: 'F05', file: 'tests/tier2/f05.test.mjs', title: 'Tampered totalAmountMinor/amountMinor on POST /api/deals rejected or ignored' },
  { id: 'T2-F05-04', tier: 2, feature: 'F05', file: 'tests/tier2/f05.test.mjs', title: 'Tampered/negative/float amountMinor on PATCH /api/deals/[id] rejected' },
  { id: 'T2-F05-05', tier: 2, feature: 'F05', file: 'tests/tier2/f05.test.mjs', title: 'Tampered amountMinor/currency on POST checkout rejected or ignored' },
  { id: 'T2-F05-06', tier: 2, feature: 'F05', file: 'tests/tier2/f05.test.mjs', title: 'Floating-point edge values (19.99, 0.57, 33.33*2+33.34) convert with zero IEEE-754 drift' },

  // Tier 2 — F06 (5)
  { id: 'T2-F06-01', tier: 2, feature: 'F06', file: 'tests/tier2/f06.test.mjs', title: 'POST approve with confirmGate=false or {} rejected; remains PENDING_APPROVAL' },
  { id: 'T2-F06-02', tier: 2, feature: 'F06', file: 'tests/tier2/f06.test.mjs', title: 'PATCH /api/deals/[id] cannot bypass approval gate with approvalStatus=APPROVED' },
  { id: 'T2-F06-03', tier: 2, feature: 'F06', file: 'tests/tier2/f06.test.mjs', title: 'PATCH editing approved milestone resets deal & milestone to PENDING_APPROVAL' },
  { id: 'T2-F06-04', tier: 2, feature: 'F06', file: 'tests/tier2/f06.test.mjs', title: 'POST approve with foreign/invalid milestoneIds rejected without modifying foreign deals' },
  { id: 'T2-F06-05', tier: 2, feature: 'F06', file: 'tests/tier2/f06.test.mjs', title: 'Pressing Escape closes ApprovalGateDialog without approving' },

  // Tier 2 — F07 (5)
  { id: 'T2-F07-01', tier: 2, feature: 'F07', file: 'tests/tier2/f07.test.mjs', title: 'Checkout on PENDING_APPROVAL milestone returns 409 and calls Stripe zero times' },
  { id: 'T2-F07-02', tier: 2, feature: 'F07', file: 'tests/tier2/f07.test.mjs', title: 'Checkout on already-PAID milestone returns 409 and calls Stripe zero times' },
  { id: 'T2-F07-03', tier: 2, feature: 'F07', file: 'tests/tier2/f07.test.mjs', title: 'Checkout after edit-reset returns 409 until re-approved' },
  { id: 'T2-F07-04', tier: 2, feature: 'F07', file: 'tests/tier2/f07.test.mjs', title: 'Server configured with sk_live_ key refuses checkout and makes zero Stripe requests' },
  { id: 'T2-F07-05', tier: 2, feature: 'F07', file: 'tests/tier2/f07.test.mjs', title: 'Stub Stripe 500 error returns 5xx without marking CHECKOUT_CREATED or PAID' },

  // Tier 2 — F08 (5)
  { id: 'T2-F08-01', tier: 2, feature: 'F08', file: 'tests/tier2/f08.test.mjs', title: 'Webhook without stripe-signature header returns 400' },
  { id: 'T2-F08-02', tier: 2, feature: 'F08', file: 'tests/tier2/f08.test.mjs', title: 'Webhook with forged stripe-signature returns 400' },
  { id: 'T2-F08-03', tier: 2, feature: 'F08', file: 'tests/tier2/f08.test.mjs', title: 'Webhook with 1-byte mutated raw body after signing returns 400' },
  { id: 'T2-F08-04', tier: 2, feature: 'F08', file: 'tests/tier2/f08.test.mjs', title: 'Webhook with stale timestamp (>5 min) or malformed JSON returns 400' },
  { id: 'T2-F08-05', tier: 2, feature: 'F08', file: 'tests/tier2/f08.test.mjs', title: 'checkout.session.completed with payment_status=unpaid does not mark PAID' },

  // Tier 2 — F09 (5)
  { id: 'T2-F09-01', tier: 2, feature: 'F09', file: 'tests/tier2/f09.test.mjs', title: 'payment_intent.payment_failed when AI is down still returns 200 with deterministic fallback recovery' },
  { id: 'T2-F09-02', tier: 2, feature: 'F09', file: 'tests/tier2/f09.test.mjs', title: 'Duplicate payment_intent.payment_failed stripeEventId creates zero duplicate RecoveryFollowUp rows' },
  { id: 'T2-F09-03', tier: 2, feature: 'F09', file: 'tests/tier2/f09.test.mjs', title: 'payment_intent.payment_failed without last_payment_error falls back gracefully' },
  { id: 'T2-F09-04', tier: 2, feature: 'F09', file: 'tests/tier2/f09.test.mjs', title: 'payment_intent.payment_failed with unknown milestoneId returns 200 IGNORED' },
  { id: 'T2-F09-05', tier: 2, feature: 'F09', file: 'tests/tier2/f09.test.mjs', title: 'payment_intent.payment_failed for already-PAID milestone preserves PAID state' },

  // Tier 2 — F10 (5)
  { id: 'T2-F10-01', tier: 2, feature: 'F10', file: 'tests/tier2/f10.test.mjs', title: 'README.md has zero TODO/TBD placeholders or broken relative links' },
  { id: 'T2-F10-02', tier: 2, feature: 'F10', file: 'tests/tier2/f10.test.mjs', title: 'README.md contains zero real secret tokens' },
  { id: 'T2-F10-03', tier: 2, feature: 'F10', file: 'tests/tier2/f10.test.mjs', title: 'Keyboard Tab/Escape navigation inside ApprovalGateDialog returns focus to opener' },
  { id: 'T2-F10-04', tier: 2, feature: 'F10', file: 'tests/tier2/f10.test.mjs', title: 'Zero uncaught pageerror exceptions and zero 5xx responses across pages' },
  { id: 'T2-F10-05', tier: 2, feature: 'F10', file: 'tests/tier2/f10.test.mjs', title: 'Auth cookies have HttpOnly and JSON API routes return application/json' },

  // Tier 3 — Cross-Feature Pairwise (14)
  { id: 'T3-01', tier: 3, feature: 'CROSS', file: 'tests/tier3/cross-feature.test.mjs', title: 'Auth + AI + Pricing (USD) brief-to-deal persistence' },
  { id: 'T3-02', tier: 3, feature: 'CROSS', file: 'tests/tier3/cross-feature.test.mjs', title: 'Auth + AI + Pricing (NGN) brief-to-deal kobo validation' },
  { id: 'T3-03', tier: 3, feature: 'CROSS', file: 'tests/tier3/cross-feature.test.mjs', title: 'Tamper protection + Approval gate + Checkout session real server total' },
  { id: 'T3-04', tier: 3, feature: 'CROSS', file: 'tests/tier3/cross-feature.test.mjs', title: 'Approve -> Edit-Reset -> 409 Checkout Re-Block -> Re-Approve -> Checkout' },
  { id: 'T3-05', tier: 3, feature: 'CROSS', file: 'tests/tier3/cross-feature.test.mjs', title: 'Checkout -> Webhook PAID -> Second Checkout Blocked (409)' },
  { id: 'T3-06', tier: 3, feature: 'CROSS', file: 'tests/tier3/cross-feature.test.mjs', title: 'Checkout -> Duplicate Failed Webhook -> Exactly One RecoveryFollowUp' },
  { id: 'T3-07', tier: 3, feature: 'CROSS', file: 'tests/tier3/cross-feature.test.mjs', title: 'Payment Failed -> AI Recovery -> Retry Checkout -> Paid' },
  { id: 'T3-08', tier: 3, feature: 'CROSS', file: 'tests/tier3/cross-feature.test.mjs', title: 'Session Expired -> Retry -> async_payment_failed -> Retry -> async_payment_succeeded' },
  { id: 'T3-09', tier: 3, feature: 'CROSS', file: 'tests/tier3/cross-feature.test.mjs', title: 'Partial Milestone Approval -> Selective Checkout Enforcement' },
  { id: 'T3-10', tier: 3, feature: 'CROSS', file: 'tests/tier3/cross-feature.test.mjs', title: 'Multi-user tenant isolation across deals, approval, checkout, and recovery' },
  { id: 'T3-11', tier: 3, feature: 'CROSS', file: 'tests/tier3/cross-feature.test.mjs', title: 'Production build + TestModeBanner + zero secrets in .next/static/' },
  { id: 'T3-12', tier: 3, feature: 'CROSS', file: 'tests/tier3/cross-feature.test.mjs', title: 'Signed webhook pricing integrity independent of client query params' },
  { id: 'T3-13', tier: 3, feature: 'CROSS', file: 'tests/tier3/cross-feature.test.mjs', title: 'AI outage isolation: brief creation fails cleanly while webhook recovery falls back' },
  { id: 'T3-14', tier: 3, feature: 'CROSS', file: 'tests/tier3/cross-feature.test.mjs', title: 'Full chronological audit trail across CREATED/EDITED_RESET/APPROVED/FAILED/RECOVERY/PAID' },

  // Tier 4 — Real-World Playwright Chromium Workflows (6)
  { id: 'T4-01', tier: 4, feature: 'E2E', file: 'tests/tier4/scenarios.test.mjs', title: 'Agency USD brief-to-paid full browser journey' },
  { id: 'T4-02', tier: 4, feature: 'E2E', file: 'tests/tier4/scenarios.test.mjs', title: 'Nigerian freelancer NGN brief-to-paid async browser workflow' },
  { id: 'T4-03', tier: 4, feature: 'E2E', file: 'tests/tier4/scenarios.test.mjs', title: 'Scope creep edit-after-approval re-gate browser workflow' },
  { id: 'T4-04', tier: 4, feature: 'E2E', file: 'tests/tier4/scenarios.test.mjs', title: 'Declined card -> automated recovery -> retry checkout -> paid workflow' },
  { id: 'T4-05', tier: 4, feature: 'E2E', file: 'tests/tier4/scenarios.test.mjs', title: 'Multi-milestone partial payment, expired session retry & deal completion' },
  { id: 'T4-06', tier: 4, feature: 'E2E', file: 'tests/tier4/scenarios.test.mjs', title: 'Multi-tenant isolation & client tamper defense in browser' },
];

export function getManifestSummary() {
  const byTier = { 1: [], 2: [], 3: [], 4: [] };
  const byFeatureTier1 = {};
  const byFeatureTier2 = {};

  for (const entry of TEST_MANIFEST) {
    byTier[entry.tier].push(entry);
    if (entry.tier === 1) {
      byFeatureTier1[entry.feature] = (byFeatureTier1[entry.feature] || 0) + 1;
    } else if (entry.tier === 2) {
      byFeatureTier2[entry.feature] = (byFeatureTier2[entry.feature] || 0) + 1;
    }
  }

  return {
    total: TEST_MANIFEST.length,
    counts: {
      tier1: byTier[1].length,
      tier2: byTier[2].length,
      tier3: byTier[3].length,
      tier4: byTier[4].length,
    },
    byFeatureTier1,
    byFeatureTier2,
  };
}

export async function validateRegistryAndFiles(e2eRoot = E2E_ROOT) {
  const errors = [];
  const summary = getManifestSummary();

  if (summary.counts.tier1 < 50) errors.push(`Tier 1 count ${summary.counts.tier1} < 50`);
  if (summary.counts.tier2 < 50) errors.push(`Tier 2 count ${summary.counts.tier2} < 50`);
  if (summary.counts.tier3 < 10) errors.push(`Tier 3 count ${summary.counts.tier3} < 10`);
  if (summary.counts.tier4 < 5) errors.push(`Tier 4 count ${summary.counts.tier4} < 5`);

  for (let i = 1; i <= 10; i++) {
    const f = `F${String(i).padStart(2, '0')}`;
    if ((summary.byFeatureTier1[f] || 0) < 5) {
      errors.push(`Tier 1 feature ${f} count < 5`);
    }
    if ((summary.byFeatureTier2[f] || 0) < 5) {
      errors.push(`Tier 2 feature ${f} count < 5`);
    }
  }

  const fileCache = new Map();
  const seenIds = new Set();

  for (const entry of TEST_MANIFEST) {
    if (seenIds.has(entry.id)) {
      errors.push(`Duplicate test ID in manifest: ${entry.id}`);
    }
    seenIds.add(entry.id);

    const absFile = path.join(e2eRoot, entry.file);
    let content = fileCache.get(absFile);
    if (content === undefined) {
      try {
        content = await fs.readFile(absFile, 'utf8');
        fileCache.set(absFile, content);
      } catch {
        errors.push(`Missing test file for ${entry.id}: ${entry.file}`);
        continue;
      }
    }

    if (!content.includes(entry.id)) {
      errors.push(`Test file ${entry.file} does not define test ID ${entry.id}`);
    }
  }

  // Also scan test files for any unregistered T[1-4]-... IDs
  const idRegex = /\b(T[12]-F\d{2}-\d{2}|T[34]-\d{2})\b/g;
  for (const [absFile, content] of fileCache.entries()) {
    let m;
    while ((m = idRegex.exec(content)) !== null) {
      if (!seenIds.has(m[1])) {
        errors.push(`Unregistered test ID ${m[1]} found in ${path.relative(e2eRoot, absFile)}`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    summary,
  };
}
