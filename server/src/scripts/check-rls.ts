// Proves the lockdown: every public table has RLS on, and the anon key can neither read nor write.
// Run: npm run db:check-rls -w server
import { createClient } from '@supabase/supabase-js';
import { env } from '../env.js';
import { pool } from '../lib/db.js';

async function main() {
  const { rows: tables } = await pool.query<{ tablename: string; rowsecurity: boolean }>(
    `select tablename, rowsecurity from pg_tables where schemaname = 'public' order by tablename`,
  );
  const anon = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });

  const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

  let failures = 0;
  for (const { tablename, rowsecurity } of tables) {
    // "blocked" must be a real permission error, not just an empty table.
    const read = await anon.from(tablename).select('*').limit(1);
    const readBlocked = !!read.error;
    const write = await anon.from(tablename).insert({});
    const writeBlocked = !!write.error;
    // The server (service role) must still be able to read.
    const server = await admin.from(tablename).select('*').limit(1);
    const serverOk = !server.error;
    const ok = rowsecurity && readBlocked && writeBlocked && serverOk;
    if (!ok) failures++;
    console.log(
      `${ok ? 'OK  ' : 'FAIL'} ${tablename.padEnd(20)} rls=${rowsecurity} anonRead=${readBlocked ? `blocked (${read.error?.code})` : 'OPEN'} anonWrite=${writeBlocked ? 'blocked' : 'OPEN'} serviceRead=${serverOk ? 'ok' : `ERROR ${server.error?.message}`}`,
    );
  }
  console.log(failures === 0 ? `\nAll ${tables.length} tables locked down.` : `\n${failures} table(s) NOT locked down.`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
