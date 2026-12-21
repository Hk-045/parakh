// Round 12B API checks (faculty review safety, buckets, eligibility, preview, released drawer, cross-faculty).
// Creates its own test rows (round12b-data.ts) and deletes them at the end. Read-only on demo data: the
// "preview == student result" checks only call the preview (nothing saved) and the students' own result pages.
// Run: ALLOW_SHARED_DB_TESTS=1 npm run test:round12b -w server -- http://localhost:4011   (server started with AI_MOCK=1)
process.env.AI_MOCK = '1';
process.env.JOB_QUEUE = 'test-inproc';

const { env } = await import('../env.js');
const { createClient } = await import('@supabase/supabase-js');
const { create, drop, pool, SECRET } = await import('./round12b-data.js');
const { bulkDecision, queueBucket } = await import('../routes/review.js');
const { RESUBMIT_CLOSED } = await import('../routes/student.js');

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');
const RUN = `${Date.now().toString(36)}`;
let failures = 0;
let passes = 0;
function check(label: string, ok: boolean, detail: unknown = '') {
  if (ok) passes++;
  else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail !== '' ? `  (${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 300)})` : ''}`);
}
const token = async (email: string) => {
  const c = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const { data, error } = await c.auth.signInWithPassword({ email, password: env.DEMO_PASSWORD });
  if (error || !data.session) throw new Error(`login ${email}: ${error?.message}`);
  return data.session.access_token;
};
const call = async (t: string, method: string, path: string, body?: unknown) => {
  const r = await fetch(`${API}/api${path}`, { method, headers: { Authorization: `Bearer ${t}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: r.status, json, text };
};

function units() {
  const r = (status: string, confidence: string | null, flags: unknown[] = [], has_ai = true, scheduled = false) => ({ status, confidence, flags, has_ai, scheduled });
  check('ready = high-confidence AI draft with no flags', queueBucket(r('ai_draft_ready', 'high')) === 'ready');
  check('ready = a saved review (even flagged)', queueBucket(r('reviewed', 'low', [{ type: 'prompt_injection' }])) === 'ready');
  check('closer look: medium, low, flagged, partial match, manual, off-topic (also reviewed off-topic)', [
    r('ai_draft_ready', 'medium'),
    r('ai_draft_ready', 'low'),
    r('ai_draft_ready', 'high', [{ type: 'ai_code_disagree' }]),
    r('ai_draft_ready', 'medium', [{ type: 'partial_match' }]),
    r('needs_manual_review', null, [], false),
    r('ai_draft_ready', 'low', [{ type: 'off_topic' }]),
    r('reviewed', 'high', [{ type: 'off_topic' }]),
  ].every((x) => queueBucket(x) === 'closer_look'));
  check('neither: released, scheduled, still evaluating', queueBucket(r('released', 'high')) === null && queueBucket(r('reviewed', 'high', [], true, true)) === null && queueBucket(r('evaluating', null, [], false)) === null);
  // "ready" is the union of the two existing rules, nothing more.
  const all = ['ai_draft_ready', 'under_review', 'reviewed', 'needs_manual_review', 'released', 'evaluating'].flatMap((s) =>
    ['high', 'medium', 'low', null].flatMap((c) => [[], [{ type: 'partial_match' }], [{ type: 'off_topic' }], [{ type: 'prompt_injection' }]].map((f) => r(s, c, f, c !== null))),
  );
  check('bulk "ready" releases exactly what "high confidence" or "reviewed" releases (every state)', all.every((x) => (bulkDecision(x, 'ready') === 'ok') === (bulkDecision(x, 'high_confidence') === 'ok' || bulkDecision(x, 'reviewed') === 'ok')));
}

