// Step 12 checks: job queue, worker, ingestion and the deployed-URL guard.
// Run: npm run test:jobs -w server [-- http://localhost:4000]
// Queue tests use their own job kind ("test") on their own queue ("test-jobs"), so no running API's
// worker (main, or a test server on JOB_QUEUE=test) ever takes them, and leftovers from other suites
// never change the counts.
// The last part submits through the API (if it is running) and waits for its worker to finish ingestion.
import { deleteTestAssignments } from './testCleanup.js';
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import JSZip from 'jszip';
import { env } from '../env.js';
import { pool } from '../lib/db.js';
import { findTemplate } from '../assignments/templates.js';
import { claimJobs, ingestHandler, MAX_ATTEMPTS, processJob, type Handler, type Job } from '../jobs/worker.js';
import { runIngest } from '../ingest/index.js';
import { ingestExcel } from '../ingest/excel.js';
import { ingestNotebook } from '../ingest/notebook.js';
import { ingestSql } from '../ingest/sql.js';
import { ingestCode } from '../ingest/code.js';
import { ingestDashboard } from '../ingest/dashboard.js';
import { ingestRepo, type GitHubApi } from '../ingest/repo.js';
import { checkDeployedUrl, deployedUrlProblem, isBlockedAddress } from '../ingest/deployed.js';
import { IngestError, collectFiles, skipReason } from '../ingest/util.js';
import { makePdf } from './fixtures.js';

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');
const SAMPLES = new URL('../../../samples/', import.meta.url);
let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}
async function rejects(p: Promise<unknown>, re: RegExp): Promise<string> {
  try {
    await p;
    return 'did not throw';
  } catch (e) {
    const m = (e as Error).message;
    return re.test(m) ? 'ok' : m;
  }
}

const cleanup: { assignments: string[] } = { assignments: [] };

/** A test assignment (SQL template) + a submission row for student1 to hang jobs on. */
async function fixtureSubmission(): Promise<{ assignmentId: string; submissionId: string }> {
  const t = findTemplate('sql-joins-groupby')!;
  const fa = (await pool.query(`select id from public.profiles where email = 'faculty.a@parakh.demo'`)).rows[0].id;
  const s1 = (await pool.query(`select id from public.profiles where email = 'student1@parakh.demo'`)).rows[0].id;
  const cohort = (await pool.query(`select id from public.cohorts where is_demo and domain = 'DA' order by start_date limit 1`)).rows[0].id;
  const {
    rows: [a],
  } = await pool.query(
    `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks,
        status, deadline, late_policy, late_penalty_pct_per_day, sql_schema, sql_seed, type_config, published_at, is_demo)
     values ($1, '[test-jobs] SQL', $2, 'DA', 'sql', 'template', $3, $4, 'published', now() + interval '2 days', 'allow', 10, $5, $6, '{}', now(), true)
     returning id`,
    [fa, t.draft.problem_statement, t.draft, t.draft.total_marks, t.draft.sql_schema, t.draft.sql_seed],
  );
  cleanup.assignments.push(a.id);
  for (const [i, q] of t.draft.questions.entries()) {
    await pool.query(`insert into public.sql_questions (assignment_id, label, prompt, reference_query, order_matters, position) values ($1,$2,$3,$4,$5,$6)`, [a.id, `Q${i + 1}`, q.prompt, q.reference_query, q.order_matters, i]);
  }
  for (const [i, c] of t.draft.rubric.entries()) {
    await pool.query(`insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position) values ($1,$2,$3,$4,$5,$6)`, [a.id, c.name, c.description, c.max_marks, JSON.stringify(c.levels), i]);
  }
  await pool.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [a.id, cohort]);
  const answers = t.samples!.good.sql_answers!.map((q, i) => ({ label: `Q${i + 1}`, query: q }));
  const {
    rows: [s],
  } = await pool.query(
    `insert into public.submissions (assignment_id, student_id, cohort_id, type, sql_answers, status, is_latest, receipt_code, checks)
     values ($1, $2, $3, 'sql', $4, 'submitted', false, 'PK-T' || substr(md5(random()::text), 1, 6), '[]') returning id`,
    [a.id, s1, cohort, JSON.stringify(answers)],
  );
  return { assignmentId: a.id, submissionId: s.id };
}

