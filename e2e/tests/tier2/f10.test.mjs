import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ApiClient } from '../../harness/api-client.mjs';
import { launchBrowser } from '../../harness/browser.mjs';
import { PROJECT_ROOT } from '../../harness/config.mjs';
import { checkReadmeDisclosures } from '../../harness/static-checks.mjs';
import { browserRegisterAndLogin, setupIsolatedSuite, uniqueEmail } from '../../harness/test-helpers.mjs';

describe('Tier 2 — F10: Documentation Hygiene, Accessibility & Security Headers', () => {
  const ctx = setupIsolatedSuite();

  it('T2-F10-01: README.md contains zero TODO/TBD placeholders or broken relative links', async () => {
    const res = await checkReadmeDisclosures(PROJECT_ROOT);
    assert.equal(res.ok, true, res.violations.join('; '));
  });

  it('T2-F10-02: README.md contains zero real secret tokens', async () => {
    const readme = await fs.readFile(path.join(PROJECT_ROOT, 'README.md'), 'utf8');
    assert.ok(!/sk_live_[A-Za-z0-9]{12,}/.test(readme));
    assert.ok(!/AIza[A-Za-z0-9_-]{20,}/.test(readme));
    assert.ok(!/sk-ant-[A-Za-z0-9_-]{20,}/.test(readme));
  });

  it('T2-F10-03: Keyboard Tab/Escape inside ApprovalGateDialog manages focus and returns focus to opener', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'A11y Tester' });

      const deal = await page.evaluate(async () => {
        const res = await fetch('/api/deals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rawBrief: 'A11y dialog test: $500 milestone.', preferredCurrency: 'USD' }),
        });
        return (await res.json()).deal;
      });

      await page.goto(`${ctx.baseUrl}/deals/${deal.id}`, { waitUntil: 'networkidle' });
      const opener = page.getByRole('button', { name: /review\s*(&|and)\s*approve|approve\s+(deal|milestones)/i });
      const openerInfo = await opener.evaluate((el) => {
        el.setAttribute('data-e2e-opener', 'approval-gate-btn');
        return {
          tag: el.tagName,
          text: (el.textContent || '').trim(),
        };
      });
      await opener.focus();
      await opener.click();

      const dialog = page.getByRole('dialog');
      await dialog.waitFor({ state: 'visible' });
      await page.keyboard.press('Tab');
      const focusInsideDialog = await page.evaluate(() => {
        const d = document.querySelector('dialog, [role="dialog"]');
        return d ? d.contains(document.activeElement) : false;
      });
      assert.equal(focusInsideDialog, true, 'Keyboard focus should be inside ApprovalGateDialog');

      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden', timeout: 5000 });

      const activeInfo = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el) return null;
        return {
          tag: el.tagName,
          text: (el.textContent || '').trim(),
          marker: el.getAttribute('data-e2e-opener'),
        };
      });
      assert.ok(activeInfo && activeInfo.tag !== 'BODY', 'Focus must not drop to document.body after Escape');
      assert.ok(
        activeInfo.marker === 'approval-gate-btn' ||
          (activeInfo.tag === openerInfo.tag && activeInfo.text === openerInfo.text),
        `Expected focus to return to opener (${openerInfo.tag} "${openerInfo.text}"), got ${JSON.stringify(activeInfo)}`,
      );
    } finally {
      await browser.close();
    }
  });

  it('T2-F10-04: Zero uncaught pageerror exceptions and zero 5xx responses across /login, /register, /dashboard, /deals/[id]', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      const pageErrors = [];
      const serverErrors = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));
      page.on('response', (res) => {
        if (res.status() >= 500) {
          serverErrors.push(`${res.status()} ${res.url()}`);
        }
      });

      await page.goto(`${ctx.baseUrl}/login`, { waitUntil: 'networkidle' });
      await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'Monitor Tester' });
      const deal = await page.evaluate(async () => {
        const res = await fetch('/api/deals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rawBrief: 'Monitor routes test: $500 milestone.', preferredCurrency: 'USD' }),
        });
        return (await res.json()).deal;
      });

      await page.goto(`${ctx.baseUrl}/dashboard`, { waitUntil: 'networkidle' });
      await page.goto(`${ctx.baseUrl}/deals/${deal.id}`, { waitUntil: 'networkidle' });

      assert.deepEqual(pageErrors, []);
      assert.deepEqual(serverErrors, []);
    } finally {
      await browser.close();
    }
  });

  it('T2-F10-05: Auth cookies have HttpOnly and JSON API endpoints return application/json', async () => {
    const api = new ApiClient(ctx.baseUrl);
    const reg = await api.register({
      name: 'Header Check',
      email: uniqueEmail('hdr'),
      password: 'Password123!',
    });
    assert.ok(reg.setCookies.some((c) => /httponly/i.test(c)));
    assert.match(reg.headers.get('content-type') || '', /application\/json/i);

    const health = await api.get('/api/health');
    assert.match(health.headers.get('content-type') || '', /application\/json/i);
  });
});
