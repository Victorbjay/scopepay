import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const E2E_ROOT = path.resolve(__dirname, '..');
export const PROJECT_ROOT = path.resolve(E2E_ROOT, '..');
export const TMP_ROOT = path.join(E2E_ROOT, '.tmp');
export const PRELOAD_PATH = path.join(E2E_ROOT, 'harness', 'stripe-preload.cjs');

export const DEFAULT_CHROMIUM_PATHS = [
  process.env.E2E_CHROMIUM_PATH,
  'C:\\Users\\USER\\AppData\\Local\\ms-playwright\\chromium-1255\\chrome-win64\\chrome.exe',
  'C:\\Users\\USER\\AppData\\Local\\ms-playwright\\chromium_headless_shell-1255\\chrome-headless-shell-win64\\chrome-headless-shell.exe',
].filter(Boolean);

export const DEFAULT_TEST_SECRETS = Object.freeze({
  authSecret: 'e2e-test-auth-secret-32-chars-minimum-012345',
  stripeSecretKey: 'sk_test_e2e_mock_key_000000000000000000',
  stripeWebhookSecret: 'whsec_e2e_mock_webhook_secret_00000000',
  aiApiKey: 'sk-e2e-mock-ai-key-00000000000000000000',
});

export function isLiveBaseUrlMode() {
  return Boolean(process.env.E2E_BASE_URL && process.env.E2E_BASE_URL.trim());
}

export function isLiveKeysMode() {
  return process.env.E2E_USE_LIVE_KEYS === '1';
}

export async function getEphemeralPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Failed to allocate ephemeral TCP port')));
        return;
      }
      const { port } = address;
      server.close((closeErr) => {
        if (closeErr) reject(closeErr);
        else resolve(port);
      });
    });
  });
}

export function createRunTempDir(prefix = 'run') {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  const runId = `${prefix}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const tmpDir = path.join(TMP_ROOT, runId);
  fs.mkdirSync(tmpDir, { recursive: true });
  const dbPath = path.join(tmpDir, 'e2e.db');
  const databaseUrl = `file:${dbPath.replace(/\\/g, '/')}`;
  return { runId, tmpDir, dbPath, databaseUrl };
}

export function cleanupRunTempDir(tmpDir) {
  if (!tmpDir || process.env.E2E_KEEP_TMP === '1') {
    return;
  }
  try {
    fs.rmSync(tmpDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  } catch {
    // Best-effort Windows handle cleanup
  }
}

export function formatNodeRequireOption(absPath) {
  const normalized = absPath.replace(/\\/g, '/');
  return normalized.includes(' ') ? `--require "${normalized}"` : `--require ${normalized}`;
}

export function buildChildEnv({
  databaseUrl,
  aiBaseUrl,
  stripeStubUrl,
  preloadPath = PRELOAD_PATH,
  overrides = {},
} = {}) {
  const env = { ...process.env };
  env.NODE_ENV = 'production';
  if (databaseUrl) {
    env.DATABASE_URL = databaseUrl;
  }

  if (!isLiveKeysMode()) {
    env.AUTH_SECRET = DEFAULT_TEST_SECRETS.authSecret;
    env.STRIPE_SECRET_KEY = DEFAULT_TEST_SECRETS.stripeSecretKey;
    env.STRIPE_WEBHOOK_SECRET = DEFAULT_TEST_SECRETS.stripeWebhookSecret;
    env.AI_API_KEY = DEFAULT_TEST_SECRETS.aiApiKey;
    env.AI_PROVIDER = 'openai';
    env.AI_MODEL = 'gpt-4o-mini';
    if (aiBaseUrl) {
      env.AI_BASE_URL = aiBaseUrl;
    }
    if (stripeStubUrl) {
      env.E2E_STRIPE_STUB_URL = stripeStubUrl;
      const parsedStub = new URL(stripeStubUrl);
      env.STRIPE_API_HOST = parsedStub.hostname;
      env.STRIPE_API_PORT = parsedStub.port;
      env.STRIPE_API_PROTOCOL = parsedStub.protocol.replace(':', '');
      const existingNodeOpts = (env.NODE_OPTIONS || '').trim();
      const requireFlag = formatNodeRequireOption(preloadPath);
      env.NODE_OPTIONS = existingNodeOpts ? `${existingNodeOpts} ${requireFlag}` : requireFlag;
    }
  }

  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined || value === null) {
      delete env[key];
    } else {
      env[key] = String(value);
    }
  }

  return env;
}
