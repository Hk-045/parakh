// Step 23 checks: student concerns (window, one open per criterion, other student's result), faculty queue
// (only my cohorts), AI second opinion (advice only), resolve keep / change (total, penalty, override, notification),
// and the notifications API (own rows only, mark read, mark all).
// Run: npm run test:concerns -w server [-- http://localhost:4011]   (needs a test server: AI_MOCK=1 WORKER_ENABLED=true JOB_QUEUE=test)
process.env.AI_MOCK = '1';
process.env.JOB_QUEUE = 'test-inproc';

const { env } = await import('../env.js');
const { pool } = await import('../lib/db.js');
const { createClient } = await import('@supabase/supabase-js');
const { findTemplate } = await import('../assignments/templates.js');
const { removeFrom, SUBMISSION_BUCKET } = await import('../lib/storage.js');

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');
let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}
const created: string[] = [];
const subs: string[] = [];
const one = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0];

async function main() {
  const health = await fetch(`${API}/api/health`).then((r) => r.ok).catch(() => false);
  if (!health) {
    failures++;
    console.log(`FAIL  needs a test server at ${API} (AI_MOCK=1 WORKER_ENABLED=true JOB_QUEUE=test)`);
    return;
  }
  const token = async (email: string) => {
    const c = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
    return (await c.auth.signInWithPassword({ email, password: env.DEMO_PASSWORD })).data.session!.access_token;
  };
  const [fa, fb, st1, st3] = await Promise.all(['faculty.a', 'faculty.b', 'student1', 'student3'].map((u) => token(`${u}@parakh.demo`)));
  const call = async (t: string, method: string, path: string, body?: unknown) => {
    const isForm = body instanceof FormData;
    const r = await fetch(`${API}/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${t}`, ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? (isForm ? (body as FormData) : JSON.stringify(body)) : undefined,
    });
    const text = await r.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: r.status, text, json };
  };
  const form = (fields: Record<string, string>, file?: { name: string; type: string; text: string }) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    if (file) fd.append('file', new Blob([file.text], { type: file.type }), file.name);
    return fd;
  };

  // --- Fixture: a SQL assignment in the demo DA cohort; Harish (on time) and Riya (late 10%), both released.
  const t = findTemplate('sql-joins-groupby')!;
  const faId = (await one(`select id from public.profiles where email = 'faculty.a@parakh.demo'`)).id;
  const s1 = (await one(`select id from public.profiles where email = 'student1@parakh.demo'`)).id;
  const s3 = (await one(`select id from public.profiles where email = 'student3@parakh.demo'`)).id;
  const cohort = (await one(`select id from public.cohorts where is_demo and domain = 'DA' order by start_date limit 1`)).id;
  const a = await one(
    `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks,
        status, deadline, late_policy, late_penalty_pct_per_day, concern_window_days, type_config, sql_schema, sql_seed, published_at, is_demo)
     values ($1, '[test-concerns] Sales SQL', $2, 'DA', 'sql', 'template', $3, $4, 'published', now() - interval '1 day', 'allow', 10, 7, '{}', $5, $6, now(), true) returning id, title`,
    [faId, t.draft.problem_statement, t.draft, t.draft.total_marks, t.draft.sql_schema ?? '', t.draft.sql_seed ?? ''],
  );
  created.push(a.id);
  const rubric: { id: string; name: string; max_marks: number }[] = [];
  for (const [i, c] of t.draft.rubric.entries()) {
    const r = await one(`insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position) values ($1,$2,$3,$4,$5,$6) returning id`, [a.id, c.name, c.description, c.max_marks, JSON.stringify(c.levels), i]);
    rubric.push({ id: r.id, name: c.name, max_marks: c.max_marks });
  }
  if (rubric.length < 2) throw new Error('The SQL template needs at least 2 criteria.');
  await pool.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [a.id, cohort]);
  const mk = async (student: string, late: boolean) => {
    const ai = {
      relevance: 'relevant' as const,
      requirements: [],
      relevance_note: '',
      criteria: rubric.map((r) => ({ criterion_id: r.id, name: r.name, marks: r.max_marks - 1, max_marks: r.max_marks, reason: `AI reason for ${r.name}.`, evidence: [{ question: 'Q1' }], confidence: 'high', notes: [] })),
      total: rubric.reduce((s, r) => s + r.max_marks - 1, 0),
      max_total: rubric.reduce((s, r) => s + r.max_marks, 0),
      strengths: ['Good joins.'],
      improvements: ['Comment long queries.'],
      confidence: 'high',
      flags: [],
      badge: 'verified',
    };
    const s = await one(
      `insert into public.submissions (assignment_id, student_id, cohort_id, type, file_paths, sql_answers, status, is_latest, is_late, late_penalty_pct, receipt_code, checks)
       values ($1, $2, $3, 'sql', '[]', '[]', 'ai_draft_ready', true, $4, $5, 'PK-C' || substr(md5(random()::text), 1, 6), '[]') returning id`,
      [a.id, student, cohort, late, late ? 10 : 0],
    );
    subs.push(s.id);
    await pool.query(`insert into public.evaluations (submission_id, ai_result, total_ai, confidence, badge, flags, model) values ($1, $2, $3, 'high', 'verified', '[]', 'mock')`, [s.id, JSON.stringify(ai), ai.total]);
    const rel = await call(fa, 'POST', `/faculty/review/${s.id}/release`, { version: 0 });
    if (rel.status !== 200) throw new Error(`release failed: ${rel.text}`);
    return s.id as string;
  };
  const harish = await mk(s1, false);
  const riya = await mk(s3, true);
  const totalOf = async (sid: string) => (await one(`select total_final::float as t, final_result from public.evaluations where submission_id = $1`, [sid]));

  // --- Student: raise
  const c0 = rubric[0];
  const short = await call(st1, 'POST', `/student/submissions/${harish}/concerns`, form({ criterion_id: c0.id, message: 'too short' }));
  check('a message under 20 characters → 400', short.status === 400 && /20 characters/.test(short.json?.error ?? ''), short.json?.error);
  const r1 = await call(st1, 'POST', `/student/submissions/${harish}/concerns`, form({ criterion_id: c0.id, message: 'Q1 handles the 2024 filter in the CTE on line 3, so it should count. [mock:change]' }));
  check('student raises a concern on a criterion → 201 open', r1.status === 201 && r1.json.status === 'open', r1.text.slice(0, 160));
  const dup = await call(st1, 'POST', `/student/submissions/${harish}/concerns`, form({ criterion_id: c0.id, message: 'Another concern on the same criterion please.' }));
  check('a second open concern on the same criterion → 409', dup.status === 409, dup.json?.error);
  const overall = await call(st1, 'POST', `/student/submissions/${harish}/concerns`, form({ message: 'Overall I think the readability marking missed my comments.' }));
  check('an overall concern alongside it → 201', overall.status === 201);
  const other = await call(st3, 'POST', `/student/submissions/${harish}/concerns`, form({ criterion_id: c0.id, message: 'I am another student trying to raise this one.' }));
  check("another student's result → 404", other.status === 404);
  const badLink = await call(st3, 'POST', `/student/submissions/${riya}/concerns`, form({ criterion_id: rubric[0].id, message: 'My answer is right, see the attached run output.', link: 'javascript:alert(1)' }));
  check('a link that is not http(s) → 400', badLink.status === 400);
  const rk = await call(
    st3,
    'POST',
    `/student/submissions/${riya}/concerns`,
    form({ criterion_id: rubric[0].id, message: 'My answer is right, see the attached run output.', link: 'https://example.com/run' }, { name: 'run.txt', type: 'text/plain', text: 'East 111' }),
  );
  check('concern with a link and a file → 201', rk.status === 201, rk.text.slice(0, 160));
  const rc = await call(st3, 'POST', `/student/submissions/${riya}/concerns`, form({ criterion_id: rubric[1].id, message: 'The second criterion missed my GROUP BY explanation. [mock:change]' }));
  check('a concern on another criterion → 201', rc.status === 201);

  const raised = (await pool.query(`select title, link from public.notifications where user_id = $1 and type = 'concern_raised' and link = $2`, [faId, `/faculty/concerns/${r1.json?.id}`])).rows;
  check('faculty of the cohort get "Concern from …" notification', raised.length === 1 && raised[0].title.startsWith('Concern from Harish Kumar'), JSON.stringify(raised));

  // Window
  await pool.query(`update public.evaluations set concerns_close_at = now() - interval '1 minute' where submission_id = $1`, [riya]);
  const late = await call(st3, 'POST', `/student/submissions/${riya}/concerns`, form({ message: 'Raising this after the window has closed.' }));
  check('after the concern window → 403 "Concerns for this result closed on …"', late.status === 403 && /closed on/.test(late.json?.error ?? ''), late.json?.error);
  const closedView = (await call(st3, 'GET', `/student/submissions/${riya}`)).json?.result;
  check('result page knows the window is closed', closedView?.concerns_open === false && closedView.concern_reply_hint === null);
  await pool.query(`update public.evaluations set concerns_close_at = now() + interval '7 days' where submission_id = $1`, [riya]);

  // --- Faculty: queue and access
  const list = await call(fa, 'GET', '/faculty/concerns');
  const mine = (list.json?.items ?? []).filter((x: any) => subs.includes(x.submission_id));
  check('faculty list: my 4 open concerns, open first and oldest first', mine.length === 4 && mine[0].id === r1.json.id && mine.every((x: any) => x.status === 'open'), mine.map((x: any) => x.status).join());
  const listB = await call(fb, 'GET', '/faculty/concerns');
  check('faculty of another cohort: none of them in the list', !(listB.json?.items ?? []).some((x: any) => subs.includes(x.submission_id)));
  check('faculty of another cohort: detail / opinion / resolve → 404', (await call(fb, 'GET', `/faculty/concerns/${r1.json.id}`)).status === 404 && (await call(fb, 'POST', `/faculty/concerns/${r1.json.id}/second-opinion`, {})).status === 404 && (await call(fb, 'POST', `/faculty/concerns/${r1.json.id}/resolve`, { action: 'keep', reply: 'Not yours.' })).status === 404);
  check('a student cannot use the faculty concerns API (403)', (await call(st1, 'GET', '/faculty/concerns')).status === 403);
  const sum = await call(fa, 'GET', '/faculty/concerns/summary');
  check('summary: open count for the sidebar pill and Today card', sum.json?.open_count >= 4 && !!sum.json.oldest_open_at);

  const d = await call(fa, 'GET', `/faculty/concerns/${r1.json.id}`);
  check('detail: message, the criterion with original marks, reason and evidence; opening it changes nothing (still open)', d.json?.message?.includes('2024 filter') && d.json.criterion_id === c0.id && d.json.criteria.find((x: any) => x.criterion_id === c0.id)?.marks === c0.max_marks - 1 && d.json.criteria.find((x: any) => x.criterion_id === c0.id)?.reason.startsWith('AI reason') && d.json.criteria[0].evidence.length > 0 && d.json.status === 'open');
  const d2 = await call(fa, 'GET', `/faculty/concerns/${r1.json.id}`);
  check('opening it twice: still open (status moves only on Start review or a reply)', d2.json?.status === 'open');
  const startOther = await call(fb, 'POST', `/faculty/concerns/${r1.json.id}/start`, {});
  const start = await call(fa, 'POST', `/faculty/concerns/${r1.json.id}/start`, {});
  const d3 = await call(fa, 'GET', `/faculty/concerns/${r1.json.id}`);
  check('"Start review" → in_review (another cohort\'s faculty: 404)', start.status === 200 && d3.json?.status === 'in_review' && startOther.status === 404, `${start.status} ${d3.json?.status} ${startOther.status}`);
  const att = await call(fa, 'GET', `/faculty/concerns/${rk.json.id}/attachment`);
  check('attachment: a short-lived private link', att.status === 200 && /^https?:/.test(att.json?.url ?? '') && att.json.name === 'run.txt');

  // --- AI second opinion: advice only
  const before = await totalOf(harish);
  const op = await call(fa, 'POST', `/faculty/concerns/${r1.json.id}/second-opinion`, {});
  const after = await totalOf(harish);
  check('AI second opinion: suggests "change" with a reason', op.status === 200 && op.json.decision === 'change' && op.json.suggested_marks === c0.max_marks && !!op.json.reason, op.text.slice(0, 160));
  check('AI second opinion never changes marks', after.t === before.t && JSON.stringify(after.final_result) === JSON.stringify(before.final_result));
  const stView = await call(st1, 'GET', `/student/submissions/${harish}`);
  check('AI second opinion is not shown to the student', !/second_opinion|suggested_marks/.test(stView.text));
  const opOverall = await call(fa, 'POST', `/faculty/concerns/${overall.json.id}/second-opinion`, {});
  check('overall concern: second opinion needs a criterion (400)', opOverall.status === 400);

  // --- Resolve: change (Harish, on time)
  const ovBefore = (await one(`select count(*)::int as n from public.overrides o join public.evaluations e on e.id = o.evaluation_id where e.submission_id = $1`, [harish])).n;
  const ch = await call(fa, 'POST', `/faculty/concerns/${r1.json.id}/resolve`, { action: 'change', marks: 99, reply: 'You are right: the CTE filters 2024. Marks updated.' });
  const h2 = await totalOf(harish);
  const expected = before.t + 1; // max - 1 → max (99 is clamped)
  check('change marks: clamped to max, total_final recomputed', ch.status === 200 && ch.json.marks_changed && ch.json.after === c0.max_marks && h2.t === expected, `${h2.t} vs ${expected}`);
  const ov = await one(
    `select o.source, o.concern_id, o.ai_marks::float as ai_marks, o.final_marks::float as final_marks, o.faculty_note from public.overrides o join public.evaluations e on e.id = o.evaluation_id where e.submission_id = $1 order by o.created_at desc limit 1`,
    [harish],
  );
  const ovAfter = (await one(`select count(*)::int as n from public.overrides o join public.evaluations e on e.id = o.evaluation_id where e.submission_id = $1`, [harish])).n;
  check('change marks: one override row (source concern, linked to the concern)', ovAfter === ovBefore + 1 && ov.source === 'concern' && ov.concern_id === r1.json.id && ov.final_marks === c0.max_marks);
  const cRow = await one(`select status, marks_changed, marks_before::float as b, marks_after::float as a from public.concerns where id = $1`, [r1.json.id]);
  check('change marks: concern resolved, marks_changed, before → after', cRow.status === 'resolved' && cRow.marks_changed && cRow.b === c0.max_marks - 1 && cRow.a === c0.max_marks);
  const nRes = await one(`select title from public.notifications where user_id = $1 and type = 'concern_resolved' and link = $2 order by created_at desc limit 1`, [s1, `/student/submissions/${harish}`]);
  check('change marks: the student is notified ("marks changed x → y")', /marks changed/.test(nRes?.title ?? ''), nRes?.title);
  const sv = (await call(st1, 'GET', `/student/submissions/${harish}`)).json?.result;
  const conc = sv?.concerns?.find((x: any) => x.id === r1.json.id);
  check('student result: new marks, "adjusted", the resolved concern with reply and before → after', sv?.criteria[0].marks === c0.max_marks && sv.criteria[0].adjusted && conc?.status === 'resolved' && conc.marks_before === c0.max_marks - 1 && conc.marks_after === c0.max_marks && /CTE/.test(conc.faculty_reply), JSON.stringify(conc));
  check('resolving again → 409', (await call(fa, 'POST', `/faculty/concerns/${r1.json.id}/resolve`, { action: 'keep', reply: 'Again.' })).status === 409);
  const again = await call(st1, 'POST', `/student/submissions/${harish}/concerns`, form({ criterion_id: c0.id, message: 'A new question on this criterion after the reply.' }));
  check('after a resolution, a new concern on the same criterion is allowed', again.status === 201);

  // --- Resolve: keep (Riya, criterion 0), then change with the late penalty (criterion 1)
  const rb = await totalOf(riya);
  const keep = await call(fa, 'POST', `/faculty/concerns/${rk.json.id}/resolve`, { action: 'keep', reply: 'Your output still includes 2023 rows, so the marks stay.' });
  const ra = await totalOf(riya);
  check('keep marks: total unchanged, marks_changed false', keep.status === 200 && keep.json.marks_changed === false && ra.t === rb.t);
  const keepRow = await one(`select status, marks_changed from public.concerns where id = $1`, [rk.json.id]);
  check('keep marks: concern resolved', keepRow.status === 'resolved' && keepRow.marks_changed === false);
  const ovRiya = (await one(`select count(*)::int as n from public.overrides o join public.evaluations e on e.id = o.evaluation_id where e.submission_id = $1`, [riya])).n;
  check('keep marks: no override row', ovRiya === 0);
  const same = await call(fa, 'POST', `/faculty/concerns/${rc.json.id}/resolve`, { action: 'change', marks: rubric[1].max_marks - 1, reply: 'Same marks.' });
  check('change to the same marks → 400 (use keep)', same.status === 400);
  const chR = await call(fa, 'POST', `/faculty/concerns/${rc.json.id}/resolve`, { action: 'change', marks: rubric[1].max_marks, reply: 'Fair point on GROUP BY.' });
  const rr = await totalOf(riya);
  const raw = rb.final_result.total + 1;
  check('change with a late penalty: penalty recomputed by code on the new total', chR.status === 200 && rr.final_result.total === raw && rr.t === Math.round((raw - Math.round(raw * 10) / 100) * 100) / 100, `${rr.t}`);
  const noCrit = await call(fa, 'POST', `/faculty/concerns/${overall.json.id}/resolve`, { action: 'change', marks: 1, reply: 'Changing something.' });
  check('overall concern: changing marks needs a criterion (400)', noCrit.status === 400);

  // --- Notifications API
  const n1 = await call(st1, 'GET', '/notifications');
  check('notifications: only my own rows (no faculty rows in a student list)', n1.status === 200 && n1.json.items.every((x: any) => x.type !== 'concern_raised') && n1.json.items.length <= 20);
  const facultyNotif = await one(`select id from public.notifications where user_id = $1 order by created_at desc limit 1`, [faId]);
  check("marking someone else's notification → 404", (await call(st1, 'POST', `/notifications/${facultyNotif.id}/read`)).status === 404);
  const unread = n1.json.items.find((x: any) => !x.read);
  if (unread) {
    const mr = await call(st1, 'POST', `/notifications/${unread.id}/read`);
    const n2 = await call(st1, 'GET', '/notifications');
    check('mark one as read: unread count goes down by one', mr.status === 200 && n2.json.unread === n1.json.unread - 1);
  } else check('mark one as read: there was an unread notification to test', false);
  await call(st1, 'POST', '/notifications/read-all');
  check('mark all as read → 0 unread', (await call(st1, 'GET', '/notifications')).json?.unread === 0);
  const facStill = await one(`select count(*)::int as n from public.notifications where user_id = $1 and not read`, [faId]);
  check("…and nobody else's notifications changed", facStill.n > 0);
}

async function cleanup() {
  const { rows } = await pool.query(`select attachment_path from public.concerns c join public.evaluations e on e.id = c.evaluation_id where e.submission_id = any($1) and attachment_path is not null`, [subs]);
  await removeFrom(SUBMISSION_BUCKET, rows.map((r) => r.attachment_path)).catch(() => undefined);
  const { rows: cs } = await pool.query(`select c.id from public.concerns c join public.evaluations e on e.id = c.evaluation_id where e.submission_id = any($1)`, [subs]);
  const links = [...subs.map((s) => `/student/submissions/${s}`), ...cs.map((c) => `/faculty/concerns/${c.id}`)];
  await pool.query(`delete from public.notifications where is_test and link = any($1)`, [links]);
  if (created.length) await (await import('./testCleanup.js')).deleteTestAssignments(created);
}

try {
  await main();
} catch (e) {
  failures++;
  console.error(e);
} finally {
  await cleanup().catch((e) => console.error('cleanup:', e.message));
  await pool.end();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll concern checks passed');
process.exit(failures ? 1 : 0);
