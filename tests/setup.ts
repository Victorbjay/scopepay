import path from 'node:path';
import { beforeEach, vi } from 'vitest';

const testDbPath = path.resolve(process.cwd(), 'prisma/test.db').replace(/\\/g, '/');
process.env.DATABASE_URL = `file:${testDbPath}`;
process.env.AUTH_SECRET = 'vitest-auth-secret-at-least-32-chars-0001';

export const testCookieJar = new Map<string, string>();

vi.mock('server-only', () => ({}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => {
      const value = testCookieJar.get(name);
      return value !== undefined ? { name, value } : undefined;
    },
    getAll: () =>
      Array.from(testCookieJar.entries()).map(([name, value]) => ({ name, value })),
    has: (name: string) => testCookieJar.has(name),
    set: (name: string, value: string) => {
      testCookieJar.set(name, value);
    },
    delete: (name: string) => {
      testCookieJar.delete(name);
    },
  })),
}));

beforeEach(() => {
  testCookieJar.clear();
});
