import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_TEST_SECRETS } from '../../harness/config.mjs';
import { createAuthedUser, extractDeal, setupIsolatedSuite } from '../../harness/test-helpers.mjs';

describe('Tier 1 — F04: AI Brief Parsing (AI_API_KEY)', () => {
  const ctx = setupIsolatedSuite();

  it('T1-F04-01: POST /api/deals parses messy USD brief and sends server AI_API_KEY to Stub AI', async () => {
    ctx.aiStub?.reset();
    const { api } = await createAuthedUser(ctx.baseUrl);
    const res = await api.createDeal({
      rawBrief: 'Client Name: Acme SaaS. Build brand website & dashboard, $1,500 deposit and $2,500 final handoff.',
      preferredCurrency: 'USD',
    });
    assert.equal(res.status, 201, res.text);
    const deal = extractDeal(res.json);
    assert.equal(deal.currency, 'USD');
    assert.ok(Array.isArray(deal.milestones) && deal.milestones.length === 2);

    if (ctx.aiStub) {
      assert.ok(ctx.aiStub.requests.length >= 1);
      assert.equal(ctx.aiStub.requests[0].authorization, `Bearer ${DEFAULT_TEST_SECRETS.aiApiKey}`);
    }
  });

  it('T1-F04-02: POST /api/deals parses messy NGN brief into NGN milestones and integer kobo', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const res = await api.createDeal({
      rawBrief: 'E-commerce store setup in Lagos for Tunde Ventures, ₦250,000 upfront and ₦350,000 launch.',
      preferredCurrency: 'NGN',
    });
    assert.equal(res.status, 201, res.text);
    const deal = extractDeal(res.json);
    assert.equal(deal.currency, 'NGN');
    assert.equal(deal.totalAmountMinor, 60000000);
    assert.ok(deal.milestones.every((m) => m.currency === 'NGN' && Number.isInteger(m.amountMinor)));
  });

  it('T1-F04-03: POST /api/deals handles brief omitting clientEmail cleanly', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const res = await api.createDeal({
      rawBrief: 'Mobile app design sprint for Startup X without any email provided, $800 initial and $1,200 delivery.',
      preferredCurrency: 'USD',
    });
    assert.equal(res.status, 201, res.text);
    const deal = extractDeal(res.json);
    assert.ok(deal.clientEmail === null || deal.clientEmail === undefined || deal.clientEmail === '');
  });

  it('T1-F04-04: POST /api/deals preserves sequenceOrder 1..3 across 3-milestone brief', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const res = await api.createDeal({
      rawBrief: 'Three phase portal build: $500 discovery, $1,000 prototype, and $1,500 production launch.',
      preferredCurrency: 'USD',
    });
    assert.equal(res.status, 201, res.text);
    const deal = extractDeal(res.json);
    assert.equal(deal.milestones.length, 3);
    assert.deepEqual(
      deal.milestones.map((m) => m.sequenceOrder),
      [1, 2, 3],
    );
    for (const m of deal.milestones) {
      assert.ok(m.title && m.title.length > 0);
      assert.ok(m.deliverableSummary && m.deliverableSummary.length > 0);
    }
  });

  it('T1-F04-05: POST /api/deals without preferredCurrency defaults cleanly to valid USD/NGN deal', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const res = await api.createDeal({
      rawBrief: 'API integration project for Beta Corp: $600 initial setup and $900 final QA.',
    });
    assert.equal(res.status, 201, res.text);
    const deal = extractDeal(res.json);
    assert.ok(['USD', 'NGN'].includes(deal.currency));
    assert.ok(deal.milestones.length >= 1);
  });
});
