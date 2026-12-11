import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApiClient } from '../../harness/api-client.mjs';
import { launchBrowser } from '../../harness/browser.mjs';
import { createAuthedUser, extractDeal, setupIsolatedSuite, uniqueEmail } from '../../harness/test-helpers.mjs';

describe('Tier 2 — F02: Authentication & Multi-Tenant Guard Boundaries', () => {
  const ctx = setupIsolatedSuite();

  it('T2-F02-01: Unauthenticated requests to all protected API mutations and queries return 401', async () => {
    const anon = new ApiClient(ctx.baseUrl);
    const calls = [
      await anon.get('/api/auth/me'),
      await anon.get('/api/deals'),
      await anon.post('/api/deals', { rawBrief: 'Valid brief $500 and $500', preferredCurrency: 'USD' }),
      await anon.get('/api/deals/fake_id'),
      await anon.patch('/api/deals/fake_id', { title: 'Tamper' }),
      await anon.post('/api/deals/fake_id/approve', { confirmGate: true }),
      await anon.post('/api/milestones/fake_ms/checkout', {}),
    ];

    for (const res of calls) {
      assert.equal(res.status, 401, `Expected 401, got ${res.status}: ${res.text}`);
    }
  });

  it('T2-F02-02: Unauthenticated Playwright visits to /dashboard and /deals/any-id redirect to /login', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await page.goto(`${ctx.baseUrl}/dashboard`, { waitUntil: 'networkidle' });
      assert.match(page.url(), /\/login/);

      await page.goto(`${ctx.baseUrl}/deals/any-deal-id-123`, { waitUntil: 'networkidle' });
      assert.match(page.url(), /\/login/);
    } finally {
      await browser.close();
    }
  });

  it('T2-F02-03: Duplicate email registration is rejected (409 or 400) without leaking existing user data', async () => {
    const email = uniqueEmail('dup');
    const c1 = new ApiClient(ctx.baseUrl);
    const first = await c1.register({ name: 'Original Owner', email, password: 'Password123!' });
    assert.ok(first.status === 200 || first.status === 201);

    const c2 = new ApiClient(ctx.baseUrl);
    const second = await c2.register({ name: 'Attacker', email, password: 'OtherPassword123!' });
    assert.ok(second.status === 409 || second.status === 400, `Expected 409/400, got ${second.status}`);
    assert.ok(!second.text.includes('Original Owner'));
    assert.ok(!second.text.includes('passwordHash'));
  });

  it('T2-F02-04: Wrong password, empty password, malformed email, and tampered session cookie are rejected', async () => {
    const email = uniqueEmail('tamper');
    const reg = new ApiClient(ctx.baseUrl);
    await reg.register({ name: 'Cookie Owner', email, password: 'CorrectPassword123!' });

    const wrongPw = await new ApiClient(ctx.baseUrl).login({ email, password: 'WrongPassword!' });
    assert.equal(wrongPw.status, 401);

    const emptyPw = await new ApiClient(ctx.baseUrl).login({ email, password: '' });
    assert.ok(emptyPw.status === 400 || emptyPw.status === 401 || emptyPw.status === 422);

    const badEmail = await new ApiClient(ctx.baseUrl).register({
      name: 'Bad Email',
      email: 'not-an-email',
      password: 'Password123!',
    });
    assert.ok(badEmail.status === 400 || badEmail.status === 422);

    // Tamper with HMAC cookie
    const tampered = new ApiClient(ctx.baseUrl);
    for (const [k, v] of reg.cookies.entries()) {
      const flipped = v.slice(0, -1) + (v.endsWith('a') ? 'b' : 'a');
      tampered.setCookie(k, flipped);
    }
    const meTampered = await tampered.me();
    assert.equal(meTampered.status, 401);
  });

  it('T2-F02-05: User B cannot view, edit, approve, or checkout User A deals (403 or 404)', async () => {
    const userA = await createAuthedUser(ctx.baseUrl, { name: 'Tenant A' });
    const userB = await createAuthedUser(ctx.baseUrl, { name: 'Tenant B' });

    const dealA = extractDeal(
      (
        await userA.api.createDeal({
          rawBrief: 'Tenant A private brief: $500 deposit and $1,000 balance.',
          preferredCurrency: 'USD',
        })
      ).json,
    );
    await userA.api.approveDeal(dealA.id, { confirmGate: true });
    const m1 = dealA.milestones[0];

    const getRes = await userB.api.getDeal(dealA.id);
    assert.ok(getRes.status === 403 || getRes.status === 404, `GET cross-tenant returned ${getRes.status}`);

    const patchRes = await userB.api.patchDeal(dealA.id, { title: 'Hacked Title' });
    assert.ok(patchRes.status === 403 || patchRes.status === 404, `PATCH cross-tenant returned ${patchRes.status}`);

    const appRes = await userB.api.approveDeal(dealA.id, { confirmGate: true });
    assert.ok(appRes.status === 403 || appRes.status === 404, `Approve cross-tenant returned ${appRes.status}`);

    const chkRes = await userB.api.createCheckout(m1.id);
    assert.ok(chkRes.status === 403 || chkRes.status === 404, `Checkout cross-tenant returned ${chkRes.status}`);

    const checkA = extractDeal((await userA.api.getDeal(dealA.id)).json);
    assert.equal(checkA.title, dealA.title);
    assert.ok(['UNPAID', 'PENDING'].includes(checkA.milestones[0].paymentStatus));
  });
});
