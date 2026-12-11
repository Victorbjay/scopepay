import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = process.cwd();

function collectFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('secret hygiene and gitignore enforcement', () => {
  it('excludes .env.local, .env files, and SQLite databases in .gitignore', () => {
    const gitignore = fs.readFileSync(path.join(ROOT_DIR, '.gitignore'), 'utf8');
    expect(gitignore).toMatch(/^\.env$/m);
    expect(gitignore).toMatch(/^\.env\.local$/m);
    expect(gitignore).toMatch(/^\.env\*\.local$/m);
    expect(gitignore).toMatch(/^prisma\/\*\.db\*?$/m);
  });

  it('keeps .env.example free of real or test secret values', () => {
    const envExample = fs.readFileSync(path.join(ROOT_DIR, '.env.example'), 'utf8');
    expect(envExample).toContain('DATABASE_URL=');
    expect(envExample).toContain('AUTH_SECRET=');
    expect(envExample).toContain('STRIPE_SECRET_KEY=');
    expect(envExample).toContain('STRIPE_WEBHOOK_SECRET=');
    expect(envExample).toContain('AI_API_KEY=');

    expect(envExample).not.toMatch(/sk_live_[A-Za-z0-9]+/);
    expect(envExample).not.toMatch(/sk_test_[A-Za-z0-9]{10,}/);
    expect(envExample).not.toMatch(/whsec_[A-Za-z0-9]{10,}/);
    expect(envExample).not.toMatch(/AIza[0-9A-Za-z_-]{10,}/);
    expect(envExample).not.toMatch(/sk-ant-[A-Za-z0-9]{10,}/);
    expect(envExample).not.toContain('NEXT_PUBLIC_STRIPE_SECRET_KEY');
    expect(envExample).not.toContain('NEXT_PUBLIC_STRIPE_WEBHOOK_SECRET');
    expect(envExample).not.toContain('NEXT_PUBLIC_AI_API_KEY');
  });

  it('never references secret keys or server-only modules in client components or NEXT_PUBLIC vars', () => {
    const srcFiles = collectFiles(path.join(ROOT_DIR, 'src'));
    const forbiddenClientRefs = [
      'STRIPE_SECRET_KEY',
      'STRIPE_WEBHOOK_SECRET',
      'AI_API_KEY',
      'AUTH_SECRET',
      '@/lib/env',
      '@/lib/db',
      '@/lib/stripe/',
      '@/lib/ai/',
    ];

    for (const filePath of srcFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).not.toContain('NEXT_PUBLIC_STRIPE_SECRET_KEY');
      expect(content).not.toContain('NEXT_PUBLIC_STRIPE_WEBHOOK_SECRET');
      expect(content).not.toContain('NEXT_PUBLIC_AI_API_KEY');

      const trimmed = content.trimStart();
      const isClientComponent =
        trimmed.startsWith("'use client'") || trimmed.startsWith('"use client"');

      if (isClientComponent) {
        for (const forbidden of forbiddenClientRefs) {
          expect(content, `${filePath} must not reference ${forbidden}`).not.toContain(
            forbidden
          );
        }
      }
    }
  });
});
