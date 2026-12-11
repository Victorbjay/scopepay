import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_TEST_SECRETS } from '../../harness/config.mjs';
import { createAuthedUser, extractDealsList, setupIsolatedSuite } from '../../harness/test-helpers.mjs';

describe('Tier 2 — F04: AI Brief Parsing Boundary & Failure Handling', () => {
  const ctx = setupIsolatedSuite();

  it('T2-F04-01: Empty, whitespace, or <10 char rawBrief rejected (400/422) without invoking Stub AI', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    ctx.aiStub?.reset();

    for (const badBrief of ['', '   \n  ', 'hi $50']) {
      const res = await api.createDeal({ rawBrief: badBrief, preferredCurrency: 'USD' });
      assert.ok(res.status === 400 || res.status === 422, `Expected 400/422 for "${badBrief}", got ${res.status}`);
    }
    if (ctx.aiStub) {
      assert.equal(ctx.aiStub.requests.length, 0, 'Stub AI must not be called for invalid rawBrief');
    }
  });

  it('T2-F04-02: Oversized rawBrief (>25,000 chars) rejected cleanly (400/413/422)', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const hugeBrief = `Client brief $1000 `.repeat(1500); // >27,000 chars
    const res = await api.createDeal({ rawBrief: hugeBrief, preferredCurrency: 'USD' });
    assert.ok([400, 413, 422].includes(res.status), `Expected 400/413/422, got ${res.status}`);
  });

  it('T2-F04-03: Unsupported preferredCurrency EUR rejected cleanly (400/422)', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const res = await api.createDeal({
      rawBrief: 'European web redesign project for €2,000 upfront and €3,000 launch.',
      preferredCurrency: 'EUR',
    });
    assert.ok(res.status === 400 || res.status === 422, `Expected 400/422, got ${res.status}`);
  });

  it('T2-F04-04: Malformed AI JSON fails cleanly (422/502) with zero partial deal persisted and zero key leakage', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const beforeCount = extractDealsList((await api.listDeals()).json).length;

    const res = await api.createDeal({
      rawBrief: 'Build site [E2E_AI_MALFORMED] $500 and $500 for testing malformed JSON.',
      preferredCurrency: 'USD',
    });
    assert.ok([400, 422, 502].includes(res.status), `Expected 400/422/502 error status, got ${res.status}: ${res.text}`);
    assert.ok(!res.text.includes(DEFAULT_TEST_SECRETS.aiApiKey));

    const afterCount = extractDealsList((await api.listDeals()).json).length;
    assert.equal(afterCount, beforeCount, 'No partial deal should be persisted on malformed AI output');
  });

  it('T2-F04-05: Stub AI 500 or timeout returns clean 502/503/504 JSON error without crashing Next.js', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);

    const errRes = await api.createDeal({
      rawBrief: 'Test AI error [E2E_AI_ERROR] $500 deliverable.',
      preferredCurrency: 'USD',
    });
    assert.ok([502, 503, 504].includes(errRes.status), `Expected 502/503/504, got ${errRes.status}: ${errRes.text}`);
    assert.ok(errRes.json && typeof errRes.json === 'object');

    const timeoutRes = await api.createDeal({
      rawBrief: 'Test AI timeout [E2E_AI_TIMEOUT] $500 deliverable.',
      preferredCurrency: 'USD',
    });
    assert.ok([502, 503, 504].includes(timeoutRes.status), `Expected 502/503/504, got ${timeoutRes.status}: ${timeoutRes.text}`);

    // Verify server still healthy afterwards
    const health = await api.get('/api/health');
    assert.equal(health.status, 200);
  });
});
