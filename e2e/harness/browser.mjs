import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { DEFAULT_CHROMIUM_PATHS } from './config.mjs';

export function resolveChromiumExecutablePath() {
  for (const candidate of DEFAULT_CHROMIUM_PATHS) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export async function launchBrowser(options = {}) {
  const headless = options.headless ?? process.env.E2E_HEADED !== '1';
  const executablePath = options.executablePath ?? resolveChromiumExecutablePath();
  return chromium.launch({
    headless,
    executablePath,
    args: ['--no-sandbox', '--disable-dev-shm-usage', ...(options.args || [])],
  });
}
