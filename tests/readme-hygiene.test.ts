import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = process.cwd();

describe('README.md disclosures and documentation hygiene', () => {
  it('exists with mandatory Test Mode, Simulated Outbox, AI, and setup disclosures', () => {
    const readmePath = path.join(ROOT_DIR, 'README.md');
    expect(fs.existsSync(readmePath)).toBe(true);

    const readme = fs.readFileSync(readmePath, 'utf8');
    expect(readme.trim().length).toBeGreaterThan(200);

    // Mandatory disclosures & setup instructions
    expect(readme).toContain('acct_1TvyxF8l3q18LT8a');
    expect(readme).toMatch(/test\s+mode/i);
    expect(readme).toContain('SIMULATED_OUTBOX');
    expect(readme).toMatch(/simulated/i);
    expect(readme).toContain('AI_API_KEY');
    expect(readme).toMatch(/\bAI\b/);
    expect(readme).toContain('.env.local');
    expect(readme).toMatch(/prisma\s+migrate\s+deploy/i);
    expect(readme).toMatch(/prisma\s+migrate\s+dev/i);
    expect(readme).toMatch(/stripe\s+listen\s+--forward-to/i);
    expect(readme).toContain('/register');
  });

  it('contains zero TODO/TBD placeholders, zero real secret tokens, and valid relative links', () => {
    const readme = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf8');

    expect(readme).not.toMatch(/\b(TODO|TBD)\b/i);
    expect(readme).not.toMatch(/sk_live_[A-Za-z0-9_]{12,}/);
    expect(readme).not.toMatch(/sk_test_[A-Za-z0-9_]{16,}/);
    expect(readme).not.toMatch(/whsec_[A-Za-z0-9_]{16,}/);
    expect(readme).not.toMatch(/AIza[A-Za-z0-9_-]{20,}/);
    expect(readme).not.toMatch(/sk-ant-[A-Za-z0-9_-]{20,}/);

    const linkRegex = /\[[^\]]+\]\((\.\.?\/[^)#\s]+)\)/g;
    let match: RegExpExecArray | null;
    while ((match = linkRegex.exec(readme)) !== null) {
      const targetPath = path.resolve(ROOT_DIR, match[1]);
      expect(
        fs.existsSync(targetPath),
        `Broken relative README link: ${match[1]}`
      ).toBe(true);
    }
  });
});
