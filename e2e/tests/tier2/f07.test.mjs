import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isLiveBaseUrlMode, isLiveKeysMode } from '../../harness/config.mjs';
import { startAppServer } from '../../harness/server-manager.mjs';
import { createAuthedUser, extractDeal, setupIsolatedSuite } from '../../harness/test-helpers.mjs';
import { buildCheckoutSessionCompleted, signStripePayload } from '../../harness/webhook-signer.mjs';

describe('Tier 2 — F07: Approval-Gated Stripe Checkout Guardrails', () => {
  const ctx = setupIsolatedSuite();

  it('T2-F07-01: Checkout on PENDING_APPROVAL milestone returns 409 and sends ZERO requests to Stripe', async () => {
    ctx.stripeStub?.reset();
    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (await api.createDeal({ rawBrief: 'Unapproved checkout test: $500.', preferredCurrency: 'USD' })).json,
    );

    const res = await api.createCheckout(deal.milestones[0].id);
    assert.equal(res.status, 409, `Expected 409 Conflict, got ${res.status}: ${res.text}`);
    if (ctx.stripeStub) {
      assert.equal(ctx.stripeStub.requests.length, 0);
    }
  });

  it('T2-F07-02: Checkout on already-PAID milestone returns 409 and sends ZERO requests to Stripe', async () => {
    const { api, user } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (await api.createDeal({ rawBrief: 'Already paid test: $500.', preferredCurrency: 'USD' })).json,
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
      currency: 'usd',
    });
    const { rawBody, signature } = signStripePayload(evt, ctx.webhookSecret);
    await api.sendWebhook(rawBody, signature);

    ctx.stripeStub?.reset();
    const secondChk = await api.createCheckout(m1.id);
    assert.equal(secondChk.status, 409);
    if (ctx.stripeStub) {
      assert.equal(ctx.stripeStub.requests.length, 0);
    }
  });

  it('T2-F07-03: Checkout after edit-reset returns 409 until re-approved', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (await api.createDeal({ rawBrief: 'Edit reset block test: $500.', preferredCurrency: 'USD' })).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });

    await api.patchDeal(deal.id, {
      milestones: [{ id: deal.milestones[0].id, amountMinor: 60000 }],
    });

    ctx.stripeStub?.reset();
    const blocked = await api.createCheckout(deal.milestones[0].id);
    assert.equal(blocked.status, 409);
    if (ctx.stripeStub) {
      assert.equal(ctx.stripeStub.requests.length, 0);
    }
  });

  it('T2-F07-04: Server configured with sk_live_ key refuses checkout and makes ZERO external requests', async (t) => {
    if (isLiveBaseUrlMode() || isLiveKeysMode()) {
      t.skip('Stub-only sk_live_ refusal test requires local stub mode (skipped under E2E_BASE_URL / E2E_USE_LIVE_KEYS=1)');
      return;
    }

    const liveKeyServer = await startAppServer({
      skipBuild: true,
      envOverrides: {
        STRIPE_SECRET_KEY: 'sk_' + 'live_forbidden_e2e_key_123456',
      },
    });

    try {
      const { api } = await createAuthedUser(liveKeyServer.baseUrl);
      const deal = extractDeal(
        (await api.createDeal({ rawBrief: 'Live key block test: $500.', preferredCurrency: 'USD' })).json,
      );
      await api.approveDeal(deal.id, { confirmGate: true });

      const chkRes = await api.createCheckout(deal.milestones[0].id);
      assert.ok(chkRes.status >= 400 && chkRes.status < 600, `Expected 4xx/5xx error, got ${chkRes.status}`);
      assert.equal(liveKeyServer.stripeStub?.requests.length ?? 0, 0, 'Must never call Stripe with sk_live_ key');
    } finally {
      await liveKeyServer.stop();
    }
  });

  it('T2-F07-05: Stub Stripe 500 error returns 5xx error without marking milestone CHECKOUT_CREATED or PAID', async (t) => {
    if (isLiveBaseUrlMode() || isLiveKeysMode()) {
      t.skip('Stub Stripe 500 fault-injection requires local stub mode (skipped under E2E_BASE_URL / E2E_USE_LIVE_KEYS=1)');
      return;
    }

    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (await api.createDeal({ rawBrief: 'Stripe 500 error test: $500.', preferredCurrency: 'USD' })).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });

    ctx.stripeStub?.setErrorMode({ status: 500, message: 'Simulated Stripe outage' });
    try {
      const res = await api.createCheckout(deal.milestones[0].id);
      assert.ok([500, 502, 503].includes(res.status), `Expected 5xx error, got ${res.status}`);

      const check = extractDeal((await api.getDeal(deal.id)).json);
      assert.ok(['UNPAID', 'PENDING'].includes(check.milestones[0].paymentStatus));
    } finally {
      ctx.stripeStub?.setErrorMode(null);
    }
  });
});
