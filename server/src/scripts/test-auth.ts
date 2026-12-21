// End-to-end auth check against a running API.
// Run: npm run test:auth -w server [-- http://localhost:4000]
// Signs in every demo persona with the anon key (like the browser does) and calls GET /api/me.
import { createClient } from '@supabase/supabase-js';
import { env } from '../env.js';
import { COHORTS, DEMO_ACCOUNTS } from '../seed/data.js';

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');

// Round 12B #18: expectations come from the seed itself (5 batches today), not from live data. Each account must
// see at least its seed batches (the admin: every seed batch). Batches an admin adds on the live site don't fail it.
const expected: { email: string; role: string; batches: string[] }[] = DEMO_ACCOUNTS.map((a) => ({
  email: a.email,
  role: a.role,
  batches: (a.role === 'admin' ? Object.values(COHORTS) : a.cohorts.map((k) => COHORTS[k])).map((c) => c.name),
}));

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}

async function main() {
  const health = await fetch(`${API}/api/health`).then((r) => r.ok).catch(() => false);
  check(`API reachable at ${API}`, health);
  if (!health) return;

  const noToken = await fetch(`${API}/api/me`);
  check('no token -> 401', noToken.status === 401);
  const badToken = await fetch(`${API}/api/me`, { headers: { Authorization: 'Bearer not-a-real-token' } });
  check('bad token -> 401', badToken.status === 401);

  for (const e of expected) {
    const anon = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
    const { data, error } = await anon.auth.signInWithPassword({ email: e.email, password: env.DEMO_PASSWORD });
    if (error || !data.session) {
      check(`${e.email} signs in`, false, error?.message);
      continue;
    }
    const res = await fetch(`${API}/api/me`, { headers: { Authorization: `Bearer ${data.session.access_token}` } });
    const body = (await res.json()) as { profile?: { role: string }; cohorts?: { name: string; domain: string }[] };
    const names = new Set((body.cohorts ?? []).map((c) => c.name));
    const missing = e.batches.filter((n) => !names.has(n));
    const ok = res.status === 200 && body.profile?.role === e.role && missing.length === 0;
    check(
      `${e.email.padEnd(24)} role=${body.profile?.role} sees its ${e.batches.length} seed ${e.batches.length === 1 ? 'batch' : 'batches'} (${body.cohorts?.length} in all)`,
      ok,
      missing.length ? `missing: ${missing.join(', ')}` : '',
    );
  }

  // Round 10: the head role is retired. A head account that still exists (until deactivate:heads runs) gets 403.
  for (const email of ['head.da@parakh.demo', 'head.org@parakh.demo']) {
    const anon = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
    const { data } = await anon.auth.signInWithPassword({ email, password: env.DEMO_PASSWORD });
    if (!data.session) {
      check(`${email}: cannot sign in (deactivated or removed)`, true);
      continue;
    }
    const res = await fetch(`${API}/api/me`, { headers: { Authorization: `Bearer ${data.session.access_token}` } });
    check(`${email}: retired head role → ${res.status} (expect 401 deactivated or 403)`, res.status === 403 || res.status === 401);
  }
}

main()
  .catch((err) => {
    console.error(err.message);
    failures++;
  })
  .finally(() => {
    console.log(failures === 0 ? '\nAll auth checks passed.' : `\n${failures} check(s) FAILED.`);
    process.exit(failures === 0 ? 0 : 1);
  });
