import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { launchBrowser } from '../../harness/browser.mjs';
import {
  browserRegisterAndLogin,
  createAuthedUser,
  extractApprovalEvents,
  extractDeal,
  setupIsolatedSuite,
} from '../../harness/test-helpers.mjs';

describe('Tier 2 — F06: Human Approval Gate Bypass & Edge Cases', () => {
  const ctx = setupIsolatedSuite();

  it('T2-F06-01: POST /api/deals/[id]/approve with confirmGate=false or {} rejected; deal stays PENDING_APPROVAL', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (await api.createDeal({ rawBrief: 'Gate confirm test: $500.', preferredCurrency: 'USD' })).json,
    );

    const resFalse = await api.approveDeal(deal.id, { confirmGate: false });
    assert.ok(resFalse.status === 400 || resFalse.status === 422);

    const resEmpty = await api.approveDeal(deal.id, {});
    assert.ok(resEmpty.status === 400 || resEmpty.status === 422);

    const check = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(check.approvalStatus, 'PENDING_APPROVAL');
  });

  it('T2-F06-02: PATCH /api/deals/[id] cannot bypass approval gate by sending approvalStatus=APPROVED', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (await api.createDeal({ rawBrief: 'Bypass test: $500 milestone.', preferredCurrency: 'USD' })).json,
    );

    const res = await api.patchDeal(deal.id, {
      approvalStatus: 'APPROVED',
      status: 'APPROVED',
      milestones: [{ id: deal.milestones[0].id, approvalStatus: 'APPROVED' }],
    });
    if (res.status === 200) {
      assert.equal(extractDeal(res.json).approvalStatus, 'PENDING_APPROVAL');
    } else {
      assert.ok(res.status === 400 || res.status === 422);
    }

    const check = extractDeal((await api.getDeal(deal.id)).json);
    assert.equal(check.approvalStatus, 'PENDING_APPROVAL');
  });

  it('T2-F06-03: Editing title or amount of milestone 1 on 2-milestone approved deal resets to PENDING_APPROVAL', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'Two milestone approval reset: $300 step 1 and $700 step 2.',
          preferredCurrency: 'USD',
        })
      ).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });

    const patchRes = await api.patchDeal(deal.id, {
      milestones: [{ id: deal.milestones[0].id, title: 'Updated Scope Title', amountMinor: 35000 }],
    });
    assert.equal(patchRes.status, 200);
    const updated = extractDeal(patchRes.json);
    assert.equal(updated.approvalStatus, 'PENDING_APPROVAL');
    assert.equal(updated.milestones[0].approvalStatus, 'PENDING_APPROVAL');
    assert.ok(
      extractApprovalEvents(updated).some((e) => (e.action || e.eventType) === 'EDITED_RESET'),
      'Expected EDITED_RESET approval event',
    );
  });

  it('T2-F06-04: POST /api/deals/[id]/approve with foreign or invalid milestoneIds rejected cleanly', async () => {
    const userA = await createAuthedUser(ctx.baseUrl);
    const userB = await createAuthedUser(ctx.baseUrl);

    const dealA = extractDeal(
      (await userA.api.createDeal({ rawBrief: 'User A deal: $400.', preferredCurrency: 'USD' })).json,
    );
    const dealB = extractDeal(
      (await userB.api.createDeal({ rawBrief: 'User B deal: $400.', preferredCurrency: 'USD' })).json,
    );

    const res = await userA.api.approveDeal(dealA.id, {
      confirmGate: true,
      milestoneIds: [dealB.milestones[0].id, 'non_existent_ms_id'],
    });
    assert.ok([400, 403, 404, 422].includes(res.status), `Expected rejection, got ${res.status}`);

    const checkB = extractDeal((await userB.api.getDeal(dealB.id)).json);
    assert.equal(checkB.approvalStatus, 'PENDING_APPROVAL');
  });

  it('T2-F06-05: Pressing Escape inside ApprovalGateDialog closes without approving', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'Esc Dialog User' });

      const deal = await page.evaluate(async () => {
        const res = await fetch('/api/deals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rawBrief: 'Escape dialog test: $500 milestone.', preferredCurrency: 'USD' }),
        });
        return (await res.json()).deal;
      });

      await page.goto(`${ctx.baseUrl}/deals/${deal.id}`, { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: /review\s*(&|and)\s*approve|approve\s+(deal|milestones)/i }).click();
      const dialog = page.getByRole('dialog');
      await dialog.waitFor({ state: 'visible' });

      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden', timeout: 5000 });

      const checkoutCount = await page.getByRole('button', { name: /create.*checkout/i }).count();
      if (checkoutCount > 0) {
        assert.equal(await page.getByRole('button', { name: /create.*checkout/i }).first().isDisabled(), true);
      }
    } finally {
      await browser.close();
    }
  });
});
