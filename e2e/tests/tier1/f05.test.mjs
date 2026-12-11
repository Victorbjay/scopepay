import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { launchBrowser } from '../../harness/browser.mjs';
import {
  browserRegisterAndLogin,
  createAuthedUser,
  extractDeal,
  extractDealsList,
  setupIsolatedSuite,
} from '../../harness/test-helpers.mjs';

describe('Tier 1 — F05: Authoritative Server-Side Pricing Engine (USD/NGN)', () => {
  const ctx = setupIsolatedSuite();

  it('T1-F05-01: Server converts USD decimal amounts ($125.50 & $274.50) to exact cents (40000)', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const res = await api.createDeal({
      rawBrief: 'Design audit ($125.50) and component library ($274.50) [E2E_AMOUNTS:125.50,274.50]',
      preferredCurrency: 'USD',
    });
    assert.equal(res.status, 201, res.text);
    const deal = extractDeal(res.json);
    assert.deepEqual(
      deal.milestones.map((m) => m.amountMinor),
      [12550, 27450],
    );
    assert.equal(deal.totalAmountMinor, 40000);
  });

  it('T1-F05-02: Server converts NGN decimal amounts (₦1,500.25 & ₦3,499.75) to exact kobo (500000)', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const res = await api.createDeal({
      rawBrief: 'Local landing copy ₦1,500.25 and QA ₦3,499.75 [E2E_AMOUNTS:1500.25,3499.75]',
      preferredCurrency: 'NGN',
    });
    assert.equal(res.status, 201, res.text);
    const deal = extractDeal(res.json);
    assert.deepEqual(
      deal.milestones.map((m) => m.amountMinor),
      [150025, 349975],
    );
    assert.equal(deal.totalAmountMinor, 500000);
  });

  it('T1-F05-03: GET /api/deals and GET /api/deals/[dealId] return exact sum of persisted milestones', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const created = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'Retainer phases: $300 kickoff and $700 delivery.',
          preferredCurrency: 'USD',
        })
      ).json,
    );

    const listRes = await api.listDeals();
    assert.equal(listRes.status, 200);
    const listed = extractDealsList(listRes.json).find((d) => d.id === created.id);
    assert.ok(listed);
    assert.equal(listed.totalAmountMinor, 100000);

    const detailRes = await api.getDeal(created.id);
    assert.equal(detailRes.status, 200);
    const detail = extractDeal(detailRes.json);
    const sum = detail.milestones.reduce((acc, m) => acc + m.amountMinor, 0);
    assert.equal(detail.totalAmountMinor, sum);
  });

  it('T1-F05-04: PATCH /api/deals/[dealId] recomputes totalAmountMinor strictly server-side', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'Two-part build: $400 wireframe and $600 launch.',
          preferredCurrency: 'USD',
        })
      ).json,
    );

    const patchRes = await api.patchDeal(deal.id, {
      milestones: [
        { id: deal.milestones[0].id, amountMinor: 55000 },
      ],
    });
    assert.equal(patchRes.status, 200, patchRes.text);
    const updated = extractDeal(patchRes.json);
    assert.equal(updated.totalAmountMinor, 115000);
  });

  it('T1-F05-05: Playwright UI formats USD ($400.00) and NGN (₦5,000.00) cleanly from minor units', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      const user = await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'Pricing UI User' });

      // Create deals via authenticated browser context fetch so cookies match
      const created = await page.evaluate(async () => {
        const r1 = await fetch('/api/deals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rawBrief: 'USD display test [E2E_AMOUNTS:125.50,274.50]',
            preferredCurrency: 'USD',
          }),
        });
        const d1 = await r1.json();
        const r2 = await fetch('/api/deals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rawBrief: 'NGN display test [E2E_AMOUNTS:1500.25,3499.75]',
            preferredCurrency: 'NGN',
          }),
        });
        const d2 = await r2.json();
        return { d1: d1.deal || d1, d2: d2.deal || d2 };
      });

      assert.ok(user.email);
      await page.goto(`${ctx.baseUrl}/deals/${created.d1.id}`, { waitUntil: 'networkidle' });
      assert.match(await page.locator('body').innerText(), /\$400\.00/);

      await page.goto(`${ctx.baseUrl}/deals/${created.d2.id}`, { waitUntil: 'networkidle' });
      assert.match(await page.locator('body').innerText(), /₦5,000\.00/);
    } finally {
      await browser.close();
    }
  });
});
