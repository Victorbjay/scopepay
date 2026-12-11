import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApiClient } from '../../harness/api-client.mjs';
import { DEFAULT_TEST_SECRETS, PROJECT_ROOT } from '../../harness/config.mjs';
import {
  checkEnvExample,
  checkGitIgnoreAndTrackedFiles,
  scanClientSecretHygiene,
  scanNextStaticBundles,
} from '../../harness/static-checks.mjs';
import { createAuthedUser, setupIsolatedSuite } from '../../harness/test-helpers.mjs';

describe('Tier 2 — F01: Scaffold & Secret Hygiene Boundary/Security Checks', () => {
  const ctx = setupIsolatedSuite();

  it('T2-F01-01: src/components/ and all use-client files contain zero server secret references', async () => {
    const res = await scanClientSecretHygiene(PROJECT_ROOT);
    assert.equal(res.ok, true, res.violations.join('; '));
  });

  it('T2-F01-02: .next/static/ built JS chunks contain zero test or live secret values', async () => {
    const res = await scanNextStaticBundles(PROJECT_ROOT, [
      DEFAULT_TEST_SECRETS.authSecret,
      DEFAULT_TEST_SECRETS.stripeSecretKey,
      DEFAULT_TEST_SECRETS.stripeWebhookSecret,
      DEFAULT_TEST_SECRETS.aiApiKey,
    ]);
    assert.equal(res.ok, true, res.violations.join('; '));
    assert.ok(res.scannedFiles > 0, 'Expected at least 1 .next/static/*.js file');
  });

  it('T2-F01-03: git ls-files tracks no .env.local, *.db, or .next/ artifacts', async () => {
    const res = await checkGitIgnoreAndTrackedFiles(PROJECT_ROOT);
    assert.equal(res.ok, true, res.violations.join('; '));
  });

  it('T2-F01-04: .env.example contains zero real sk_test_, sk_live_, whsec_, AIza, or sk-ant- tokens', async () => {
    const res = await checkEnvExample(PROJECT_ROOT);
    assert.equal(res.ok, true, res.violations.join('; '));
  });

  it('T2-F01-05: Triggering 400/401/404/500 errors across API routes never leaks stack traces or secrets', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const unauth = new ApiClient(ctx.baseUrl);

    const responses = [
      await unauth.get('/api/deals'),
      await api.post('/api/deals', { rawBrief: 'bad' }),
      await api.get('/api/deals/nonexistent_deal_id_123'),
      await api.createDeal({ rawBrief: 'Trigger AI error [E2E_AI_ERROR] $500', preferredCurrency: 'USD' }),
    ];

    for (const r of responses) {
      assert.ok(r.status >= 400);
      assert.ok(!/at\s+[A-Za-z0-9_.]+\s+\(.*\.(ts|js|mjs):\d+:\d+\)/.test(r.text), `Stack trace leaked: ${r.text}`);
      for (const secret of Object.values(DEFAULT_TEST_SECRETS)) {
        assert.ok(!r.text.includes(secret), `Secret value leaked in error response (${r.status})`);
      }
    }
  });
});