async function main() {
  units();
  const fx = await create(RUN);
  try {
    const [f1, f2, admin, hari, aarav] = await Promise.all([fx.f1_email, fx.f2_email, 'admin@parakh.demo', fx.emails.hari, fx.emails.aarav].map(token));

    // ---- #3 buckets = bulk eligibility; counts agree
    const q = await call(f1, 'GET', `/faculty/review/assignments/${fx.queue}/queue`);
    const by = Object.fromEntries((q.json?.items ?? []).map((i: any) => [i.id, i]));
    const bucket = (k: string) => (by[fx.subs[k]] ? by[fx.subs[k]].bucket : 'missing');
    check('#3 queue buckets: bela + eshan ready; aarav, chirag, diya, farah, gauri closer look; hari done', ['bela', 'eshan'].every((k) => bucket(k) === 'ready') && ['aarav', 'chirag', 'diya', 'farah', 'gauri'].every((k) => bucket(k) === 'closer_look') && bucket('hari') === null, Object.fromEntries(Object.keys(fx.subs).map((k) => [k, bucket(k)])));
    check('#3 bucket counts in the response match the rows', q.json?.buckets?.ready === 2 && q.json?.buckets?.closer_look === 5, q.json?.buckets);
    const plan = await call(f1, 'GET', `/faculty/review/assignments/${fx.queue}/release?mode=ready`);
    const readyIds = (q.json?.items ?? []).filter((i: any) => i.bucket === 'ready').map((i: any) => i.id).sort();
    check('#3/#8 bulk plan ids == "Ready to release" rows', JSON.stringify([...(plan.json?.ids ?? [])].sort()) === JSON.stringify(readyIds), { plan: plan.json?.ids, readyIds });
    const sk = plan.json?.skipped ?? {};
    const needs = sk.off_topic + sk.flagged + sk.manual + sk.low + sk.medium + sk.not_reviewed;
    check('#8 skipped: one reason each, no double count (1 off-topic, 1 flagged, 1 manual, 2 medium = 5 = closer look)', sk.off_topic === 1 && sk.flagged === 1 && sk.manual === 1 && sk.medium === 2 && needs === q.json?.buckets?.closer_look, sk);

    // ---- #1 the server refuses a write for another submission than the page shows
    const rev = await call(f1, 'GET', `/faculty/review/${fx.subs.bela}`);
    const crit = fx.rubric.map((c: any) => ({ criterion_id: c.id, marks: c.max_marks, note: '' }));
    const mismatch = await call(f1, 'PUT', `/faculty/review/${fx.subs.bela}`, { version: rev.json.review.version, submission_id: fx.subs.diya, criteria: crit, note_to_student: '' });
    const after = (await pool.query(`select s.status, e.final_result from public.submissions s join public.evaluations e on e.submission_id = s.id where s.id = $1`, [fx.subs.bela])).rows[0];
    check('#1 save with a different shown submission id → 409, nothing saved', mismatch.status === 409 && after.status === 'ai_draft_ready' && after.final_result === null, mismatch.text);
    const relMismatch = await call(f1, 'POST', `/faculty/review/${fx.subs.bela}/release`, { version: rev.json.review.version, submission_id: fx.subs.diya });
    check('#1 release with a different shown submission id → 409, not released', relMismatch.status === 409 && (await pool.query(`select status from public.submissions where id = $1`, [fx.subs.bela])).rows[0].status === 'ai_draft_ready', relMismatch.text);
    const draftMismatch = await call(f1, 'PUT', `/faculty/review/${fx.subs.bela}/draft`, { base_version: 0, submission_id: fx.subs.diya, criteria: [], note_to_student: '' });
    check('#1 autosave with a different shown submission id → 409', draftMismatch.status === 409, draftMismatch.text);

    // ---- #2 eligibility: faculty counts, late joiner, multi-batch once, admin numbers match
    const list = await call(f1, 'GET', '/faculty/assignments');
    const row = (id: string) => (list.json ?? []).find((a: any) => a.id === id) ?? {};
    check('#2 closed shared assignment: 2 of 9 submitted (late joiner not expected, multi-batch once)', row(fx.shared).students === fx.shared_expect.eligible && row(fx.shared).submitted === fx.shared_expect.submitted, row(fx.shared));
    check('#2 open assignment: the late joiner is expected (10), 1 submitted', row(fx.open).students === fx.open_expect.eligible && row(fx.open).submitted === fx.open_expect.submitted, row(fx.open));
    const subs = await call(f1, 'GET', `/faculty/assignments/${fx.shared}/submissions`);
    const st = (id: string) => (subs.json?.students ?? []).filter((r: any) => r.student_id === id);
    check('#2 the late joiner is "Not assigned", not missing', st(fx.students.late).length === 1 && st(fx.students.late)[0].eligible === false && !!st(fx.students.late)[0].not_assigned_reason, st(fx.students.late));
    check('#2 the multi-batch student is one row, in the batch of their work (B)', st(fx.students.multi).length === 1 && st(fx.students.multi)[0].cohort_id === fx.batchB, st(fx.students.multi));
    check('#2 a student who did not submit is eligible (missing)', st(fx.students.bela)[0]?.eligible === true && !st(fx.students.bela)[0]?.submission_id);
    const subsOpen = await call(f1, 'GET', `/faculty/assignments/${fx.open}/submissions`);
    check('#2 open assignment: the late joiner is eligible there', (subsOpen.json?.students ?? []).find((r: any) => r.student_id === fx.students.late)?.eligible === true);
    const rep = await call(admin, 'GET', `/admin/reports/batches/${fx.batchA}`);
    const adminRow = (rep.json?.assignments ?? []).find((a: any) => a.assignment_id === fx.shared || a.id === fx.shared);
    check('#2 admin batch report for A says the same: 2 of 9', adminRow?.eligible === 9 && adminRow?.submitted === 2, adminRow ?? rep.text.slice(0, 200));

    // ---- #4 preview: the student's own builder; redaction before the deadline; nothing saved
    const er = await call(f1, 'GET', `/faculty/review/${fx.early_sub}`);
    const pv = await call(f1, 'POST', `/faculty/review/${fx.early_sub}/preview`, {
      version: er.json.review.version,
      submission_id: fx.early_sub,
      criteria: fx.rubric.length ? er.json.rubric.map((c: any, i: number) => ({ criterion_id: c.id, marks: i === 0 ? null : c.max_marks, note: i === 1 ? `Q2 should be ${SECRET}` : '' })) : [],
      note_to_student: `The answer was ${SECRET}.`,
      strengths: [],
      improvements: [`Filter 2024 to get ${SECRET}`],
    });
    // Round 12D #4 (since then): the faculty's own words are shown as written, with a warning; everything else
    // (AI reasons, AI feedback, SQL rows) in what the student would see must still hide the expected value. The
    // faculty-only warning beside it names the value on purpose.
    const ownWords = [`Q2 should be ${SECRET}`, `The answer was ${SECRET}.`, `Filter 2024 to get ${SECRET}`];
    const notFaculty = ownWords.reduce((t, w) => t.split(JSON.stringify(w).slice(1, -1)).join(''), JSON.stringify(pv.json?.result ?? null));
    check('#4 preview before the deadline: no expected value outside the faculty\'s own words (reasons, AI feedback, SQL rows)', pv.status === 200 && !notFaculty.includes(SECRET) && !!pv.json?.result?.answers_hidden_until, notFaculty.slice(Math.max(0, notFaculty.indexOf(SECRET) - 200), notFaculty.indexOf(SECRET) + 60));
    check('#4 the faculty is warned that their own words name a protected value (Round 12D #4)', Array.isArray(pv.json?.protected_warnings) && pv.json.protected_warnings.length > 0, pv.json?.protected_warnings);
    check('#4 preview has the student page shape (criteria, sql, badge, lost-marks inputs) and lists unmarked skills', Array.isArray(pv.json?.result?.criteria) && !!pv.json?.result?.sql && !!pv.json?.result?.badge_label && pv.json?.unmarked?.length === 1 && pv.json?.result?.concerns_open === false, pv.json?.unmarked);
    const unchanged = (await pool.query(`select e.final_result, e.review_version, s.status from public.evaluations e join public.submissions s on s.id = e.submission_id where s.id = $1`, [fx.early_sub])).rows[0];
    check('#4 preview saves nothing (no review, no status change)', unchanged.final_result === null && unchanged.review_version === 0 && unchanged.status === 'ai_draft_ready');

    // The released result: preview with the released marks == what the student sees.
    const hr = await call(f1, 'GET', `/faculty/review/${fx.subs.hari}`);
    const fin = hr.json.review.final_result;
    const hpv = await call(f1, 'POST', `/faculty/review/${fx.subs.hari}/preview`, {
      version: hr.json.review.version,
      submission_id: fx.subs.hari,
      criteria: fin.criteria.map((c: any) => ({ criterion_id: c.criterion_id, marks: c.marks, note: c.faculty_note ?? '' })),
      note_to_student: fin.note_to_student,
      strengths: fin.strengths,
      improvements: fin.improvements,
    });
    const mine = await call(hari, 'GET', `/student/submissions/${fx.subs.hari}`);
    const same = (k: string) => JSON.stringify(hpv.json?.result?.[k]) === JSON.stringify(mine.json?.result?.[k]);
    const keys = ['total', 'max_total', 'penalty_pct', 'penalty_applied', 'total_after_penalty', 'badge', 'badge_label', 'criteria', 'strengths', 'improvements', 'note_to_student', 'sql', 'checks', 'checks_title', 'off_topic', 'security', 'answers_hidden_until'];
    const critDiff = (hpv.json?.result?.criteria ?? []).flatMap((c: any, i: number) => Object.keys(c).filter((f) => JSON.stringify(c[f]) !== JSON.stringify(mine.json?.result?.criteria?.[i]?.[f])).map((f) => `${i}.${f}: ${JSON.stringify(c[f])} vs ${JSON.stringify(mine.json?.result?.criteria?.[i]?.[f])}`));
    check('#4 preview with the released marks == the student\'s own result (every field the page draws)', keys.every(same), { keys: keys.filter((k) => !same(k)), critDiff });

    // ---- #5 released drawer data: final marks, AI suggestion, who and when
    const drawer = await call(f1, 'GET', `/faculty/submissions/${fx.subs.hari}`);
    const ev = drawer.json?.evaluation ?? {};
    check('#5 drawer: released total (after the late penalty), released by, AI total present', Number(ev.total_final) === fx.hari_final && ev.released_by_name === fx.f1_name && !!ev.released_at && Number(ev.final_penalty) > 0 && ev.ai_result?.total > 0, ev);
    const manual = await call(f1, 'GET', `/faculty/submissions/${fx.subs.farah}`);
    check('#5 drawer: no AI data → no AI total (never 0)', manual.json?.evaluation === null || manual.json?.evaluation?.ai_result === null, manual.json?.evaluation);

    // ---- Cross-faculty: F2 teaches another batch only
    const q2 = await call(f2, 'GET', `/faculty/review/assignments/${fx.queue}/queue`);
    const r2 = await call(f2, 'GET', `/faculty/review/${fx.subs.bela}`);
    const p2 = await call(f2, 'POST', `/faculty/review/${fx.subs.bela}/preview`, { version: 0, criteria: [], note_to_student: '' });
    const b2 = await call(f2, 'GET', `/faculty/review/assignments/${fx.queue}/release?mode=ready`);
    const s2 = await call(f2, 'GET', `/faculty/assignments/${fx.shared}/submissions`);
    check('cross-faculty: queue, review, preview, bulk plan and submissions of another faculty\'s batch → 404', [q2, r2, p2, b2, s2].every((x) => x.status === 404), [q2, r2, p2, b2, s2].map((x) => x.status));
    const st2 = await call(aarav, 'GET', `/faculty/review/assignments/${fx.queue}/queue`);
    check('a student cannot open the faculty queue (403)', st2.status === 403, st2.status);

    await phase2(fx, f1, f2);

    // ---- #8 bulk release: exactly the ready ones; a second click releases nothing more
    const rel = await call(f1, 'POST', `/faculty/review/assignments/${fx.queue}/release`, { mode: 'ready', ids: plan.json.ids, when: 'now' });
    const states = (await pool.query(`select s.id, s.status from public.submissions s where s.assignment_id = $1 and s.is_latest`, [fx.queue])).rows;
    const status = Object.fromEntries(states.map((x: any) => [x.id, x.status]));
    check('#8 bulk release: bela and eshan released, every closer-look one untouched', rel.json?.released === 2 && status[fx.subs.bela] === 'released' && status[fx.subs.eshan] === 'released' && ['aarav', 'chirag', 'diya', 'gauri'].every((k) => status[fx.subs[k]] === 'ai_draft_ready') && status[fx.subs.farah] === 'needs_manual_review', { rel: rel.json, status });
    const again = await call(f1, 'POST', `/faculty/review/assignments/${fx.queue}/release`, { mode: 'ready', ids: plan.json.ids, when: 'now' });
    check('#8 the same confirm sent twice releases nothing more (no double release)', again.json?.released === 0, again.json);
    const q3 = await call(f1, 'GET', `/faculty/review/assignments/${fx.queue}/queue`);
    check('#8 after release: ready 0, closer look still 5', q3.json?.buckets?.ready === 0 && q3.json?.buckets?.closer_look === 5, q3.json?.buckets);

    await resubmitPolicy(fx, f1, hari, await token(fx.emails.bela));

    // ---- #4 across every submission type in the demo seed (read-only: preview only)
    await previewAllTypes();
  } finally {
    console.log('cleanup', JSON.stringify(await drop(RUN)));
  }
}

