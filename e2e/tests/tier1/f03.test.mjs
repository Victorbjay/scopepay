import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { launchBrowser } from '../../harness/browser.mjs';
import { browserRegisterAndLogin, setupIsolatedSuite } from '../../harness/test-helpers.mjs';

describe('Tier 1 — F03: UI Shell & Test Mode Disclosure Banner', () => {
  const ctx = setupIsolatedSuite();

  it('T1-F03-01: /login and /register render 200 with accessible labels, submit buttons, and TestModeBanner', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      for (const route of ['/login', '/register']) {
        const res = await page.goto(`${ctx.baseUrl}${route}`, { waitUntil: 'networkidle' });
        assert.equal(res.status(), 200);
        await page.getByLabel(/email/i).waitFor({ state: 'visible' });
        await page.getByLabel(/password/i).waitFor({ state: 'visible' });
        const submitBtn = page.getByRole('button', { name: /log in|sign in|register|create account|sign up/i });
        assert.equal(await submitBtn.isVisible(), true);
        const bodyText = await page.locator('body').innerText();
        assert.match(bodyText, /test mode/i);
      }
    } finally {
      await browser.close();
    }
  });

  it('T1-F03-02: Authenticated /dashboard TestModeBanner discloses acct_1TvyxF8l3q18LT8a, Test Mode, AI, and Simulated Outbox', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'Banner Tester' });
      const banner = page.locator('[data-testid="test-mode-banner"], [role="region"]').first();
      await banner.waitFor({ state: 'visible' });
      const text = await page.locator('body').innerText();
      assert.match(text, /acct_1TvyxF8l3q18LT8a/);
      assert.match(text, /test mode/i);
      assert.match(text, /\bAI\b/i);
      assert.match(text, /simulated/i);
    } finally {
      await browser.close();
    }
  });

  it('T1-F03-03: Password input on /login has type=password, autocomplete=current-password, and permits paste', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await page.goto(`${ctx.baseUrl}/login`, { waitUntil: 'networkidle' });
      const pwInput = page.getByLabel(/password/i);
      assert.equal(await pwInput.getAttribute('type'), 'password');
      assert.equal(await pwInput.getAttribute('autocomplete'), 'current-password');

      // Verify paste is not blocked
      await pwInput.focus();
      const pasted = await page.evaluate(() => {
        const el = document.activeElement;
        const dt = new DataTransfer();
        dt.setData('text/plain', 'PastedSecret123!');
        const evt = new ClipboardEvent('paste', { clipboardData: dt, cancelable: true, bubbles: true });
        return el.dispatchEvent(evt);
      });
      assert.equal(pasted, true, 'Paste event must not be prevented on password field');
    } finally {
      await browser.close();
    }
  });

  it('T1-F03-04: Navigating between /register and /login works with zero console errors or pageerrors', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
      });

      await page.goto(`${ctx.baseUrl}/register`, { waitUntil: 'networkidle' });
      const loginLink = page.getByRole('link', { name: /log in|sign in/i }).first();
      await Promise.all([page.waitForURL(/\/login/), loginLink.click()]);
      assert.match(page.url(), /\/login/);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it('T1-F03-05: Authenticated /dashboard renders semantic <main>, <header>, and non-empty title', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'Semantic Tester' });
      const title = await page.title();
      assert.ok(title.trim().length > 0);
      assert.ok((await page.locator('main').count()) >= 1);
      assert.ok((await page.locator('header').count()) >= 1);
    } finally {
      await browser.close();
    }
  });
});
