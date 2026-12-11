import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAuthedUser, extractDeal, setupIsolatedSuite } from '../../harness/test-helpers.mjs';

describe('Tier 2 — F05: Authoritative Server Pricing Boundaries & Anti-Tamper', () => {
  const ctx = setupIsolatedSuite();

  it('T2-F05-01: USD minimum boundary: 49 cents ($0.49) rejected, 50 cents ($0.50) accepted', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const belowMin = await api.createDeal({
      rawBrief: 'Micro deliverable [E2E_AMOUNTS:0.49] testing USD minimum boundary.',
      preferredCurrency: 'USD',
    });
    assert.ok([400, 422, 502].includes(belowMin.status), `Expected rejection for $0.49, got ${belowMin.status}`);

    const atMin = await api.createDeal({
      rawBrief: 'Minimum valid USD deliverable [E2E_AMOUNTS:0.50] testing boundary.',
      preferredCurrency: 'USD',
    });
    assert.equal(atMin.status, 201, atMin.text);
    const deal = extractDeal(atMin.json);
    assert.equal(deal.totalAmountMinor, 50);
  });

  it('T2-F05-02: NGN minimum boundary: 49999 kobo (₦499.99) rejected, 50000 kobo (₦500.00) accepted', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const belowMin = await api.createDeal({
      rawBrief: 'NGN below min [E2E_AMOUNTS:499.99] testing kobo boundary.',
      preferredCurrency: 'NGN',
    });
    assert.ok([400, 422, 502].includes(belowMin.status), `Expected rejection for ₦499.99, got ${belowMin.status}`);

    const atMin = await api.createDeal({
      rawBrief: 'NGN at min [E2E_AMOUNTS:500.00] testing kobo boundary.',
      preferredCurrency: 'NGN',
    });
    assert.equal(atMin.status, 201, atMin.text);
    const deal = extractDeal(atMin.json);
    assert.equal(deal.totalAmountMinor, 50000);
  });

  it('T2-F05-03: Tampered totalAmountMinor/amountMinor on POST /api/deals is rejected or ignored', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const res = await api.post('/api/deals', {
      rawBrief: 'Legitimate agency deal [E2E_AMOUNTS:500,1000] with tampered client total.',
      preferredCurrency: 'USD',
      totalAmountMinor: 1,
      amountMinor: 1,
    });
    if (res.status === 201) {
      const deal = extractDeal(res.json);
      assert.equal(deal.totalAmountMinor, 150000, 'Server must never trust client-supplied totalAmountMinor');
    } else {
      assert.ok(res.status === 400 || res.status === 422);
    }
  });

  it('T2-F05-04: Tampered totalAmountMinor, negative, zero, or float amountMinor on PATCH /api/deals/[id] rejected', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'Patch tamper test: $500 milestone.',
          preferredCurrency: 'USD',
        })
      ).json,
    );
    const mId = deal.milestones[0].id;

    for (const badPatch of [
      { milestones: [{ id: mId, amountMinor: 0 }] },
      { milestones: [{ id: mId, amountMinor: -500 }] },
      { milestones: [{ id: mId, amountMinor: 12.34 }] },
      { totalAmountMinor: 1 },
    ]) {
      const res = await api.patchDeal(deal.id, badPatch);
      if (res.status === 200) {
        // If unknown field totalAmountMinor was stripped, verify DB total stayed 50000
        assert.equal(extractDeal(res.json).totalAmountMinor, 50000);
      } else {
        assert.ok(res.status === 400 || res.status === 422);
      }
    }
    const finalDeal = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(finalDeal.totalAmountMinor, 50000);
  });

  it('T2-F05-05: Tampered amountMinor/currency on POST /api/milestones/[id]/checkout rejected or ignored', async () => {
    ctx.stripeStub?.reset();
    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'NGN tamper checkout test: ₦200,000 phase.',
          preferredCurrency: 'NGN',
        })
      ).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });

    const res = await api.createCheckout(deal.milestones[0].id, {
      amountMinor: 1,
      currency: 'USD',
    });

    if (res.status === 200 || res.status === 201) {
      assert.equal(res.json.amountMinor, 20000000);
      assert.equal(res.json.currency, 'NGN');
      if (ctx.stripeStub) {
        assert.equal(ctx.stripeStub.requests[0].unitAmount, 20000000);
        assert.equal(ctx.stripeStub.requests[0].currency, 'ngn');
      }
    } else {
      assert.ok(res.status === 400 || res.status === 422);
    }
  });

  it('T2-F05-06: Floating-point precision edge (19.99, 0.57, 33.33 + 33.33 + 33.34) produces exact integer cents', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const res = await api.createDeal({
      rawBrief: 'IEEE-754 edge check [E2E_AMOUNTS:19.99,0.57,33.33,33.33,33.34]',
      preferredCurrency: 'USD',
    });
    assert.equal(res.status, 201, res.text);
    const deal = extractDeal(res.json);
    assert.deepEqual(
      deal.milestones.map((m) => m.amountMinor),
      [1999, 57, 3333, 3333, 3334],
    );
    assert.equal(deal.totalAmountMinor, 12056);
  });
});