const QUEUE = 'test-jobs';
async function addJobs(submissionId: string, n: number, kind = 'test'): Promise<string[]> {
  const { rows } = await pool.query(`insert into public.jobs (submission_id, kind, queue) select $1, $2, $4 from generate_series(1, $3) returning id`, [submissionId, kind, n, QUEUE]);
  return rows.map((r) => r.id);
}
const jobRow = async (id: string) => (await pool.query(`select *, extract(epoch from (run_after - now()))::float as wait_s from public.jobs where id = $1`, [id])).rows[0];
const claimById = async (id: string, worker = 'w-test') => (await claimJobs(['test'], 50, worker, QUEUE)).find((j) => j.id === id);

// ---------------------------------------------------------------------------
async function queueChecks() {
  const { submissionId } = await fixtureSubmission();
  await pool.query(`delete from public.jobs where queue = $1`, [QUEUE]); // leftovers of a crashed run

  // 1. Two workers never take the same job, and nobody takes more than it asked for.
  // Analyze first: stats from a small table make the planner re-run the pick subquery per row,
  // which once let one claim of 10 take all 30 (fixed in migration 016).
  await pool.query('analyze public.jobs');
  const ids = await addJobs(submissionId, 30);
  const a = await pool.connect();
  const b = await pool.connect();
  try {
    await a.query('begin');
    await b.query('begin');
    const ra = await a.query(`select id from public.claim_jobs(array['test'], 10, 'worker-a', 300, $1)`, [QUEUE]);
    // B claims while A's transaction still holds its row locks: SKIP LOCKED must hand B other rows.
    const rb = await b.query(`select id from public.claim_jobs(array['test'], 10, 'worker-b', 300, $1)`, [QUEUE]);
    await a.query('commit');
    await b.query('commit');
    const sa = new Set(ra.rows.map((r) => r.id));
    const overlap = rb.rows.filter((r) => sa.has(r.id)).length;
    check('two workers in open transactions get different jobs (SKIP LOCKED)', ra.rowCount === 10 && rb.rowCount === 10 && overlap === 0, `A ${ra.rowCount}, B ${rb.rowCount}, overlap ${overlap}`);
  } finally {
    a.release();
    b.release();
  }
  // Many parallel claims through supabase.rpc (the worker's own path).
  const seen: string[] = [];
  await Promise.all(
    Array.from({ length: 4 }, async (_, w) => {
      for (;;) {
        const got = await claimJobs(['test'], 2, `race-${w}`, QUEUE);
        if (got.length === 0) break;
        seen.push(...got.map((j) => j.id));
      }
    }),
  );
  const unique = new Set(seen);
  check('4 racing workers via rpc: every job claimed exactly once', seen.length === 10 && unique.size === 10, `claimed ${seen.length}, unique ${unique.size}`);
  await pool.query(`delete from public.jobs where submission_id = $1`, [submissionId]);

  // 2. Success marks the job done.
  const [okId] = await addJobs(submissionId, 1);
  const okJob = (await claimById(okId))!;
  const okRes = await processJob(okJob, { run: async () => 'fine', giveUp: async () => undefined });
  const okRow = await jobRow(okId);
  check('a job that succeeds is done, with finished_at', okRes === 'done' && okRow.status === 'done' && okRow.finished_at !== null && okRow.attempts === 1);

  // 3. Retry with backoff, then needs_manual_review after 3 failures.
  const failing: Handler = { run: async () => Promise.reject(new Error('storage timed out')), giveUp: ingestHandler.giveUp };
  const [rid] = await addJobs(submissionId, 1);
  let job = (await claimById(rid))!;
  check('attempt 1 is counted when claimed', job.attempts === 1);
  check('failure 1 → queued again', (await processJob(job, failing)) === 'retry');
  let row = await jobRow(rid);
  check('backoff after failure 1 is ~10 s', row.status === 'queued' && row.wait_s > 7 && row.wait_s <= 10.5 && row.last_error === 'storage timed out', `wait ${row.wait_s?.toFixed(1)}s`);
  check('a backed-off job is not claimed before its time', (await claimById(rid)) === undefined);
  await pool.query(`update public.jobs set run_after = now() where id = $1`, [rid]);
  job = (await claimById(rid))!;
  check('failure 2 → queued again', job?.attempts === 2 && (await processJob(job, failing)) === 'retry');
  row = await jobRow(rid);
  check('backoff after failure 2 is ~60 s', row.wait_s > 55 && row.wait_s <= 60.5, `wait ${row.wait_s?.toFixed(1)}s`);
  await pool.query(`update public.jobs set run_after = now() where id = $1`, [rid]);
  job = (await claimById(rid))!;
  const last = await processJob(job, failing);
  row = await jobRow(rid);
  check(`failure ${MAX_ATTEMPTS} → failed for good`, last === 'failed' && row.status === 'failed' && row.attempts === 3, `${last} ${row.status}`);
  const sub = (await pool.query(`select status, manual_review_reason from public.submissions where id = $1`, [submissionId])).rows[0];
  check('…and the submission needs manual review with a plain reason', sub.status === 'needs_manual_review' && /after 3 tries/.test(sub.manual_review_reason) && !/storage timed out/.test(sub.manual_review_reason), sub.manual_review_reason);
  check('…while the technical error stays in jobs.last_error', row.last_error === 'storage timed out', row.last_error);
  const ev = (await pool.query(`select message, level from public.evaluation_events where submission_id = $1 and stage = 'ingest_failed'`, [submissionId])).rows;
  check('…and an ingest_failed event tells the student', ev.length === 1 && ev[0].level === 'error' && /faculty will review/.test(ev[0].message));

  // 4. A permanent error is not retried.
  await pool.query(`update public.submissions set status = 'submitted', manual_review_reason = null where id = $1`, [submissionId]);
  const [pid] = await addJobs(submissionId, 1);
  const pjob = (await claimById(pid))!;
  const pres = await processJob(pjob, { run: async () => Promise.reject(new IngestError('The PDF is password-protected.', true)), giveUp: ingestHandler.giveUp });
  const psub = (await pool.query(`select status, manual_review_reason from public.submissions where id = $1`, [submissionId])).rows[0];
  check('a permanent error fails at once (no retries)', pres === 'failed' && (await jobRow(pid)).attempts === 1 && psub.manual_review_reason === 'The PDF is password-protected.');

  // 5. Stuck jobs go back to the queue; fresh running jobs are left alone.
  const [stuck, fresh, dead] = await addJobs(submissionId, 3);
  await pool.query(`update public.jobs set status = 'running', attempts = 1, locked_at = now() - interval '6 minutes', locked_by = 'gone' where id = $1`, [stuck]);
  await pool.query(`update public.jobs set status = 'running', attempts = 1, locked_at = now() - interval '1 minute', locked_by = 'busy' where id = $1`, [fresh]);
  await pool.query(`update public.jobs set status = 'running', attempts = 3, locked_at = now() - interval '10 minutes', locked_by = 'gone' where id = $1`, [dead]);
  const reclaimed = await claimJobs(['test'], 10, 'rescuer', QUEUE);
  const r1 = reclaimed.find((j) => j.id === stuck);
  check('a job running > 5 min is requeued and picked up again', !!r1 && r1.attempts === 2 && /stopped/.test(r1.last_error ?? ''), JSON.stringify(r1 && { attempts: r1.attempts, last_error: r1.last_error }));
  check('a job running for 1 min is not taken from its worker', !reclaimed.some((j) => j.id === fresh) && (await jobRow(fresh)).locked_by === 'busy');
  await pool.query(`update public.submissions set status = 'submitted', manual_review_reason = null where id = $1`, [submissionId]);
  const d = reclaimed.find((j) => j.id === dead);
  const dres = d ? await processJob(d, { run: async () => 'never', giveUp: ingestHandler.giveUp }) : 'missing';
  check('a requeued job already past 3 attempts fails without running', dres === 'failed' && (await jobRow(dead)).status === 'failed');

  // 6. anon can't call claim_jobs.
  const anon = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const { error } = await anon.rpc('claim_jobs', { p_kinds: ['test'], p_limit: 1, p_worker: 'anon', p_queue: QUEUE });
  check('anon key cannot call claim_jobs', !!error, error?.message ?? 'no error!');
  await pool.query(`delete from public.jobs where submission_id = $1`, [submissionId]);

  // 7. runIngest end to end (SQL, no storage needed).
  await pool.query(`update public.submissions set status = 'submitted', manual_review_reason = null where id = $1`, [submissionId]);
  const out = await runIngest(submissionId);
  const after = (await pool.query(`select status from public.submissions where id = $1`, [submissionId])).rows[0];
  const bundle = (await pool.query(`select type, size_bytes, bundle from public.evidence_bundles where submission_id = $1`, [submissionId])).rows[0];
  const stages = (await pool.query(`select stage, message from public.evaluation_events where submission_id = $1 order by id`, [submissionId])).rows;
  check('runIngest: SQL bundle saved, status ready_for_evaluation', after.status === 'ready_for_evaluation' && bundle?.type === 'sql' && bundle.size_bytes === out.size_bytes);
  check('runIngest: events ingest_started → detail → done', ['ingest_started', 'ingest_detail', 'ingest_done'].every((s) => stages.some((e) => e.stage === s)) && stages.some((e) => /5 of 5 queries parsed/.test(e.message)), stages.map((e) => e.message).join(' | '));
}

