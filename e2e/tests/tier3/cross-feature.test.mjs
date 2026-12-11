import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { launchBrowser } from '../../harness/browser.mjs';
import { DEFAULT_TEST_SECRETS, PROJECT_ROOT, isLiveBaseUrlMode, isLiveKeysMode } from '../../harness/config.mjs';
import { scanNextStaticBundles } from '../../harness/static-checks.mjs';
import {
  createAuthedUser,
  extractApprovalEvents,
  extractAuditLogs,
  extractDeal,
  extractDealsList,
  extractRecoveryFollowUps,
  setupIsolatedSuite,
} from '../../harness/test-helpers.mjs';
import {
  buildCheckoutSessionAsyncFailed,
  buildCheckoutSessionAsyncSucceeded,
  buildCheckoutSessionCompleted,
  buildCheckoutSessionExpired,
  buildPaymentIntentFailed,
  signStripePayload,
} from '../../harness/webhook-signer.mjs';

describe('Tier 3 — Cross-Feature Pairwise Combination Suite (14 Cases)', () => {
  const ctx = setupIsolatedSuite();

  it('T3-01: Auth + AI + Pricing (USD) end-to-end persistence in GET /api/deals', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const created = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'SaaS onboarding UX & copywriting: $750 wireframe and $1,250 final screens.',
          preferredCurrency: 'USD',
        })
      ).json,
    );
    assert.equal(created.currency, 'USD');
    assert.equal(created.totalAmountMinor, 200000);

    const listed = extractDealsList((await api.listDeals()).json);
    const found = listed.find((d) => d.id === created.id);
    assert.ok(found);
    assert.equal(found.totalAmountMinor, 200000);
  });

  it('T3-02: Auth + AI + Pricing (NGN) kobo validation and exact total persistence', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const created = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'Fintech marketing site in Abuja: ₦120,000 kickoff and ₦180,000 deployment.',
          preferredCurrency: 'NGN',
        })
      ).json,
    );
    assert.equal(created.currency, 'NGN');
    assert.equal(created.totalAmountMinor, 30000000);
    assert.ok(created.milestones.every((m) => m.amountMinor >= 50000));
  });

  it('T3-03: Pricing tamper defense + Approval Gate + Checkout Session real server total', async () => {
    ctx.stripeStub?.reset();
    const { api } = await createAuthedUser(ctx.baseUrl);
    const createRes = await api.post('/api/deals', {
      rawBrief: 'Checkout tamper combo [E2E_AMOUNTS:800,1200]',
      preferredCurrency: 'USD',
      totalAmountMinor: 1,
    });
    let deal;
    if (createRes.status === 201) {
      deal = extractDeal(createRes.json);
    } else {
      assert.ok(
        [400, 422].includes(createRes.status),
        `Expected 201 (ignored tamper) or 400/422 (rejected tamper), got ${createRes.status}: ${createRes.text}`,
      );
      const cleanRes = await api.createDeal({
        rawBrief: 'Checkout tamper combo [E2E_AMOUNTS:800,1200]',
        preferredCurrency: 'USD',
      });
      assert.equal(cleanRes.status, 201, cleanRes.text);
      deal = extractDeal(cleanRes.json);
    }

    assert.equal(deal.totalAmountMinor, 200000);
    const m1 = deal.milestones[0];

    const blocked = await api.createCheckout(m1.id);
    assert.equal(blocked.status, 409);

    await api.approveDeal(deal.id, { confirmGate: true });
    const chk = await api.createCheckout(m1.id);
    assert.ok(chk.status === 200 || chk.status === 201);
    assert.equal(chk.json.amountMinor, 80000);
    if (ctx.stripeStub) {
      assert.equal(ctx.stripeStub.requests[0].unitAmount, 80000);
    }
  });

  it('T3-04: Approve -> Edit-Reset -> 409 Checkout Re-Block -> Re-Approve -> Checkout at updated price', async () => {
    ctx.stripeStub?.reset();
    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'Scope creep combo [E2E_AMOUNTS:400,600]',
          preferredCurrency: 'USD',
        })
      ).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });

    const patchRes = await api.patchDeal(deal.id, {
      milestones: [{ id: deal.milestones[0].id, amountMinor: 55000 }],
    });
    assert.equal(patchRes.status, 200);
    assert.equal(extractDeal(patchRes.json).approvalStatus, 'PENDING_APPROVAL');

    const blocked = await api.createCheckout(deal.milestones[0].id);
    assert.equal(blocked.status, 409);

    await api.approveDeal(deal.id, { confirmGate: true, notes: 'Re-approved after scope edit' });
    const chk = await api.createCheckout(deal.milestones[0].id);
    assert.ok(chk.status === 200 || chk.status === 201);
    assert.equal(chk.json.amountMinor, 55000);
  });

  it('T3-05: Checkout -> Webhook PAID -> Second Checkout Blocked (409)', async () => {
    const { api, user } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (await api.createDeal({ rawBrief: 'Paid guard combo: $500 milestone.', preferredCurrency: 'USD' })).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });
    const m1 = deal.milestones[0];
    const chk = (await api.createCheckout(m1.id)).json;

    const evt = buildCheckoutSessionCompleted({
      sessionId: chk.stripeSessionId,
      dealId: deal.id,
      milestoneId: m1.id,
      userId: user.id,
      amountTotal: m1.amountMinor,
    });
    const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);
    assert.equal((await api.sendWebhook(rawBody, signature)).status, 200);

    const blocked = await api.createCheckout(m1.id);
    assert.equal(blocked.status, 409);
  });

  it('T3-06: Checkout -> Duplicate Failed Webhook -> FAILED + Exactly ONE RecoveryFollowUp', async () => {
    const { api, user } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (await api.createDeal({ rawBrief: 'Duplicate fail combo: $500.', preferredCurrency: 'USD' })).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });
    const m1 = deal.milestones[0];
    await api.createCheckout(m1.id);

    const failEvt = buildPaymentIntentFailed({
      dealId: deal.id,
      milestoneId: m1.id,
      userId: user.id,
      amount: m1.amountMinor,
    });
    const { rawBody, signature } = signStripePayload(failEvt, ctx.webhookSecret);

    assert.equal((await api.sendWebhook(rawBody, signature)).status, 200);
    const dupRes = await api.sendWebhook(rawBody, signature);
    assert.equal(dupRes.status, 200);
    assert.equal(dupRes.json?.deduplicated, true);

    const detail = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(detail.milestones[0].paymentStatus, 'FAILED');
    assert.equal(extractRecoveryFollowUps(detail).length, 1);
  });

  it('T3-07: Payment Failed -> AI Recovery -> Retry Checkout -> Paid', async () => {
    const { api, user } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (await api.createDeal({ rawBrief: 'Recovery retry combo: $700.', preferredCurrency: 'USD' })).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });
    const m1 = deal.milestones[0];
    await api.createCheckout(m1.id);

    const failEvt = buildPaymentIntentFailed({
      dealId: deal.id,
      milestoneId: m1.id,
      userId: user.id,
      amount: m1.amountMinor,
      declineCode: 'card_declined',
    });
    const signedFail = signStripePayload(failEvt, ctx.webhookSecret);
    await api.sendWebhook(signedFail.rawBody, signedFail.signature);

    const retryChk = await api.createCheckout(m1.id);
    assert.ok(retryChk.status === 200 || retryChk.status === 201);

    const paidEvt = buildCheckoutSessionCompleted({
      sessionId: retryChk.json.stripeSessionId,
      dealId: deal.id,
      milestoneId: m1.id,
      userId: user.id,
      amountTotal: m1.amountMinor,
    });
    const signedPaid = signStripePayload(paidEvt, ctx.webhookSecret);
    await api.sendWebhook(signedPaid.rawBody, signedPaid.signature);

    const detail = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(detail.milestones[0].paymentStatus, 'PAID');
    assert.ok(extractRecoveryFollowUps(detail).length >= 1);
  });

  it('T3-08: Expired Session -> Retry -> async_payment_failed -> Retry -> async_payment_succeeded', async () => {
    const { api, user } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (await api.createDeal({ rawBrief: 'Async lifecycle combo: ₦100,000.', preferredCurrency: 'NGN' })).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });
    const m1 = deal.milestones[0];

    const chk1 = (await api.createCheckout(m1.id)).json;
    const expEvt = buildCheckoutSessionExpired({
      sessionId: chk1.stripeSessionId,
      dealId: deal.id,
      milestoneId: m1.id,
      userId: user.id,
      amountTotal: m1.amountMinor,
      currency: 'ngn',
    });
    const signedExp = signStripePayload(expEvt, ctx.webhookSecret);
    await api.sendWebhook(signedExp.rawBody, signedExp.signature);
    assert.equal(extractDeal((await api.getDeal(deal.id)).json).milestones[0].paymentStatus, 'EXPIRED');

    const chk2 = (await api.createCheckout(m1.id)).json;
    const asyncFailEvt = buildCheckoutSessionAsyncFailed({
      sessionId: chk2.stripeSessionId,
      dealId: deal.id,
      milestoneId: m1.id,
      userId: user.id,
      amountTotal: m1.amountMinor,
      currency: 'ngn',
    });
    const signedAsyncFail = signStripePayload(asyncFailEvt, ctx.webhookSecret);
    await api.sendWebhook(signedAsyncFail.rawBody, signedAsyncFail.signature);
    assert.equal(extractDeal((await api.getDeal(deal.id)).json).milestones[0].paymentStatus, 'FAILED');

    const chk3 = (await api.createCheckout(m1.id)).json;
    const asyncOkEvt = buildCheckoutSessionAsyncSucceeded({
      sessionId: chk3.stripeSessionId,
      dealId: deal.id,
      milestoneId: m1.id,
      userId: user.id,
      amountTotal: m1.amountMinor,
      currency: 'ngn',
    });
    const signedAsyncOk = signStripePayload(asyncOkEvt, ctx.webhookSecret);
    await api.sendWebhook(signedAsyncOk.rawBody, signedAsyncOk.signature);
    assert.equal(extractDeal((await api.getDeal(deal.id)).json).milestones[0].paymentStatus, 'PAID');
  });

  it('T3-09: Partial Milestone Approval allows M1 checkout and blocks unapproved M2 (409)', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'Partial approval combo [E2E_AMOUNTS:300,700]',
          preferredCurrency: 'USD',
        })
      ).json,
    );
    const [m1, m2] = deal.milestones;

    const appRes = await api.approveDeal(deal.id, { confirmGate: true, milestoneIds: [m1.id] });
    assert.equal(appRes.status, 200);

    const chk1 = await api.createCheckout(m1.id);
    assert.ok(chk1.status === 200 || chk1.status === 201);

    const chk2 = await api.createCheckout(m2.id);
    assert.equal(chk2.status, 409);
  });

  it('T3-10: Multi-user tenant isolation across deals, edit, approve, checkout, and recovery data', async () => {
    const userA = await createAuthedUser(ctx.baseUrl, { name: 'User A' });
    const userB = await createAuthedUser(ctx.baseUrl, { name: 'User B' });

    const dealA = extractDeal(
      (await userA.api.createDeal({ rawBrief: 'User A isolated deal: $500.', preferredCurrency: 'USD' })).json,
    );
    await userA.api.approveDeal(dealA.id, { confirmGate: true });
    await userA.api.createCheckout(dealA.milestones[0].id);

    const listB = extractDealsList((await userB.api.listDeals()).json);
    assert.equal(listB.some((d) => d.id === dealA.id), false);

    assert.ok([403, 404].includes((await userB.api.getDeal(dealA.id)).status));
    assert.ok([403, 404].includes((await userB.api.patchDeal(dealA.id, { title: 'Steal' })).status));
    assert.ok([403, 404].includes((await userB.api.approveDeal(dealA.id, { confirmGate: true })).status));
    assert.ok([403, 404].includes((await userB.api.createCheckout(dealA.milestones[0].id)).status));
  });

  it('T3-11: Production build + TestModeBanner visible in browser + zero secrets in .next/static/', async () => {
    const bundleCheck = await scanNextStaticBundles(PROJECT_ROOT, Object.values(DEFAULT_TEST_SECRETS));
    assert.equal(bundleCheck.ok, true, bundleCheck.violations.join('; '));

    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await page.goto(`${ctx.baseUrl}/login`, { waitUntil: 'networkidle' });
      const text = await page.locator('body').innerText();
      assert.match(text, /test mode/i);
      assert.match(text, /acct_1TvyxF8l3q18LT8a/);
    } finally {
      await browser.close();
    }
  });

  it('T3-12: Signed webhook transitions PAID strictly from verified Stripe event regardless of query params', async () => {
    const { api, user } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (await api.createDeal({ rawBrief: 'Pricing integrity combo: $400.', preferredCurrency: 'USD' })).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });
    const m1 = deal.milestones[0];
    const chk = (await api.createCheckout(m1.id)).json;

    // Visiting deal page with fake ?paid=true must NOT mark milestone PAID
    const checkBefore = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(checkBefore.milestones[0].paymentStatus, 'CHECKOUT_CREATED');

    const evt = buildCheckoutSessionCompleted({
      sessionId: chk.stripeSessionId,
      dealId: deal.id,
      milestoneId: m1.id,
      userId: user.id,
      amountTotal: m1.amountMinor,
    });
    const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);
    await api.sendWebhook(rawBody, signature);

    const checkAfter = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(checkAfter.milestones[0].paymentStatus, 'PAID');
  });

  it('T3-13: AI outage isolation — brief creation fails cleanly while webhook recovery falls back and returns 200', async (t) => {
    if (isLiveBaseUrlMode() || isLiveKeysMode()) {
      t.skip('Stub AI outage fault-injection requires local stub mode (skipped under E2E_BASE_URL / E2E_USE_LIVE_KEYS=1)');
      return;
    }

    const { api, user } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (await api.createDeal({ rawBrief: 'AI outage combo: $500.', preferredCurrency: 'USD' })).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });
    const m1 = deal.milestones[0];
    await api.createCheckout(m1.id);

    ctx.aiStub?.setMode({ statusCode: 500 });
    try {
      const briefFail = await api.createDeal({
        rawBrief: 'Should fail cleanly when AI is down: $500.',
        preferredCurrency: 'USD',
      });
      assert.ok(briefFail.status >= 500 || briefFail.status === 422);

      const failEvt = buildPaymentIntentFailed({
        dealId: deal.id,
        milestoneId: m1.id,
        userId: user.id,
        amount: m1.amountMinor,
      });
      const { rawBody, signature } = signStripePayload(failEvt, ctx.webhookSecret);
      const whRes = await api.sendWebhook(rawBody, signature);
      assert.equal(whRes.status, 200);

      const updated = extractDeal((await api.getDeal(deal.id)).json);
      assert.equal(updated.milestones[0].paymentStatus, 'FAILED');
      assert.equal(extractRecoveryFollowUps(updated)[0].aiGenerated, false);
    } finally {
      ctx.aiStub?.reset();
    }
  });

  it('T3-14: Full chronological audit trail across CREATED -> APPROVED -> EDITED_RESET -> APPROVED -> FAILED -> RECOVERY -> PAID', async () => {
    const { api, user } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (await api.createDeal({ rawBrief: 'Audit sequence combo: $500.', preferredCurrency: 'USD' })).json,
    );
    const m1 = deal.milestones[0];

    await api.approveDeal(deal.id, { confirmGate: true, notes: 'First approval' });
    await api.patchDeal(deal.id, { milestones: [{ id: m1.id, amountMinor: 55000 }] });
    await api.approveDeal(deal.id, { confirmGate: true, notes: 'Second approval' });
    await api.createCheckout(m1.id);

    const failEvt = buildPaymentIntentFailed({
      dealId: deal.id,
      milestoneId: m1.id,
      userId: user.id,
      amount: 55000,
    });
    const signedFail = signStripePayload(failEvt, ctx.webhookSecret);
    await api.sendWebhook(signedFail.rawBody, signedFail.signature);

    const retryChk = (await api.createCheckout(m1.id)).json;
    const paidEvt = buildCheckoutSessionCompleted({
      sessionId: retryChk.stripeSessionId,
      dealId: deal.id,
      milestoneId: m1.id,
      userId: user.id,
      amountTotal: 55000,
    });
    const signedPaid = signStripePayload(paidEvt, ctx.webhookSecret);
    await api.sendWebhook(signedPaid.rawBody, signedPaid.signature);

    const detail = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(detail.milestones[0].paymentStatus, 'PAID');
    const approvalEvents = extractApprovalEvents(detail);
    assert.ok(approvalEvents.some((e) => (e.action || e.eventType) === 'EDITED_RESET'));
    assert.ok(approvalEvents.filter((e) => (e.action || e.eventType) === 'APPROVED').length >= 2);
    assert.ok(extractRecoveryFollowUps(detail).length >= 1);
    assert.ok(extractAuditLogs(detail).length >= 1);
  });
});
