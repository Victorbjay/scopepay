import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { launchBrowser } from '../../harness/browser.mjs';
import { PROJECT_ROOT } from '../../harness/config.mjs';
import { checkReadmeDisclosures } from '../../harness/static-checks.mjs';
import { browserRegisterAndLogin, setupIsolatedSuite } from '../../harness/test-helpers.mjs';

describe('Tier 1 — F10: Documentation (README.md) & Final Polish', () => {
  const ctx = setupIsolatedSuite();

  it('T1-F10-01: README.md exists, is non-empty, and discloses Test Mode account acct_1TvyxF8l3q18LT8a', async () => {
    const readme = await fs.readFile(path.join(PROJECT_ROOT, 'README.md'), 'utf8');
    assert.ok(readme.trim().length > 200);
    assert.match(readme, /acct_1TvyxF8l3q18LT8a/);
    assert.match(readme, /test\s+mode/i);
  });

  it('T1-F10-02: README.md explicitly discloses simulated outbox and AI-assisted components', async () => {
    const readme = await fs.readFile(path.join(PROJECT_ROOT, 'README.md'), 'utf8');
    assert.match(readme, /simulated/i);
    assert.match(readme, /\bAI\b/i);
  });

  it('T1-F10-03: README.md documents .env.local, prisma migrate, build/dev, stripe listen, and test commands', async () => {
    const check = await checkReadmeDisclosures(PROJECT_ROOT);
    assert.equal(check.ok, true, check.violations.join('; '));
  });

  it('T1-F10-04: Deal detail page has zero horizontal overflow at 375x812 mobile and 1280x800 desktop', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'Responsive User' });
      const deal = await page.evaluate(async () => {
        const res = await fetch('/api/deals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rawBrief: 'Responsive layout test: $500 design and $500 engineering.',
            preferredCurrency: 'USD',
          }),
        });
        return (await res.json()).deal;
      });

      for (const viewport of [
        { width: 375, height: 812 },
        { width: 1280, height: 800 },
      ]) {
        await page.setViewportSize(viewport);
        await page.goto(`${ctx.baseUrl}/deals/${deal.id}`, { waitUntil: 'networkidle' });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        );
        assert.equal(overflow, false, `Horizontal overflow detected at ${viewport.width}x${viewport.height}`);
      }
    } finally {
      await browser.close();
    }
  });

  it('T1-F10-05: StatusBadge elements convey state via visible text and SVG icon (not color-only)', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'Badge Tester' });
      const deal = await page.evaluate(async () => {
        const res = await fetch('/api/deals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rawBrief: 'Badge accessibility test: $500 deliverable.',
            preferredCurrency: 'USD',
          }),
        });
        return (await res.json()).deal;
      });

      await page.goto(`${ctx.baseUrl}/deals/${deal.id}`, { waitUntil: 'networkidle' });
      const explicitBadges = page.locator('[data-testid="status-badge"], [class*="badge"]');
      const explicitCount = await explicitBadges.count();
      const statusKeywordRegex =
        /PENDING|APPROVED|PAID|FAILED|EXPIRED|CHECKOUT[\s_]*CREATED|COMPLETED|EDITED|UNPAID|IN[\s_]*PROGRESS|DRAFT/i;

      const matchedBadges = [];
      if (explicitCount > 0) {
        for (let i = 0; i < explicitCount; i++) {
          const el = explicitBadges.nth(i);
          const text = (await el.innerText()).trim();
          const svgCount = await el.locator('svg').count();
          matchedBadges.push({ text, svgCount, source: `explicit[${i}]` });
        }
      } else {
        const fallbackCandidates = page.locator('main span:has(svg), main [role="status"]:has(svg)');
        const candidateCount = await fallbackCandidates.count();
        for (let i = 0; i < candidateCount; i++) {
          const el = fallbackCandidates.nth(i);
          const text = (await el.innerText()).trim();
          if (!statusKeywordRegex.test(text)) {
            continue;
          }
          const svgCount = await el.locator('svg').count();
          matchedBadges.push({ text, svgCount, source: `main-status[${i}]` });
        }
      }

      assert.ok(
        matchedBadges.length >= 1,
        'Expected at least one status badge with visible status text and SVG icon on deal detail page',
      );
      for (const [i, badge] of matchedBadges.entries()) {
        assert.ok(badge.text.length > 0, `StatusBadge[${i}] (${badge.source}) must have visible text`);
        assert.ok(badge.svgCount >= 1, `StatusBadge[${i}] (${badge.source}: ${badge.text}) must include an SVG icon`);
      }
    } finally {
      await browser.close();
    }
  });
});
