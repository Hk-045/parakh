/**
 * Round 2 P2: tests, the golden suite and Playwright must not run against the live (prod) database by accident.
 * They create and delete rows, and some reset demo data. This runs before every test script (see package.json)
 * and refuses when SUPABASE_URL is the prod project, unless ALLOW_SHARED_DB_TESTS=1 is set on purpose.
 * Point tests at a separate Supabase project (its own SUPABASE_URL / keys / DATABASE_URL) to run them freely.
 * PROD_SUPABASE_REFS (comma-separated project refs) overrides the list below.
 */
import { config } from 'dotenv';

config({ quiet: true });

const PROD_REFS = (process.env.PROD_SUPABASE_REFS ?? 'ankilaszgsnbttpgnnzw').split(',').map((s) => s.trim()).filter(Boolean);
const url = process.env.SUPABASE_URL ?? '';
const ref = url.match(/^https?:\/\/([a-z0-9]+)\./i)?.[1] ?? '';
const dbUrl = process.env.DATABASE_URL ?? '';
const onProd = PROD_REFS.includes(ref) || PROD_REFS.some((r) => dbUrl.includes(r));

if (onProd && process.env.ALLOW_SHARED_DB_TESTS !== '1') {
  console.error(
    `Refusing to run: SUPABASE_URL / DATABASE_URL point at the live project (${ref || 'prod'}).\n` +
      'Tests create, change and delete rows there (and some reset demo data).\n' +
      'Use a separate test project, or set ALLOW_SHARED_DB_TESTS=1 if you really mean the shared database.',
  );
  process.exit(2);
}
if (onProd) console.warn('ALLOW_SHARED_DB_TESTS=1: running against the shared live database.');
