// Step 20 checks: faculty review workspace (queue, save, overrides, penalty, 409, access) + fixes for static
// checks applicability (CLI tools) and the AI's knowledge cutoff. Mock AI, no API cost.
// Run: npm run test:review -w server [-- http://localhost:4011]   (needs a test server: AI_MOCK=1 WORKER_ENABLED=true JOB_QUEUE=test)
import { readFile } from 'node:fs/promises';

process.env.AI_MOCK = '1';
process.env.JOB_QUEUE = 'test-inproc';

const { env } = await import('../env.js');
const { pool } = await import('../lib/db.js');
const { createClient } = await import('@supabase/supabase-js');
const { findTemplate } = await import('../assignments/templates.js');
const { queueRank, clampMarks, bulkDecision } = await import('../routes/review.js');
const { postprocess, UNKNOWN_NAME_CLAIM } = await import('../engines/evaluate/postprocess.js');
const { runStaticChecks } = await import('../engines/static/index.js');
const { ingestCode } = await import('../ingest/code.js');

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');
const SAMPLES = new URL('../../../samples/', import.meta.url);
let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}
const created: string[] = [];

// ---------------------------------------------------------------------------
function units() {
  const rows = [
    { id: 'high', status: 'ai_draft_ready', confidence: 'high', flags: [], t: 1 },
    { id: 'done', status: 'reviewed', confidence: 'low', flags: [{}], t: 0 },
    { id: 'manual', status: 'needs_manual_review', confidence: null, flags: [], t: 4 },
    { id: 'low', status: 'ai_draft_ready', confidence: 'low', flags: [], t: 3 },
    { id: 'flagged', status: 'ai_draft_ready', confidence: 'low', flags: [{ type: 'prompt_injection' }], t: 5 },
    { id: 'medium', status: 'ai_draft_ready', confidence: 'medium', flags: [], t: 2 },
  ];
  const order = rows
    .map((r) => ({ ...r, rank: queueRank(r) }))
    .sort((a, b) => a.rank - b.rank || a.t - b.t)
    .map((r) => r.id)
    .join(',');
  check('queue order: flagged → low (and manual review, by submit time) → medium → high → done', order === 'flagged,low,manual,medium,high,done', order);
  const partial = { status: 'ai_draft_ready', confidence: 'medium', flags: [{ type: 'partial_match' }] };
  check('a partial match is a note: it sorts with its confidence (medium), not with flagged work', queueRank(partial) === queueRank({ ...partial, flags: [] }) && queueRank(partial) > 0);
  check('a partial match is skipped in bulk as medium, not as flagged', bulkDecision({ ...partial, has_ai: true }, 'high_confidence') === 'medium');
  check('marks clamp to 0..max in steps of 0.5', clampMarks(99, 6) === 6 && clampMarks(-2, 6) === 0 && clampMarks(1.3, 6) === 1.5 && clampMarks(2.2, 6) === 2);
}

async function fix1() {
  const ev = await ingestCode([{ name: 'z.zip', buffer: await readFile(new URL('code/llm-summariser-with-secrets.zip', SAMPLES)) }], null);
  const r = runStaticChecks('code', ev, 'GenAI')!;
  const st = (id: string) => r.checks.find((c) => c.id === id)?.status;
  check('FIX 1: a CLI tool is detected as one (process.argv)', r.project === 'cli' && /process\.argv/.test(r.project_reason ?? ''), `${r.project} ${r.project_reason}`);
  // GenAI work has no CRUD/Auth rows at all (domain-aware); on any other CLI they are "na".
  const naOrAbsent = (id: string) => st(id) === undefined || st(id) === 'na';
  check('FIX 1: Routes, CRUD, Auth are "not applicable" on a CLI tool, never "missing"', st('routes') === 'na' && naOrAbsent('crud') && naOrAbsent('auth') && r.checks.filter((c) => c.status === 'na').every((c) => !c.missing));
  check('FIX 1: not-applicable checks are not counted', r.total === r.checks.filter((c) => c.status !== 'na').length);
  check('FIX 1: the exported SYSTEM_PROMPT in prompt.js is extracted', r.prompts.some((p) => p.path === 'prompt.js' && /three bullet points/.test(p.text)), r.prompts.map((p) => p.path).join());
  check('FIX 1: CLI argument checks count as input validation', st('validation') === 'pass');
  const web = runStaticChecks('github', { files: [{ path: 'server.js', numbered: "   1| const app = require('express')();\n   2| app.get('/api/notes', (req, res) => res.json([]));\n" }], facts: { has_readme: false } }, 'FSD')!;
  check('FIX 1: a web app still gets Routes and Auth checked', web.project === 'web' && web.checks.find((c) => c.id === 'routes')?.status === 'pass' && web.checks.find((c) => c.id === 'auth')?.status !== 'na');
}

