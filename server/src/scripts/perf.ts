/**
 * Page timings for the demo accounts: each endpoint a page calls, with the server's own breakdown
 * (Server-Timing: auth, database round trips, total). Usage: tsx src/scripts/perf.ts [API_URL] [runs]
 */
import { createClient } from '@supabase/supabase-js';
import { env } from '../env.js';
import { pool } from '../lib/db.js';

const API = process.argv[2] ?? 'http://localhost:4000';
const RUNS = Number(process.argv[3] ?? 3);
const FAR = Number(process.argv[4] ?? 230);

async function token(email: string) {
  const c = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  return (await c.auth.signInWithPassword({ email, password: env.DEMO_PASSWORD })).data.session!.access_token;
}
async function get(t: string, path: string) {
  const t0 = performance.now();
  const r = await fetch(`${API}/api${path}`, { headers: { Authorization: `Bearer ${t}` } });
  const body = await r.json().catch(() => null);
  const ms = performance.now() - t0;
  const st = r.headers.get('server-timing') ?? '';
  const num = (k: string) => Number(new RegExp(`${k};dur=([\\d.]+)`).exec(st)?.[1] ?? NaN);
  const q = Number(/"(\d+) queries/.exec(st)?.[1] ?? NaN);
  const seq = Number(/(\d+) sequential/.exec(st)?.[1] ?? NaN);
  return { status: r.status, ms, auth: num('auth'), db: num('db'), total: num('total'), q, seq, body };
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function main() {
  // One database round trip from here, for reading the numbers below.
  await pool.query('select 1');
  const trips: number[] = [];
  for (let i = 0; i < 7; i++) {
    const r0 = performance.now();
    await pool.query('select 1');
    trips.push(performance.now() - r0);
  }
  const rtt = median(trips);
  console.log(`DB round trip from this machine: ${rtt.toFixed(0)} ms. "Far" column: the same request with ${FAR} ms per round trip (Render Oregon ↔ Supabase Mumbai).\n`);

  const [st, fa, ho, ad] = await Promise.all(['student1', 'faculty.a', 'head.org', 'admin'].map((u) => token(`${u}@parakh.demo`)));
  const results = (await get(st, '/student/results')).body;
  const resultId = results?.results?.[0]?.submission_id;
  const fas = (await get(fa, '/faculty/assignments')).body;
  const aid = (fas?.items ?? fas)?.find?.((a: { to_review?: number }) => (a.to_review ?? 0) > 0)?.id;
  const queue = aid ? (await get(fa, `/faculty/review/assignments/${aid}/queue`)).body : null;
  const subId = queue?.items?.[0]?.id;
  const cohorts = (await get(fa, '/faculty/cohorts')).body;
  const cid = (cohorts?.items ?? cohorts)?.[0]?.id;

  const pages: [string, string, string[]][] = [
    ['any', 'student', ['/me', '/notifications']],
    ['Student home', 'student', ['/student/assignments', '/student/results']],
    ['Result page', 'student', [`/student/submissions/${resultId}`]],
    ['Faculty today', 'faculty', ['/faculty/assignments', '/faculty/concerns/summary', '/faculty/cohorts-glance']],
    ['Review workspace', 'faculty', [`/faculty/review/assignments/${aid}/queue`, `/faculty/review/${subId}`, `/faculty/submissions/${subId}`]],
    ['Cohort progress', 'faculty', [`/cohorts/${cid}/progress`]],
    ['Head dashboard', 'head', ['/head/overview?days=30', '/head/at-risk?domain=']],
    ['Admin', 'admin', ['/admin/overview', '/admin/cohorts']],
  ];
  const tok: Record<string, string> = { student: st, faculty: fa, head: ho, admin: ad };
  console.log('page               endpoint                                      status  server ms  auth ms  queries  sequential  far ms');
  for (const [page, role, eps] of pages) {
    for (const ep of eps) {
      const runs: Awaited<ReturnType<typeof get>>[] = [];
      for (let i = 0; i < RUNS; i++) runs.push(await get(tok[role], ep));
      const m = (k: 'ms' | 'total' | 'auth' | 'db' | 'q' | 'seq') => median(runs.map((r) => r[k]));
      const far = m('total') + m('seq') * (FAR - rtt);
      console.log(
        `${page.padEnd(18)} ${ep.replace(/[0-9a-f-]{36}/g, ':id').slice(0, 44).padEnd(45)} ${String(runs[0].status).padEnd(7)} ${m('total').toFixed(0).padStart(9)} ${m('auth').toFixed(0).padStart(8)} ${String(m('q')).padStart(8)} ${String(m('seq')).padStart(11)} ${far.toFixed(0).padStart(7)}`,
      );
    }
  }
  await pool.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