// ---------------------------------------------------------------------------
async function ingesterChecks() {
  // Excel
  const typed = await ingestExcel(readFileSync(new URL('excel-sales-dashboard-mistakes.xlsx', SAMPLES)));
  const goodX = await ingestExcel(readFileSync(new URL('excel-sales-dashboard-good.xlsx', SAMPLES)));
  check('excel: typed number found where a formula is expected', typed.typed_numbers_in_formula_columns.length >= 1, JSON.stringify(typed.typed_numbers_in_formula_columns));
  check('excel: the good file has none', goodX.typed_numbers_in_formula_columns.length === 0);
  check('excel: formulas and charts listed', goodX.sheets.some((s) => s.formulas.length > 0) && goodX.charts.length >= 1 && goodX.charts[0].series.length >= 1, goodX.summary);

  // Notebook
  const nbBad = ingestNotebook(readFileSync(new URL('notebook-churn-mistakes.ipynb', SAMPLES)));
  const nbGood = ingestNotebook(readFileSync(new URL('notebook-churn-good.ipynb', SAMPLES)));
  check('notebook: error cell found', nbBad.errors.length >= 1, nbBad.summary);
  check('notebook: good notebook has no errors, outputs kept', nbGood.errors.length === 0 && nbGood.cells.some((c) => c.outputs.length > 0), nbGood.summary);
  const broken = await rejects(Promise.resolve().then(() => ingestNotebook(Buffer.from('not json'))), /notebook/i);
  check('notebook: broken JSON is a clear error', broken === 'ok', broken);

  // SQL
  const sql = ingestSql([{ label: 'Q1', query: 'select * from orders' }, { label: 'Q2', query: 'drop table orders' }], [{ label: 'Q1', prompt: 'a' }, { label: 'Q2', prompt: 'b' }], ['orders']);
  check('sql: parsed vs blocked answers', sql.answers[0].parsed && !sql.answers[1].parsed && /1 of 2/.test(sql.summary), sql.summary);

  // Dashboard
  const dash = await ingestDashboard([{ name: 'd.pdf', path: 'x/d.pdf', mime: 'application/pdf', size: 1, buffer: makePdf(['Revenue by region', 'North 120'] ) }], 'North leads.');
  // The page pictures it saved go too (a test leaves no files behind).
  {
    const st = await import('../lib/storage.js');
    await st.removeFrom(st.SUBMISSION_BUCKET, await st.listUnder(st.SUBMISSION_BUCKET, 'x'));
  }
  check('dashboard: PDF pages counted and text read', dash.pages === 1 && /Revenue/.test(dash.pdf_text_excerpt ?? ''), dash.summary);
  const tooMany = await rejects(
    ingestDashboard(Array.from({ length: 21 }, (_, i) => ({ name: `${i}.png`, path: `p/${i}.png`, mime: 'image/png', size: 1, buffer: png(10, 10) })), ''),
    /at most 20/i,
  );
  check('dashboard: more than 20 pages/images rejected', tooMany === 'ok', tooMany);

  // Code: zip
  const zip = new JSZip();
  zip.file('project/README.md', '# Demo\nRun with node.');
  zip.file('project/src/index.js', 'console.log("hi")\n');
  zip.file('project/node_modules/lib/index.js', 'module.exports = 1');
  zip.file('project/.env', 'SECRET=abc');
  zip.file('project/logo.png', png(4, 4));
  zip.file('project/package-lock.json', '{}');
  const code = await ingestCode([{ name: 'project.zip', buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }) }], null);
  const paths = code.files.map((f) => f.path);
  check('zip: code read with line numbers, top folder stripped', paths[0] === 'README.md' && paths.includes('src/index.js') && /^1\| console/.test(code.files.find((f) => f.path === 'src/index.js')!.numbered), paths.join(', '));
  check('zip: node_modules, .env, images and lock files skipped', paths.length === 2 && code.skipped.counts['ignored folder'] === 1 && code.skipped.counts['secrets file'] === 1 && code.skipped.counts['binary or image'] === 1 && code.skipped.counts['lock file'] === 1, JSON.stringify(code.skipped.counts));

  // Zip bomb (declared size)
  const bomb = new JSZip();
  bomb.file('big.txt', Buffer.alloc(25 * 1024 * 1024));
  const bombBuf = await bomb.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const b1 = await rejects(ingestCode([{ name: 'bomb.zip', buffer: bombBuf }], null), /20 MB/);
  check(`zip bomb (${Math.round(bombBuf.length / 1024)} KB → 25 MB) rejected`, b1 === 'ok', b1);
  // Zip bomb that lies about its size in the headers: caught while inflating.
  const liar = await lyingZip(21 * 1024 * 1024);
  const b2 = await rejects(ingestCode([{ name: 'liar.zip', buffer: liar }], null), /20 MB/);
  check('zip bomb with fake small sizes in its headers rejected while inflating', b2 === 'ok', b2);
  // Too many files
  const many = new JSZip();
  for (let i = 0; i < 501; i++) many.file(`f${i}.js`, 'x');
  const b3 = await rejects(ingestCode([{ name: 'many.zip', buffer: await many.generateAsync({ type: 'nodebuffer' }) }], null), /limit is 500/);
  check('zip with 501 files rejected', b3 === 'ok', b3);
  // Path traversal
  for (const evil of ['../evil.js', '/etc/passwd', 'a/../../evil.js', 'C:/Windows/evil.js']) {
    const t = await rejects(ingestCode([{ name: 'evil.zip', buffer: await rawZip(evil, 'boom') }], null), /unsafe file paths/);
    check(`zip path traversal rejected: ${evil}`, t === 'ok', t);
  }

  // Ignore rules and budget
  check('ignore rules: .env.example is kept, .env.local skipped', skipReason('.env.example') === null && skipReason('server/.env.local') === 'secrets file');
  const huge = 'x'.repeat(90) + '\n';
  const budget = await collectFiles(
    Array.from({ length: 10 }, (_, i) => ({ path: `src/f${i}.js`, size: 150_000 })),
    async () => Buffer.from(huge.repeat(1700)),
    300_000,
  );
  check('total budget: stops reading when the budget is used', budget.files.length === 3 && budget.skipped.filter((s) => s.reason === 'over budget').length === 7 && budget.files[0].truncated, `${budget.files.length} read`);
}

