import 'dotenv/config';

const SAFE_SUFFIXES = ['_e2e', '_test'];

/**
 * E2E suites truncate every table. They must never run against the dev
 * database. Use E2E_DATABASE_URL, or the dev URL with the database name
 * suffixed `_e2e`. Refuse any target whose name is not `*_e2e` / `*_test`.
 */
export function resolveE2eDatabaseUrl(): string {
  const explicit = process.env.E2E_DATABASE_URL;
  const base = explicit || process.env.DATABASE_URL;
  if (!base) {
    throw new Error('E2E: set E2E_DATABASE_URL or DATABASE_URL');
  }

  const url = new URL(base);
  let name = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!explicit && !SAFE_SUFFIXES.some((s) => name.endsWith(s))) {
    name = `${name}_e2e`;
    url.pathname = `/${name}`;
  }

  if (!name || !SAFE_SUFFIXES.some((s) => name.endsWith(s))) {
    throw new Error(
      `E2E refused: database "${name}" must end with ${SAFE_SUFFIXES.join(' or ')}. ` +
        'E2E truncates every table.',
    );
  }

  return url.toString();
}

export function databaseName(databaseUrl: string): string {
  return decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ''));
}
