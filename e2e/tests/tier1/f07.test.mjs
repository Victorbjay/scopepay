import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { launchBrowser } from '../../harness/browser.mjs';
import {
  browserRegisterAndLogin,
  createAuthedUser,
  extractDeal,
  setupIsolatedSuite,
} from '../../harness/test-helpers.mjs';

describe('Tier 1 — F07: Approval-Gated Stripe Checkout (Test Mode)', () => {
  const ctx = setupIsolatedSuite();

  it('T1-F07-01: POST /api/milestones/[milestoneId]/checkout creates USD Checkout Session and marks CHECKOUT_CREATED', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'Checkout USD brief: $250 milestone 1 and $750 milestone 2.',
          preferredCurrency: 'USD',
        })
      ).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });

    const m1 = deal.milestones[0];
    const res = await api.createCheckout(m1.id);
    assert.ok(res.status === 200 || res.status === 201, res.text);
    assert.ok(res.json?.paymentSessionId);
    assert.match(res.json?.stripeSessionId, /^cs_test_/);
    assert.ok(res.json?.checkoutUrl);
    assert.equal(res.json?.amountMinor, 25000);
    assert.equal(res.json?.currency, 'USD');

    const refreshed = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(refreshed.milestones[0].paymentStatus, 'CHECKOUT_CREATED');
  });

  it('T1-F07-02: POST /api/milestones/[milestoneId]/checkout sends ngn currency & kobo unit_amount to Stripe stub', async () => {
    ctx.stripeStub?.reset();
    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'NGN checkout deal: ₦150,000 upfront and ₦250,000 completion.',
          preferredCurrency: 'NGN',
        })
      ).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });

    const res = await api.createCheckout(deal.milestones[0].id);
    assert.ok(res.status === 200 || res.status === 201, res.text);

    if (ctx.stripeStub) {
      assert.equal(ctx.stripeStub.requests.length, 1);
      const req = ctx.stripeStub.requests[0];
      assert.equal(req.currency, 'ngn');
      assert.equal(req.unitAmount, 15000000);
    }
  });

  it('T1-F07-03: Checkout attaches dealId, milestoneId, and userId to both Session metadata and payment_intent_data.metadata', async () => {
    ctx.stripeStub?.reset();
    const { api, user } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'Metadata test deal: $500 delivery.',
          preferredCurrency: 'USD',
        })
      ).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });

    const m1 = deal.milestones[0];
    const res = await api.createCheckout(m1.id);
    assert.ok(res.status === 200 || res.status === 201, res.text);

    if (ctx.stripeStub) {
      const req = ctx.stripeStub.requests[0];
      assert.equal(req.mode, 'payment');
      assert.equal(req.unitAmount, m1.amountMinor);
      assert.equal(req.metadata.dealId, deal.id);
      assert.equal(req.metadata.milestoneId, m1.id);
      assert.equal(req.metadata.userId, user.id);
      assert.equal(req.paymentIntentMetadata.dealId, deal.id);
      assert.equal(req.paymentIntentMetadata.milestoneId, m1.id);
      assert.equal(req.paymentIntentMetadata.userId, user.id);
    }
  });

  it('T1-F07-04: Stripe Checkout request sends Bearer sk_test_... Authorization and non-empty Idempotency-Key', async () => {
    ctx.stripeStub?.reset();
    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'Header check deal: $350 delivery.',
          preferredCurrency: 'USD',
        })
      ).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });

    const res = await api.createCheckout(deal.milestones[0].id);
    assert.ok(res.status === 200 || res.status === 201);

    if (ctx.stripeStub) {
      const req = ctx.stripeStub.requests[0];
      assert.match(req.authorization, /^Bearer sk_test_/);
      assert.ok(req.idempotencyKey && req.idempotencyKey.length > 0, 'Expected non-empty Idempotency-Key');
    }
  });

  it('T1-F07-05: Playwright Create Test Checkout Link displays checkoutUrl and CHECKOUT_CREATED badge', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'Checkout UI Tester' });

      const deal = await page.evaluate(async () => {
        const res = await fetch('/api/deals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rawBrief: 'UI checkout test: $450 deliverable.',
            preferredCurrency: 'USD',
          }),
        });
        const d = (await res.json()).deal;
        await fetch(`/api/deals/${d.id}/approve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmGate: true }),
        });
        return d;
      });

      await page.goto(`${ctx.baseUrl}/deals/${deal.id}`, { waitUntil: 'networkidle' });
      const btn = page.getByRole('button', { name: /create.*checkout/i }).first();
      await btn.click();

      await page.locator('a[href*="mock-checkout"], a[href*="checkout.stripe.com"]').first().waitFor({ state: 'visible', timeout: 10000 });
      assert.match(await page.locator('body').innerText(), /CHECKOUT_CREATED|Checkout Created/i);
    } finally {
      await browser.close();
    }
  });
});
