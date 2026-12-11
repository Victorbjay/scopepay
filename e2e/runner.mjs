import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { E2E_ROOT, PROJECT_ROOT, isLiveBaseUrlMode } from './harness/config.mjs';
import { runNextBuild } from './harness/server-manager.mjs';
import { TEST_MANIFEST, getManifestSummary, validateRegistryAndFiles } from './harness/test-registry.mjs';

function parseArgs(argv) {
  const args = new Set(argv);
  const tierArg = argv.find((a) => a.startsWith('--tier='));
  return {
    selfCheck: args.has('--self-check'),
    list: args.has('--list'),
    help: args.has('--help') || args.has('-h'),
    tier: tierArg ? tierArg.split('=')[1].toLowerCase() : null,
  };
}

function collectTestFilesForTier(tier) {
  const dirs = [];
  if (tier === '1' || tier === 'all') dirs.push(path.join(E2E_ROOT, 'tests', 'tier1'));
  if (tier === '2' || tier === 'all') dirs.push(path.join(E2E_ROOT, 'tests', 'tier2'));
  if (tier === '3' || tier === 'all') dirs.push(path.join(E2E_ROOT, 'tests', 'tier3'));
  if (tier === '4' || tier === 'all') dirs.push(path.join(E2E_ROOT, 'tests', 'tier4'));

  const files = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    const entries = fs.readdirSync(dir).sort();
    for (const entry of entries) {
      if (entry.endsWith('.test.mjs')) {
        files.push(path.join(dir, entry));
      }
    }
  }
  return files;
}

function runNodeTest(files, env = process.env) {
  return new Promise((resolve, reject) => {
    const testArgs =
      files.length > 1
        ? ['--test', '--test-concurrency=4', ...files]
        : ['--test', ...files];
    const child = spawn(process.execPath, testArgs, {
      cwd: E2E_ROOT,
      stdio: 'inherit',
      env,
      windowsHide: true,
    });
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
}

async function handleList() {
  const validation = await validateRegistryAndFiles(E2E_ROOT);
  const summary = getManifestSummary();

  console.log('ScopePay Opaque-Box E2E Test Manifest');
  console.log('=====================================');
  for (const tierNum of [1, 2, 3, 4]) {
    const entries = TEST_MANIFEST.filter((e) => e.tier === tierNum);
    console.log(`\nTier ${tierNum} (${entries.length} cases):`);
    for (const entry of entries) {
      console.log(`  ${entry.id.padEnd(10)} [${entry.feature.padEnd(5)}] ${entry.file} — ${entry.title}`);
    }
  }
  console.log('\nSummary:');
  console.log(`  Tier 1: ${summary.counts.tier1} (Features F01-F10: ${JSON.stringify(summary.byFeatureTier1)})`);
  console.log(`  Tier 2: ${summary.counts.tier2} (Features F01-F10: ${JSON.stringify(summary.byFeatureTier2)})`);
  console.log(`  Tier 3: ${summary.counts.tier3}`);
  console.log(`  Tier 4: ${summary.counts.tier4}`);
  console.log(`  Total : ${summary.total}`);

  if (!validation.ok) {
    console.error('\nRegistry validation errors:');
    for (const err of validation.errors) {
      console.error(`  - ${err}`);
    }
    process.exitCode = 1;
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.help || (!opts.selfCheck && !opts.list && !opts.tier)) {
    console.log('Usage: node runner.mjs [--self-check | --list | --tier=1|2|3|4|all]');
    process.exitCode = opts.help ? 0 : 1;
    return;
  }

  if (opts.list) {
    await handleList();
    return;
  }

  if (opts.selfCheck) {
    const selfCheckFile = path.join(E2E_ROOT, 'tests', 'self-check.test.mjs');
    const code = await runNodeTest([selfCheckFile]);
    process.exitCode = code;
    return;
  }

  if (!['1', '2', '3', '4', 'all'].includes(opts.tier)) {
    console.error(`Invalid --tier value: ${opts.tier}. Expected 1, 2, 3, 4, or all.`);
    process.exitCode = 1;
    return;
  }

  const files = collectTestFilesForTier(opts.tier);
  if (files.length === 0) {
    console.error(`No test files found for tier=${opts.tier}`);
    process.exitCode = 1;
    return;
  }

  const childEnv = { ...process.env };
  if (!isLiveBaseUrlMode() && process.env.E2E_SKIP_BUILD !== '1') {
    const buildRes = await runNextBuild(PROJECT_ROOT);
    childEnv.E2E_SKIP_BUILD = '1';
    if (buildRes && !buildRes.skipped) {
      childEnv.E2E_BUILD_VERIFIED = '1';
    }
  }

  const code = await runNodeTest(files, childEnv);
  process.exitCode = code;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
