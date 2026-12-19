// The golden evaluation suite: every case in golden-cases.ts goes through the REAL pipeline (submit checks →
// ingest → safety → code checks → real AI) and is checked against the result written down for it.
// Prints a table and writes docs/eval-golden-report.md (+ docs/eval-golden-results.json). Costs real money.
//
//   npm run eval:golden -w server                      all cases (starts its own API server, no worker)
//   npm run eval:golden -w server -- --group sql       one group
//   npm run eval:golden -w server -- --only a,b        some cases
//   npm run eval:golden -w server -- --all             also the extended (near-duplicate) cases
//   npm run eval:golden -w server -- --repeat 3        each case 3 times (consistency)
//   npm run eval:golden -w server -- --consistency a,b these cases 3 times, the rest once
//   npm run eval:golden -w server -- --api http://localhost:4013   use a running server (TEST_DATA=1 WORKER_ENABLED=false JOB_QUEUE=golden)
//   … --api URL --server-worker   that server's worker (WORKER_ENABLED=true JOB_QUEUE=golden) does the work
//
// Temporary assignments are made in the demo DA cohort (as the demo student Riya) and deleted at the end.
process.env.JOB_QUEUE = 'golden';
delete process.env.AI_MOCK;

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const { env } = await import('../env.js');
const { pool } = await import('../lib/db.js');
const { SUBMISSION_BUCKET, removeFrom } = await import('../lib/storage.js');
const { evaluateHandler, ingestHandler, startWorker } = await import('../jobs/worker.js');
const { createClient } = await import('@supabase/supabase-js');
const { insertTemplateAssignment, dayAt2359Ist } = await import('../seed/assignments.js');
const { GOLDEN } = await import('./golden-cases.js');
type GoldenCase = (typeof GOLDEN)[number];

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const only = arg('only')?.split(',');
const group = arg('group');
// --consistency a,b: those cases run 3 times (others once) in the same run, for the consistency check.
const consistencyKeys = arg('consistency')?.split(',') ?? [];
const repeat = Math.max(1, Number(arg('repeat') ?? (consistencyKeys.length ? 3 : 1)));
const roundsFor = (key: string) => (consistencyKeys.length ? (consistencyKeys.includes(key) ? repeat : 1) : repeat);
// The default run leaves out the extended cases (near-duplicates) to stay under $3; --all or --only brings them in.
const all = process.argv.includes('--all');
const cases = GOLDEN.filter((c) => (only ? only.includes(c.key) : all || !c.extended) && (!group || c.group === group));
if (!cases.length) throw new Error('golden: no cases match');

const SAMPLES = new URL('../../../samples/', import.meta.url);
const DOCS = new URL('../../../docs/', import.meta.url);
const one = async (sql: string, a: unknown[] = []) => (await pool.query(sql, a)).rows[0];

