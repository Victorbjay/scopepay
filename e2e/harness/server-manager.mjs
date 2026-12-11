import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  PROJECT_ROOT,
  PRELOAD_PATH,
  TMP_ROOT,
  DEFAULT_TEST_SECRETS,
  buildChildEnv,
  cleanupRunTempDir,
  createRunTempDir,
  getEphemeralPort,
  isLiveBaseUrlMode,
  isLiveKeysMode,
} from './config.mjs';
import { startStubAiServer } from './stub-ai-server.mjs';
import { startStubStripeServer } from './stub-stripe-server.mjs';

let sharedBuildPromise = null;

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

async function acquireBuildLock(lockPath = path.join(TMP_ROOT, 'next-build.lock'), timeoutMs = 10 * 60 * 1000) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: Date.now() }), 'utf8');
      return () => {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
        try {
          fs.rmSync(lockPath, { force: true });
        } catch {
          // ignore
        }
      };
    } catch (err) {
      if (err && err.code !== 'EEXIST') {
        throw err;
      }
      try {
        const raw = fs.readFileSync(lockPath, 'utf8');
        const parsed = JSON.parse(raw);
        const ageMs = Date.now() - Number(parsed?.createdAt || 0);
        if (!isPidAlive(parsed?.pid) || ageMs > timeoutMs) {
          fs.rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > timeoutMs) {
            fs.rmSync(lockPath, { force: true });
            continue;
          }
        } catch {
          continue;
        }
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  throw new Error(`Timed out after ${timeoutMs}ms waiting for Next.js build lock at ${lockPath}`);
}

function runNodeScript(scriptPath, args, { cwd = PROJECT_ROOT, env = process.env, label = 'node' } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr?.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ code, stdout, stderr });
      } else {
        const err = new Error(
          `${label} exited with code ${code}\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`,
        );
        err.code = code;
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      }
    });
  });
}

export async function runPrismaMigrateDeploy(rootDir = PROJECT_ROOT, databaseUrl) {
  const prismaBin = path.join(rootDir, 'node_modules', 'prisma', 'build', 'index.js');
  if (!fs.existsSync(prismaBin)) {
    throw new Error(`Prisma CLI binary not found at ${prismaBin}`);
  }
  return runNodeScript(prismaBin, ['migrate', 'deploy'], {
    cwd: rootDir,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    label: 'prisma migrate deploy',
  });
}

export async function runNextBuild(rootDir = PROJECT_ROOT, { force = false, envOverrides = {} } = {}) {
  const buildIdPath = path.join(rootDir, '.next', 'BUILD_ID');
  if (!force && process.env.E2E_SKIP_BUILD === '1' && fs.existsSync(buildIdPath)) {
    return { skipped: true };
  }

  if (!force && sharedBuildPromise) {
    return sharedBuildPromise;
  }

  const nextBin = path.join(rootDir, 'node_modules', 'next', 'dist', 'bin', 'next');
  if (!fs.existsSync(nextBin)) {
    throw new Error(`Next.js CLI binary not found at ${nextBin}`);
  }

  const promise = (async () => {
    const releaseLock = await acquireBuildLock();
    try {
      if (!force && process.env.E2E_SKIP_BUILD === '1' && fs.existsSync(buildIdPath)) {
        return { skipped: true };
      }

      const buildTemp = createRunTempDir('build');
      const buildEnv = {
        ...process.env,
        DATABASE_URL: process.env.DATABASE_URL || buildTemp.databaseUrl,
        AUTH_SECRET: process.env.AUTH_SECRET || DEFAULT_TEST_SECRETS.authSecret,
        STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY || DEFAULT_TEST_SECRETS.stripeSecretKey,
        STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET || DEFAULT_TEST_SECRETS.stripeWebhookSecret,
        AI_API_KEY: process.env.AI_API_KEY || DEFAULT_TEST_SECRETS.aiApiKey,
        ...envOverrides,
      };

      try {
        return await runNodeScript(nextBin, ['build'], {
          cwd: rootDir,
          env: buildEnv,
          label: 'next build',
        });
      } finally {
        cleanupRunTempDir(buildTemp.tmpDir);
      }
    } finally {
      releaseLock();
    }
  })();

  if (!force) {
    sharedBuildPromise = promise;
  }
  return promise;
}

