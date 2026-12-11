import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { ApiClient } from '../../harness/api-client.mjs';
import {
  DEFAULT_TEST_SECRETS,
  PROJECT_ROOT,
  cleanupRunTempDir,
  createRunTempDir,
  isLiveBaseUrlMode,
} from '../../harness/config.mjs';
import { runNextBuild, runPrismaMigrateDeploy, startAppServer } from '../../harness/server-manager.mjs';
import { checkEnvExample, checkGitIgnoreAndTrackedFiles } from '../../harness/static-checks.mjs';

const execFileAsync = promisify(execFile);

describe('Tier 1 — F01: Project Scaffold & Secret Hygiene Config', () => {
  let preBuildResult = null;
  const ctx = {
    server: null,
    baseUrl: null,
  };

  before(async () => {
    if (!isLiveBaseUrlMode() && process.env.E2E_BUILD_VERIFIED !== '1') {
      preBuildResult = await runNextBuild(PROJECT_ROOT);
    }
    const srv = await startAppServer({ skipBuild: true });
    ctx.server = srv;
    ctx.baseUrl = srv.baseUrl;
  });

  after(async () => {
    if (ctx.server) {
      await ctx.server.stop();
    }
  });

  it('T1-F01-01: TypeScript typecheck (tsc --noEmit) exits 0 with zero errors', async () => {
    const tscBin = path.join(PROJECT_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
    const { stdout, stderr } = await execFileAsync(process.execPath, [tscBin, '--noEmit'], {
      cwd: PROJECT_ROOT,
    });
    assert.equal(stderr, '', `Unexpected tsc stderr: ${stderr}`);
    assert.ok(!/error TS\d+/i.test(stdout), `Unexpected TS errors: ${stdout}`);
  });

  it('T1-F01-02: Production Next.js build succeeds and creates .next manifest', async (t) => {
    if (process.env.E2E_BUILD_VERIFIED !== '1') {
      if (isLiveBaseUrlMode()) {
        const hasLocalBuild = await fs
          .stat(path.join(PROJECT_ROOT, '.next', 'BUILD_ID'))
          .then((s) => s.isFile())
          .catch(() => false);
        if (!hasLocalBuild) {
          t.skip('Skipping local .next artifact check in E2E_BASE_URL mode when .next is absent');
          return;
        }
      } else {
        assert.ok(preBuildResult, 'Expected pre-start runNextBuild result');
        assert.ok(preBuildResult.code === 0 || preBuildResult.skipped, 'Expected clean Next.js build');
      }
    }

    const buildId = await fs.readFile(path.join(PROJECT_ROOT, '.next', 'BUILD_ID'), 'utf8');
    assert.ok(buildId.trim().length > 0, 'Expected non-empty .next/BUILD_ID');

    const routesManifest = JSON.parse(
      await fs.readFile(path.join(PROJECT_ROOT, '.next', 'routes-manifest.json'), 'utf8'),
    );
    assert.ok(routesManifest && typeof routesManifest === 'object', 'Expected valid .next/routes-manifest.json');

    const appBuildManifest = JSON.parse(
      await fs.readFile(path.join(PROJECT_ROOT, '.next', 'app-build-manifest.json'), 'utf8'),
    );
    assert.ok(appBuildManifest && typeof appBuildManifest === 'object', 'Expected valid .next/app-build-manifest.json');
  });

  it('T1-F01-03: Prisma migrate deploy applies committed migrations cleanly to isolated SQLite DB', async () => {
    const tmp = createRunTempDir('t1_f01_03');
    try {
      const deployRes = await runPrismaMigrateDeploy(PROJECT_ROOT, tmp.databaseUrl);
      assert.equal(deployRes.code, 0);
      const prismaBin = path.join(PROJECT_ROOT, 'node_modules', 'prisma', 'build', 'index.js');
      const statusRes = await execFileAsync(process.execPath, [prismaBin, 'migrate', 'status'], {
        cwd: PROJECT_ROOT,
        env: { ...process.env, DATABASE_URL: tmp.databaseUrl },
      });
      assert.match(statusRes.stdout, /Database schema is up to date/i);
    } finally {
      cleanupRunTempDir(tmp.tmpDir);
    }
  });

  it('T1-F01-04: GET /api/health returns 200 JSON with zero secret fields', async () => {
    const api = new ApiClient(ctx.baseUrl);
    const res = await api.get('/api/health');
    assert.equal(res.status, 200);
    assert.ok(res.json && typeof res.json === 'object', 'Health endpoint should return JSON');
    const serialized = JSON.stringify(res.json);
    assert.ok(!serialized.includes(DEFAULT_TEST_SECRETS.stripeSecretKey));
    assert.ok(!serialized.includes(DEFAULT_TEST_SECRETS.stripeWebhookSecret));
    assert.ok(!serialized.includes(DEFAULT_TEST_SECRETS.aiApiKey));
    assert.ok(!serialized.includes(DEFAULT_TEST_SECRETS.authSecret));
  });

  it('T1-F01-05: .gitignore and .env.example satisfy secret hygiene requirements', async () => {
    const gitignoreCheck = await checkGitIgnoreAndTrackedFiles(PROJECT_ROOT);
    assert.equal(gitignoreCheck.ok, true, gitignoreCheck.violations.join('; '));

    const envExampleCheck = await checkEnvExample(PROJECT_ROOT);
    assert.equal(envExampleCheck.ok, true, envExampleCheck.violations.join('; '));
  });
});
