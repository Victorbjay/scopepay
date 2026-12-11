import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import { launchBrowser } from '../harness/browser.mjs';
import {
  DEFAULT_TEST_SECRETS,
  E2E_ROOT,
  PRELOAD_PATH,
  cleanupRunTempDir,
  createRunTempDir,
  formatNodeRequireOption,
} from '../harness/config.mjs';
import {
  checkEnvExample,
  checkGitIgnoreAndTrackedFiles,
  checkReadmeDisclosures,
  scanClientSecretHygiene,
  scanNextStaticBundles,
} from '../harness/static-checks.mjs';
import { startStubAiServer } from '../harness/stub-ai-server.mjs';
import { startStubStripeServer } from '../harness/stub-stripe-server.mjs';
import { validateRegistryAndFiles } from '../harness/test-registry.mjs';
import {
  buildCheckoutSessionCompleted,
  signStripePayload,
  verifyStripePayload,
} from '../harness/webhook-signer.mjs';

const execFileAsync = promisify(execFile);

async function collectCodeFiles(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.tmp') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectCodeFiles(full)));
    } else if (/\.(mjs|cjs|js|ts)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe('ScopePay E2E Pre-M5 Self-Check (6 Gates)', () => {
  it('Gate 1: All .mjs and .cjs files under e2e/ pass node --check syntax verification', async () => {
    const files = await collectCodeFiles(E2E_ROOT);
    assert.ok(files.length >= 25, `Expected >=25 files in e2e/, got ${files.length}`);

    for (const file of files) {
      if (file.endsWith('.mjs') || file.endsWith('.cjs')) {
        await execFileAsync(process.execPath, ['--check', file], { cwd: E2E_ROOT });
      }
    }
  });

  it('Gate 2: Test registry enforces >=50 T1, >=50 T2, >=10 T3, >=5 T4 and 100% file ID parity (121 canonical IDs)', async () => {
    const validation = await validateRegistryAndFiles(E2E_ROOT);
    assert.equal(validation.ok, true, `Registry errors: ${validation.errors.join('; ')}`);
    assert.equal(validation.summary.counts.tier1, 50);
    assert.equal(validation.summary.counts.tier2, 51);
    assert.equal(validation.summary.counts.tier3, 14);
    assert.equal(validation.summary.counts.tier4, 6);
    assert.equal(validation.summary.total, 121);
  });

  it('Gate 3: Zero src coupling — no forbidden relative source, alias, or ORM client imports', async () => {
    const files = await collectCodeFiles(E2E_ROOT);
    const parentSrc = ['..', 'src'].join('/');
    const aliasPrefix = '@' + '/';
    const srcLib = '/src/' + 'lib';
    const ormPkg = '@prisma' + '/client';
    const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const forbiddenImportRegex = new RegExp(
      `(?:from\\s+['"]|require\\s*\\(\\s*['"]|import\\s*\\(\\s*['"])(?:[^'"]*${escapeRegex(parentSrc)}|${escapeRegex(aliasPrefix)}|[^'"]*${escapeRegex(srcLib)}|${escapeRegex(ormPkg)})`,
    );

    const violations = [];
    for (const file of files) {
      const content = await fs.readFile(file, 'utf8');
      if (forbiddenImportRegex.test(content)) {
        violations.push(path.relative(E2E_ROOT, file));
      }
    }
    assert.deepEqual(violations, [], `Found forbidden src coupling imports in: ${violations.join(', ')}`);
  });

  it('Gate 4: Live Stub AI + Live Stub Stripe + stripe-preload.cjs round-trip in isolated child Node process', async () => {
    const aiStub = await startStubAiServer();
    const stripeStub = await startStubStripeServer();
    try {
      // 4a. Test Stub AI USD, NGN, recovery, and error modes
      const usdRes = await fetch(`${aiStub.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${DEFAULT_TEST_SECRETS.aiApiKey}`,
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Build SaaS landing page, $1,500 upfront and $2,500 launch' }],
        }),
      });
      assert.equal(usdRes.status, 200);
      const usdJson = await usdRes.json();
      const usdParsed = JSON.parse(usdJson.choices[0].message.content);
      assert.equal(usdParsed.currency, 'USD');
      assert.deepEqual(
        usdParsed.milestones.map((m) => m.amountMajor),
        [1500, 2500],
      );
      assert.equal(aiStub.requests[0].authorization, `Bearer ${DEFAULT_TEST_SECRETS.aiApiKey}`);

      const ngnRes = await fetch(`${aiStub.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer sk-test' },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'E-commerce store ₦250,000 and ₦350,000' }],
        }),
      });
      assert.equal(ngnRes.status, 200);
      const ngnParsed = JSON.parse((await ngnRes.json()).choices[0].message.content);
      assert.equal(ngnParsed.currency, 'NGN');
      assert.deepEqual(
        ngnParsed.milestones.map((m) => m.amountMajor),
        [250000, 350000],
      );

      const errRes = await fetch(`${aiStub.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'Test [E2E_AI_ERROR]' }] }),
      });
      assert.equal(errRes.status, 500);

      const timeoutRes = await fetch(`${aiStub.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'Test [E2E_AI_TIMEOUT]' }] }),
      });
      assert.equal(timeoutRes.status, 504);

      // Verify brief prompts containing "recovery" or "decline" are NOT misclassified as recovery drafts
      const recoveryWordBriefRes = await fetch(`${aiStub.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [
            { role: 'user', content: 'Build a disaster recovery SaaS portal, $1,500 upfront and $2,500 final' },
          ],
        }),
      });
      assert.equal(recoveryWordBriefRes.status, 200);
      const recoveryWordBrief = JSON.parse((await recoveryWordBriefRes.json()).choices[0].message.content);
      assert.equal(recoveryWordBrief.currency, 'USD');
      assert.ok(Array.isArray(recoveryWordBrief.milestones), 'Expected Brief JSON with milestones array');
      assert.deepEqual(
        recoveryWordBrief.milestones.map((m) => m.amountMajor),
        [1500, 2500],
      );

      const declineWordBriefRes = await fetch(`${aiStub.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [
            {
              role: 'user',
              content: 'Track customer churn and decline metrics dashboard, $800 deposit and $1,200 handoff',
            },
          ],
        }),
      });
      assert.equal(declineWordBriefRes.status, 200);
      const declineWordBrief = JSON.parse((await declineWordBriefRes.json()).choices[0].message.content);
      assert.ok(Array.isArray(declineWordBrief.milestones), 'Expected Brief JSON for decline-metrics brief');
      assert.deepEqual(
        declineWordBrief.milestones.map((m) => m.amountMajor),
        [800, 1200],
      );

      // Verify explicit preferredCurrency cue wins over NGN mention in prompt body
      const mixedCurrencyRes = await fetch(`${aiStub.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [
            { role: 'user', content: 'Preferred currency: USD (supported: USD, NGN). Build app for $500.' },
          ],
        }),
      });
      assert.equal(mixedCurrencyRes.status, 200);
      const mixedCurrencyParsed = JSON.parse((await mixedCurrencyRes.json()).choices[0].message.content);
      assert.equal(mixedCurrencyParsed.currency, 'USD');
      assert.deepEqual(
        mixedCurrencyParsed.milestones.map((m) => m.amountMajor),
        [500],
      );

      // Verify structural recovery cues still produce Recovery JSON
      const recoveryDraftRes = await fetch(`${aiStub.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [
            {
              role: 'user',
              content: 'Generate recovery draft for failureReason: Your card was declined. declineCode: insufficient_funds',
            },
          ],
        }),
      });
      assert.equal(recoveryDraftRes.status, 200);
      const recoveryDraft = JSON.parse((await recoveryDraftRes.json()).choices[0].message.content);
      assert.ok(recoveryDraft.subject && recoveryDraft.body && recoveryDraft.suggestedAction);

      // 4b. Test real Stripe Node SDK in child Node process with NODE_OPTIONS stripe-preload.cjs
      const childScript = `
        import Stripe from 'stripe';
        const stripe = new Stripe('sk_test_dummy_e2e_key');
        const session = await stripe.checkout.sessions.create(
          {
            mode: 'payment',
            line_items: [{
              quantity: 1,
              price_data: {
                currency: 'usd',
                unit_amount: 150000,
                product_data: { name: 'Milestone 1' }
              }
            }],
            metadata: { dealId: 'deal_1', milestoneId: 'ms_1', userId: 'usr_1' },
            payment_intent_data: {
              metadata: { dealId: 'deal_1', milestoneId: 'ms_1', userId: 'usr_1' }
            },
            success_url: 'http://127.0.0.1:3000/deals/deal_1?status=success',
            cancel_url: 'http://127.0.0.1:3000/deals/deal_1?status=cancel'
          },
          { idempotencyKey: 'idem_e2e_self_check_1' }
        );
        let evilFetchHijacked = false;
        try {
          await fetch('https://api.stripe.com.evil.local/v1/checkout/sessions', {
            method: 'POST',
            body: 'mode=payment',
          });
          evilFetchHijacked = true;
        } catch {
          evilFetchHijacked = false;
        }
        console.log(JSON.stringify({ id: session.id, url: session.url, amount_total: session.amount_total, evilFetchHijacked }));
      `;

      const childOut = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', childScript], {
          cwd: E2E_ROOT,
          env: {
            ...process.env,
            E2E_STRIPE_STUB_URL: stripeStub.origin,
            NODE_OPTIONS: formatNodeRequireOption(PRELOAD_PATH),
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d) => (stdout += d.toString('utf8')));
        child.stderr.on('data', (d) => (stderr += d.toString('utf8')));
        child.on('close', (code) => {
          if (code === 0) resolve(stdout.trim());
          else reject(new Error(`Child Stripe preload test failed (${code}): ${stderr}`));
        });
      });

      const sessionResult = JSON.parse(childOut);
      assert.match(sessionResult.id, /^cs_test_e2e_/);
      assert.ok(sessionResult.url.startsWith(`${stripeStub.origin}/mock-checkout/`));
      assert.equal(sessionResult.amount_total, 150000);
      assert.equal(sessionResult.evilFetchHijacked, false, 'patchedFetch must NOT hijack api.stripe.com.evil.local');

      assert.equal(stripeStub.requests.length, 1);
      const recorded = stripeStub.requests[0];
      assert.equal(recorded.authorization, 'Bearer sk_test_dummy_e2e_key');
      assert.equal(recorded.idempotencyKey, 'idem_e2e_self_check_1');
      assert.equal(recorded.unitAmount, 150000);
      assert.equal(recorded.currency, 'usd');
      assert.equal(recorded.metadata.dealId, 'deal_1');
      assert.equal(recorded.metadata.milestoneId, 'ms_1');
      assert.equal(recorded.paymentIntentMetadata.milestoneId, 'ms_1');
    } finally {
      await aiStub.close();
      await stripeStub.close();
    }
  });

  it('Gate 5: Real HMAC webhook signer passes constructEvent and rejects 1-byte tampered payload', () => {
    const evt = buildCheckoutSessionCompleted({
      sessionId: 'cs_test_e2e_0001',
      dealId: 'deal_1',
      milestoneId: 'ms_1',
      amountTotal: 5000,
      currency: 'usd',
    });
    const { rawBody, signature } = signStripePayload(evt, DEFAULT_TEST_SECRETS.stripeWebhookSecret);

    const verified = verifyStripePayload(rawBody, signature, DEFAULT_TEST_SECRETS.stripeWebhookSecret);
    assert.equal(verified.id, evt.id);
    assert.equal(verified.type, 'checkout.session.completed');

    // 1-byte mutation must fail StripeSignatureVerificationError
    const mutatedBody = `${rawBody} `;
    assert.throws(
      () => verifyStripePayload(mutatedBody, signature, DEFAULT_TEST_SECRETS.stripeWebhookSecret),
      /signature/i,
    );

    // Wrong secret must fail
    assert.throws(
      () => verifyStripePayload(rawBody, signature, 'whsec_wrong_secret_000000000000'),
      /signature/i,
    );
  });

  it('Gate 6: Static checkers pass/fail on fixtures and cached Chromium launches cleanly', async () => {
    const passDir = createRunTempDir('sc_pass');
    const failDir = createRunTempDir('sc_fail');

    try {
      // Build passing fixture tree
      await fs.mkdir(path.join(passDir.tmpDir, 'src', 'components'), { recursive: true });
      await fs.mkdir(path.join(passDir.tmpDir, '.next', 'static', 'chunks'), { recursive: true });
      await fs.writeFile(
        path.join(passDir.tmpDir, 'src', 'components', 'Banner.tsx'),
        `'use client';\nexport function Banner() { return <div>Test Mode</div>; }\n`,
      );
      await fs.writeFile(
        path.join(passDir.tmpDir, '.next', 'static', 'chunks', 'main.js'),
        `console.log("clean client bundle");\n`,
      );
      await fs.writeFile(
        path.join(passDir.tmpDir, '.env.example'),
        `DATABASE_URL="file:./dev.db"\nAUTH_SECRET="replace-me"\nSTRIPE_SECRET_KEY="sk_test_placeholder"\nSTRIPE_WEBHOOK_SECRET="whsec_placeholder"\nAI_API_KEY="placeholder"\n`,
      );
      await fs.writeFile(
        path.join(passDir.tmpDir, '.gitignore'),
        `node_modules/\n.next/\n.env*\n!.env.example\n*.db\n`,
      );
      await fs.writeFile(
        path.join(passDir.tmpDir, 'README.md'),
        `# ScopePay\n\nRuns in Stripe **Test Mode** targeting account \`acct_1TvyxF8l3q18LT8a\`.\nRecovery notifications use a **simulated** outbox (no live emails/SMS sent).\nUses **AI** for brief parsing and recovery drafts.\n\n## Setup\nCopy \`.env.example\` to \`.env.local\`, run \`npx prisma migrate dev\`, \`npm run build\`, and \`stripe listen --forward-to http://localhost:3000/api/webhooks/stripe\`.\n`,
      );

      assert.equal((await scanClientSecretHygiene(passDir.tmpDir)).ok, true);
      assert.equal((await scanNextStaticBundles(passDir.tmpDir)).ok, true);
      assert.equal((await checkEnvExample(passDir.tmpDir)).ok, true);
      assert.equal((await checkGitIgnoreAndTrackedFiles(passDir.tmpDir)).ok, true);
      assert.equal((await checkReadmeDisclosures(passDir.tmpDir)).ok, true);

      // Build failing fixture tree
      await fs.mkdir(path.join(failDir.tmpDir, 'src', 'components'), { recursive: true });
      await fs.mkdir(path.join(failDir.tmpDir, '.next', 'static', 'chunks'), { recursive: true });
      await fs.writeFile(
        path.join(failDir.tmpDir, 'src', 'components', 'Leaky.tsx'),
        `'use client';\nconst k = process.env.NEXT_PUBLIC_STRIPE_SECRET_KEY;\nconst s = process.env.AI_API_KEY;\n`,
      );
      await fs.writeFile(
        path.join(failDir.tmpDir, '.next', 'static', 'chunks', 'leak.js'),
        `window.__KEY__ = "${'sk_' + 'test_'}AbCdEfGhIjKlMnOpQrStUvWx";\n`,
      );
      await fs.writeFile(
        path.join(failDir.tmpDir, '.env.example'),
        `STRIPE_SECRET_KEY="${'sk_' + 'live_'}ReAlLeAkEdSeCrEt123456"\n`,
      );
      await fs.writeFile(path.join(failDir.tmpDir, '.gitignore'), `node_modules/\n`);
      await fs.writeFile(path.join(failDir.tmpDir, 'README.md'), `# Todo\nTODO finish docs\n`);

      assert.equal((await scanClientSecretHygiene(failDir.tmpDir)).ok, false);
      assert.equal((await scanNextStaticBundles(failDir.tmpDir)).ok, false);
      assert.equal((await checkEnvExample(failDir.tmpDir)).ok, false);
      assert.equal((await checkGitIgnoreAndTrackedFiles(failDir.tmpDir)).ok, false);
      assert.equal((await checkReadmeDisclosures(failDir.tmpDir)).ok, false);

      // Additional adversarial static-check fixtures: sk-proj-*, underscore sk_test_*, and commented # .env*
      const advDir = createRunTempDir('sc_adv');
      try {
        await fs.mkdir(path.join(advDir.tmpDir, '.next', 'static', 'chunks'), { recursive: true });
        await fs.writeFile(
          path.join(advDir.tmpDir, '.next', 'static', 'chunks', 'proj.js'),
          `window.k = "${'sk-' + 'proj-'}AbCdEfGhIjKlMnOpQrStUvWxYz1234567890";\n`,
        );
        assert.equal((await scanNextStaticBundles(advDir.tmpDir)).ok, false, 'Must catch sk-proj-* literal');

        await fs.writeFile(
          path.join(advDir.tmpDir, '.next', 'static', 'chunks', 'proj.js'),
          `window.k = "${'sk_' + 'test_'}e2e_mock_key_000000000000000000";\n`,
        );
        assert.equal(
          (await scanNextStaticBundles(advDir.tmpDir)).ok,
          false,
          'Must catch underscore sk_test_* literal even without extraForbiddenValues',
        );

        await fs.writeFile(
          path.join(advDir.tmpDir, '.gitignore'),
          `# .env*\nnode_modules/\n.next/\n*.db\n`,
        );
        assert.equal(
          (await checkGitIgnoreAndTrackedFiles(advDir.tmpDir)).ok,
          false,
          'Must reject commented-out # .env* rule in .gitignore',
        );
      } finally {
        cleanupRunTempDir(advDir.tmpDir);
      }
    } finally {
      cleanupRunTempDir(passDir.tmpDir);
      cleanupRunTempDir(failDir.tmpDir);
    }

    // Cached Chromium launch smoke check
    const browser = await launchBrowser();
    try {
      const version = browser.version();
      assert.ok(version && version.length > 0, 'Expected non-empty Chromium version');
      const page = await browser.newPage();
      await page.setContent('<h1>ScopePay Self-Check</h1>');
      const heading = await page.locator('h1').textContent();
      assert.equal(heading, 'ScopePay Self-Check');
    } finally {
      await browser.close();
    }
  });
});
