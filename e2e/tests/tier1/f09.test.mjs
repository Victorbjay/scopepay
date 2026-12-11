import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { launchBrowser } from '../../harness/browser.mjs';
import {
  browserRegisterAndLogin,
  createAuthedUser,
  extractDeal,
  extractRecoveryFollowUps,
  setupIsolatedSuite,
} from '../../harness/test-helpers.mjs';
import {
  buildCheckoutSessionAsyncFailed,
  buildPaymentIntentFailed,
  signStripePayload,
} from '../../harness/webhook-signer.mjs';

describe('Tier 1 — F09: Automated Declined-Payment Recovery Agent', () => {
  const ctx = setupIsolatedSuite();

  async function setupApprovedCheckout() {
    const { api, user } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'Recovery test deal: $600 initial milestone.',
          preferredCurrency: 'USD',
        })
      ).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });
    const m1 = deal.milestones[0];
    const checkout = (await api.createCheckout(m1.id)).json;
    return { api, user, deal, milestone: m1, checkout };
  }

  it('T1-F09-01: Signed payment_intent.payment_failed sets FAILED and persists SIMULATED_OUTBOX RecoveryFollowUp', async () => {
    const { api, user, deal, milestone } = await setupApprovedCheckout();
    const evt = buildPaymentIntentFailed({
      dealId: deal.id,
      milestoneId: milestone.id,
      userId: user.id,
      amount: milestone.amountMinor,
      currency: 'usd',
      failureCode: 'card_declined',
      declineCode: 'insufficient_funds',
      failureMessage: 'Your card has insufficient funds.',
    });
    const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);

    const whRes = await api.sendWebhook(rawBody, signature);
    assert.equal(whRes.status, 200, whRes.text);

    const updated = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(updated.milestones[0].paymentStatus, 'FAILED');
    const recoveries = extractRecoveryFollowUps(updated);
    assert.ok(recoveries.length >= 1, 'Expected persisted RecoveryFollowUp');
    assert.equal(recoveries[0].deliveryMode, 'SIMULATED_OUTBOX');
    assert.match(recoveries[0].status ?? recoveries[0].deliveryStatus ?? '', /DISPATCHED_SIMULATED|SIMULATED/i);
  });

  it('T1-F09-02: Signed checkout.session.async_payment_failed marks FAILED and creates recovery record', async () => {
    const { api, user, deal, milestone, checkout } = await setupApprovedCheckout();
    const evt = buildCheckoutSessionAsyncFailed({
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
    assert.equal(updated.milestones[0].paymentStatus, 'FAILED');
    const recoveries = extractRecoveryFollowUps(updated);
    assert.ok(recoveries.length >= 1);
  });

  it('T1-F09-03: GET /api/deals/[dealId] returns recovery draftSubject, draftBody, suggestedAction, failureReason, SIMULATED_OUTBOX', async () => {
    const { api, user, deal, milestone } = await setupApprovedCheckout();
    const evt = buildPaymentIntentFailed({
      dealId: deal.id,
      milestoneId: milestone.id,
      userId: user.id,
      amount: milestone.amountMinor,
      failureMessage: 'Card expired.',
      declineCode: 'expired_card',
    });
    const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);
    await api.sendWebhook(rawBody, signature);

    const detail = extractDeal((await api.getDeal(deal.id)).json);
    const rec = extractRecoveryFollowUps(detail)[0];
    assert.ok(rec);
    assert.ok(rec.draftSubject && rec.draftSubject.length > 0);
    assert.ok(rec.draftBody && rec.draftBody.length > 0);
    assert.ok(rec.suggestedAction && rec.suggestedAction.length > 0);
    assert.ok(rec.failureReason && rec.failureReason.length > 0);
    assert.equal(rec.deliveryMode, 'SIMULATED_OUTBOX');
  });

  it('T1-F09-04: POST /api/milestones/[milestoneId]/checkout retries FAILED approved milestone cleanly', async () => {
    const { api, user, deal, milestone, checkout } = await setupApprovedCheckout();
    const evt = buildPaymentIntentFailed({
      dealId: deal.id,
      milestoneId: milestone.id,
      userId: user.id,
      amount: milestone.amountMinor,
    });
    const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);
    await api.sendWebhook(rawBody, signature);

    const retryRes = await api.createCheckout(milestone.id);
    assert.ok(retryRes.status === 200 || retryRes.status === 201, retryRes.text);
    assert.notEqual(retryRes.json?.stripeSessionId, checkout.stripeSessionId);

    const updated = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(updated.milestones[0].paymentStatus, 'CHECKOUT_CREATED');
  });

  it('T1-F09-05: Playwright PaymentRecoveryTimeline renders failure reason, AI draft, Simulated Outbox badge, and Retry button', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'Recovery UI Tester' });

      const deal = await page.evaluate(async () => {
        const res = await fetch('/api/deals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rawBrief: 'Recovery UI deal: $500 milestone.',
            preferredCurrency: 'USD',
          }),
        });
        const d = (await res.json()).deal;
        await fetch(`/api/deals/${d.id}/approve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmGate: true }),
        });
        await fetch(`/api/milestones/${d.milestones[0].id}/checkout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        return d;
      });

      const evt = buildPaymentIntentFailed({
        dealId: deal.id,
        milestoneId: deal.milestones[0].id,
        amount: deal.milestones[0].amountMinor,
        failureMessage: 'Your card was declined due to insufficient funds.',
      });
      const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);
      const whResp = await fetch(`${ctx.baseUrl}/api/webhooks/stripe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'stripe-signature': signature },
        body: rawBody,
      });
      assert.equal(whResp.status, 200);

      await page.goto(`${ctx.baseUrl}/deals/${deal.id}`, { waitUntil: 'networkidle' });
      const bodyText = await page.locator('body').innerText();
      assert.match(bodyText, /insufficient funds/i);
      assert.match(bodyText, /simulated outbox/i);
      const retryBtn = page.getByRole('button', { name: /retry.*checkout|create.*checkout/i }).first();
      assert.equal(await retryBtn.isVisible(), true);
    } finally {
      await browser.close();
    }
  });
});