/** Phase 2: list buckets (#10/#12), submissions table (#11), batch progress states (#17), concerns (#16), access (#18). */
async function phase2(fx: Record<string, any>, f1: string, f2: string) {
  const list = await call(f1, 'GET', '/faculty/assignments');
  const row = (list.json ?? []).find((a: any) => a.id === fx.queue) ?? {};
  const q = await call(f1, 'GET', `/faculty/review/assignments/${fx.queue}/queue`);
  check('#10/#12 list buckets == the queue\'s (ready 2, closer look 5, waiting 7 == queue "left")', row.ready === q.json?.buckets?.ready && row.closer_look === q.json?.buckets?.closer_look && row.waiting === row.ready + row.closer_look && row.waiting === q.json?.left, { row: [row.ready, row.closer_look, row.waiting], q: [q.json?.buckets, q.json?.left] });
  const all = (list.json ?? []).filter((a: any) => a.status === 'published');
  const waitingSum = all.reduce((n: number, a: any) => n + (a.waiting ?? 0), 0);
  const perQueue = await Promise.all(all.map((a: any) => call(f1, 'GET', `/faculty/review/assignments/${a.id}/queue`)));
  const leftSum = perQueue.reduce((n, r) => n + (r.json?.left ?? 0), 0);
  check('#12 Today\'s total waiting == the sum of every queue\'s "To do" (no submission counted twice)', waitingSum === leftSum, { waitingSum, leftSum });

  const subs = await call(f1, 'GET', `/faculty/assignments/${fx.queue}/submissions`);
  const sm = subs.json?.summary ?? {};
  const rows = subs.json?.students ?? [];
  check('#11 summary from the shared helper: eligible/submitted/reviewed/released match the assignments list', sm.eligible === row.students && sm.submitted === row.submitted && sm.reviewed === row.reviewed && sm.released === row.released, { sm, row: [row.students, row.submitted, row.reviewed, row.released] });
  check('#11 summary closer look == the queue bucket (5); rows carry the bucket', sm.closer_look === 5 && rows.filter((r: any) => r.bucket === 'closer_look').length === 5, sm);
  const hariRow = rows.find((r: any) => r.student_id === fx.students.hari);
  check('#11 a released row has AI and final marks; a manual row has no AI marks (never 0)', hariRow?.total_final === fx.hari_final && hariRow?.total_ai > 0 && rows.find((r: any) => r.student_id === fx.students.farah)?.has_ai === false, { hari: hariRow && [hariRow.total_ai, hariRow.total_final] });

  const prog = await call(f1, 'GET', `/cohorts/${fx.batchA}/progress`);
  const studentRow = (id: string) => (prog.json?.students ?? []).find((s: any) => s.id === id);
  check('#17 batch progress: the late joiner has no cell for closed work (Not assigned), a cell for open work', !studentRow(fx.students.late)?.cells?.[fx.queue] && studentRow(fx.students.late)?.cells?.[fx.open]?.state === 'open', studentRow(fx.students.late)?.cells);
  check('#17 batch progress: missing only after the deadline (bela on the shared one), released has a score', studentRow(fx.students.bela)?.cells?.[fx.shared]?.state === 'missing' && studentRow(fx.students.hari)?.cells?.[fx.queue]?.state === 'released');

  // #16 concerns: another faculty can't open it; the AI second opinion (mock) never changes marks or the outcome.
  const other = await call(f2, 'GET', `/faculty/concerns/${fx.concern}`);
  check('#18 another faculty member cannot open the concern (404)', other.status === 404, other.status);
  const before = (await pool.query(`select e.final_result, e.total_final from public.evaluations e where e.submission_id = $1`, [fx.subs.multi])).rows[0];
  const op = await call(f1, 'POST', `/faculty/concerns/${fx.concern}/second-opinion`, { criterion_id: fx.concern_criterion.id });
  const after = (await pool.query(`select e.final_result, e.total_final, c.status from public.evaluations e join public.concerns c on c.evaluation_id = e.id where e.submission_id = $1`, [fx.subs.multi])).rows[0];
  check('#16 AI second opinion (mock AI): advice only, marks and total unchanged, concern not resolved', op.status === 200 && JSON.stringify(after.final_result) === JSON.stringify(before.final_result) && Number(after.total_final) === Number(before.total_final) && after.status !== 'resolved', { status: op.status, text: op.text.slice(0, 200), concern: after.status });
}

