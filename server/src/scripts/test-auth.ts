// End-to-end auth check against a running API.
// Run: npm run test:auth -w server [-- http://localhost:4000]
// Signs in every demo persona with the anon key (like the browser does) and calls GET /api/me.
import { createClient } from '@supabase/supabase-js';
import { env } from '../env.js';

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');

const expected: { email: string; role: string; cohorts: number; domains?: string[] }[] = [
  { email: 'admin@parakh.demo', role: 'admin', cohorts: 4 },
  { email: 'faculty.a@parakh.demo', role: 'faculty', cohorts: 2, domains: ['DA', 'DS'] },
  { email: 'faculty.b@parakh.demo', role: 'faculty', cohorts: 2, domains: ['FSD', 'GenAI'] },
  { email: 'student1@parakh.demo', role: 'student', cohorts: 2, domains: ['DA', 'DS'] },
  { email: 'student2@parakh.demo', role: 'student', cohorts: 2, domains: ['FSD', 'GenAI'] },
  { email: 'student3@parakh.demo', role: 'student', cohorts: 1, domains: ['DA'] },
  { email: 'head.da@parakh.demo', role: 'head', cohorts: 1, domains: ['DA'] },
  { email: 'head.org@parakh.demo', role: 'head', cohorts: 4 },
];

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
    const body = (await res.json()) as { profile?: { role: string }; cohorts?: { domain: string }[] };
    const domains = [...new Set((body.cohorts ?? []).map((c) => c.domain))].sort();
    const ok =
      res.status === 200 &&
      body.profile?.role === e.role &&
      body.cohorts?.length === e.cohorts &&
      (!e.domains || JSON.stringify(domains) === JSON.stringify([...e.domains].sort()));
    check(`${e.email.padEnd(24)} role=${body.profile?.role} cohorts=${body.cohorts?.length} [${domains.join(',')}]`, ok);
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