async function fix2() {
  const src = await readFile(new URL('../engines/evaluate/index.ts', import.meta.url), 'utf8');
  check('FIX 2: the evaluator is told its knowledge has a cutoff', /Your knowledge has a cutoff\. Never mark a model ID, API name, library, function or version as invalid/.test(src));
  check('headline rule: below full marks the first sentence says what cost the marks; full marks stay positive', /Lead with the deduction: when a criterion is below full marks, the FIRST sentence/.test(src) && /When a criterion has full marks, the first sentence says what earned them/.test(src));
  const gen = await readFile(new URL('../assignments/generate.ts', import.meta.url), 'utf8');
  const tpl = await readFile(new URL('../assignments/templates.ts', import.meta.url), 'utf8');
  check('student-facing rubric copy: no "match the reference"; generated rubrics told to avoid grader jargon', !/match the reference/.test(tpl) && /never grader jargon/.test(gen));
  const rubric = [
    { id: 'w', name: 'Working logic', description: 'The tool runs end to end.', max_marks: 8 },
    { id: 'r', name: 'README', description: 'Run steps.', max_marks: 5 },
  ];
  const index = { files: { 'summarise.js': 40, 'README.md': 15 }, questions: [], sheets: {}, pages: 0, samples: 0 };
  const ai = (reason: string, marks = 7) => ({
    relevance: 'relevant' as const,
    requirements: [],
    relevance_note: '',
    criteria: [
      { criterion_id: 'w', marks, max_marks: 8, reason, evidence: [{ file: 'summarise.js', line_start: 23, line_end: 29 }] as never, confidence: 'high' as const },
      { criterion_id: 'r', marks: 5, max_marks: 5, reason: 'Clear steps.', evidence: [{ file: 'README.md', line_start: 1, line_end: 5 }] as never, confidence: 'high' as const },
    ],
    total: 0,
    strengths: [],
    improvements: [],
    confidence: 'high' as const,
    flags: [],
  });
  const pp = (reason: string, runtimeErrors = false, marks = 7) => postprocess({ ai: ai(reason, marks), rubric, index, latePenaltyPct: 0, engineRan: false, fallbackUsed: false, cutRatio: 0, runtimeErrors });
  const claim = "One mark is lost because the model id 'claude-opus-5-5' looks invalid, so the call may fail as written.";
  const a = pp(claim);
  check('FIX 2: "model id looks invalid" with no error in the work → that criterion low, overall lowered', a.criteria[0].confidence === 'low' && a.confidence !== 'high' && /knowledge has a cutoff/.test(a.criteria[0].notes.join()), `${a.criteria[0].confidence} ${a.confidence}`);
  check('FIX 2: the marks themselves are not changed by code (faculty decide)', a.criteria[0].marks === 7);
  check('FIX 2: backed by an error in the work (traceback) → trusted', pp(claim, true).criteria[0].confidence === 'high');
  check('FIX 2: the reason quotes an error the work shows → trusted', pp("The call raised NotFoundError: model 'x' does not exist (traceback in cell 4).").criteria[0].confidence === 'high');
  check('FIX 2: an ordinary reason is untouched', pp('The tool reads the file and prints the summary; one edge case is unhandled.').criteria[0].confidence === 'high');
  check('FIX 2: no false alarm on "unknown values … model"', !UNKNOWN_NAME_CLAIM.test('Unknown values are dropped before training the model.'));
}

// ---------------------------------------------------------------------------
const one = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0];

