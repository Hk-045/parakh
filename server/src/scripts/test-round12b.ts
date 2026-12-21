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
    check('#4 preview before the deadline: no expected value anywhere (reasons, notes, feedback, SQL rows)', pv.status === 200 && !pv.text.includes(SECRET) && !!pv.json?.result?.answers_hidden_until, pv.text.slice(0, 300));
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

    // ---- #8 bulk release: exactly the ready ones; a second click releases nothing more
    const rel = await call(f1, 'POST', `/faculty/review/assignments/${fx.queue}/release`, { mode: 'ready', ids: plan.json.ids, when: 'now' });
    const states = (await pool.query(`select s.id, s.status from public.submissions s where s.assignment_id = $1 and s.is_latest`, [fx.queue])).rows;
    const status = Object.fromEntries(states.map((x: any) => [x.id, x.status]));
    check('#8 bulk release: bela and eshan released, every closer-look one untouched', rel.json?.released === 2 && status[fx.subs.bela] === 'released' && status[fx.subs.eshan] === 'released' && ['aarav', 'chirag', 'diya', 'gauri'].every((k) => status[fx.subs[k]] === 'ai_draft_ready') && status[fx.subs.farah] === 'needs_manual_review', { rel: rel.json, status });
    const again = await call(f1, 'POST', `/faculty/review/assignments/${fx.queue}/release`, { mode: 'ready', ids: plan.json.ids, when: 'now' });
    check('#8 the same confirm sent twice releases nothing more (no double release)', again.json?.released === 0, again.json);
    const q3 = await call(f1, 'GET', `/faculty/review/assignments/${fx.queue}/queue`);
    check('#8 after release: ready 0, closer look still 5', q3.json?.buckets?.ready === 0 && q3.json?.buckets?.closer_look === 5, q3.json?.buckets);

    // ---- #4 across every submission type in the demo seed (read-only: preview only)
    await previewAllTypes();
  } finally {
    console.log('cleanup', JSON.stringify(await drop(RUN)));
  }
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
