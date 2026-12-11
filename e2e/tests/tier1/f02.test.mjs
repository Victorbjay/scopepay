import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApiClient } from '../../harness/api-client.mjs';
import { launchBrowser } from '../../harness/browser.mjs';
import { setupIsolatedSuite, uniqueEmail } from '../../harness/test-helpers.mjs';

describe('Tier 1 — F02: Workspace Authentication & Route Protection', () => {
  const ctx = setupIsolatedSuite();

  it('T1-F02-01: POST /api/auth/register creates user, sets HttpOnly cookie, omits passwordHash', async () => {
    const api = new ApiClient(ctx.baseUrl);
    const email = uniqueEmail('reg');
    const res = await api.register({ name: 'Alice Builder', email, password: 'Password123!' });
    assert.ok(res.status === 200 || res.status === 201, `Expected 200/201, got ${res.status}: ${res.text}`);
    assert.ok(res.setCookies.some((c) => /httponly/i.test(c)), 'Expected HttpOnly session cookie');
    assert.equal(res.json?.user?.email, email);
    assert.equal(res.json?.user?.passwordHash, undefined);
    assert.ok(!res.text.includes('passwordHash'));
  });

  it('T1-F02-02: POST /api/auth/login authenticates user and sets HttpOnly SameSite=Lax cookie', async () => {
    const regClient = new ApiClient(ctx.baseUrl);
    const email = uniqueEmail('login');
    await regClient.register({ name: 'Bob Login', email, password: 'Password123!' });

    const loginClient = new ApiClient(ctx.baseUrl);
    const res = await loginClient.login({ email, password: 'Password123!' });
    assert.equal(res.status, 200);
    assert.ok(res.setCookies.length >= 1);
    const sessionCookie = res.setCookies.find((c) => /httponly/i.test(c));
    assert.ok(sessionCookie, 'Expected HttpOnly session cookie on login');
    assert.match(sessionCookie, /samesite=lax/i);
  });

  it('T1-F02-03: GET /api/auth/me returns { user: { id, email, name } } without passwordHash', async () => {
    const api = new ApiClient(ctx.baseUrl);
    const email = uniqueEmail('me');
    await api.register({ name: 'Carol Me', email, password: 'Password123!' });

    const meRes = await api.me();
    assert.equal(meRes.status, 200);
    assert.ok(meRes.json?.user?.id);
    assert.equal(meRes.json?.user?.email, email);
    assert.equal(meRes.json?.user?.name, 'Carol Me');
    assert.equal(meRes.json?.user?.passwordHash, undefined);
  });

  it('T1-F02-04: POST /api/auth/logout clears cookie and invalidates DB session', async () => {
    const api = new ApiClient(ctx.baseUrl);
    const email = uniqueEmail('logout');
    await api.register({ name: 'Dave Logout', email, password: 'Password123!' });
    const savedCookieHeader = api.getCookieHeader();
    assert.ok(savedCookieHeader.length > 0);

    const logoutRes = await api.logout();
    assert.equal(logoutRes.status, 200);

    const meAfterLogout = await api.me();
    assert.equal(meAfterLogout.status, 401);

    // Replaying the old cookie value must also fail because DB session was revoked
    const replayClient = new ApiClient(ctx.baseUrl);
    const replayRes = await replayClient.get('/api/auth/me', {
      headers: { Cookie: savedCookieHeader },
    });
    assert.equal(replayRes.status, 401);
  });

  it('T1-F02-05: Playwright login form submits credentials and redirects to /dashboard', async () => {
    const email = uniqueEmail('pwlogin');
    const api = new ApiClient(ctx.baseUrl);
    await api.register({ name: 'Eve Playwright', email, password: 'Password123!' });

    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await page.goto(`${ctx.baseUrl}/login`, { waitUntil: 'networkidle' });
      await page.getByLabel(/email/i).fill(email);
      await page.getByLabel(/password/i).fill('Password123!');
      await Promise.all([
        page.waitForURL(/\/dashboard/, { timeout: 15000 }),
        page.getByRole('button', { name: /log in|sign in/i }).click(),
      ]);
      const bodyText = await page.locator('body').innerText();
      assert.ok(bodyText.includes('Eve Playwright') || bodyText.includes(email) || /dashboard/i.test(bodyText));
    } finally {
      await browser.close();
    }
  });
});