async function waitForServerReady(baseUrl, childRef, logs, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  const targets = [`${baseUrl}/api/health`, `${baseUrl}/login`];

  while (Date.now() < deadline) {
    if (childRef.exited) {
      throw new Error(
        `Next.js server exited prematurely with code ${childRef.exitCode}\nstdout:\n${logs.stdout}\nstderr:\n${logs.stderr}`,
      );
    }

    for (const target of targets) {
      try {
        const res = await fetch(target, { redirect: 'manual' });
        if (res.status >= 200 && res.status < 400) {
          return;
        }
      } catch {
        // Server still binding
      }
    }

    await new Promise((r) => setTimeout(r, 250));
  }

  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for Next.js at ${baseUrl}\nstdout:\n${logs.stdout}\nstderr:\n${logs.stderr}`,
  );
}

export async function startAppServer({
  rootDir = PROJECT_ROOT,
  skipBuild = false,
  envOverrides = {},
  enableStubs = !isLiveKeysMode(),
  startupTimeoutMs = 35000,
} = {}) {
  if (isLiveBaseUrlMode()) {
    return {
      baseUrl: process.env.E2E_BASE_URL.replace(/\/$/, ''),
      port: null,
      isExternal: true,
      aiStub: null,
      stripeStub: null,
      tmpDir: null,
      dbPath: null,
      env: process.env,
      logs: { stdout: '', stderr: '' },
      async stop() {},
    };
  }

  let aiStub = null;
  let stripeStub = null;

  if (enableStubs) {
    aiStub = await startStubAiServer();
    stripeStub = await startStubStripeServer();
  }

  const runTmp = createRunTempDir('suite');
  let child = null;
  const logs = { stdout: '', stderr: '' };

  try {
    if (!skipBuild) {
      await runNextBuild(rootDir);
    }

    await runPrismaMigrateDeploy(rootDir, runTmp.databaseUrl);

    const port = await getEphemeralPort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const childEnv = buildChildEnv({
      databaseUrl: runTmp.databaseUrl,
      aiBaseUrl: aiStub?.baseUrl,
      stripeStubUrl: stripeStub?.origin,
      preloadPath: PRELOAD_PATH,
      overrides: envOverrides,
    });

    const nextBin = path.join(rootDir, 'node_modules', 'next', 'dist', 'bin', 'next');
    const childRef = { exited: false, exitCode: null };

    child = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(port)], {
      cwd: rootDir,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    child.stdout?.on('data', (chunk) => {
      logs.stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk) => {
      logs.stderr += chunk.toString('utf8');
    });
    child.on('exit', (code) => {
      childRef.exited = true;
      childRef.exitCode = code;
    });

    await waitForServerReady(baseUrl, childRef, logs, startupTimeoutMs);

    return {
      baseUrl,
      port,
      isExternal: false,
      aiStub,
      stripeStub,
      tmpDir: runTmp.tmpDir,
      dbPath: runTmp.dbPath,
      databaseUrl: runTmp.databaseUrl,
      env: childEnv,
      logs,
      async stop() {
        if (child && !childRef.exited) {
          await new Promise((resolve) => {
            const forceTimer = setTimeout(() => {
              try {
                child.kill('SIGKILL');
              } catch {
                // ignore
              }
              resolve();
            }, 5000);
            child.once('exit', () => {
              clearTimeout(forceTimer);
              resolve();
            });
            try {
              child.kill('SIGTERM');
            } catch {
              clearTimeout(forceTimer);
              resolve();
            }
          });
        }
        if (aiStub) await aiStub.close();
        if (stripeStub) await stripeStub.close();
        cleanupRunTempDir(runTmp.tmpDir);
      },
    };
  } catch (err) {
    if (child) {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
    if (aiStub) await aiStub.close();
    if (stripeStub) await stripeStub.close();
    cleanupRunTempDir(runTmp.tmpDir);
    throw err;
  }
}

export async function withAppServer(fn, options = {}) {
  const srv = await startAppServer(options);
  try {
    return await fn(srv);
  } finally {
    await srv.stop();
  }
}
