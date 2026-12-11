import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createAuthedUser,
  extractAuditLogs,
  extractDeal,
  setupIsolatedSuite,
} from '../../harness/test-helpers.mjs';
import {
  buildCheckoutSessionAsyncSucceeded,
  buildCheckoutSessionCompleted,
  buildCheckoutSessionExpired,
  buildCustomerCreated,
  signStripePayload,
} from '../../harness/webhook-signer.mjs';

describe('Tier 1 — F08: Signed, Idempotent Stripe Webhooks', () => {
  const ctx = setupIsolatedSuite();

  async function setupApprovedCheckout(currency = 'USD', brief = 'Webhook deal: $300 delivery.') {
    const { api, user } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (await api.createDeal({ rawBrief: brief, preferredCurrency: currency })).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });
    const m1 = deal.milestones[0];
    const checkout = (await api.createCheckout(m1.id)).json;
    return { api, user, deal, milestone: m1, checkout };
  }

  it('T1-F08-01: Signed checkout.session.completed (paid) transitions milestone to PAID and sets paidAt', async () => {
    const { api, user, deal, milestone, checkout } = await setupApprovedCheckout();
    const evt = buildCheckoutSessionCompleted({
      sessionId: checkout.stripeSessionId,
      dealId: deal.id,
      milestoneId: milestone.id,
      userId: user.id,
      amountTotal: milestone.amountMinor,
      currency: 'usd',
      paymentStatus: 'paid',
    });
    const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);

    const whRes = await api.sendWebhook(rawBody, signature);
    assert.equal(whRes.status, 200, whRes.text);

    const updated = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(updated.milestones[0].paymentStatus, 'PAID');
    assert.ok(updated.milestones[0].paidAt);
  });

  it('T1-F08-02: Signed checkout.session.async_payment_succeeded transitions milestone to PAID', async () => {
    const { api, user, deal, milestone, checkout } = await setupApprovedCheckout(
      'NGN',
      'Async NGN deal: ₦100,000 delivery.',
    );
    const evt = buildCheckoutSessionAsyncSucceeded({
      sessionId: checkout.stripeSessionId,
      dealId: deal.id,
      milestoneId: milestone.id,
      userId: user.id,
      amountTotal: milestone.amountMinor,
      currency: 'ngn',
    });
    const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);

    const whRes = await api.sendWebhook(rawBody, signature);
    assert.equal(whRes.status, 200, whRes.text);

    const updated = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(updated.milestones[0].paymentStatus, 'PAID');
  });

  it('T1-F08-03: Signed checkout.session.expired transitions milestone to EXPIRED', async () => {
    const { api, user, deal, milestone, checkout } = await setupApprovedCheckout();
    const evt = buildCheckoutSessionExpired({
      sessionId: checkout.stripeSessionId,
      dealId: deal.id,
      milestoneId: milestone.id,
      userId: user.id,
      amountTotal: milestone.amountMinor,
      currency: 'usd',
    });
    const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);

    const whRes = await api.sendWebhook(rawBody, signature);
    assert.equal(whRes.status, 200, whRes.text);

    const updated = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(updated.milestones[0].paymentStatus, 'EXPIRED');
  });

  it('T1-F08-04: Re-delivering exact same signed stripeEventId is deduplicated idempotently (200)', async () => {
    const { api, user, deal, milestone, checkout } = await setupApprovedCheckout();
    const evt = buildCheckoutSessionCompleted({
      sessionId: checkout.stripeSessionId,
      dealId: deal.id,
      milestoneId: milestone.id,
      userId: user.id,
      amountTotal: milestone.amountMinor,
      currency: 'usd',
    });
    const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);

    const firstRes = await api.sendWebhook(rawBody, signature);
    assert.equal(firstRes.status, 200);
    const afterFirst = extractDeal((await api.getDeal(deal.id)).json);
    const logsCountFirst = extractAuditLogs(afterFirst).length;

    const secondRes = await api.sendWebhook(rawBody, signature);
    assert.equal(secondRes.status, 200);
    assert.equal(secondRes.json?.deduplicated, true);

    const afterSecond = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(afterSecond.milestones[0].paymentStatus, 'PAID');
    assert.equal(extractAuditLogs(afterSecond).length, logsCountFirst);
  });

  it('T1-F08-05: Signed unrelated Stripe event (customer.created) returns 200 IGNORED safely', async () => {
    const { api, deal } = await setupApprovedCheckout();
    const evt = buildCustomerCreated();
    const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);

    const whRes = await api.sendWebhook(rawBody, signature);
    assert.equal(whRes.status, 200, whRes.text);
    assert.equal(whRes.json?.outcome, 'IGNORED');

    const unchanged = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(unchanged.milestones[0].paymentStatus, 'CHECKOUT_CREATED');
  });
});
