import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isLiveBaseUrlMode, isLiveKeysMode } from '../../harness/config.mjs';
import {
  createAuthedUser,
  extractDeal,
  extractRecoveryFollowUps,
  setupIsolatedSuite,
} from '../../harness/test-helpers.mjs';
import {
  buildCheckoutSessionCompleted,
  buildPaymentIntentFailed,
  signStripePayload,
} from '../../harness/webhook-signer.mjs';

describe('Tier 2 — F09: Declined-Payment Recovery Resilience & Idempotency', () => {
  const ctx = setupIsolatedSuite();

  async function setupCheckout() {
    const { api, user } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (await api.createDeal({ rawBrief: 'Recovery edge deal: $500.', preferredCurrency: 'USD' })).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });
    const m1 = deal.milestones[0];
    const checkout = (await api.createCheckout(m1.id)).json;
    return { api, user, deal, milestone: m1, checkout };
  }

  it('T2-F09-01: payment_intent.payment_failed when Stub AI is down (500) still returns 200 with deterministic fallback RecoveryFollowUp', async (t) => {
    if (isLiveBaseUrlMode() || isLiveKeysMode()) {
      t.skip('Stub AI 500 fault-injection requires local stub mode (skipped under E2E_BASE_URL / E2E_USE_LIVE_KEYS=1)');
      return;
    }

    const { api, user, deal, milestone } = await setupCheckout();
    ctx.aiStub?.setMode({ statusCode: 500 });
    try {
      const evt = buildPaymentIntentFailed({
        dealId: deal.id,
        milestoneId: milestone.id,
        userId: user.id,
        amount: milestone.amountMinor,
        failureMessage: 'Do not honor.',
      });
      const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);

      const whRes = await api.sendWebhook(rawBody, signature);
      assert.equal(whRes.status, 200, whRes.text);

      const updated = extractDeal((await api.getDeal(deal.id)).json);
      assert.equal(updated.milestones[0].paymentStatus, 'FAILED');
      const rec = extractRecoveryFollowUps(updated);
      assert.equal(rec.length, 1);
      assert.equal(rec[0].deliveryMode, 'SIMULATED_OUTBOX');
      assert.equal(rec[0].aiGenerated, false);
      assert.ok(rec[0].draftSubject && rec[0].draftBody);
    } finally {
      ctx.aiStub?.reset();
    }
  });

  it('T2-F09-02: Duplicate delivery of exact same payment_intent.payment_failed stripeEventId creates ZERO duplicate RecoveryFollowUp rows', async () => {
    const { api, user, deal, milestone } = await setupCheckout();
    const evt = buildPaymentIntentFailed({
      dealId: deal.id,
      milestoneId: milestone.id,
      userId: user.id,
      amount: milestone.amountMinor,
    });
    const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);

    const res1 = await api.sendWebhook(rawBody, signature);
    assert.equal(res1.status, 200);
    const res2 = await api.sendWebhook(rawBody, signature);
    assert.equal(res2.status, 200);
    assert.equal(res2.json?.deduplicated, true);

    const updated = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(extractRecoveryFollowUps(updated).length, 1);
  });

  it('T2-F09-03: payment_intent.payment_failed missing last_payment_error falls back to generic failure reason and creates recovery', async () => {
    const { api, user, deal, milestone } = await setupCheckout();
    const evt = buildPaymentIntentFailed({
      dealId: deal.id,
      milestoneId: milestone.id,
      userId: user.id,
      amount: milestone.amountMinor,
      includeLastPaymentError: false,
    });
    const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);

    const res = await api.sendWebhook(rawBody, signature);
    assert.equal(res.status, 200);

    const updated = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(updated.milestones[0].paymentStatus, 'FAILED');
    const rec = extractRecoveryFollowUps(updated);
    assert.equal(rec.length, 1);
    assert.ok(rec[0].failureReason && rec[0].failureReason.length > 0);
  });

  it('T2-F09-04: payment_intent.payment_failed referencing unknown milestoneId returns 200 IGNORED gracefully', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const evt = buildPaymentIntentFailed({
      dealId: 'unknown_deal_id',
      milestoneId: 'unknown_milestone_id',
      amount: 5000,
    });
    const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);

    const res = await api.sendWebhook(rawBody, signature);
    assert.equal(res.status, 200);
    assert.equal(res.json?.outcome, 'IGNORED');
  });

  it('T2-F09-05: payment_intent.payment_failed delivered for already-PAID milestone does NOT revert PAID to FAILED', async () => {
    const { api, user, deal, milestone, checkout } = await setupCheckout();
    const paidEvt = buildCheckoutSessionCompleted({
      sessionId: checkout.stripeSessionId,
      dealId: deal.id,
      milestoneId: milestone.id,
      userId: user.id,
      amountTotal: milestone.amountMinor,
    });
    const signedPaid = signStripePayload(paidEvt, ctx.webhookSecret);
    await api.sendWebhook(signedPaid.rawBody, signedPaid.signature);

    const failEvt = buildPaymentIntentFailed({
      dealId: deal.id,
      milestoneId: milestone.id,
      userId: user.id,
      amount: milestone.amountMinor,
    });
    const signedFail = signStripePayload(failEvt, ctx.webhookSecret);
    const res = await api.sendWebhook(signedFail.rawBody, signedFail.signature);
    assert.equal(res.status, 200);

    const check = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(check.milestones[0].paymentStatus, 'PAID');
  });
});
