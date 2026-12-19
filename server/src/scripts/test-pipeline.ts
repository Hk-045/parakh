// Step 13 checks: live pipeline events endpoint, access rules, the "after" cursor, no internal
// error text for students, the faculty side panel, and the step builder (no fake "done" steps).
// Run: npm run test:pipeline -w server [-- http://localhost:4000]   (needs the API running)
import { deleteTestAssignments } from './testCleanup.js';
import { createClient } from '@supabase/supabase-js';
import { env } from '../env.js';
import { pool } from '../lib/db.js';
import { findTemplate } from '../assignments/templates.js';
import { claimJobs, ingestHandler, processJob } from '../jobs/worker.js';

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');
let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}

async function tokenFor(email: string) {
  const anon = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const { data, error } = await anon.auth.signInWithPassword({ email, password: env.DEMO_PASSWORD });
  if (error || !data.session) throw new Error(`sign in ${email}: ${error?.message}`);
  return data.session.access_token;
}
const get = async (token: string | null, path: string) => {
  const res = await fetch(`${API}/api${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  return { status: res.status, text: await res.text() };
};
const json = (r: { text: string }) => JSON.parse(r.text);

const created: string[] = [];
async function makeSqlAssignment() {
  const t = findTemplate('sql-joins-groupby')!.draft;
  const fa = (await pool.query(`select id from public.profiles where email = 'faculty.a@parakh.demo'`)).rows[0].id;
  const cohort = (await pool.query(`select id from public.cohorts where is_demo and domain = 'DA' order by start_date limit 1`)).rows[0].id;
  const { rows } = await pool.query(
    `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks,
        status, deadline, late_policy, late_penalty_pct_per_day, sql_schema, sql_seed, type_config, published_at, is_demo)
     values ($1, '[test-pipeline] SQL', $2, 'DA', 'sql', 'template', $3, $4, 'published', now() + interval '2 days', 'allow', 10, $5, $6, '{}', now(), true)
     returning id`,
    [fa, t.problem_statement, t, t.total_marks, t.sql_schema, t.sql_seed],
  );
  const id = rows[0].id as string;
  created.push(id);
  for (const [i, q] of t.questions.entries()) {
    await pool.query(`insert into public.sql_questions (assignment_id, label, prompt, reference_query, order_matters, position) values ($1,$2,$3,$4,$5,$6)`, [id, `Q${i + 1}`, q.prompt, q.reference_query, q.order_matters, i]);
  }
  for (const [i, c] of t.rubric.entries()) {
    await pool.query(`insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position) values ($1,$2,$3,$4,$5,$6)`, [id, c.name, c.description, c.max_marks, JSON.stringify(c.levels), i]);
  }
  await pool.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [id, cohort]);
  return id;
}

async function submit(token: string, assignmentId: string) {
  const fd = new FormData();
  fd.append('sql_answers', JSON.stringify(findTemplate('sql-joins-groupby')!.samples!.good.sql_answers));
  const res = await fetch(`${API}/api/student/assignments/${assignmentId}/submissions`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
  if (res.status !== 201) throw new Error(`submit failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { id: string }).id;
}

async function waitFor(token: string, id: string, statuses: string[]) {
  const t0 = Date.now();
  while (Date.now() - t0 < 30_000) {
    const r = json(await get(token, `/submissions/${id}/events`));
    if (statuses.includes(r.status)) return r;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`timed out waiting for ${statuses.join('/')}`);
}

// The step builder lives in the client (pure TS, no React). Loaded at run time so the server build's rootDir stays src/.
type Step = { key: string; label: string; state: string; detail?: string; items?: string[] };
type Pipe = { steps: Step[]; phase: string };
let buildPipeline: (type: string, status: string, events: unknown[]) => Pipe;
let sortEvents: (events: { id: number; stage: string; created_at: string }[]) => { id: number; stage: string }[];
let isSettled: (status: string, isLatest?: boolean) => boolean;

