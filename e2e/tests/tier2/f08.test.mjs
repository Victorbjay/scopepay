import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAuthedUser, extractDeal, setupIsolatedSuite } from '../../harness/test-helpers.mjs';
import { buildCheckoutSessionCompleted, signStripePayload } from '../../harness/webhook-signer.mjs';

describe('Tier 2 — F08: Signed Stripe Webhook Security & Edge Cases', () => {
  const ctx = setupIsolatedSuite();

  async function setupCheckout() {
    const { api, user } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (await api.createDeal({ rawBrief: 'Webhook security test: $400.', preferredCurrency: 'USD' })).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });
    const m1 = deal.milestones[0];
    const checkout = (await api.createCheckout(m1.id)).json;
    return { api, user, deal, milestone: m1, checkout };
  }

  it('T2-F08-01: POST /api/webhooks/stripe without stripe-signature header returns 400 and leaves DB untouched', async () => {
    const { api, user, deal, milestone, checkout } = await setupCheckout();
    const evt = buildCheckoutSessionCompleted({
      sessionId: checkout.stripeSessionId,
      dealId: deal.id,
      milestoneId: milestone.id,
      userId: user.id,
      amountTotal: milestone.amountMinor,
    });

    const res = await api.sendWebhook(JSON.stringify(evt), null);
    assert.equal(res.status, 400);

    const check = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(check.milestones[0].paymentStatus, 'CHECKOUT_CREATED');
  });

  it('T2-F08-02: POST /api/webhooks/stripe with forged stripe-signature returns 400 and leaves DB untouched', async () => {
    const { api, user, deal, milestone, checkout } = await setupCheckout();
    const evt = buildCheckoutSessionCompleted({
      sessionId: checkout.stripeSessionId,
      dealId: deal.id,
      milestoneId: milestone.id,
      userId: user.id,
      amountTotal: milestone.amountMinor,
    });

    const { rawBody, signature } = signStripePayload(evt, 'whsec_completely_wrong_secret_00000');
    const res = await api.sendWebhook(rawBody, signature);
    assert.equal(res.status, 400);

    const check = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(check.milestones[0].paymentStatus, 'CHECKOUT_CREATED');
  });

  it('T2-F08-03: 1-byte mutation of raw body after signing returns 400 (verifies raw request.text() check)', async () => {
    const { api, user, deal, milestone, checkout } = await setupCheckout();
    const evt = buildCheckoutSessionCompleted({
      sessionId: checkout.stripeSessionId,
      dealId: deal.id,
      milestoneId: milestone.id,
      userId: user.id,
      amountTotal: milestone.amountMinor,
    });

    const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);
    const mutatedBody = `${rawBody} `; // valid JSON, 1-byte whitespace difference
    const res = await api.sendWebhook(mutatedBody, signature);
    assert.equal(res.status, 400);

    const check = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(check.milestones[0].paymentStatus, 'CHECKOUT_CREATED');
  });

  it('T2-F08-04: Stale timestamp (>5 min tolerance) or malformed JSON payload returns 400', async () => {
    const { api, user, deal, milestone, checkout } = await setupCheckout();
    const evt = buildCheckoutSessionCompleted({
      sessionId: checkout.stripeSessionId,
      dealId: deal.id,
      milestoneId: milestone.id,
      userId: user.id,
      amountTotal: milestone.amountMinor,
    });

    const staleTs = Math.floor(Date.now() / 1000) - 3600;
    const stale = signStripePayload(evt, ctx.webhookSecret, { timestamp: staleTs });
    const staleRes = await api.sendWebhook(stale.rawBody, stale.signature);
    assert.equal(staleRes.status, 400);

    const malformed = signStripePayload('{not valid json', ctx.webhookSecret);
    const malformedRes = await api.sendWebhook(malformed.rawBody, malformed.signature);
    assert.equal(malformedRes.status, 400);
  });

  it('T2-F08-05: checkout.session.completed with payment_status=unpaid returns 200 without marking PAID', async () => {
    const { api, user, deal, milestone, checkout } = await setupCheckout();
    const evt = buildCheckoutSessionCompleted({
      sessionId: checkout.stripeSessionId,
      dealId: deal.id,
      milestoneId: milestone.id,
      userId: user.id,
      amountTotal: milestone.amountMinor,
      paymentStatus: 'unpaid',
    });

    const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);
    const res = await api.sendWebhook(rawBody, signature);
    assert.equal(res.status, 200);

    const check = extractDeal((await api.getDeal(deal.id)).json);
    assert.notEqual(check.milestones[0].paymentStatus, 'PAID');
  });
});