/**
 * #9 resubmit policy. The refused case goes through the real submit route (it answers 409 before anything is stored,
 * so no job is ever queued). The allowed resubmission is written straight to the test rows: a real submit would
 * queue an ingest job, and this test must never hand work to a worker.
 */
async function resubmitPolicy(fx: Record<string, any>, f1: string, hari: string, bela: string) {
  const before = (await pool.query(`select count(*)::int as n from public.submissions where assignment_id = $1 and student_id = $2`, [fx.queue, fx.students.hari])).rows[0].n;
  const form = new FormData();
  form.set('sql_answers', JSON.stringify(['select 1']));
  const r = await fetch(`${API}/api/student/assignments/${fx.queue}/submissions`, { method: 'POST', headers: { Authorization: `Bearer ${hari}` }, body: form });
  const body = await r.json().catch(() => ({}));
  const afterRows = (await pool.query(`select count(*)::int as n, bool_and(status = 'released') filter (where is_latest) as kept from public.submissions where assignment_id = $1 and student_id = $2`, [fx.queue, fx.students.hari])).rows[0];
  const jobs = (await pool.query(`select count(*)::int as n from public.jobs j join public.submissions s on s.id = j.submission_id where s.assignment_id = $1 and s.student_id = $2`, [fx.queue, fx.students.hari])).rows[0].n;
  check('#9 released → the server refuses a resubmission (409, the student message), nothing stored, no job', r.status === 409 && body.error === RESUBMIT_CLOSED && afterRows.n === before && afterRows.kept === true && jobs === 0, { status: r.status, body, afterRows, jobs });

  // Before release and before the deadline: the faculty reviews, then the student resubmits.
  const er = await call(f1, 'GET', `/faculty/review/${fx.early_sub}`);
  const crit = er.json.rubric.map((c: any) => ({ criterion_id: c.id, marks: c.max_marks, note: '' }));
  const saved = await call(f1, 'PUT', `/faculty/review/${fx.early_sub}`, { version: er.json.review.version, submission_id: fx.early_sub, criteria: crit, note_to_student: 'Good work.' });
  check('#9 setup: faculty saved a review (before the deadline)', saved.status === 200, saved.text.slice(0, 200));
  const earlyPlan = await call(f1, 'GET', `/faculty/review/assignments/${fx.early}/release?mode=ready`);
  const closedPlan = await call(f1, 'GET', `/faculty/review/assignments/${fx.queue}/release?mode=ready`);
  check('#9 releasing before the deadline: the plan says how many students can no longer resubmit (1); after the deadline 0', earlyPlan.json?.count === 1 && earlyPlan.json?.closes_resubmission === 1 && closedPlan.json?.closes_resubmission === 0, { early: earlyPlan.json, closed: closedPlan.json?.closes_resubmission });

  const meBefore = await call(bela, 'GET', `/student/submissions/${fx.early_sub}`);
  check('#9 reviewed but not released, before the deadline: the student can still resubmit', meBefore.json?.can_resubmit === true, meBefore.json?.can_resubmit);

  // The resubmission (test rows only, no job).
  await pool.query(`update public.submissions set is_latest = false where id = $1`, [fx.early_sub]);
  const fresh = (await pool.query(
    `insert into public.submissions (assignment_id, student_id, cohort_id, type, file_paths, sql_answers, status, is_latest, is_late, late_penalty_pct, receipt_code, checks, submitted_at)
     values ($1, $2, $3, 'sql', '[]', '[{"label":"Q1","query":"select 2"}]', 'ai_draft_ready', true, false, 0, 'PK-B' || substr(md5(random()::text), 1, 6), '[]', now()) returning id`,
    [fx.early, fx.students.bela, fx.batchA],
  )).rows[0].id as string;
  await pool.query(
    `insert into public.evaluations (submission_id, ai_result, total_ai, confidence, badge, flags, model)
     select $1, ai_result, total_ai, confidence, badge, flags, 'mock' from public.evaluations where submission_id = $2`,
    [fresh, fx.early_sub],
  );
  const q = await call(f1, 'GET', `/faculty/review/assignments/${fx.early}/queue`);
  const items = q.json?.items ?? [];
  check('#9 queue: the new submission carries "Resubmitted after your review"; the old one is gone', items.length === 1 && items[0].id === fresh && items[0].resubmitted_after_review === true, items.map((i: any) => [i.id === fresh, i.resubmitted_after_review]));
  const nr = await call(f1, 'GET', `/faculty/review/${fresh}`);
  const ear = nr.json?.earlier_review;
  check('#9 the old review is shown for reference, never applied (new submission has no saved review)', ear?.submission_id === fx.early_sub && ear?.total === fx.max && ear?.criteria?.length === er.json.rubric.length && nr.json?.review?.final_result === null && nr.json?.review?.reviewed_at === null, { ear, final: nr.json?.review?.final_result });
  const oldRel = await call(f1, 'POST', `/faculty/review/${fx.early_sub}/release`, { version: saved.json?.version ?? 1, submission_id: fx.early_sub });
  check('#9 the old submission cannot be released any more (409)', oldRel.status === 409, oldRel.text.slice(0, 200));
  const freshQ = await call(f1, 'GET', `/faculty/review/assignments/${fx.queue}/queue`);
  check('#9 no chip without an earlier review', (freshQ.json?.items ?? []).every((i: any) => i.resubmitted_after_review === false));
}