/** A code assignment in the demo GenAI cohort (faculty B), with five submissions in different states. */
async function fixture() {
  const t = findTemplate('code-llm-summariser')!;
  const fb = (await one(`select id from public.profiles where email = 'faculty.b@parakh.demo'`)).id;
  const s2 = (await one(`select id from public.profiles where email = 'student2@parakh.demo'`)).id;
  const cohort = (await one(`select id from public.cohorts where is_demo and domain = 'GenAI' order by start_date limit 1`)).id;
  const others = (
    await pool.query(
      `select cs.student_id from public.cohort_students cs join public.profiles p on p.id = cs.student_id
        where cs.cohort_id = $1 and cs.student_id <> $2 and p.email like 'student.%@parakh.demo' order by p.email limit 4`,
      [cohort, s2],
    )
  ).rows.map((r) => r.student_id as string);
  if (others.length < 4) throw new Error('The demo GenAI cohort needs 4 fictional students. Run "Reset demo data".');
  const a = await one(
    `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks,
        status, deadline, late_policy, late_penalty_pct_per_day, type_config, published_at, is_demo)
     values ($1, '[test-review] Summariser', $2, 'GenAI', 'code', 'template', $3, $4, 'published', now() + interval '2 days', 'allow', 10, '{}', now(), true) returning id`,
    [fb, t.draft.problem_statement, t.draft, t.draft.total_marks],
  );
  created.push(a.id);
  const rubric: { id: string; name: string; max_marks: number }[] = [];
  for (const [i, c] of t.draft.rubric.entries()) {
    const r = await one(`insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position) values ($1,$2,$3,$4,$5,$6) returning id`, [a.id, c.name, c.description, c.max_marks, JSON.stringify(c.levels), i]);
    rubric.push({ id: r.id, name: c.name, max_marks: c.max_marks });
  }
  await pool.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [a.id, cohort]);

  const aiResult = (confidence: string, flags: object[]) => ({
    relevance: 'relevant' as const,
    requirements: [],
    relevance_note: '',
    criteria: rubric.map((r) => ({ criterion_id: r.id, name: r.name, marks: r.max_marks - 1, max_marks: r.max_marks, reason: `AI reason for ${r.name}.`, evidence: [{ file: 'summarise.js', line_start: 1, line_end: 3 }], confidence, notes: [] })),
    total: rubric.reduce((t2, r) => t2 + r.max_marks - 1, 0),
    max_total: rubric.reduce((t2, r) => t2 + r.max_marks, 0),
    strengths: ['Clear structure.'],
    improvements: ['Add retries.'],
    confidence,
    flags,
    badge: 'ai_read',
  });
  const mk = async (student: string, minutesAgo: number, status: string, late: boolean, ai: ReturnType<typeof aiResult> | null) => {
    const s = await one(
      `insert into public.submissions (assignment_id, student_id, cohort_id, type, file_paths, text_answer, status, is_latest, is_late, late_penalty_pct, receipt_code, checks, submitted_at, manual_review_reason)
       values ($1, $2, $3, 'code', '[]', 'console.log(1)', $4, true, $5, $6, 'PK-R' || substr(md5(random()::text), 1, 6), '[]', now() - make_interval(mins => $7), $8) returning id`,
      [a.id, student, cohort, status, late, late ? 10 : 0, minutesAgo, status === 'needs_manual_review' ? "The zip couldn't be opened." : null],
    );
    if (ai) {
      await pool.query(`insert into public.evaluations (submission_id, ai_result, total_ai, confidence, badge, flags, model) values ($1, $2, $3, $4, 'ai_read', $5, 'mock')`, [
        s.id,
        JSON.stringify(ai),
        ai.total,
        ai.confidence,
        JSON.stringify(ai.flags),
      ]);
    }
    return s.id as string;
  };
  const ids = {
    high: await mk(others[0], 50, 'ai_draft_ready', true, aiResult('high', [])), // late: penalty 10%
    flagged: await mk(others[1], 10, 'ai_draft_ready', false, aiResult('low', [{ type: 'prompt_injection', detail: 'Possible prompt injection: README.md line 17', source: 'code' }])),
    medium: await mk(s2, 40, 'ai_draft_ready', false, aiResult('medium', [])),
    manual: await mk(others[2], 30, 'needs_manual_review', false, null),
    low: await mk(others[3], 20, 'ai_draft_ready', false, aiResult('low', [])),
  };
  return { assignmentId: a.id as string, rubric, ids };
}

