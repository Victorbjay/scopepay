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

describe('Tier 1 — F06: Human Approval Gate & Milestone Editing', () => {
  const ctx = setupIsolatedSuite();

  it('T1-F06-01: Newly created deal and all milestones start in PENDING_APPROVAL', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const res = await api.createDeal({
      rawBrief: 'Portal design and implementation: $500 design and $1,000 build.',
      preferredCurrency: 'USD',
    });
    assert.equal(res.status, 201);
    const deal = extractDeal(res.json);
    assert.equal(deal.approvalStatus, 'PENDING_APPROVAL');
    assert.ok(deal.milestones.every((m) => m.approvalStatus === 'PENDING_APPROVAL'));
  });

  it('T1-F06-02: POST /api/deals/[dealId]/approve with confirmGate=true transitions to APPROVED', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'Approval test brief: $300 discovery and $700 delivery.',
          preferredCurrency: 'USD',
        })
      ).json,
    );

    const approveRes = await api.approveDeal(deal.id, { confirmGate: true, notes: 'LGTM' });
    assert.equal(approveRes.status, 200, approveRes.text);
    const approved = extractDeal(approveRes.json);
    assert.equal(approved.approvalStatus, 'APPROVED');
    assert.ok(approved.approvedAt);
    assert.ok(approved.milestones.every((m) => m.approvalStatus === 'APPROVED'));
  });

  it('T1-F06-03: GET /api/deals/[dealId] returns ApprovalEvent snapshot and notes', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'Audit trail brief: $400 prototype and $600 handoff.',
          preferredCurrency: 'USD',
        })
      ).json,
    );

    await api.approveDeal(deal.id, { confirmGate: true, notes: 'Verified scope & totals' });
    const detail = extractDeal((await api.getDeal(deal.id)).json);
    const events = extractApprovalEvents(detail);
    const approvedEvent = events.find((e) => e.action === 'APPROVED' || e.eventType === 'APPROVED');
    assert.ok(approvedEvent, 'Expected APPROVED ApprovalEvent in deal timeline');
    assert.match(JSON.stringify(approvedEvent), /Verified scope & totals/);
  });

  it('T1-F06-04: PATCH /api/deals/[dealId] after approval resets to PENDING_APPROVAL and logs EDITED_RESET', async () => {
    const { api } = await createAuthedUser(ctx.baseUrl);
    const deal = extractDeal(
      (
        await api.createDeal({
          rawBrief: 'Edit reset brief: $400 milestone 1 and $600 milestone 2.',
          preferredCurrency: 'USD',
        })
      ).json,
    );
    await api.approveDeal(deal.id, { confirmGate: true });

    const patchRes = await api.patchDeal(deal.id, {
      milestones: [{ id: deal.milestones[0].id, amountMinor: 45000 }],
    });
    assert.equal(patchRes.status, 200);
    const updated = extractDeal(patchRes.json);
    assert.equal(updated.approvalStatus, 'PENDING_APPROVAL');
    assert.equal(updated.milestones[0].approvalStatus, 'PENDING_APPROVAL');

    const detail = extractDeal((await api.getDeal(deal.id)).json);
    const events = extractApprovalEvents(detail);
    assert.ok(
      events.some((e) => (e.action || e.eventType) === 'EDITED_RESET'),
      'Expected EDITED_RESET event after post-approval edit',
    );
  });

  it('T1-F06-05: Playwright ApprovalGateDialog opens modally and unlocks Checkout CTA on confirm', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'Gate Dialog Tester' });

      const deal = await page.evaluate(async () => {
        const res = await fetch('/api/deals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rawBrief: 'Dialog test deal: $500 kickoff and $1,000 completion.',
            preferredCurrency: 'USD',
          }),
        });
        const data = await res.json();
        return data.deal || data;
      });

      await page.goto(`${ctx.baseUrl}/deals/${deal.id}`, { waitUntil: 'networkidle' });
      const reviewBtn = page.getByRole('button', { name: /review\s*(&|and)\s*approve|approve\s+(deal|milestones)/i });
      await reviewBtn.click();

      const dialog = page.getByRole('dialog');
      await dialog.waitFor({ state: 'visible' });
      assert.match(await dialog.innerText(), /\$1,500\.00/);

      const confirmBtn = dialog.getByRole('button', { name: /confirm|approve/i });
      await confirmBtn.click();

      await page.getByRole('button', { name: /create.*checkout/i }).first().waitFor({ state: 'visible', timeout: 10000 });
    } finally {
      await browser.close();
    }
  });
});
