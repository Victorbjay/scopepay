import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { PROJECT_ROOT } from './config.mjs';

const execFileAsync = promisify(execFile);

const FORBIDDEN_CLIENT_ENV_PATTERNS = [
  /\bSTRIPE_SECRET_KEY\b/,
  /\bSTRIPE_WEBHOOK_SECRET\b/,
  /\bAI_API_KEY\b/,
  /\bAUTH_SECRET\b/,
  /\bNEXT_PUBLIC_STRIPE_SECRET_KEY\b/,
  /\bNEXT_PUBLIC_STRIPE_WEBHOOK_SECRET\b/,
  /\bNEXT_PUBLIC_AI_API_KEY\b/,
  /\bNEXT_PUBLIC_AUTH_SECRET\b/,
];

const REAL_SECRET_LITERAL_PATTERNS = [
  /sk_live_[A-Za-z0-9_]{12,}/,
  /sk_test_[A-Za-z0-9_]{16,}/,
  /whsec_[A-Za-z0-9_]{16,}/,
  /AIza[A-Za-z0-9_-]{20,}/,
  /sk-ant-[A-Za-z0-9_-]{20,}/,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/,
];

const PLACEHOLDER_ALLOWLIST = /(placeholder|your_|example|dummy|sample|test_key|e2e_mock|xxx|<[^>]+>)/i;

