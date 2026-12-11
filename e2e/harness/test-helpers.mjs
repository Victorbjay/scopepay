import crypto from 'node:crypto';
import { after, before } from 'node:test';
import { ApiClient } from './api-client.mjs';
import { DEFAULT_TEST_SECRETS, isLiveBaseUrlMode, isLiveKeysMode } from './config.mjs';
import { startAppServer } from './server-manager.mjs';

export function uniqueEmail(prefix = 'e2e') {
  return `${prefix}_${Date.now()}_${crypto.randomUUID().slice(0, 6)}@scopepay-test.local`;
}

export function setupIsolatedSuite(options = {}) {
  const ctx = {
    server: null,
    baseUrl: null,
    aiStub: null,
    stripeStub: null,
    webhookSecret:
      (isLiveKeysMode() || isLiveBaseUrlMode()) && process.env.STRIPE_WEBHOOK_SECRET
        ? process.env.STRIPE_WEBHOOK_SECRET
        : DEFAULT_TEST_SECRETS.stripeWebhookSecret,
  };

  before(async () => {
    const srv = await startAppServer(options);
    ctx.server = srv;
    ctx.baseUrl = srv.baseUrl;
    ctx.aiStub = srv.aiStub;
    ctx.stripeStub = srv.stripeStub;
  });

  after(async () => {
    if (ctx.server) {
      await ctx.server.stop();
    }
  });

  return ctx;
}

export async function createAuthedUser(baseUrl, { name = 'ScopePay E2E User', email, password = 'StrongPassword123!' } = {}) {
  const userEmail = email || uniqueEmail('user');
  const api = new ApiClient(baseUrl);
  const regRes = await api.register({ name, email: userEmail, password });
  if (regRes.status !== 200 && regRes.status !== 201) {
    throw new Error(`Failed to register test user (${regRes.status}): ${regRes.text}`);
  }
  if (!api.getCookieHeader()) {
    const loginRes = await api.login({ email: userEmail, password });
    if (loginRes.status !== 200) {
      throw new Error(`Failed to log in test user (${loginRes.status}): ${loginRes.text}`);
    }
  }
  const meRes = await api.me();
  const user = meRes.json?.user || regRes.json?.user || { email: userEmail, name };
  return { api, user, email: userEmail, password, name };
}

export function extractDeal(json) {
  if (!json) return null;
  return json.deal || json.data || json;
}

export function extractDealsList(json) {
  if (!json) return [];
  if (Array.isArray(json)) return json;
  return json.deals || json.items || json.data || [];
}

export function extractApprovalEvents(deal) {
  if (!deal) return [];
  return deal.approvalEvents || deal.approvalTimeline || deal.events || [];
}

export function extractAuditLogs(deal) {
  if (!deal) return [];
  return deal.auditLogs || deal.auditTrail || deal.timeline || [];
}

export function extractRecoveryFollowUps(deal) {
  if (!deal) return [];
  if (Array.isArray(deal.recoveryFollowUps)) return deal.recoveryFollowUps;
  if (Array.isArray(deal.recoveries)) return deal.recoveries;
  const collected = [];
  for (const m of deal.milestones || []) {
    if (Array.isArray(m.recoveryFollowUps)) collected.push(...m.recoveryFollowUps);
    if (Array.isArray(m.recoveries)) collected.push(...m.recoveries);
  }
  return collected;
}

export async function browserRegisterAndLogin(page, baseUrl, { name = 'Agency Owner', email, password = 'StrongPassword123!' } = {}) {
  const userEmail = email || uniqueEmail('ui');
  await page.goto(`${baseUrl}/register`, { waitUntil: 'networkidle' });
  await page.getByLabel(/name/i).fill(name);
  await page.getByLabel(/email/i).fill(userEmail);
  await page.getByLabel(/password/i).fill(password);
  await Promise.all([
    page.waitForURL(/\/(dashboard|login)/, { timeout: 15000 }),
    page.getByRole('button', { name: /register|create account|sign up/i }).click(),
  ]);

  if (page.url().includes('/login')) {
    await page.getByLabel(/email/i).fill(userEmail);
    await page.getByLabel(/password/i).fill(password);
    await Promise.all([
      page.waitForURL(/\/dashboard/, { timeout: 15000 }),
      page.getByRole('button', { name: /log in|sign in/i }).click(),
    ]);
  }

  return { name, email: userEmail, password };
}