async function apiChecks() {
  const health = await fetch(`${API}/api/health`).then((r) => r.ok).catch(() => false);
  if (!health) {
    failures++;
    console.log(`FAIL  API checks need a test server at ${API} (AI_MOCK=1 WORKER_ENABLED=true JOB_QUEUE=test)`);
    return;
  }
  const anon = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const token = async (email: string) => {
    const c = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
    return (await c.auth.signInWithPassword({ email, password: env.DEMO_PASSWORD })).data.session!.access_token;
  };
  void anon;
  const fb = await token('faculty.b@parakh.demo');
  const fa = await token('faculty.a@parakh.demo');
  const s2 = await token('student2@parakh.demo');
  const call = async (t: string, method: string, path: string, body?: unknown) => {
    const r = await fetch(`${API}/api${path}`, { method, headers: { Authorization: `Bearer ${t}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: r.status, text, json };
  };

  const f = await fixture();
  const { ids, rubric } = f;

  // Queue
  const q = await call(fb, 'GET', `/faculty/review/assignments/${f.assignmentId}/queue`);
  const order = (q.json?.items ?? []).map((r: { id: string }) => Object.entries(ids).find(([, v]) => v === r.id)?.[0]).join(',');
  check('API queue: flagged first, then low + manual review by submit time (older first), then medium, then high', order === 'flagged,manual,low,medium,high', order);
  check('API queue: "5 of 5 left"', q.json?.left === 5 && q.json?.total === 5);
  const list = await call(fb, 'GET', '/faculty/assignments');
  const row = list.json?.find((x: { id: string }) => x.id === f.assignmentId);
  check('Today: assignment list carries to_review 5, drafts_ready 4, needs_attention 3', row?.to_review === 5 && row?.drafts_ready === 4 && row?.needs_attention === 3, JSON.stringify({ t: row?.to_review, d: row?.drafts_ready, n: row?.needs_attention }));

  // Access
  check('another faculty member (not teaching the cohort): 404 on the queue', (await call(fa, 'GET', `/faculty/review/assignments/${f.assignmentId}/queue`)).status === 404);
  check('another faculty member: 404 on a submission and on save', (await call(fa, 'GET', `/faculty/review/${ids.high}`)).status === 404 && (await call(fa, 'PUT', `/faculty/review/${ids.high}`, { version: 0, criteria: [], note_to_student: '' })).status === 404);
  check('a student: 403 on the review API', (await call(s2, 'GET', `/faculty/review/${ids.medium}`)).status === 403);

  // Detail + autosave
  const d0 = await call(fb, 'GET', `/faculty/review/${ids.high}`);
  check('review detail: rubric, AI draft, version 0, reviewable', d0.json?.rubric?.length === rubric.length && d0.json?.review?.ai_result && d0.json.review.version === 0 && d0.json.reviewable === true);
  const marks = (fn: (r: (typeof rubric)[number], i: number) => number, note = '') => rubric.map((r, i) => ({ criterion_id: r.id, marks: fn(r, i), note: i === 0 ? note : '' }));
  await call(fb, 'PUT', `/faculty/review/${ids.high}/draft`, { base_version: 0, criteria: marks((r) => r.max_marks - 2), note_to_student: 'draft note' });
  const d1 = await call(fb, 'GET', `/faculty/review/${ids.high}`);
  check('autosave: the unsaved draft comes back on reload', d1.json?.draft?.draft?.note_to_student === 'draft note' && d1.json.draft.base_version === 0);

  // Save: c0 AI-1 → AI-2 (edited), c1 → 99 (clamped to max, edited), c2 1.3 → 1.5 if that differs, the rest unchanged.
  const ai = (i: number) => rubric[i].max_marks - 1;
  const save1 = marks((r, i) => (i === 0 ? ai(0) - 1 : i === 1 ? 99 : ai(i)), 'Retries are missing.');
  const r1 = await call(fb, 'PUT', `/faculty/review/${ids.high}`, { version: 0, criteria: save1, note_to_student: 'Good work overall.' });
  const expectTotal = rubric.reduce((t, r, i) => t + (i === 0 ? ai(0) - 1 : i === 1 ? r.max_marks : ai(i)), 0);
  check('save: 200, version 1, status reviewed', r1.status === 200 && r1.json.version === 1 && r1.json.status === 'reviewed', r1.text.slice(0, 200));
  check('save: marks clamped in code (99 → max) and total computed in code', r1.json?.final_result?.criteria[1].marks === rubric[1].max_marks && r1.json.final_result.total === expectTotal, `${r1.json?.final_result?.total} vs ${expectTotal}`);
  const pen = Math.round(expectTotal * 10) / 100;
  check('save: late penalty 10% applied by code', r1.json?.final_result?.penalty_pct === 10 && r1.json.final_result.penalty_applied === pen && r1.json.final_result.total_after_penalty === Math.round((expectTotal - pen) * 100) / 100);
  const ev = await one(`select id, total_final::float as total_final, penalty_applied::float as penalty_applied, final_result, review_version from public.evaluations where submission_id = $1`, [ids.high]);
  const ov = (await pool.query(`select criterion_id, ai_marks::float as ai_marks, final_marks::float as final_marks, faculty_note from public.overrides where evaluation_id = $1 order by created_at`, [ev.id])).rows;
  check('save: total_final stored after the penalty; the AI result is kept', ev.total_final === Math.round((expectTotal - pen) * 100) / 100 && ev.penalty_applied === pen);
  check('overrides: one row per changed criterion only (2 of ' + rubric.length + ')', ov.length === 2 && ov[0].criterion_id === rubric[0].id && ov[0].ai_marks === ai(0) && ov[0].final_marks === ai(0) - 1 && ov[0].faculty_note === 'Retries are missing.', JSON.stringify(ov));
  check('save: my autosaved draft is cleared', !(await one(`select 1 as x from public.review_drafts where submission_id = $1`, [ids.high])));
  check('"Edited · AI → you" data: edited flag and ai_marks kept per criterion', ev.final_result.criteria[0].edited === true && ev.final_result.criteria[0].ai_marks === ai(0) && ev.final_result.criteria[2].edited === false);

  // Stale save → 409; a fresh save adds only the newly changed criterion.
  const stale = await call(fb, 'PUT', `/faculty/review/${ids.high}`, { version: 0, criteria: save1, note_to_student: '' });
  check('stale save (old version) → 409 with a clear message', stale.status === 409 && /Someone else saved/.test(stale.json?.error ?? ''), stale.text.slice(0, 160));
  const save2 = save1.map((c, i) => (i === 2 ? { ...c, marks: ai(2) - 1 } : c));
  const r2 = await call(fb, 'PUT', `/faculty/review/${ids.high}`, { version: 1, criteria: save2, note_to_student: '' });
  const ov2 = (await pool.query(`select count(*)::int as n from public.overrides where evaluation_id = $1`, [ev.id])).rows[0].n;
  check('second save: version 2, one more override row (only the criterion that moved)', r2.json?.version === 2 && ov2 === 3, `${r2.status} ${ov2}`);

  // Validation
  const short = await call(fb, 'PUT', `/faculty/review/${ids.low}`, { version: 0, criteria: save1.slice(1), note_to_student: '' });
  check('save without every criterion → 400 naming the missing one', short.status === 400 && short.json?.error?.includes(rubric[0].name), short.text.slice(0, 160));

  // Manual review: no AI draft, faculty mark from the rubric.
  const m0 = await call(fb, 'GET', `/faculty/review/${ids.manual}`);
  check('manual review: no AI result, version 0, reviewable', m0.json?.review?.ai_result === null && m0.json.review.version === 0 && m0.json.reviewable === true);
  const rm = await call(fb, 'PUT', `/faculty/review/${ids.manual}`, { version: 0, criteria: marks((r) => r.max_marks / 2), note_to_student: 'Marked by hand.' });
  const em = await one(`select id, final_result, ai_result from public.evaluations where submission_id = $1`, [ids.manual]);
  const om = (await pool.query(`select count(*)::int as n from public.overrides where evaluation_id = $1`, [em?.id])).rows[0].n;
  check('manual review save: evaluation created (no AI result), source manual, no override rows, status reviewed', rm.status === 200 && em?.ai_result === null && em.final_result.source === 'manual' && om === 0 && rm.json.status === 'reviewed', rm.text.slice(0, 160));

  // Student: nothing before release.
  const rs = await call(fb, 'PUT', `/faculty/review/${ids.medium}`, { version: 0, criteria: marks((r) => r.max_marks - 3), note_to_student: 'Secret note before release.' });
  check('review of student 2 saved', rs.status === 200);
  const seen = [await call(s2, 'GET', `/student/submissions/${ids.medium}`), await call(s2, 'GET', `/submissions/${ids.medium}/events`), await call(s2, 'GET', `/student/assignments/${f.assignmentId}`), await call(s2, 'GET', '/student/assignments')];
  const leak = seen.filter((r) => /Secret note before release|final_result|total_final|ai_result|"marks"|total_ai/.test(r.text));
  check('student before release: the reviewed result is not returned anywhere', seen.every((r) => r.status === 200) && leak.length === 0, leak[0]?.text.slice(0, 200));
  check('student sees the status as "reviewed" (still waiting for release)', /"status":"reviewed"/.test(seen[1].text));

  // Released results are not edited here (Step 21 owns release).
  await pool.query(`update public.submissions set status = 'released' where id = $1`, [ids.medium]);
  const rel = await call(fb, 'PUT', `/faculty/review/${ids.medium}`, { version: 1, criteria: marks((r) => r.max_marks), note_to_student: '' });
  check('a released result cannot be saved here → 409', rel.status === 409);

  // P0-3 Manual review is never a dead end: original work, Retry reading, Request resubmission.
  await pool.query(`update public.submissions set is_latest = false where id = $1`, [ids.medium]);
  const s2id = (await one(`select id from public.profiles where email = 'student2@parakh.demo'`)).id;
  const stuck = (
    await one(
      `insert into public.submissions (assignment_id, student_id, cohort_id, type, file_paths, text_answer, status, is_latest, is_late, receipt_code, checks, manual_review_reason)
       select assignment_id, $2, cohort_id, 'code', $3, 'function summarise(text) { return text.slice(0, 200) }', 'needs_manual_review', true, false,
              'PK-R' || substr(md5(random()::text), 1, 6), '[]', 'Reading failed on our side.'
         from public.submissions where id = $1 returning id`,
      [ids.medium, s2id, JSON.stringify([{ path: `${s2id}/x/1-work.zip`, name: 'work.zip', mime: 'application/zip', size: 2048 }])],
    )
  ).id as string;
  const g = await call(fb, 'GET', `/faculty/review/${stuck}`);
  check('manual review: the original file is listed for faculty (name, size; no storage path)', g.json?.submission?.files?.[0]?.name === 'work.zip' && g.json.submission.files[0].index === 0 && !/1-work\.zip/.test(g.text), g.text.slice(0, 200));
  // The listing above only needs the row; reading needs real content, so the retry reads the pasted code.
  await pool.query(`update public.submissions set file_paths = '[]' where id = $1`, [stuck]);
  check('another faculty member: 404 on Retry reading and Request resubmission', (await call(fa, 'POST', `/faculty/review/${stuck}/retry`)).status === 404 && (await call(fa, 'POST', `/faculty/review/${stuck}/request-resubmission`, { reason: 'Upload the right file please.' })).status === 404);
  check('a student: 403 on Retry reading', (await call(s2, 'POST', `/faculty/review/${stuck}/retry`)).status === 403);
  const rt = await call(fb, 'POST', `/faculty/review/${stuck}/retry`);
  const job = await one(`select kind, status from public.jobs where submission_id = $1 order by created_at desc limit 1`, [stuck]);
  check('Retry reading: 200, reading queued again (nothing was read yet → ingest job)', rt.status === 200 && rt.json?.step === 'ingest' && job?.kind === 'ingest', rt.text.slice(0, 160));
  check('Retry reading twice → 409 (it is no longer waiting for manual review)', (await call(fb, 'POST', `/faculty/review/${stuck}/retry`)).status === 409);
  // The worker reads it and the mock AI drafts it.
  let st = '';
  for (let i = 0; i < 40; i++) {
    st = (await one(`select status from public.submissions where id = $1`, [stuck])).status;
    if (['ai_draft_ready', 'needs_manual_review', 'manual_review'].includes(st)) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  check('Retry reading: the worker reads it again and the AI draft is ready', st === 'ai_draft_ready', st);

  // Request resubmission after the deadline (hard deadline): the student's own window opens, and it is not late.
  await pool.query(`update public.assignments set deadline = now() - interval '1 day', late_policy = 'hard' where id = $1`, [f.assignmentId]);
  const before = await call(s2, 'GET', `/student/assignments/${f.assignmentId}`);
  check('after a hard deadline the assignment is closed for the student', before.json?.closed === true && before.json.resubmit_request === null, before.text.slice(0, 160));
  check('Request resubmission without a real reason → 400', (await call(fb, 'POST', `/faculty/review/${stuck}/request-resubmission`, { reason: 'fix' })).status === 400);
  const rq = await call(fb, 'POST', `/faculty/review/${stuck}/request-resubmission`, { reason: 'The zip is empty. Upload the folder with summarise.js.' });
  const note = await one(`select title, link from public.notifications where user_id = $1 and type = 'resubmission_requested' order by created_at desc limit 1`, [s2id]);
  check('Request resubmission: 200 and the student is notified with a link to the assignment', rq.status === 200 && /Submit again/.test(note?.title ?? '') && note.link === `/student/assignments/${f.assignmentId}`, rq.text.slice(0, 160));
  const open = await call(s2, 'GET', `/student/assignments/${f.assignmentId}`);
  check('student: the window is open again, with the reason', open.json?.closed === false && /zip is empty/.test(open.json?.resubmit_request?.reason ?? ''), open.text.slice(0, 200));
  const fd = new FormData();
  fd.append('text_answer', 'function summarise(text) { return text.split(". ").slice(0, 3).join(". ") }');
  const sub = await fetch(`${API}/api/student/assignments/${f.assignmentId}/submissions`, { method: 'POST', headers: { Authorization: `Bearer ${s2}` }, body: fd });
  const subJ: any = await sub.json().catch(() => null);
  const newRow = subJ?.id ? await one(`select is_late, late_penalty_pct::float as p from public.submissions where id = $1`, [subJ.id]) : null;
  check('student resubmits after the deadline: accepted, not late, no penalty', sub.status === 201 || sub.status === 200 ? newRow?.is_late === false && newRow.p === 0 : false, `${sub.status} ${JSON.stringify(subJ).slice(0, 160)}`);
  const after = await call(s2, 'GET', `/student/assignments/${f.assignmentId}`);
  check('after the resubmission the window is closed again (one request, one resubmission)', after.json?.closed === true && after.json.resubmit_request === null, after.text.slice(0, 160));

  // P0-4 Faculty edit the feedback: both the AI original and the faculty final are stored; the student sees only the final.
  await pool.query(`update public.assignments set deadline = now() + interval '2 days', late_policy = 'allow' where id = $1`, [f.assignmentId]);
  const fv = (await call(fb, 'GET', `/faculty/review/${ids.low}`)).json?.review?.version ?? 0;
  const fe = await call(fb, 'PUT', `/faculty/review/${ids.low}`, {
    version: fv,
    criteria: marks((r) => r.max_marks - 1),
    note_to_student: '',
    strengths: ['Clear structure, and the prompt is short.', 'Handles empty input.'],
    improvements: [],
  });
  const fev = await one(`select ai_result, final_result from public.evaluations e join public.submissions s on s.id = e.submission_id where s.id = $1`, [ids.low]);
  check('feedback edit: final has the faculty points (one edited, one added, Improve next deleted)', fe.status === 200 && fev?.final_result?.strengths?.length === 2 && fev.final_result.improvements.length === 0 && fev.final_result.feedback_edited === true, fe.text.slice(0, 200));
  check('feedback edit: the AI original is kept unchanged', fev?.ai_result?.strengths?.[0] === 'Clear structure.' && fev.ai_result.improvements[0] === 'Add retries.');
  const rl = await call(fb, 'POST', `/faculty/review/${ids.low}/release`, { version: fe.json?.version });
  const lowStudent = (await one(`select student_id from public.submissions where id = $1`, [ids.low])).student_id;
  void lowStudent;
  const stuRes = await pool.query(`select final_result from public.evaluations e where e.submission_id = $1 and e.released_at is not null`, [ids.low]);
  check('released: the result the student gets is the faculty version', rl.status === 200 && stuRes.rows[0]?.final_result?.strengths?.[1] === 'Handles empty input.', rl.text.slice(0, 160));
  const unchanged = await call(fb, 'PUT', `/faculty/review/${ids.flagged}`, { version: 0, criteria: marks((r) => r.max_marks - 1), note_to_student: '' });
  const uev = await one(`select final_result from public.evaluations where submission_id = $1`, [ids.flagged]);
  check('save without feedback fields: the AI points are used, not marked as edited', unchanged.status === 200 && uev?.final_result?.strengths?.[0] === 'Clear structure.' && uev.final_result.feedback_edited === false);
}

async function main() {
  try {
    console.log('— Unit: queue order and marks');
    units();
    console.log('— FIX 1: static checks by project type');
    await fix1();
    console.log('— FIX 2: AI knowledge cutoff');
    await fix2();
    console.log('— API');
    await apiChecks();
  } finally {
    if (created.length) await (await import('./testCleanup.js')).deleteTestAssignments(created);
    await pool.end();
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll review checks passed');
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
