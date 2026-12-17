import pg from 'pg';
import { env } from '../env.js';

// Direct Postgres connection (Supabase session pooler). Used for migrations, seed,
// multi-statement transactions and the jobs worker (FOR UPDATE SKIP LOCKED).
const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(env.DATABASE_URL);

// Strip sslmode from the URL so our ssl option below is the one that applies.
const connectionString = env.DATABASE_URL.replace(/([?&])sslmode=[^&]*&?/, '$1').replace(/[?&]$/, '');

export const pool = new pg.Pool({
  connectionString,
  ssl: isLocal ? false : { rejectUnauthorized: false },
  max: 5,
});

pool.on('error', (err) => {
  console.error('Postgres pool error:', err.message);
});
