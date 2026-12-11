import { execSync } from 'node:child_process';
import path from 'node:path';

export default async function globalSetup() {
  const testDbPath = path.resolve(process.cwd(), 'prisma/test.db').replace(/\\/g, '/');
  const databaseUrl = `file:${testDbPath}`;
  process.env.DATABASE_URL = databaseUrl;

  execSync('npx prisma db push --skip-generate --accept-data-loss', {
    stdio: 'inherit',
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
    },
  });
}
