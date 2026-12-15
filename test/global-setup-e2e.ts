import { execSync } from 'child_process';
import { resolveE2eDatabaseUrl } from './helpers/e2e-db';

/**
 * Apply migrations to the e2e database before any suite runs.
 * `prisma migrate deploy` creates the database when it does not exist.
 * resolveE2eDatabaseUrl() refuses any database not named *_e2e / *_test.
 */
export default function globalSetup(): void {
  execSync('npx prisma migrate deploy', {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: resolveE2eDatabaseUrl() },
  });
}
