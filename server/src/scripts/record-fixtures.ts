// Records the demo seed fixtures: every answer variant in seed/variants.ts goes ONCE through the real
// pipeline (submit checks → ingest → safety → code checks → AI evaluation) and the result is saved in
// server/seed/fixtures/<variant>.json (+ the stored files in fixtures/files/<variant>/). The seed then
// replays these recordings, so "Reset demo data" makes no AI calls. Costs real money (about $2-3).
//
// 1. Start an API server WITHOUT its worker, on its own queue:
//      PORT=4013 WORKER_ENABLED=false JOB_QUEUE=record npm start -w server
// 2. npm run record:fixtures -w server -- http://localhost:4013 [variant-key ...]
// Temporary assignments are made in the demo DA cohort and deleted at the end.
//
// --adversarial: runs the adversarial cases (seed/variants.ts ADVERSARIAL) instead, saves them in
// server/seed/adversarial/ (never in the seed fixtures) and prints the marks table; test:adversarial checks them.
process.env.JOB_QUEUE = 'record';
delete process.env.AI_MOCK;

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';

const { env } = await import('../env.js');
const { pool } = await import('../lib/db.js');
const { supabaseAdmin } = await import('../lib/supabase.js');
const { SUBMISSION_BUCKET, removeFrom } = await import('../lib/storage.js');
const { evaluateHandler, ingestHandler, startWorker } = await import('../jobs/worker.js');
const { createClient } = await import('@supabase/supabase-js');
const { VARIANTS, ADVERSARIAL } = await import('../seed/variants.js');
const { insertTemplateAssignment, dayAt2359Ist } = await import('../seed/assignments.js');
const ADVERSARIAL_MODE = process.argv.includes('--adversarial');
const FIXTURES_DIR = ADVERSARIAL_MODE ? new URL('../../seed/adversarial/', import.meta.url) : (await import('../seed/fixtures.js')).FIXTURES_DIR;

const args = process.argv.slice(2).filter((a) => a !== '--adversarial');
const API = (args[0] || 'http://localhost:4013').replace(/\/$/, '');
const only = args.slice(1);
const pool_ = ADVERSARIAL_MODE ? ADVERSARIAL : VARIANTS;
const variants = only.length ? pool_.filter((v) => only.includes(v.key)) : pool_;
const SAMPLES = new URL('../../../samples/', import.meta.url);
const one = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0];

const created: string[] = [];
const storedPaths: string[] = [];

async function token(email: string) {
  const c = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const { data, error } = await c.auth.signInWithPassword({ email, password: env.DEMO_PASSWORD });
  if (error || !data.session) throw new Error(`Sign-in failed for ${email}: ${error?.message}`);
  return data.session.access_token;
}

async function download(path: string): Promise<Buffer> {
  const { data, error } = await supabaseAdmin.storage.from(SUBMISSION_BUCKET).download(path);
  if (error || !data) throw new Error(`Could not download ${path}: ${error?.message}`);
  return Buffer.from(await data.arrayBuffer());
}

