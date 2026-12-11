import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { launchBrowser } from '../../harness/browser.mjs';
import { DEFAULT_TEST_SECRETS, PROJECT_ROOT } from '../../harness/config.mjs';
import { scanNextStaticBundles } from '../../harness/static-checks.mjs';
import { browserRegisterAndLogin, setupIsolatedSuite } from '../../harness/test-helpers.mjs';
import {
  buildCheckoutSessionAsyncSucceeded,
  buildCheckoutSessionCompleted,
  buildCheckoutSessionExpired,
  buildPaymentIntentFailed,
  signStripePayload,
} from '../../harness/webhook-signer.mjs';

const APPROVAL_BTN_RE = /review\s*(&|and)\s*approve|approve\s+(deal|milestones)/i;

async function submitBriefInUi(page, { briefText, currency = 'USD' }) {
  const briefField = page.getByLabel(/brief|scope|description/i).first();
  await briefField.fill(briefText);

  const labeledCurrency = page.getByLabel(/currency/i).first();
  const selectWithCurrency = page
    .locator('select')
    .filter({ has: page.locator(`option[value="${currency}"]`) })
    .first();

  if ((await labeledCurrency.count()) > 0 && (await labeledCurrency.evaluate((el) => el.tagName)) === 'SELECT') {
    await labeledCurrency.selectOption(currency);
  } else if ((await selectWithCurrency.count()) > 0) {
    await selectWithCurrency.selectOption(currency);
  } else {
    const currencyRe = new RegExp(`\\b${currency}\\b`, 'i');
    const radio = page.getByRole('radio', { name: currencyRe }).first();
    const btn = page.getByRole('button', { name: currencyRe }).first();
    const labelToggle = page.getByLabel(currencyRe).first();
    if ((await radio.count()) > 0) {
      await radio.click();
    } else if ((await btn.count()) > 0) {
      await btn.click();
    } else if ((await labelToggle.count()) > 0) {
      await labelToggle.click();
    }
  }

  const submitBtn = page.getByRole('button', { name: /generate|parse|create deal|submit/i }).first();
  const [createResp] = await Promise.all([
    page.waitForResponse(
      (res) => res.url().endsWith('/api/deals') && res.request().method() === 'POST',
      { timeout: 15000 },
    ),
    submitBtn.click(),
  ]);
  assert.equal(createResp.status(), 201, `Expected POST /api/deals 201, got ${createResp.status()}`);
  const createdJson = await createResp.json().catch(() => null);
  const createdId = createdJson?.deal?.id || createdJson?.id || null;

  try {
    await page.waitForURL(/\/deals\/[^/?#]+/, { timeout: 5000 });
  } catch {
    if (createdId) {
      const dealLink = page.locator(`a[href*="/deals/${createdId}"]`).first();
      if ((await dealLink.count()) > 0) {
        await Promise.all([
          page.waitForURL(/\/deals\/[^/?#]+/, { timeout: 10000 }),
          dealLink.click(),
        ]);
      } else {
        await page.goto(`${new URL(page.url()).origin}/deals/${createdId}`, { waitUntil: 'networkidle' });
      }
    }
  }

  const match = page.url().match(/\/deals\/([^/?#]+)/);
  assert.ok(match, `Expected navigation to /deals/[dealId], got ${page.url()}`);
  return match[1];
}

async function locateMilestoneAmountInput(page) {
  const explicitAmount = page.locator(
    'input[name*="amount" i]:not([name*="due" i]), input[data-testid*="amount" i]:not([data-testid*="due" i])',
  );
  if ((await explicitAmount.count()) > 0) {
    const count = await explicitAmount.count();
    return explicitAmount.nth(count >= 2 ? 1 : 0);
  }

  const labeledAmount = page.getByLabel(/amount|price/i);
  if ((await labeledAmount.count()) > 0) {
    const count = await labeledAmount.count();
    return labeledAmount.nth(count >= 2 ? 1 : 0);
  }

  // Fallback: inspect visible number inputs and exclude any dueDays/day inputs
  const candidateIndex = await page.evaluate(() => {
    const inputs = Array.from(document.querySelectorAll('input[type="number"]'));
    const matching = [];
    inputs.forEach((el, idx) => {
      const labelText = el.labels ? Array.from(el.labels).map((l) => l.textContent || '').join(' ') : '';
      const meta = [
        el.getAttribute('name') || '',
        el.getAttribute('id') || '',
        el.getAttribute('aria-label') || '',
        el.getAttribute('placeholder') || '',
        labelText,
      ].join(' ');
      if (!/\b(due|days?)\b/i.test(meta)) {
        matching.push(idx);
      }
    });
    if (matching.length >= 2) return matching[1];
    if (matching.length === 1) return matching[0];
    return -1;
  });

  if (candidateIndex >= 0) {
    return page.locator('input[type="number"]').nth(candidateIndex);
  }
  return null;
}

async function postSignedWebhook(baseUrl, secret, eventObj) {
  const { rawBody, signature } = signStripePayload(eventObj, secret);
  const res = await fetch(`${baseUrl}/api/webhooks/stripe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': signature },
    body: rawBody,
  });
  assert.equal(res.status, 200, `Webhook failed (${res.status}): ${await res.text()}`);
}

describe('Tier 4 — Real-World Playwright Chromium Workflows (6 Scenarios)', () => {
  const ctx = setupIsolatedSuite();

  it('T4-01: Agency USD brief-to-paid full browser journey', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'Studio Alpha' });

      // TestModeBanner visible on /dashboard
      assert.match(await page.locator('body').innerText(), /test mode/i);

      const dealId = await submitBriefInUi(page, {
        briefText: 'Redesign SaaS landing page + design system, $1,500 deposit and $2,500 final handoff.',
        currency: 'USD',
      });

      assert.match(await page.locator('body').innerText(), /\$4,000\.00/);

      // Checkout locked behind Human Approval Gate
      const checkoutBeforeCount = await page.getByRole('button', { name: /create.*checkout/i }).count();
      if (checkoutBeforeCount > 0) {
        assert.equal(await page.getByRole('button', { name: /create.*checkout/i }).first().isDisabled(), true);
      }

      // Open ApprovalGateDialog & confirm
      await page.getByRole('button', { name: APPROVAL_BTN_RE }).click();
      const dialog = page.getByRole('dialog');
      await dialog.waitFor({ state: 'visible' });
      await dialog.getByRole('button', { name: /confirm|approve/i }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 10000 });

      // Create Checkout Link for Milestone 1
      await page.getByRole('button', { name: /create.*checkout/i }).first().click();
      const checkoutLink = page.locator('a[href*="mock-checkout"], a[href*="checkout.stripe.com"]').first();
      await checkoutLink.waitFor({ state: 'visible', timeout: 10000 });

      const dealJson = await page.evaluate(async (id) => {
        const r = await fetch(`/api/deals/${id}`);
        const d = await r.json();
        return d.deal || d;
      }, dealId);
      const m1 = dealJson.milestones[0];
      const latestSessionId = m1.paymentSessions?.[0]?.stripeSessionId || 'cs_test_e2e_t401';

      await postSignedWebhook(
        ctx.baseUrl,
        ctx.webhookSecret,
        buildCheckoutSessionCompleted({
          sessionId: latestSessionId,
          dealId,
          milestoneId: m1.id,
          amountTotal: m1.amountMinor,
          currency: 'usd',
        }),
      );

      await page.reload({ waitUntil: 'networkidle' });
      assert.match(await page.locator('body').innerText(), /\bPAID\b/i);
    } finally {
      await browser.close();
    }
  });

  it('T4-02: Nigerian freelancer NGN brief-to-paid async workflow', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'Lagos Studio' });

      const dealId = await submitBriefInUi(page, {
        briefText: 'E-commerce store setup in Lagos, ₦250,000 upfront and ₦350,000 launch.',
        currency: 'NGN',
      });

      assert.match(await page.locator('body').innerText(), /₦600,000\.00/);

      await page.getByRole('button', { name: APPROVAL_BTN_RE }).click();
      const dialog = page.getByRole('dialog');
      await dialog.waitFor({ state: 'visible' });
      await dialog.getByRole('button', { name: /confirm|approve/i }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 10000 });

      await page.getByRole('button', { name: /create.*checkout/i }).first().click();
      await page.locator('a[href*="mock-checkout"], a[href*="checkout.stripe.com"]').first().waitFor({ state: 'visible', timeout: 10000 });

      const dealJson = await page.evaluate(async (id) => {
        const r = await fetch(`/api/deals/${id}`);
        const d = await r.json();
        return d.deal || d;
      }, dealId);
      const m1 = dealJson.milestones[0];
      assert.equal(dealJson.totalAmountMinor, 60000000);

      await postSignedWebhook(
        ctx.baseUrl,
        ctx.webhookSecret,
        buildCheckoutSessionAsyncSucceeded({
          sessionId: m1.paymentSessions?.[0]?.stripeSessionId || 'cs_test_e2e_t402',
          dealId,
          milestoneId: m1.id,
          amountTotal: m1.amountMinor,
          currency: 'ngn',
        }),
      );

      await page.reload({ waitUntil: 'networkidle' });
      const text = await page.locator('body').innerText();
      assert.match(text, /\bPAID\b/i);
      assert.match(text, /₦/);
    } finally {
      await browser.close();
    }
  });

  it('T4-03: Scope creep edit-after-approval re-gate workflow in browser', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'Scope Creep Agency' });

      const dealId = await submitBriefInUi(page, {
        briefText: 'Web app build: $500 discovery and $500 build [E2E_AMOUNTS:500,500].',
        currency: 'USD',
      });

      // Approve initially
      await page.getByRole('button', { name: APPROVAL_BTN_RE }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: /confirm|approve/i }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 10000 });

      // Edit Milestone 2 from 500 to 750 via Milestone Editor UI (excluding dueDays inputs)
      let targetAmountInput = await locateMilestoneAmountInput(page);
      if (!targetAmountInput) {
        const editBtns = page.getByRole('button', { name: /^edit|edit\s+milestone/i });
        const editCount = await editBtns.count();
        assert.ok(editCount > 0, 'Expected milestone amount inputs or an Edit button on deal page');
        await editBtns.nth(editCount >= 2 ? 1 : 0).click();
        targetAmountInput = await locateMilestoneAmountInput(page);
      }
      assert.ok(targetAmountInput, 'Expected to locate Milestone 2 amount input');
      await targetAmountInput.fill('750');

      const saveBtn = page.getByRole('button', { name: /save/i }).first();
      const [patchResp] = await Promise.all([
        page.waitForResponse(
          (res) => res.url().includes(`/api/deals/${dealId}`) && res.request().method() === 'PATCH',
          { timeout: 10000 },
        ),
        saveBtn.click(),
      ]);
      assert.equal(patchResp.ok(), true, `Expected PATCH /api/deals/${dealId} to succeed, got ${patchResp.status()}`);

      await page.reload({ waitUntil: 'networkidle' });
      assert.match(await page.locator('body').innerText(), /PENDING_APPROVAL|Pending Approval/i);

      const dealJson = await page.evaluate(async (id) => {
        const r = await fetch(`/api/deals/${id}`);
        const d = await r.json();
        return d.deal || d;
      }, dealId);
      const m2 = dealJson.milestones[1];
      assert.equal(m2.amountMinor, 75000, 'Expected Milestone 2 amountMinor to be updated to 75000 ($750.00)');

      // Confirm 409 checkout block while re-gated
      const blockedStatus = await page.evaluate(async (msId) => {
        const r = await fetch(`/api/milestones/${msId}/checkout`, { method: 'POST', body: '{}' });
        return r.status;
      }, m2.id);
      assert.equal(blockedStatus, 409);

      // Re-approve
      await page.getByRole('button', { name: APPROVAL_BTN_RE }).click();
      const reDialog = page.getByRole('dialog');
      await reDialog.waitFor({ state: 'visible' });
      await reDialog.getByRole('button', { name: /confirm|approve/i }).click();
      await reDialog.waitFor({ state: 'hidden', timeout: 10000 });

      assert.match(await page.locator('body').innerText(), /EDITED_RESET|Edited/i);
    } finally {
      await browser.close();
    }
  });

  it('T4-04: Declined card -> automated recovery follow-up -> retry checkout -> paid workflow', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'Recovery Agency' });

      const dealId = await submitBriefInUi(page, {
        briefText: 'Brand identity package: $900 kickoff milestone.',
        currency: 'USD',
      });

      await page.getByRole('button', { name: APPROVAL_BTN_RE }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: /confirm|approve/i }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 10000 });

      await page.getByRole('button', { name: /create.*checkout/i }).first().click();
      await page.locator('a[href*="mock-checkout"], a[href*="checkout.stripe.com"]').first().waitFor({ state: 'visible', timeout: 10000 });

      const dealJson = await page.evaluate(async (id) => {
        const r = await fetch(`/api/deals/${id}`);
        const d = await r.json();
        return d.deal || d;
      }, dealId);
      const m1 = dealJson.milestones[0];

      await postSignedWebhook(
        ctx.baseUrl,
        ctx.webhookSecret,
        buildPaymentIntentFailed({
          dealId,
          milestoneId: m1.id,
          amount: m1.amountMinor,
          declineCode: 'insufficient_funds',
          failureMessage: 'Your card has insufficient funds.',
        }),
      );

      await page.reload({ waitUntil: 'networkidle' });
      const bodyText = await page.locator('body').innerText();
      assert.match(bodyText, /\bFAILED\b/i);
      assert.match(bodyText, /insufficient funds/i);
      assert.match(bodyText, /simulated outbox/i);

      const retryBtn = page.getByRole('button', { name: /retry.*checkout|generate retry/i }).first();
      const [retryResp] = await Promise.all([
        page.waitForResponse(
          (res) => /\/api\/milestones\/[^/]+\/checkout/.test(res.url()) && res.request().method() === 'POST',
          { timeout: 10000 },
        ),
        retryBtn.click(),
      ]);
      assert.equal(retryResp.ok(), true, `Expected retry checkout POST to succeed, got ${retryResp.status()}`);

      const refreshed = await page.evaluate(async (id) => {
        const r = await fetch(`/api/deals/${id}`);
        const d = await r.json();
        return d.deal || d;
      }, dealId);
      const latestSessionId = refreshed.milestones[0].paymentSessions?.[0]?.stripeSessionId || 'cs_test_e2e_retry';

      await postSignedWebhook(
        ctx.baseUrl,
        ctx.webhookSecret,
        buildCheckoutSessionCompleted({
          sessionId: latestSessionId,
          dealId,
          milestoneId: m1.id,
          amountTotal: m1.amountMinor,
        }),
      );

      await page.reload({ waitUntil: 'networkidle' });
      assert.match(await page.locator('body').innerText(), /\bPAID\b/i);
    } finally {
      await browser.close();
    }
  });

  it('T4-05: Multi-milestone partial payment, expired session retry & deal completion', async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await browserRegisterAndLogin(page, ctx.baseUrl, { name: 'Multi Milestone Co' });

      const dealId = await submitBriefInUi(page, {
        briefText: '3-stage build [E2E_AMOUNTS:300,400,500] full project.',
        currency: 'USD',
      });

      await page.getByRole('button', { name: APPROVAL_BTN_RE }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: /confirm|approve/i }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 10000 });

      const dealJson = await page.evaluate(async (id) => {
        const r = await fetch(`/api/deals/${id}`);
        const d = await r.json();
        return d.deal || d;
      }, dealId);
      const [m1, m2, m3] = dealJson.milestones;

      // Pay M1
      const c1 = await page.evaluate(async (msId) => (await fetch(`/api/milestones/${msId}/checkout`, { method: 'POST', body: '{}' })).json(), m1.id);
      await postSignedWebhook(
        ctx.baseUrl,
        ctx.webhookSecret,
        buildCheckoutSessionCompleted({ sessionId: c1.stripeSessionId, dealId, milestoneId: m1.id, amountTotal: m1.amountMinor }),
      );

      // M2 expires -> verify UI shows EXPIRED -> retry & pay
      const c2 = await page.evaluate(async (msId) => (await fetch(`/api/milestones/${msId}/checkout`, { method: 'POST', body: '{}' })).json(), m2.id);
      await postSignedWebhook(
        ctx.baseUrl,
        ctx.webhookSecret,
        buildCheckoutSessionExpired({ sessionId: c2.stripeSessionId, dealId, milestoneId: m2.id, amountTotal: m2.amountMinor }),
      );
      await page.reload({ waitUntil: 'networkidle' });
      assert.match(await page.locator('body').innerText(), /\bEXPIRED\b/i);

      const c2Retry = await page.evaluate(async (msId) => (await fetch(`/api/milestones/${msId}/checkout`, { method: 'POST', body: '{}' })).json(), m2.id);
      await postSignedWebhook(
        ctx.baseUrl,
        ctx.webhookSecret,
        buildCheckoutSessionCompleted({ sessionId: c2Retry.stripeSessionId, dealId, milestoneId: m2.id, amountTotal: m2.amountMinor }),
      );

      // Pay M3
      const c3 = await page.evaluate(async (msId) => (await fetch(`/api/milestones/${msId}/checkout`, { method: 'POST', body: '{}' })).json(), m3.id);
      await postSignedWebhook(
        ctx.baseUrl,
        ctx.webhookSecret,
        buildCheckoutSessionCompleted({ sessionId: c3.stripeSessionId, dealId, milestoneId: m3.id, amountTotal: m3.amountMinor }),
      );

      await page.reload({ waitUntil: 'networkidle' });
      assert.match(await page.locator('body').innerText(), /COMPLETED|Completed/i);

      await page.goto(`${ctx.baseUrl}/dashboard`, { waitUntil: 'networkidle' });
      assert.match(await page.locator('body').innerText(), /COMPLETED|Completed/i);
    } finally {
      await browser.close();
    }
  });

  it('T4-06: Multi-tenant isolation & client tamper defense in browser with zero secrets in DOM/chunks', async () => {
    const browser = await launchBrowser();
    try {
      const ctxA = await browser.newContext();
      const pageA = await ctxA.newPage();
      await browserRegisterAndLogin(pageA, ctx.baseUrl, { name: 'Browser Owner A' });
      const dealAId = await submitBriefInUi(pageA, {
        briefText: 'Confidential client deal [E2E_AMOUNTS:1000,2000]',
        currency: 'USD',
      });

      const ctxB = await browser.newContext();
      const pageB = await ctxB.newPage();
      await browserRegisterAndLogin(pageB, ctx.baseUrl, { name: 'Browser Attacker B' });

      await pageB.goto(`${ctx.baseUrl}/deals/${dealAId}`, { waitUntil: 'networkidle' });
      const textB = await pageB.locator('body').innerText();
      assert.ok(!textB.includes('Confidential client deal'), 'Tenant B must never see Tenant A deal content');

      const tamperRes = await pageB.evaluate(async (id) => {
        const p = await fetch(`/api/deals/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ totalAmountMinor: 1 }),
        });
        const c = await fetch('/api/deals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rawBrief: 'Attacker own deal [E2E_AMOUNTS:500] with tampered total.',
            preferredCurrency: 'USD',
            totalAmountMinor: 1,
          }),
        });
        return { patchStatus: p.status, createStatus: c.status, createJson: await c.json().catch(() => null) };
      }, dealAId);

      assert.ok(tamperRes.patchStatus === 403 || tamperRes.patchStatus === 404);
      if (tamperRes.createStatus === 201) {
        const d = tamperRes.createJson?.deal || tamperRes.createJson;
        assert.equal(d.totalAmountMinor, 50000);
      } else {
        assert.ok(
          [400, 422].includes(tamperRes.createStatus),
          `Expected 201 (ignored tamper) or 400/422 (rejected tamper), got ${tamperRes.createStatus}`,
        );
      }

      const htmlA = await pageA.content();
      for (const secret of Object.values(DEFAULT_TEST_SECRETS)) {
        assert.ok(!htmlA.includes(secret), 'DOM/HTML must never contain server secrets');
      }
      const bundleCheck = await scanNextStaticBundles(PROJECT_ROOT, Object.values(DEFAULT_TEST_SECRETS));
      assert.equal(bundleCheck.ok, true, bundleCheck.violations.join('; '));

      await ctxA.close();
      await ctxB.close();
    } finally {
      await browser.close();
    }
  });
});