async function stepChecks() {
  ({ buildPipeline, isSettled, sortEvents } = await import(new URL('../../../client/src/lib/pipelineSteps.ts', import.meta.url).href));
  const ev = (id: number, stage: string, message = stage) => ({ id, stage, message, level: 'info' as const, created_at: new Date(Date.UTC(2026, 0, 1, 10, 42, id)).toISOString() });
  const base = [ev(1, 'submitted'), ev(2, 'validated')];
  const sameSecond = sortEvents([
    { id: 3, stage: 'safety_started', created_at: '2026-12-19T10:00:05.100Z' },
    { id: 4, stage: 'ingest_done', created_at: '2026-12-19T10:00:05.900Z' },
    { id: 1, stage: 'submitted', created_at: '2026-12-19T10:00:01Z' },
    { id: 2, stage: 'ingest_started', created_at: '2026-12-19T10:00:05.000Z' },
    { id: 5, stage: 'ai_started', created_at: '2026-12-19T10:00:07Z' },
  ]).map((e) => e.stage).join(' ');
  check('timeline: same second → pipeline stage order (Reading before Safety)', sameSecond === 'submitted ingest_started ingest_done safety_started ai_started', sameSecond);
  const doneKeys = (p: ReturnType<typeof buildPipeline>) => p.steps.filter((s) => s.state === 'done').map((s) => s.key);

  const queued = buildPipeline('sql', 'submitted', base);
  check('steps: queued → Submitted + Validated done, Reading running', doneKeys(queued).join() === 'submitted,validated' && queued.steps[2].state === 'running' && queued.phase === 'running');
  const sqlSteps = buildPipeline('sql', 'submitted', base).steps.map((s) => s.key).join();
  const nbSteps = buildPipeline('notebook', 'submitted', base).steps.map((s) => s.key).join();
  const label = (type: Parameters<typeof buildPipeline>[0]) => buildPipeline(type, 'submitted', base).steps.find((s) => s.key === 'verified')?.label
  check(
    'steps: "Verified with code" only for SQL and Excel; "Checked with code" (static) for notebook, repo and code; "Safety checks" right after Reading for every type',
    label('sql') === 'Verified with code' && label('excel') === 'Verified with code' && label('notebook') === 'Checked with code' && label('github') === 'Checked with code' && label('code') === 'Checked with code' && sqlSteps.includes('reading,safety,') && nbSteps.includes('reading,safety,'),
    `${sqlSteps} | ${nbSteps}`,
  );
  const nbDone = buildPipeline('notebook', 'evaluating', [...base, ev(3, 'ingest_started'), ev(4, 'ingest_done'), ev(5, 'static_started'), ev(6, 'static_done', 'Read with code · 10 checks (nothing was run)'), ev(7, 'ai_started')]).steps.find((s) => s.key === 'verified')!
  check('steps: notebook static step done from its own events: "10 checks · We read your notebook; we don\'t run it."', nbDone.state === 'done' && nbDone.detail === "10 checks · We read your notebook; we don't run it.", nbDone.detail)
  const ready = buildPipeline('sql', 'ready_for_evaluation', [...base, ev(3, 'ingest_started'), ev(4, 'ingest_detail', '5 of 5 queries parsed'), ev(5, 'safety_started'), ev(6, 'safety_done', 'Safety checks done · nothing found'), ev(7, 'ingest_done')]);
  const after = ready.steps.slice(4);
  check('steps: ready for evaluation stops after Reading; nothing later is done', doneKeys(ready).join() === 'submitted,validated,reading,safety' && ready.phase === 'waiting');
  const aiStep = ready.steps.find((s) => s.key === 'ai')!;
  check('steps: AI evaluation says "Waiting for AI evaluation", the rest are upcoming (Verified grey, "Up next")', aiStep.state === 'waiting' && /Waiting for AI evaluation/.test(aiStep.detail ?? '') && after.filter((s) => s !== aiStep).every((s) => s.state === 'upcoming') && after[0].key === 'verified' && /^Up next/.test(after[0].detail ?? ''));
  check('steps: ingest details are shown on Reading', ready.steps[2].items?.[0] === '5 of 5 queries parsed');
  check('steps: Safety checks shows "Done" when nothing was found', ready.steps.find((s) => s.key === 'safety')?.detail === 'Done', ready.steps.find((s) => s.key === 'safety')?.detail);
  const flaggedP = buildPipeline('github', 'ai_draft_ready', [...base, ev(3, 'ingest_started'), ev(4, 'safety_started'), ev(5, 'safety_flag', 'Your faculty will take a closer look at this submission.'), ev(6, 'safety_done', 'Safety checks done'), ev(7, 'ingest_done'), ev(8, 'ai_done')]);
  const sf = flaggedP.steps.find((s) => s.key === 'safety')!;
  check('steps: a flagged submission shows only the closer-look line on Safety checks', sf.state === 'done' && sf.detail === 'Your faculty will take a closer look at this submission.' && !(sf.items ?? []).length, sf.detail);
  const sp = (p: Pipe) => p.steps.map((s) => s.key);
  check('steps: "Step X of N" counts the safety step (sql 9 steps)', sp(buildPipeline('sql', 'submitted', base)).length === 9, sp(buildPipeline('sql', 'submitted', base)).join());
  const failed = buildPipeline('excel', 'needs_manual_review', [...base, ev(3, 'ingest_started'), ev(4, 'ingest_failed', 'x')]);
  check('steps: manual review stops on Reading, later steps upcoming', failed.phase === 'stopped' && failed.steps[2].state === 'stopped' && failed.steps.slice(3).every((s) => s.state === 'upcoming'));
  const released = buildPipeline('notebook', 'released', [...base, ev(5, 'safety_done'), ev(3, 'static_started'), ev(4, 'static_done', 'Read with code · 10 checks (nothing was run)')]);
  check('steps: released → all done', released.phase === 'done' && released.steps.every((s) => s.state === 'done'));
  const releasedNoChecks = buildPipeline('notebook', 'released', base);
  check('steps: released without static-check events → that step is never ticked', releasedNoChecks.phase === 'done' && releasedNoChecks.steps.find((s) => s.key === 'verified')?.state !== 'done');

  // "Verified with code" never shows a false tick (no code-check engine has run yet).
  const read = [...base, ev(3, 'ingest_started'), ev(8, 'safety_started'), ev(9, 'safety_done', 'Safety checks done · nothing found'), ev(4, 'ingest_done')];
  const verified = (p: Pipe) => p.steps.find((s) => s.key === 'verified')!;
  const evaluating = buildPipeline('sql', 'evaluating', [...read, ev(5, 'ai_started', 'AI evaluation started · scoring 4 criteria')]);
  // Round 3 P1-8: strictly in order. A code check the AI step has passed never ran, so it reads "Not run" (not "Up next").
  check('steps: while the AI evaluates, a code check that never ran reads "Not run" and AI evaluation runs', verified(evaluating).state === 'skipped' && /^Not run/.test(verified(evaluating).detail ?? '') && evaluating.steps.find((s) => s.key === 'ai')?.state === 'running' && evaluating.phase === 'running');
  const drafted = buildPipeline('sql', 'ai_draft_ready', [...read, ev(5, 'ai_started'), ev(6, 'ai_done', 'AI draft ready')]);
  check('steps: AI draft ready → AI ticks, Verified reads "Not run for this type yet" (not ticked)', verified(drafted).state === 'skipped' && verified(drafted).detail === 'Not run for this type yet' && ['ai', 'draft'].every((k) => drafted.steps.find((s) => s.key === k)?.state === 'done') && drafted.phase === 'review', drafted.phase);
  const releasedSql = buildPipeline('excel', 'released', read);
  check('steps: even after release Verified is not ticked without its events', verified(releasedSql).state === 'skipped' && releasedSql.steps.filter((s) => s.key !== 'verified').every((s) => s.state === 'done'));
  const checkedSql = buildPipeline('sql', 'ai_draft_ready', [...read, ev(5, 'verify_started'), ev(6, 'verify_done', '4 of 5 queries match'), ev(7, 'ai_done')]);
  check('steps: Verified ticks when its code check ran', verified(checkedSql).state === 'done' && verified(checkedSql).detail === '4 of 5 queries match');
  const aiFailed = buildPipeline('notebook', 'needs_manual_review', [...read, ev(5, 'ai_started'), ev(6, 'eval_failed', 'x')]);
  check('steps: AI failure stops on AI evaluation with a plain message', aiFailed.phase === 'stopped' && aiFailed.steps.find((s) => s.key === 'ai')?.state === 'stopped' && /faculty will mark it by hand/.test(aiFailed.steps.find((s) => s.key === 'ai')?.detail ?? ''));
  check('polling stops on released / manual review / AI draft; not while waiting', isSettled('released') && isSettled('needs_manual_review') && isSettled('ai_draft_ready') && !isSettled('ready_for_evaluation') && !isSettled('processing') && isSettled('processing', false));
}