try {
  const faculty = (await one(`select id from public.profiles where email = 'faculty.a@parakh.demo'`)).id as string;
  const student = (await one(`select id from public.profiles where email = 'student3@parakh.demo'`)).id as string;
  const cohort = (await one(`select id from public.cohorts where is_demo and domain = 'DA' order by start_date limit 1`))?.id as string;
  if (!cohort) throw new Error('No demo DA cohort. Run "Reset demo data" first.');
  const tok = await token('student3@parakh.demo');

  // 1. One temporary assignment per variant, and the submission through the real API.
  const runs: { key: string; assignment: Awaited<ReturnType<typeof insertTemplateAssignment>>; submission: string }[] = [];
  for (const v of variants) {
    const a = await insertTemplateAssignment(pool, {
      template: v.template, createdBy: faculty, cohortIds: [cohort], title: `[record] ${v.key}`,
      publishedAt: new Date(), deadline: dayAt2359Ist(2),
    });
    created.push(a.id);
    const fd = new FormData();
    if (v.sql_answers) fd.append('sql_answers', JSON.stringify(v.sql_answers));
    if (v.github_url) fd.append('github_url', v.github_url);
    if (v.sample_outputs) fd.append('sample_outputs', JSON.stringify(v.sample_outputs));
    if (v.insights_text) fd.append('insights_text', v.insights_text);
    if (v.file) fd.append('files', new Blob([await readFile(new URL(v.file.sample, SAMPLES))], { type: v.file.mime }), v.file.name);
    const r = await fetch(`${API}/api/student/assignments/${a.id}/submissions`, { method: 'POST', headers: { Authorization: `Bearer ${tok}` }, body: fd });
    const body = (await r.json()) as { id?: string; error?: string };
    if (ADVERSARIAL_MODE && r.status !== 201) {
      // Refused at submit (e.g. empty work): that is a result too, and the strongest one.
      await mkdir(FIXTURES_DIR, { recursive: true });
      await writeFile(new URL(`${v.key}.json`, FIXTURES_DIR), JSON.stringify({ key: v.key, label: v.label, rejected: body.error ?? `HTTP ${r.status}` }, null, 1) + '\n');
      console.log(`${v.key.padEnd(15)} rejected at submit: ${body.error}`);
      continue;
    }
    if (r.status !== 201 || !body.id) throw new Error(`${v.key}: submit answered ${r.status}: ${JSON.stringify(body)}`);
    runs.push({ key: v.key, assignment: a, submission: body.id });
    console.log(`submitted ${v.key}`);
  }

  // 2. The storage-failure variant: its stored file disappears before processing starts.
  for (const v of variants.filter((x) => x.storageFailure)) {
    const run = runs.find((r) => r.key === v.key)!;
    const s = await one(`select file_paths from public.submissions where id = $1`, [run.submission]);
    await removeFrom(SUBMISSION_BUCKET, (s.file_paths as { path: string }[]).map((f) => f.path));
  }

  // 3. The real worker (real AI) on this queue only.
  const started = Date.now();
  const worker = startWorker({ handlers: { ingest: ingestHandler, evaluate: evaluateHandler }, queue: 'record', concurrency: 4, pollMs: 1000, backoffMs: [5000, 5000] });
  const pending = new Set(runs.map((r) => r.submission));
  while (pending.size && Date.now() - started < 20 * 60_000) {
    await new Promise((r) => setTimeout(r, 3000));
    const { rows } = await pool.query(`select id, status from public.submissions where id = any($1)`, [[...pending]]);
    for (const s of rows) if (['ai_draft_ready', 'needs_manual_review'].includes(s.status)) pending.delete(s.id);
  }
  await worker.stop();
  if (pending.size) throw new Error(`${pending.size} submissions did not finish in 20 minutes.`);

  // 4. Save each run with its ids replaced by placeholders.
  await mkdir(FIXTURES_DIR, { recursive: true });
  let totalCost = 0;
  for (const run of runs) {
    const v = variants.find((x) => x.key === run.key)!;
    const s = await one(
      `select type, github_url, deployed_url, commit_sha, file_paths, text_answer, sql_answers, insights_text, sample_outputs,
              checks, status, manual_review_reason, receipt_code, submitted_at from public.submissions where id = $1`,
      [run.submission],
    );
    const bundle = await one(`select type, bundle, size_bytes, ms, checks from public.evidence_bundles where submission_id = $1`, [run.submission]);
    const ev = await one(
      `select ai_result, total_ai::float as total_ai, confidence, badge, flags, ingestion_report, model, input_tokens, output_tokens,
              cache_read_tokens, cache_write_tokens, cost_usd::float as cost_usd, seconds::float as seconds, fallback_used, created_at
         from public.evaluations where submission_id = $1`,
      [run.submission],
    );
    const { rows: events } = await pool.query(`select stage, message, level, created_at from public.evaluation_events where submission_id = $1 order by id`, [run.submission]);
    const t0 = new Date(s.submitted_at).getTime();

    // Files: the submitted file (from samples/ for the storage-failure run, whose stored copy was removed) and page pictures.
    const dir = new URL(`files/${run.key}/`, FIXTURES_DIR);
    await rm(dir, { recursive: true, force: true });
    const files: { placeholder: string; path: string }[] = [];
    for (const f of (s.file_paths ?? []) as { path: string }[]) {
      const name = basename(f.path);
      await mkdir(dir, { recursive: true });
      await writeFile(new URL(name, dir), v.storageFailure ? await readFile(new URL(v.file!.sample, SAMPLES)) : await download(f.path));
      files.push({ placeholder: `{{FILES}}/${run.key}/${name}`, path: f.path });
      storedPaths.push(f.path);
    }
    for (const p of (bundle?.bundle?.page_images ?? []) as { path: string }[]) {
      const rel = p.path.slice(p.path.lastIndexOf('/', p.path.lastIndexOf('.pages/')) + 1); // "<file>.pages/p1.png"
      await mkdir(new URL(rel.slice(0, rel.lastIndexOf('/') + 1), dir), { recursive: true });
      await writeFile(new URL(rel, dir), await download(p.path));
      storedPaths.push(p.path);
    }

    const fixture = {
      key: run.key,
      template: v.template,
      label: v.label,
      recorded_at: new Date().toISOString(),
      submission: { ...s, submitted_at: undefined, receipt_code: undefined },
      bundle: bundle ?? null,
      evaluation: ev ? { ...ev, created_at: undefined, offset_ms: new Date(ev.created_at).getTime() - t0 } : null,
      events: events.map((e) => ({ stage: e.stage, message: e.message, level: e.level, offset_ms: new Date(e.created_at).getTime() - t0 })),
      files: (s.file_paths ?? []).map((_: unknown, i: number) => files[i].placeholder.split('/').pop()),
    };
    let text = JSON.stringify(fixture);
    const swap = (from: string, to: string) => {
      if (from) text = text.split(from).join(to);
    };
    // Longest first, so a file path is replaced before any id inside it.
    for (const f of files) swap(f.path, f.placeholder);
    swap(run.submission, '{{SUBMISSION}}');
    swap(run.assignment.id, '{{ASSIGNMENT}}');
    swap(student, '{{STUDENT}}');
    swap(cohort, '{{COHORT}}');
    run.assignment.criteria.forEach((id, i) => swap(id, `{{CRITERION:${i}}}`));
    run.assignment.questions.forEach((id, i) => swap(id, `{{QUESTION:${i}}}`));
    swap(s.receipt_code, '{{RECEIPT}}');
    for (const leak of [student, cohort, run.submission, run.assignment.id, 'Riya Sharma', 'student3']) {
      if (text.includes(leak)) throw new Error(`${run.key}: "${leak}" is still in the fixture`);
    }
    await writeFile(new URL(`${run.key}.json`, FIXTURES_DIR), JSON.stringify(JSON.parse(text), null, 1) + '\n');
    const cost = ev?.cost_usd ?? 0;
    totalCost += cost;
    const r = ev?.ai_result;
    console.log(
      `${run.key.padEnd(15)} ${s.status.padEnd(20)} ${r ? `${r.total}/${r.max_total}`.padEnd(8) : '-'.padEnd(8)} ${String(ev?.confidence ?? '-').padEnd(7)} ` +
        `${JSON.stringify((ev?.flags ?? []).map((f: { type?: string }) => f.type ?? f))} $${cost.toFixed(3)} ${ev?.seconds ?? '-'}s`,
    );
  }
  console.log(`\nTotal AI cost: $${totalCost.toFixed(2)} for ${runs.length} recordings (${Math.round((Date.now() - started) / 1000)} s).`);
} finally {
  if (created.length) await pool.query(`delete from public.assignments where id = any($1)`, [created]);
  if (storedPaths.length) await removeFrom(SUBMISSION_BUCKET, storedPaths).catch((e) => console.warn('cleanup:', (e as Error).message));
  await pool.end();
}
