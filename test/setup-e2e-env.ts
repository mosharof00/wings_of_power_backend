import { resolveE2eDatabaseUrl } from './helpers/e2e-db';

// Runs in every e2e worker before any test module loads, so AppModule and
// PrismaService read the e2e database, never the dev database.
process.env.DATABASE_URL = resolveE2eDatabaseUrl();
