// Applies supabase/migrations/*.sql in name order, once each. Run: npm run db:migrate -w server
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../lib/db.js';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../supabase/migrations');

async function main() {
  const client = await pool.connect();
  try {
    await client.query(`
      create table if not exists public._migrations (name text primary key, applied_at timestamptz not null default now());
      alter table public._migrations enable row level security;
      revoke all on table public._migrations from anon, authenticated;
    `);
    const done = new Set((await client.query('select name from public._migrations')).rows.map((r) => r.name));
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();

    for (const file of files) {
      if (done.has(file)) {
        console.log(`skip    ${file} (already applied)`);
        continue;
      }
      const sql = await readFile(path.join(dir, file), 'utf8');
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into public._migrations (name) values ($1)', [file]);
        await client.query('commit');
        console.log(`applied ${file}`);
      } catch (err) {
        await client.query('rollback');
        throw new Error(`${file} failed: ${(err as Error).message}`);
      }
    }
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