/** Every submission type the demo seed has: the preview builds, has every rubric skill, and leaks nothing before a deadline. */
async function previewAllTypes() {
  const [fa, fb] = await Promise.all(['faculty.a@parakh.demo', 'faculty.b@parakh.demo'].map(token));
  const { rows } = await pool.query(
    `select distinct on (s.type, coalesce(a.domain, '')) s.id, s.type, a.domain, cf.faculty_id, p.email as faculty_email
       from public.submissions s join public.assignments a on a.id = s.assignment_id
       join public.evaluations e on e.submission_id = s.id and e.ai_result is not null
       join public.cohort_faculty cf on cf.cohort_id = s.cohort_id
       join public.profiles p on p.id = cf.faculty_id and p.email in ('faculty.a@parakh.demo', 'faculty.b@parakh.demo')
      where s.is_latest and a.is_demo and not a.is_test
      order by s.type, coalesce(a.domain, ''), s.submitted_at desc`,
  );
  const types = new Set<string>();
  for (const r of rows) {
    const t = r.faculty_email === 'faculty.a@parakh.demo' ? fa : fb;
    const d = await call(t, 'GET', `/faculty/review/${r.id}`);
    if (d.status !== 200) continue;
    const marks = new Map<string, number>(((d.json.review.final_result ?? d.json.review.ai_result)?.criteria ?? []).map((c: any) => [c.criterion_id, c.marks]));
    const pv = await call(t, 'POST', `/faculty/review/${r.id}/preview`, {
      version: d.json.review.version,
      submission_id: r.id,
      criteria: d.json.rubric.map((c: any) => ({ criterion_id: c.id, marks: marks.get(c.id) ?? null, note: '' })),
      note_to_student: '',
    });
    const ok = pv.status === 200 && pv.json?.result?.criteria?.length === d.json.rubric.length && pv.json?.result?.concerns_open === false;
    check(`#4 preview builds for ${r.type}${r.domain ? ` (${r.domain})` : ''}`, ok, pv.text.slice(0, 200));
    types.add(r.type);
  }
  check(`#4 preview covered every type in the seed (${[...types].sort().join(', ')})`, types.size >= 6, [...types]);
}

try {
  await main();
} catch (e) {
  failures++;
  console.error('ERROR', e);
} finally {
  await pool.end();
  console.log(`\n${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}