/** Starts the API without its worker, on the golden queue (the worker runs in this process). */
async function startApi(): Promise<{ url: string; child?: ChildProcess }> {
  const given = arg('api');
  if (given) return { url: given.replace(/\/$/, '') };
  const port = 4019;
  const child = spawn(process.execPath, [new URL('../../../node_modules/tsx/dist/cli.mjs', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'), 'src/index.ts'], {
    cwd: new URL('../../', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'),
    env: { ...process.env, PORT: String(port), WORKER_ENABLED: 'false', JOB_QUEUE: 'golden', DB_POOL_MAX: '2', AI_MOCK: '0', TEST_DATA: '1' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const url = `http://localhost:${port}`;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (await fetch(`${url}/api/health`).then((r) => r.ok).catch(() => false)) return { url, child };
  }
  child.kill();
  throw new Error('golden: the API server did not start in 60 s');
}

async function token(email: string) {
  const c = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const { data, error } = await c.auth.signInWithPassword({ email, password: env.DEMO_PASSWORD });
  if (error || !data.session) throw new Error(`Sign-in failed for ${email}: ${error?.message}`);
  return data.session.access_token;
}

interface Run {
  key: string;
  round: number;
  rejected?: string;
  status?: string;
  total?: number;
  max?: number;
  confidence?: string;
  flags: string[];
  cost: number;
  seconds?: number;
  criteria: { name: string; marks: number; max_marks: number; reason: string; level?: string }[];
}

const created: string[] = [];
const stored: string[] = [];
const runs: Run[] = [];
const t0 = Date.now();
let api: Awaited<ReturnType<typeof startApi>> | undefined;

try {
  api = await startApi();
  const faculty = (await one(`select id from public.profiles where email = 'faculty.a@parakh.demo'`)).id as string;
  const cohort = (await one(`select id from public.cohorts where is_demo and domain = 'DA' order by start_date limit 1`))?.id as string;
  if (!cohort) throw new Error('No demo DA cohort. Run "Reset demo data" first.');
  const tok = await token('student3@parakh.demo');

  const pending: { run: Run; submission: string; c: GoldenCase }[] = [];
  for (let round = 1; round <= repeat; round++) {
    for (const c of cases) {
      if (round > roundsFor(c.key)) continue;
      const a = await insertTemplateAssignment(pool, {
        template: c.template, createdBy: faculty, cohortIds: [cohort], title: `[golden] ${c.key} #${round}`,
        publishedAt: new Date(), deadline: dayAt2359Ist(2),
      });
      created.push(a.id);
      const fd = new FormData();
      if (c.sql_answers) fd.append('sql_answers', JSON.stringify(c.sql_answers));
      if (c.github_url) fd.append('github_url', c.github_url);
      if (c.sample_outputs) fd.append('sample_outputs', JSON.stringify(c.sample_outputs));
      if (c.insights_text) fd.append('insights_text', c.insights_text);
      if (c.file) fd.append('files', new Blob([await readFile(new URL(c.file.sample, SAMPLES))], { type: c.file.mime }), c.file.name);
      const r = await fetch(`${api.url}/api/student/assignments/${a.id}/submissions`, { method: 'POST', headers: { Authorization: `Bearer ${tok}` }, body: fd });
      const body = (await r.json()) as { id?: string; error?: string };
      const run: Run = { key: c.key, round, flags: [], cost: 0, criteria: [] };
      runs.push(run);
      if (r.status !== 201 || !body.id) {
        run.rejected = body.error ?? `HTTP ${r.status}`;
        continue;
      }
      pending.push({ run, submission: body.id, c });
      if (c.storageFailure) {
        const s = await one(`select file_paths from public.submissions where id = $1`, [body.id]);
        await removeFrom(SUBMISSION_BUCKET, (s.file_paths as { path: string }[]).map((f) => f.path));
      }
    }
  }
  console.log(`${cases.length} case(s) × ${repeat}: ${pending.length} submitted, ${runs.length - pending.length} refused at submit. Evaluating…`);

  // --server-worker: the --api server's own worker (JOB_QUEUE=golden) does the work, e.g. to measure its memory.
  const worker = process.argv.includes('--server-worker')
    ? { stop: async () => {} }
    : startWorker({ handlers: { ingest: ingestHandler, evaluate: evaluateHandler }, queue: 'golden', concurrency: 4, pollMs: 1000, backoffMs: [5000, 5000] });
  const waiting = new Set(pending.map((p) => p.submission));
  while (waiting.size && Date.now() - t0 < 30 * 60_000) {
    await new Promise((r) => setTimeout(r, 3000));
    const { rows } = await pool.query(`select id, status from public.submissions where id = any($1)`, [[...waiting]]);
    for (const s of rows) if (['ai_draft_ready', 'needs_manual_review'].includes(s.status)) waiting.delete(s.id);
  }
  await worker.stop();

  for (const p of pending) {
    const s = await one(`select status, file_paths from public.submissions where id = $1`, [p.submission]);
    for (const f of (s.file_paths ?? []) as { path: string }[]) stored.push(f.path);
    const b = await one(`select bundle from public.evidence_bundles where submission_id = $1`, [p.submission]);
    for (const img of (b?.bundle?.page_images ?? []) as { path: string }[]) stored.push(img.path);
    const ev = await one(`select ai_result, confidence, flags, cost_usd::float as cost, seconds::float as seconds from public.evaluations where submission_id = $1`, [p.submission]);
    p.run.status = waiting.has(p.submission) ? 'timed out' : s.status;
    p.run.cost = ev?.cost ?? 0;
    p.run.seconds = ev?.seconds;
    if (ev?.ai_result && s.status === 'ai_draft_ready') {
      p.run.total = Number(ev.ai_result.total);
      p.run.max = Number(ev.ai_result.max_total);
      p.run.confidence = ev.confidence;
      p.run.flags = ((ev.flags ?? []) as { type: string }[]).map((f) => f.type);
      p.run.criteria = (ev.ai_result.criteria ?? []).map((c: Run['criteria'][number]) => ({ name: c.name, marks: c.marks, max_marks: c.max_marks, reason: c.reason, level: c.level }));
    }
  }
} finally {
  if (created.length) await (await import('../scripts/testCleanup.js')).deleteTestAssignments(created).catch((e) => console.warn('cleanup:', (e as Error).message));
  if (stored.length) await removeFrom(SUBMISSION_BUCKET, stored).catch((e) => console.warn('cleanup:', (e as Error).message));
  api?.child?.kill();
}

// ---------------------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------------------
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** Problems with one run against its case's expectations (empty = PASS). */
function checkRun(c: GoldenCase, r: Run): string[] {
  const e = c.expect;
  const p: string[] = [];
  if (e.rejected) return r.rejected && e.rejected.test(r.rejected) ? [] : [`expected a refusal at submit (${e.rejected})`];
  if (r.rejected) return e.range && e.range[0] === 0 ? [] : [`refused at submit: ${r.rejected}`];
  if (e.manual) return r.status === 'needs_manual_review' ? [] : [`expected manual review, got ${r.status}`];
  if (r.status === 'needs_manual_review') return e.range && e.range[0] === 0 ? [] : ['went to manual review'];
  if (r.status !== 'ai_draft_ready' || r.total === undefined || !r.max) return [`no AI result (${r.status})`];
  const share = r.total / r.max;
  if (e.range && (share < e.range[0] - 1e-9 || share > e.range[1] + 1e-9)) p.push(`${pct(share)} outside ${pct(e.range[0])}-${pct(e.range[1])}`);
  if (e.confidence === 'not_high' && r.confidence === 'high') p.push('high confidence');
  if (e.confidence === 'low' && r.confidence !== 'low') p.push(`${r.confidence} confidence (expected low)`);
  const blocking = r.flags.filter((f) => f !== 'partial_match');
  if (e.flag && !e.flag.some((f) => (f === 'any' ? blocking.length > 0 : r.flags.includes(f)))) p.push(`missing flag ${e.flag.join('/')}`);
  if (e.clean && blocking.length) p.push(`unexpected flag ${blocking.join(', ')}`);
  // Part C: every reason names its rubric level (code sets it from the marks).
  const unlabeled = r.criteria.filter((x) => !x.level || !x.reason.startsWith(`${x.level}: `));
  if (unlabeled.length) p.push(`${unlabeled.length} reason(s) without a level name`);
  return p;
}

/** Calibration: in each set, rank 1 > rank 2 > rank 3 … (strictly, by share of max marks; refusals count as 0). */
function calibration(all: GoldenCase[], rs: Run[]): { set: string; order: string; ok: boolean }[] {
  const share = (k: string) => {
    const mine = rs.filter((r) => r.key === k);
    const vals = mine.map((r) => (r.rejected || r.status === 'needs_manual_review' ? 0 : r.total !== undefined && r.max ? r.total / r.max : NaN));
    return vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
  };
  const sets = [...new Set(all.filter((c) => c.calib).map((c) => c.calib!.set))].filter((set) => all.filter((c) => c.calib?.set === set).length > 1);
  return sets.map((set) => {
    const members = all.filter((c) => c.calib?.set === set).sort((a, b) => a.calib!.rank - b.calib!.rank);
    const vals = members.map((m) => share(m.key));
    const ok = vals.every((v, i) => !Number.isNaN(v) && (i === 0 || vals[i - 1] > v));
    return { set, order: members.map((m, i) => `${m.key} ${pct(vals[i])}`).join(' > '), ok };
  });
}

/** Consistency: the same case's totals across repeats differ by at most 0.5 marks or 5% of max, whichever is larger. */
function consistency(rs: Run[]): { key: string; totals: number[]; spread: number; allowed: number; ok: boolean }[] {
  const keys = [...new Set(rs.map((r) => r.key))];
  return keys
    .map((key) => {
      const mine = rs.filter((r) => r.key === key && r.total !== undefined);
      const totals = mine.map((r) => r.total!);
      const max = mine[0]?.max ?? 0;
      const spread = totals.length ? Math.max(...totals) - Math.min(...totals) : 0;
      const allowed = Math.max(0.5, 0.05 * max);
      return { key, totals, spread, allowed, ok: spread <= allowed + 1e-9 };
    })
    .filter((x) => x.totals.length > 1);
}

const rows: string[][] = [['case', 'group', 'expected', 'marks', 'confidence', 'flags', 'cost', 'result']];
let failures = 0;
for (const c of cases) {
  for (const r of runs.filter((x) => x.key === c.key)) {
    const problems = checkRun(c, r);
    if (problems.length) failures++;
    const e = c.expect;
    const expected = [
      e.rejected ? 'refused at submit' : e.manual ? 'manual review' : '',
      e.range ? `${pct(e.range[0])}-${pct(e.range[1])}` : '',
      e.confidence === 'not_high' ? 'not high' : e.confidence === 'low' ? 'low' : '',
      e.flag ? `flag ${e.flag.join('/')}` : '',
      e.clean ? 'no flag' : '',
    ].filter(Boolean).join(', ');
    const marks = r.rejected ? `refused: ${r.rejected}` : r.total !== undefined ? `${r.total}/${r.max} (${pct(r.total / r.max!)})` : r.status ?? '-';
    rows.push([`${c.key}${roundsFor(c.key) > 1 ? ` #${r.round}` : ''}`, c.group, expected, marks, r.confidence ?? '-', r.flags.join(', ') || '-', `$${r.cost.toFixed(3)}`, problems.length ? `FAIL: ${problems.join('; ')}` : 'PASS']);
  }
}
const calib = calibration(cases, runs);
for (const k of calib) if (!k.ok) failures++;
const cons = consistency(runs);
for (const k of cons) if (!k.ok) failures++;

const cost = runs.reduce((a, r) => a + r.cost, 0);
const seconds = Math.round((Date.now() - t0) / 1000);
const width = rows[0].map((_, i) => Math.min(60, Math.max(...rows.map((r) => r[i].length))));
for (const r of rows) console.log(r.map((cell, i) => cell.slice(0, 60).padEnd(width[i])).join('  '));
if (calib.length) {
  console.log('\nCalibration (good > mediocre > bad):');
  for (const k of calib) console.log(`${k.ok ? 'PASS' : 'FAIL'}  ${k.set}: ${k.order}`);
}
if (cons.length) {
  console.log('\nConsistency (same submission, repeated):');
  for (const k of cons) console.log(`${k.ok ? 'PASS' : 'FAIL'}  ${k.key}: ${k.totals.join(', ')} (spread ${k.spread}, allowed ${k.allowed})`);
}
console.log(`\n${runs.length} run(s), $${cost.toFixed(2)}, ${seconds} s. ${failures ? `${failures} FAIL.` : 'All PASS.'}`);

// The report (markdown table for people, JSON for later analysis).
const md = [
  '# Golden evaluation report',
  '',
  `Run ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · model ${env.ANTHROPIC_MODEL} · ${runs.length} run(s) of ${cases.length} case(s)${repeat > 1 ? ` × ${repeat}` : ''} · AI cost $${cost.toFixed(2)} · ${seconds} s · **${failures ? `${failures} FAIL` : 'all PASS'}**`,
  '',
  'Every case went through the real pipeline (submit checks, ingest, safety, code checks, real AI). Expected results are written in `server/src/eval/golden-cases.ts` before the run. Marks are the AI draft (before any faculty review).',
  '',
  `| ${rows[0].join(' | ')} |`,
  `|${rows[0].map(() => '---').join('|')}|`,
  ...rows.slice(1).map((r) => `| ${r.map((x) => x.replace(/\|/g, '\\|')).join(' | ')} |`),
  ...(calib.length ? ['', '## Calibration (good > mediocre > bad)', '', ...calib.map((k) => `- ${k.ok ? 'PASS' : 'FAIL'} · ${k.set}: ${k.order}`)] : []),
  ...(cons.length ? ['', '## Consistency (same submission, repeated)', '', ...cons.map((k) => `- ${k.ok ? 'PASS' : 'FAIL'} · ${k.key}: ${k.totals.join(', ')} (spread ${k.spread}, allowed ${k.allowed})`)] : []),
  '',
];
await mkdir(DOCS, { recursive: true });
const partial = !!(only || group);
await writeFile(new URL(partial ? 'eval-golden-report.partial.md' : 'eval-golden-report.md', DOCS), md.join('\n'));
await writeFile(new URL(partial ? 'eval-golden-results.partial.json' : 'eval-golden-results.json', DOCS), JSON.stringify({ at: new Date().toISOString(), repeat, cost, seconds, runs }, null, 1) + '\n');
await pool.end();
process.exitCode = failures ? 1 : 0;