async function pathExists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function listFilesRecursive(dir) {
  if (!(await pathExists(dir))) return [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursive(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

export async function scanClientSecretHygiene(rootDir = PROJECT_ROOT) {
  const violations = [];
  const srcDir = path.join(rootDir, 'src');
  const componentsDir = path.join(srcDir, 'components');
  const allSrcFiles = await listFilesRecursive(srcDir);

  for (const file of allSrcFiles) {
    if (!/\.(ts|tsx|js|jsx|mjs)$/.test(file)) continue;
    const content = await fs.readFile(file, 'utf8');
    const rel = path.relative(rootDir, file).replace(/\\/g, '/');
    const isComponent = file.startsWith(componentsDir + path.sep);
    const isUseClient = /^\s*['"]use client['"]\s*;?/m.test(content);

    if (!isComponent && !isUseClient) continue;

    for (const pattern of FORBIDDEN_CLIENT_ENV_PATTERNS) {
      if (pattern.test(content)) {
        violations.push(`${rel}: references forbidden server secret identifier ${pattern}`);
      }
    }
    for (const pattern of REAL_SECRET_LITERAL_PATTERNS) {
      const m = content.match(pattern);
      if (m && !PLACEHOLDER_ALLOWLIST.test(m[0])) {
        violations.push(`${rel}: contains real-looking secret literal ${m[0].slice(0, 12)}...`);
      }
    }
  }

  return { ok: violations.length === 0, violations };
}

export async function scanNextStaticBundles(rootDir = PROJECT_ROOT, extraForbiddenValues = []) {
  const staticDir = path.join(rootDir, '.next', 'static');
  const violations = [];
  const files = await listFilesRecursive(staticDir);

  if (files.length === 0) {
    violations.push('No files found under .next/static/ (next build output missing)');
    return { ok: false, violations, scannedFiles: 0 };
  }

  let jsCount = 0;
  for (const file of files) {
    if (!file.endsWith('.js')) continue;
    jsCount += 1;
    const content = await fs.readFile(file, 'utf8');
    const rel = path.relative(rootDir, file).replace(/\\/g, '/');

    for (const pattern of REAL_SECRET_LITERAL_PATTERNS) {
      const m = content.match(pattern);
      if (m) {
        violations.push(`${rel}: contains secret pattern ${m[0].slice(0, 12)}...`);
      }
    }
    for (const forbidden of extraForbiddenValues) {
      if (forbidden && content.includes(forbidden)) {
        violations.push(`${rel}: contains forbidden runtime secret value`);
      }
    }
  }

  return { ok: violations.length === 0, violations, scannedFiles: jsCount };
}

export async function checkEnvExample(rootDir = PROJECT_ROOT) {
  const envExamplePath = path.join(rootDir, '.env.example');
  const violations = [];
  if (!(await pathExists(envExamplePath))) {
    return { ok: false, violations: ['.env.example does not exist'] };
  }

  const content = await fs.readFile(envExamplePath, 'utf8');
  const requiredKeys = [
    'DATABASE_URL',
    'AUTH_SECRET',
    'STRIPE_SECRET_KEY',
    'STRIPE_WEBHOOK_SECRET',
    'AI_API_KEY',
  ];

  for (const key of requiredKeys) {
    if (!new RegExp(`^\\s*${key}\\s*=`, 'm').test(content)) {
      violations.push(`.env.example missing required key: ${key}`);
    }
  }

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    for (const pattern of REAL_SECRET_LITERAL_PATTERNS) {
      const m = trimmed.match(pattern);
      if (m && !PLACEHOLDER_ALLOWLIST.test(trimmed)) {
        violations.push(`.env.example appears to contain a real secret token on line: ${trimmed.split('=')[0]}`);
      }
    }
  }

  return { ok: violations.length === 0, violations };
}

export async function checkGitIgnoreAndTrackedFiles(rootDir = PROJECT_ROOT) {
  const violations = [];
  const gitignorePath = path.join(rootDir, '.gitignore');
  if (!(await pathExists(gitignorePath))) {
    violations.push('.gitignore does not exist');
  } else {
    const content = await fs.readFile(gitignorePath, 'utf8');
    const activeContent = content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'))
      .join('\n');
    const requiredRules = [
      { label: '.env* / .env.local', test: /\.env(\*|\.local)/i },
      { label: '*.db / SQLite', test: /\*\.db|dev\.db/i },
      { label: 'node_modules', test: /node_modules/i },
      { label: '.next', test: /\.next/i },
    ];
    for (const rule of requiredRules) {
      if (!rule.test.test(activeContent)) {
        violations.push(`.gitignore missing pattern for ${rule.label}`);
      }
    }
  }

  const gitDir = path.join(rootDir, '.git');
  if (await pathExists(gitDir)) {
    try {
      const { stdout } = await execFileAsync('git', ['ls-files'], { cwd: rootDir });
      const tracked = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const file of tracked) {
        if (file === '.env' || file === '.env.local' || /^\.env\.(?!example)/.test(path.basename(file))) {
          violations.push(`Git tracks sensitive env file: ${file}`);
        }
        if (/\.(db|db-journal|db-wal|db-shm|sqlite)$/i.test(file)) {
          violations.push(`Git tracks SQLite database artifact: ${file}`);
        }
        if (file.startsWith('.next/')) {
          violations.push(`Git tracks .next build artifact: ${file}`);
        }
      }
    } catch (err) {
      violations.push(`Failed to inspect git ls-files: ${err.message}`);
    }
  }

  return { ok: violations.length === 0, violations };
}

export async function checkReadmeDisclosures(rootDir = PROJECT_ROOT) {
  const readmePath = path.join(rootDir, 'README.md');
  const violations = [];
  if (!(await pathExists(readmePath))) {
    return { ok: false, violations: ['README.md does not exist'] };
  }

  const content = await fs.readFile(readmePath, 'utf8');
  if (content.trim().length < 200) {
    violations.push('README.md is too short (<200 chars)');
  }

  const checks = [
    { label: 'Test Mode account acct_1TvyxF8l3q18LT8a', test: /acct_1TvyxF8l3q18LT8a/ },
    { label: 'Test Mode disclosure', test: /test\s+mode/i },
    { label: 'Simulated outbox disclosure', test: /simulated/i },
    { label: 'AI-assisted component disclosure', test: /\bAI\b/i },
    { label: '.env.local setup instructions', test: /\.env\.local/i },
    { label: 'Prisma migrate command', test: /prisma\s+migrate/i },
    { label: 'Stripe CLI listen command', test: /stripe\s+listen/i },
  ];

  for (const check of checks) {
    if (!check.test.test(content)) {
      violations.push(`README.md missing required disclosure/instruction: ${check.label}`);
    }
  }

  if (/\b(TODO|TBD)\b/i.test(content)) {
    violations.push('README.md contains unfinished TODO/TBD placeholder');
  }

  for (const pattern of REAL_SECRET_LITERAL_PATTERNS) {
    const m = content.match(pattern);
    if (m && !PLACEHOLDER_ALLOWLIST.test(m[0])) {
      violations.push(`README.md contains real-looking secret token: ${m[0].slice(0, 12)}...`);
    }
  }

  // Verify relative local links in markdown resolve cleanly
  const linkRegex = /\[[^\]]+\]\((\.\.?\/[^)#\s]+)\)/g;
  let linkMatch;
  while ((linkMatch = linkRegex.exec(content)) !== null) {
    const targetPath = path.resolve(rootDir, linkMatch[1]);
    if (!(await pathExists(targetPath))) {
      violations.push(`README.md has broken relative link: ${linkMatch[1]}`);
    }
  }

  return { ok: violations.length === 0, violations };
}