// ---------------------------------------------------------------------------
async function repoChecks() {
  const SHA = 'a'.repeat(40);
  const big = 'const x = 1;\n'.repeat(12_000); // ~156 KB
  const blobs: Record<string, string> = {
    'README.md': '# App\nRun npm start',
    'package.json': '{"dependencies":{"openai":"^4"}}',
    'src/index.js': 'import OpenAI from "openai";\nconst system = "You are a helpful tutor";\n',
    'src/big.js': big,
    'node_modules/x/index.js': 'nope',
    'package-lock.json': '{}',
    'public/logo.png': 'PNG',
    '.env': 'OPENAI_API_KEY=fake-but-long-value-1234',
    'server/routes/api.js': 'router.get("/")',
  };
  const tree = Object.entries(blobs).map(([path, text], i) => ({ path, type: 'blob', size: Buffer.byteLength(text), sha: `blob${i}` }));
  const requested: string[] = [];
  const api: GitHubApi = async (path) => {
    requested.push(path);
    if (path === `/repos/acme/app/git/trees/${SHA}?recursive=1`) return { status: 200, body: { sha: SHA, truncated: false, tree: [...tree, { path: 'src', type: 'tree', sha: 't' }] } };
    const m = path.match(/\/git\/blobs\/blob(\d+)$/);
    if (m) return { status: 200, body: { encoding: 'base64', content: Buffer.from(Object.values(blobs)[Number(m[1])]).toString('base64') } };
    return { status: 404, body: null };
  };
  const ev = await ingestRepo({ owner: 'acme', repo: 'app', url: 'https://github.com/acme/app' }, SHA, { api, deployedUrl: null });
  const paths = ev.files.map((f) => f.path);
  check('repo: reads only the locked commit (tree by SHA, blobs by SHA)', requested[0].includes(SHA) && requested.slice(1).every((p) => /\/git\/blobs\/blob\d+$/.test(p)) && !requested.some((p) => /main|master|HEAD/.test(p)));
  check('repo: README first, then manifests and entry files', paths[0] === 'README.md' && paths[1] === 'package.json' && paths.indexOf('src/index.js') < paths.indexOf('src/big.js'), paths.join(', '));
  check('repo: node_modules, lock files and images never read', !requested.some((p) => /blob(4|5|6)$/.test(p)) && ev.facts.env_files_committed.includes('.env'), JSON.stringify(ev.skipped.counts));
  check(
    'repo: .env is read only to find secrets: never in the files, only the masked value is kept',
    !paths.includes('.env') && ev.env_secrets?.[0]?.key === 'OPENAI_API_KEY' && ev.env_secrets[0].masked === '****1234' && !JSON.stringify(ev).includes('fake-but-long-value'),
    JSON.stringify(ev.env_secrets),
  );
  const bigFile = ev.files.find((f) => f.path === 'src/big.js')!;
  check('repo: a 156 KB file is cut at ~100 KB with line numbers', bigFile.truncated && Buffer.byteLength(bigFile.numbered) <= 102_400 + 12 * 9000 && bigFile.lines === 12_000, `${Buffer.byteLength(bigFile.numbered)} bytes`);
  check('repo: GenAI signals found (library + prompt line)', ev.genai.libraries.includes('openai') && ev.genai.prompt_snippets.some((p) => p.path === 'src/index.js' && p.line === 2), JSON.stringify(ev.genai));

  const sub = await ingestRepo({ owner: 'acme', repo: 'app', url: 'x', branch: 'main', path: 'server' }, SHA, { api });
  check('repo: /tree/<branch>/<subfolder> reads only that folder', sub.files.length === 1 && sub.files[0].path === 'routes/api.js', sub.files.map((f) => f.path).join(','));
  const gone = await ingestRepo({ owner: 'acme', repo: 'gone', url: 'x' }, SHA, { api }).then(
    () => null,
    (e) => e,
  );
  check('repo: deleted repo/commit is a permanent, clear error', gone instanceof IngestError && gone.permanent && /no longer be read/.test(gone.message), gone?.message);
}

