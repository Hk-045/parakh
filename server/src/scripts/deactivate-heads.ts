/**
 * Round 10: the head role is retired (the admin is the academic head). This deactivates the two demo head
 * accounts, Meera Krishnan (head.da@parakh.demo) and Himanshu Shekhar (head.org@parakh.demo):
 * profiles.deactivated_at is set (history stays; the API answers 401 on their next request) and their
 * Supabase login is banned, so they cannot sign in again. Nothing is deleted. Safe to run twice.
 *
 * Run after the Round 10 deploy:   npm run deactivate:heads -w server
 * Check first, change nothing:      npm run deactivate:heads -w server -- --dry-run
 */
import { pool } from '../lib/db.js';
import { supabaseAdmin } from '../lib/supabase.js';

const EMAILS = ['head.da@parakh.demo', 'head.org@parakh.demo'];
const dryRun = process.argv.includes('--dry-run');

const { rows } = await pool.query<{ id: string; name: string; email: string; role: string; is_demo: boolean; deactivated_at: string | null }>(
  `select id, name, email, role, is_demo, deactivated_at from public.profiles where lower(email) = any($1)`,
  [EMAILS],
);
if (!rows.length) console.log('No head accounts found (already removed by a demo reset?). Nothing to do.');
for (const p of rows) {
  // Only the demo head accounts: never a real user.
  if (!p.is_demo || p.role !== 'head') {
    console.log(`skip   ${p.email}: not a demo head account (role ${p.role}, demo ${p.is_demo})`);
    continue;
  }
  if (dryRun) {
    console.log(`would  deactivate ${p.name} <${p.email}>${p.deactivated_at ? ' (already deactivated)' : ''}`);
    continue;
  }
  await pool.query(`update public.profiles set deactivated_at = coalesce(deactivated_at, now()) where id = $1`, [p.id]);
  const { error } = await supabaseAdmin.auth.admin.updateUserById(p.id, { ban_duration: '876000h' });
  console.log(`done   ${p.name} <${p.email}> deactivated${error ? ` (login ban failed: ${error.message}; the API still refuses this account)` : ', login banned'}`);
}
await pool.end();