async function apiChecks() {
  const s1 = await tokenFor('student1@parakh.demo'); // IOI DA
  const s2 = await tokenFor('student2@parakh.demo'); // FSD + GenAI
  const fa = await tokenFor('faculty.a@parakh.demo'); // DA + DS
  const fb = await tokenFor('faculty.b@parakh.demo'); // FSD + GenAI
  const admin = await tokenFor('admin@parakh.demo');
  const assignment = await makeSqlAssignment();
  const id = await submit(s1, assignment);
  const done = await waitFor(s1, id, ['ai_draft_ready', 'needs_manual_review']);
  check('owner student sees the events, ingestion + AI draft finished', done.status === 'ai_draft_ready' && done.events.length >= 5, `${done.status}, ${done.events.length} events`);

  // Access
  for (const [who, token] of [['another student', s2], ['faculty of other cohorts', fb], ['admin', admin]] as const) {
    const r = await get(token, `/submissions/${id}/events`);
    check(`${who} gets 404 on the events`, r.status === 404, String(r.status));
  }
  check('no login → 401', (await get(null, `/submissions/${id}/events`)).status === 401);
  check('a random id → 404', (await get(s1, `/submissions/00000000-0000-4000-8000-000000000000/events`)).status === 404);
  const faEv = await get(fa, `/submissions/${id}/events`);
  const facultyEvents = json(faEv).events as { stage: string }[];
  check(
    "the assignment's faculty sees the events, plus the per-question SQL results the student doesn't get before release",
    faEv.status === 200 && facultyEvents.length === done.events.length + 5 && facultyEvents.filter((e) => e.stage === 'verify_detail').length === 5 && !done.events.some((e: { stage: string }) => e.stage === 'verify_detail'),
    `${facultyEvents.length} vs ${done.events.length}`,
  );

  // Cursor
  const ids = (done.events as { id: number }[]).map((e) => e.id);
  const last = ids[ids.length - 1];
  const none = json(await get(s1, `/submissions/${id}/events?after=${last}`));
  check('after=<last id> returns no events (and the status)', none.events.length === 0 && none.status === 'ai_draft_ready');
  const tail = json(await get(s1, `/submissions/${id}/events?after=${ids[1]}`));
  check('after=<id> returns only newer events, in order', tail.events.length === ids.length - 2 && tail.events.every((e: { id: number }, i: number) => e.id === ids[i + 2]));
  check('after=abc → 400', (await get(s1, `/submissions/${id}/events?after=abc`)).status === 400);

  // Faculty side panel
  const panel = await get(fa, `/faculty/submissions/${id}`);
  const p = json(panel);
  check('faculty panel: student, status and ingest summary', panel.status === 200 && p.student_email === 'student1@parakh.demo' && p.status === 'ai_draft_ready' && /5 of 5 queries parsed/.test(p.evidence?.summary ?? '') && p.evidence.facts.some((f: { label: string }) => f.label === 'Queries'), panel.text.slice(0, 160));
  check('faculty panel: other faculty → 404', (await get(fb, `/faculty/submissions/${id}`)).status === 404);
  check('faculty panel: students → 403', (await get(s1, `/faculty/submissions/${id}`)).status === 403);

  // Internal errors never reach the student
  const leaked = 'connect ECONNREFUSED 10.0.0.5:5432';
  const stack = 'TypeError: Cannot read properties of undefined\n    at runIngest (/srv/app/dist/ingest/index.js:42:7)';
  const id2 = await submit(s1, assignment); // replaces id as latest
  await waitFor(s1, id2, ['ai_draft_ready', 'needs_manual_review']);
  await pool.query(`update public.submissions set status = 'processing' where id = $1`, [id2]);
  const { rows } = await pool.query(`insert into public.jobs (submission_id, kind, attempts) values ($1, 'test', 2) returning id`, [id2]);
  const job = (await claimJobs(['test'], 5, 'pipeline-test')).find((j) => j.id === rows[0].id)!;
  await processJob(job, { run: async () => Promise.reject(new Error(leaked)), giveUp: ingestHandler.giveUp });
  await pool.query(`insert into public.evaluation_events (submission_id, stage, message, level) values ($1, 'ingest_detail', $2, 'error')`, [id2, stack]);
  const studentEv = await get(s1, `/submissions/${id2}/events`);
  const receipt = await get(s1, `/student/submissions/${id2}`);
  const visible = studentEv.text + receipt.text;
  check('student: needs manual review with a plain reason', json(studentEv).status === 'needs_manual_review' && /problem on our side/.test(json(studentEv).manual_review_reason));
  check('student: no internal error text (errno, IP, stack frames)', !/ECONNREFUSED|10\.0\.0\.5|TypeError|\/srv\/app|index\.js:42/.test(visible));
  const facEv = await get(fa, `/submissions/${id2}/events`);
  const facPanel = json(await get(fa, `/faculty/submissions/${id2}`));
  check('faculty: sees the technical detail', /TypeError/.test(facEv.text) && facPanel.job?.last_error === leaked, facPanel.job?.last_error);
  await pool.query(`delete from public.jobs where submission_id = $1 and kind = 'test'`, [id2]);
}

async function main() {
  try {
    console.log('— Step builder');
    await stepChecks();
    console.log('— Events API');
    await apiChecks();
  } finally {
    await deleteTestAssignments(created);
    await pool.end();
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll pipeline checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
