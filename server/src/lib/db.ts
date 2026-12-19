import pg from 'pg';
import { env } from '../env.js';
import { current } from './timing.js';
import { TEST_PROCESS } from './testData.js';

// Direct Postgres connection (Supabase session pooler). Used for migrations, seed,
// multi-statement transactions and the jobs worker (FOR UPDATE SKIP LOCKED).
const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(env.DATABASE_URL);

// Strip sslmode from the URL so our ssl option below is the one that applies.
const connectionString = env.DATABASE_URL.replace(/([?&])sslmode=[^&]*&?/, '$1').replace(/[?&]$/, '');

export const pool = new pg.Pool({
  connectionString,
  ssl: isLocal ? false : { rejectUnauthorized: false },
  // A new connection to the pooler costs several round trips (TCP + TLS + auth): keep them open
  // between page loads instead of closing them after 10 s idle (the pg default). From Render (Oregon)
  // to Supabase (Mumbai) a new connection costs ~2.3 s; a query on an open one ~0.23 s.
  max: env.DB_POOL_MAX,
  // Two minutes, not forever: the session pooler allows 15 connections across every process
  // (live API, worker, local scripts), so idle ones must be given back eventually.
  idleTimeoutMillis: 2 * 60_000,
  keepAlive: true,
  // Scripts (tests, seed) still exit when they are done; the API stays up because it listens.
  allowExitOnIdle: true,
  // Test processes mark everything they create as test data (see testData.ts). Awaited before the
  // connection is handed out, so no query runs before it.
  ...(TEST_PROCESS ? { onConnect: (client: pg.PoolClient) => client.query(`set app.is_test = 'on'`) } : {}),
} as pg.PoolConfig);

/** Opens a few connections up front, so the first page after a start does not pay for them. */
export async function warmPool(n = 3) {
  const clients = await Promise.all(Array.from({ length: Math.min(n, env.DB_POOL_MAX) }, () => pool.connect()));
  clients.forEach((c) => c.release());
}

pool.on('error', (err) => {
  console.error('Postgres pool error:', err.message);
});

// Count every round trip (pool.query and transaction clients alike) for the Server-Timing header.
const rawQuery = pg.Client.prototype.query;
pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
  const t0 = performance.now();
  // Take the request's timing now: pg may run the callback outside the request's async context.
  const t = current();
  if (t) {
    if (t.inflight === 0) t.dbSeq++;
    t.inflight++;
  }
  const done = () => {
    if (!t) return;
    t.inflight--;
    t.dbMs += performance.now() - t0;
    t.dbCount++;
  };
  // pg-pool passes a callback; direct client use gets a promise.
  const last = args.length - 1;
  if (typeof args[last] === 'function') {
    const cb = args[last] as (...a: unknown[]) => unknown;
    args[last] = (...a: unknown[]) => {
      done();
      return cb(...a);
    };
    return (rawQuery as (...a: unknown[]) => unknown).apply(this, args);
  }
  const out = (rawQuery as (...a: unknown[]) => unknown).apply(this, args);
  if (out && typeof (out as Promise<unknown>).then === 'function') (out as Promise<unknown>).then(done, done);
  return out;
} as typeof rawQuery;