// ---------------------------------------------------------------------------
async function ssrfChecks() {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.5.4', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) {
    check(`SSRF: ${ip} blocked`, isBlockedAddress(ip));
  }
  check('SSRF: public IPs allowed', !isBlockedAddress('8.8.8.8') && !isBlockedAddress('2606:4700::1111'));
  for (const url of ['http://localhost:3000', 'ftp://example.com', 'http://127.0.0.1', 'http://[::1]/', 'http://intranet/', 'http://user:pw@example.com', 'http://169.254.169.254/latest/meta-data', 'file:///etc/passwd']) {
    check(`SSRF: ${url} refused before connecting`, deployedUrlProblem(url) !== null);
  }
  // DNS that resolves to loopback is caught at connect time (localtest.me → 127.0.0.1).
  const viaDns = await checkDeployedUrl('http://localtest.me/');
  check('SSRF: a public name that resolves to 127.0.0.1 is blocked', !viaDns.ok && /private address/.test(viaDns.error ?? ''), viaDns.error ?? '');
  const t0 = Date.now();
  const slow = await checkDeployedUrl('http://example.com/', { timeoutMs: 1 });
  check('deployed check: timeout is enforced', !slow.ok && Date.now() - t0 < 3000, slow.error ?? '');
}

// ---------------------------------------------------------------------------
async function apiFlowCheck() {
  const health = await fetch(`${API}/api/health`).then((r) => r.ok).catch(() => false);
  if (!health) {
    console.log(`SKIP  submit → worker → ready (API not running at ${API})`);
    return;
  }
  const anon = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const { data } = await anon.auth.signInWithPassword({ email: 'student1@parakh.demo', password: env.DEMO_PASSWORD });
  const token = data.session!.access_token;
  const { assignmentId } = await fixtureSubmission();
  const fd = new FormData();
  fd.append('sql_answers', JSON.stringify(findTemplate('sql-joins-groupby')!.samples!.good.sql_answers));
  const res = await fetch(`${API}/api/student/assignments/${assignmentId}/submissions`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
  const sub = (await res.json()) as { id: string };
  check('submit creates one ingest job + submitted/validated events', res.status === 201 && (await pool.query(`select count(*)::int n from public.jobs where submission_id = $1 and kind = 'ingest'`, [sub.id])).rows[0].n === 1);
  let status = '';
  const t0 = Date.now();
  while (Date.now() - t0 < 30_000) {
    const r = await fetch(`${API}/api/submissions/${sub.id}/events`, { headers: { Authorization: `Bearer ${token}` } }).then((x) => x.json() as Promise<{ status: string; events: { stage: string }[] }>);
    status = r.status;
    if (status === 'ai_draft_ready' || status === 'needs_manual_review') {
      check('the events endpoint lists the pipeline events', ['submitted', 'validated', 'ingest_started', 'ingest_done', 'ai_started', 'ai_done'].every((s) => r.events.some((e) => e.stage === s)), r.events.map((e) => e.stage).join(','));
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  check(`the API's worker ingests and evaluates it (${((Date.now() - t0) / 1000).toFixed(1)} s)`, status === 'ai_draft_ready', status);
}

// ---------------------------------------------------------------------------
function png(w: number, h: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

/** One stored entry with any name (JSZip would clean "../" when writing). */
async function rawZip(name: string, text: string): Promise<Buffer> {
  const z = new JSZip();
  const placeholder = 'p'.repeat(name.length);
  z.file(placeholder, text);
  const buf = await z.generateAsync({ type: 'nodebuffer' });
  // Same length, so offsets stay valid: swap the name in the local header and the central directory.
  return Buffer.from(buf.toString('latin1').split(placeholder).join(name), 'latin1');
}

/** A deflated entry of `size` zero bytes whose headers claim it is 1 KB. */
async function lyingZip(size: number): Promise<Buffer> {
  const z = new JSZip();
  z.file('data.txt', Buffer.alloc(size));
  const buf = await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const local = buf.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  const central = buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  buf.writeUInt32LE(1024, local + 22);
  buf.writeUInt32LE(1024, central + 24);
  return buf;
}

async function main() {
  try {
    console.log('— SSRF guard');
    await ssrfChecks();
    console.log('— Ingesters');
    await ingesterChecks();
    console.log('— Repo ingestion (mocked GitHub API)');
    await repoChecks();
    console.log('— Queue and worker');
    await queueChecks();
    console.log('— Submit → worker → ready');
    await apiFlowCheck();
  } finally {
    await pool.query(`delete from public.jobs where queue = $1`, [QUEUE]);
    await deleteTestAssignments(cleanup.assignments);
    await pool.end();
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll job checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
