import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { launchBrowser } from '../../harness/browser.mjs';
import { ApiClient } from '../../harness/api-client.mjs';
import { browserRegisterAndLogin, setupIsolatedSuite, uniqueEmail } from '../../harness/test-helpers.mjs';

describe('Tier 2 — F03: UI Shell & Banner Edge/Validation Cases', () => {
  const ctx = setupIsolatedSuite();

  it('T2-F03-01: Wrong /login password renders visible role=alert and preserves typed email', async () => {
    const email = uniqueEmail('uilogin');
    await new ApiClient(ctx.baseUrl).register({ name: 'Login Alert', email, password: 'Password123!' });

    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await page.goto(`${ctx.baseUrl}/login`, { waitUntil: 'networkidle' });
      await page.getByLabel(/email/i).fill(email);
      await page.getByLabel(/password/i).fill('WrongPass999!');
      await page.getByRole('button', { name: /log in|sign in/i }).click();

      // Filter out Next.js' empty route-announcer (role=alert) so we assert on the app's error alert.
      const alertEl = page.getByRole('alert').filter({ hasText: /\S/ }).first();
      await alertEl.waitFor({ state: 'visible', timeout: 10000 });
      assert.ok((await alertEl.innerText()).trim().length > 0);
      assert.equal(await page.getByLabel(/email/i).inputValue(), email);
    } finally {
      await browser.close();
    }
  });

  it('T2-F03-02: Short/invalid password on /register shows role=alert and keeps user on /register', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await page.goto(`${ctx.baseUrl}/register`, { waitUntil: 'networkidle' });
      await page.getByLabel(/name/i).fill('Short Pw');
      await page.getByLabel(/email/i).fill(uniqueEmail('shortpw'));
      await page.getByLabel(/password/i).fill('123');
      await page.getByRole('button', { name: /register|create account|sign up/i }).click();

      const alertEl = page.getByRole('alert').first();
      await alertEl.waitFor({ state: 'visible', timeout: 10000 });
      assert.match(page.url(), /\/register/);
    } finally {
      await browser.close();
    }
  });

  it('T2-F03-03: Visiting /deals/non-existent-id while logged in shows graceful not-found UI', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));
      await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'NotFound Tester' });

      await page.goto(`${ctx.baseUrl}/deals/non-existent-deal-99999`, { waitUntil: 'networkidle' });
      const text = await page.locator('body').innerText();
      assert.match(text, /not found|doesn.?t exist|404|back to dashboard/i);
      assert.deepEqual(pageErrors, []);
    } finally {
      await browser.close();
    }
  });

  it('T2-F03-04: /login and /register have zero horizontal overflow at 375px mobile width', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await page.setViewportSize({ width: 375, height: 812 });
      for (const route of ['/login', '/register']) {
        await page.goto(`${ctx.baseUrl}${route}`, { waitUntil: 'networkidle' });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        );
        assert.equal(overflow, false, `Horizontal overflow on ${route} at 375px`);
      }
    } finally {
      await browser.close();
    }
  });

  it('T2-F03-05: Rapid double-click on login submit disables button safely without crash', async () => {
    const email = uniqueEmail('dblclick');
    await new ApiClient(ctx.baseUrl).register({ name: 'Double Click', email, password: 'Password123!' });

    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));

      // Slight delay on login API so in-flight disabled state is observable
      await page.route('**/api/auth/login', async (route) => {
        await new Promise((r) => setTimeout(r, 250));
        await route.continue();
      });

      await page.goto(`${ctx.baseUrl}/login`, { waitUntil: 'networkidle' });
      await page.getByLabel(/email/i).fill(email);
      await page.getByLabel(/password/i).fill('Password123!');
      const btn = page.getByRole('button', { name: /log in|sign in/i });
      await btn.click();
      const disabledDuringSubmit = await btn.isDisabled();
      assert.equal(disabledDuringSubmit, true, 'Submit button should disable while login request is in flight');

      await page.waitForURL(/\/dashboard/, { timeout: 15000 });
      assert.deepEqual(pageErrors, []);
    } finally {
      await browser.close();
    }
  });
});
