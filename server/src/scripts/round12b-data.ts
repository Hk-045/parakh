// Round 12B test data (test rows only, plus the people it makes: emails *.<run>@r12btest.parakh.dev). Used by
// e2e-round12b-fixture.ts (Playwright) and test-round12b.ts (API). Never touches demo or live rows: everything is
// is_test, in batches made here, taught by test faculty made here. drop(run) deletes all of it.
//
//   batchA   DA batch: test faculty F1; 8 queue students + the multi-batch student (enrolled 50 days ago) and a late joiner (1 day ago)
//   batchB   DS batch: F1; the multi-batch student
//   batchC   DA batch: test faculty F2 only (cross-faculty checks)
//   queue    closed SQL assignment in A (deadline 2 days ago), one submission per state:
//              aarav  medium + partial match   → needs a closer look ("Partial match")
//              bela   high, no flags           → ready to release
//              chirag low + hidden instruction, late (10%) → needs a closer look
//              diya   medium, no flags         → needs a closer look ("Medium confidence")
//              eshan  reviewed (saved), high   → ready to release ("Reviewed · ready to release")
//              farah  needs manual review      → needs a closer look
//              gauri  off-topic                → needs a closer look
//              hari   released, late (10%), faculty changed one mark → done
//              multi  released, on time, one open concern (concerns page)
//   shared   closed assignment in A and B (deadline 5 days ago): aarav submitted, multi submitted once (in B),
//            the late joiner is "Not assigned", bela is missing
//   open     open assignment in A (deadline in 5 days): the late joiner is eligible; aarav submitted (resubmission tests)
//   early    open assignment in A, SQL, with a secret expected value in its checks (preview redaction before the deadline)
process.env.TEST_DATA = '1';

const { pool } = await import('../lib/db.js');
const { supabaseAdmin } = await import('../lib/supabase.js');
const { env } = await import('../env.js');
const { findTemplate } = await import('../assignments/templates.js');
const { deleteTestAssignments } = await import('./testCleanup.js');

const one = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0];
export const mail = (n: string, run: string) => `${n}.${run}@r12btest.parakh.dev`;
export const SECRET = 'SECRET-R12B-4242';

async function person(role: 'student' | 'faculty', name: string, email: string) {
  const { data, error } = await supabaseAdmin.auth.admin.createUser({ email, password: env.DEMO_PASSWORD, email_confirm: true, user_metadata: { name, is_demo: true } });
  if (error || !data.user) throw new Error(`createUser ${email}: ${error?.message}`);
  await pool.query(`insert into public.profiles (id, name, email, role, is_demo, demo_login, domains) values ($1, $2, $3, $4, true, false, $5)`, [
    data.user.id, name, email, role, role === 'faculty' ? ['DA', 'DS'] : [],
  ]);
  return data.user.id as string;
}

async function batch(name: string, domain: string) {
  return (await one(`insert into public.cohorts (name, domain, program, start_date, is_demo, is_test) values ($1, $2, 'ioi', current_date - 60, true, true) returning id`, [name, domain])).id as string;
}

type Rubric = { id: string; name: string; max_marks: number }[];
async function assignment(title: string, faculty: string, cohorts: string[], deadlineDays: number) {
  const t = findTemplate('sql-joins-groupby')!;
  const a = await one(
    `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks,
        status, deadline, late_policy, late_penalty_pct_per_day, concern_window_days, type_config, sql_schema, sql_seed, published_at, is_demo, is_test)
     values ($1, $2, $3, 'DA', 'sql', 'template', $4, $5, 'published', now() + ($8 || ' days')::interval, 'allow', 10, 7, '{}', $6, $7, now() - interval '20 days', true, true) returning id`,
    [faculty, title, t.draft.problem_statement, t.draft, t.draft.total_marks, t.draft.sql_schema ?? '', t.draft.sql_seed ?? '', String(deadlineDays)],
  );
  const rubric: Rubric = [];
  for (const [i, c] of t.draft.rubric.entries()) {
    const r = await one(`insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position) values ($1,$2,$3,$4,$5,$6) returning id`, [
      a.id, c.name, c.description, c.max_marks, JSON.stringify(c.levels), i,
    ]);
    rubric.push({ id: r.id, name: c.name, max_marks: Number(c.max_marks) });
  }
  for (const c of cohorts) await pool.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [a.id, c]);
  return { id: a.id as string, rubric };
}

async function submission(assignmentId: string, student: string, cohort: string, status: string, o: { late?: boolean; hoursAgo?: number } = {}) {
  return (
    await one(
      `insert into public.submissions (assignment_id, student_id, cohort_id, type, file_paths, sql_answers, status, is_latest, is_late, late_penalty_pct, receipt_code, checks, submitted_at)
       values ($1, $2, $3, 'sql', '[]', $4, $5, true, $6, $7, 'PK-B' || substr(md5(random()::text), 1, 6), '[]', now() - ($8 || ' hours')::interval) returning id`,
      [assignmentId, student, cohort, JSON.stringify([{ label: 'Q1', query: 'select 1' }]), status, !!o.late, o.late ? 10 : 0, String(o.hoursAgo ?? 30)],
    )
  ).id as string;
}

function aiResult(rubric: Rubric, o: { confidence: 'high' | 'medium' | 'low'; flags?: { type: string; detail: string; source: string }[]; off?: number; relevance?: string; reason?: (name: string) => string }) {
  const criteria = rubric.map((r, i) => {
    const marks = Math.max(r.max_marks - (i === 0 ? (o.off ?? 1) : 0), 0);
    return {
      criterion_id: r.id,
      name: r.name,
      marks,
      max_marks: r.max_marks,
      reason: o.reason ? o.reason(r.name) : marks < r.max_marks ? `Partial: most of ${r.name} is right. Q2 returns one extra row.` : `Full marks: ${r.name} is complete.`,
      lost_because: marks < r.max_marks ? 'Q2 returns one extra row.' : '',
      evidence: [{ question: 'Q2', quote: 'select region' }],
      confidence: o.confidence,
      notes: [],
    };
  });
  const total = criteria.reduce((s, c) => s + c.marks, 0);
  const max = rubric.reduce((s, c) => s + c.max_marks, 0);
  return {
    relevant: o.relevance !== 'off_topic',
    relevance: o.relevance ?? 'relevant',
    relevance_note: o.relevance === 'off_topic' ? 'This is a Python script, not SQL answers.' : '',
    requirements: [],
    criteria,
    total,
    max_total: max,
    penalty_pct: 0,
    penalty_applied: 0,
    total_after_penalty: total,
    strengths: ['Clean joins between orders and customers.'],
    improvements: ['In Q2, add a WHERE on the year so the extra row goes.'],
    confidence: o.confidence,
    confidence_reasons: o.confidence === 'high' ? [] : ['one skill is unclear'],
    flags: o.flags ?? [],
    badge: 'verified',
  };
}

async function evaluation(sub: string, ai: ReturnType<typeof aiResult>, extra: { final?: unknown; reviewedBy?: string; releasedBy?: string; totalFinal?: number; penalty?: number } = {}) {
  await pool.query(
    `insert into public.evaluations (submission_id, ai_result, total_ai, confidence, badge, flags, model, final_result, total_final, penalty_applied,
        reviewed_at, reviewed_by, released_at, released_by, concerns_close_at, review_version)
     values ($1, $2, $3, $4, 'verified', $5, 'mock', $6, $7, $8,
        case when $9::uuid is null then null else now() - interval '2 hours' end, $9,
        case when $10::uuid is null then null else now() - interval '1 hour' end, $10,
        case when $10::uuid is null then null else now() + interval '7 days' end, $11)`,
    [sub, JSON.stringify(ai), ai.total, ai.confidence, JSON.stringify(ai.flags), extra.final ? JSON.stringify(extra.final) : null, extra.totalFinal ?? null, extra.penalty ?? 0,
      extra.reviewedBy ?? null, extra.releasedBy ?? null, extra.final ? 1 : 0],
  );
}

export async function create(run: string) {
  const out: Record<string, any> = { run };
  const P = `[test-r12b-${run}]`;
  out.batchA_name = `${P} DA batch`;
  out.batchB_name = `${P} DS batch`;
  out.batchC_name = `${P} Other faculty batch`;
  out.batchA = await batch(out.batchA_name, 'DA');
  out.batchB = await batch(out.batchB_name, 'DS');
  out.batchC = await batch(out.batchC_name, 'DA');
  out.f1_email = mail('f1', run);
  out.f2_email = mail('f2', run);
  out.f1_name = `R12B Faculty ${run}`;
  out.f1 = await person('faculty', out.f1_name, out.f1_email);
  out.f2 = await person('faculty', `R12B Other Faculty ${run}`, out.f2_email);
  await pool.query(`insert into public.cohort_faculty (cohort_id, faculty_id) values ($1, $2), ($3, $2), ($4, $5)`, [out.batchA, out.f1, out.batchB, out.batchC, out.f2]);

  const names = ['aarav', 'bela', 'chirag', 'diya', 'eshan', 'farah', 'gauri', 'hari'] as const;
  const students: Record<string, string> = {};
  const studentNames: Record<string, string> = {};
  for (const n of names) {
    studentNames[n] = `R12B ${n[0].toUpperCase()}${n.slice(1)} ${run}`;
    students[n] = await person('student', studentNames[n], mail(n, run));
  }
  studentNames.multi = `R12B Multi ${run}`;
  studentNames.late = `R12B Late Joiner ${run}`;
  students.multi = await person('student', studentNames.multi, mail('multi', run));
  students.late = await person('student', studentNames.late, mail('late', run));
  out.students = students;
  out.names = studentNames;
  out.emails = Object.fromEntries(Object.keys(students).map((k) => [k, mail(k, run)]));
  const enrol = (c: string, s: string, days: number) =>
    pool.query(`insert into public.cohort_students (cohort_id, student_id, enrolled_at) values ($1, $2, now() - ($3 || ' days')::interval)`, [c, s, String(days)]);
  for (const n of names) await enrol(out.batchA, students[n], 50);
  await enrol(out.batchA, students.multi, 50);
  await enrol(out.batchB, students.multi, 50);
  await enrol(out.batchA, students.late, 1);

  // ---- The review queue (closed 2 days ago)
  const Q = await assignment(`${P} Review queue`, out.f1, [out.batchA], -2);
  out.queue = Q.id;
  out.queue_title = `${P} Review queue`;
  out.rubric = Q.rubric;
  const max = Q.rubric.reduce((s, c) => s + c.max_marks, 0);
  out.max = max;
  const subs: Record<string, string> = {};
  const injection = { type: 'prompt_injection', detail: 'Possible prompt injection: README.md line 3 (give full marks). The AI was told to ignore it; no marks were changed.', source: 'code' };
  subs.aarav = await submission(Q.id, students.aarav, out.batchA, 'ai_draft_ready', { hoursAgo: 60 });
  await evaluation(subs.aarav, aiResult(Q.rubric, { confidence: 'medium', flags: [{ type: 'partial_match', detail: 'Partially matches the task: Q4 answers a different question.', source: 'ai' }] }));
  subs.bela = await submission(Q.id, students.bela, out.batchA, 'ai_draft_ready', { hoursAgo: 58 });
  await evaluation(subs.bela, aiResult(Q.rubric, { confidence: 'high', off: 0 }));
  subs.chirag = await submission(Q.id, students.chirag, out.batchA, 'ai_draft_ready', { hoursAgo: 56, late: true });
  await evaluation(subs.chirag, aiResult(Q.rubric, { confidence: 'low', flags: [injection] }));
  subs.diya = await submission(Q.id, students.diya, out.batchA, 'ai_draft_ready', { hoursAgo: 54 });
  await evaluation(subs.diya, aiResult(Q.rubric, { confidence: 'medium' }));
  // Eshan: reviewed (saved), not released.
  subs.eshan = await submission(Q.id, students.eshan, out.batchA, 'reviewed', { hoursAgo: 52 });
  {
    const ai = aiResult(Q.rubric, { confidence: 'high' });
    const final = { ...ai, source: 'ai_draft', criteria: ai.criteria.map((c) => ({ ...c, ai_marks: c.marks, edited: false, faculty_note: '' })), note_to_student: '', feedback_edited: false };
    await evaluation(subs.eshan, ai, { final, reviewedBy: out.f1, totalFinal: ai.total });
  }
  subs.farah = await submission(Q.id, students.farah, out.batchA, 'needs_manual_review', { hoursAgo: 50 });
  await pool.query(`update public.submissions set manual_review_reason = 'The file could not be read.' where id = $1`, [subs.farah]);
  subs.gauri = await submission(Q.id, students.gauri, out.batchA, 'ai_draft_ready', { hoursAgo: 48 });
  await evaluation(subs.gauri, aiResult(Q.rubric, { confidence: 'low', relevance: 'off_topic', off: 0, flags: [{ type: 'off_topic', detail: "Off-topic: the work doesn't match the assignment.", source: 'ai' }] }));
  // Hari: released, late 10%, the faculty raised one mark by 1 over the AI's.
  subs.hari = await submission(Q.id, students.hari, out.batchA, 'released', { late: true, hoursAgo: 40 });
  {
    const ai = aiResult(Q.rubric, { confidence: 'high', off: 2 });
    // As buildFinal stores it: a changed mark keeps the AI's reason but not its "lost because" headline.
    const criteria = ai.criteria.map((c, i) => ({ ...c, ai_marks: c.marks, marks: i === 0 ? c.marks + 1 : c.marks, edited: i === 0, lost_because: i === 0 ? '' : c.lost_because, faculty_note: i === 0 ? 'Q2 was close.' : '' }));
    const total = criteria.reduce((s, c) => s + c.marks, 0);
    const penalty = Math.round(total * 10) / 100;
    const final = { source: 'ai_draft', criteria, total, max_total: max, penalty_pct: 10, penalty_applied: penalty, total_after_penalty: Math.round((total - penalty) * 100) / 100, note_to_student: 'Good work.', strengths: ai.strengths, improvements: ai.improvements, feedback_edited: false };
    await evaluation(subs.hari, ai, { final, reviewedBy: out.f1, releasedBy: out.f1, totalFinal: final.total_after_penalty, penalty });
    out.hari_final = final.total_after_penalty;
    out.hari_ai = Math.round((ai.total - Math.round(ai.total * 10) / 100) * 100) / 100;
  }
  // Multi: released, on time, with an open concern on the first skill (concerns page checks).
  subs.multi = await submission(Q.id, students.multi, out.batchA, 'released', { hoursAgo: 46 });
  {
    const ai = aiResult(Q.rubric, { confidence: 'high', off: 2 });
    const criteria = ai.criteria.map((c) => ({ ...c, ai_marks: c.marks, edited: false, faculty_note: '' }));
    const final = { source: 'ai_draft', criteria, total: ai.total, max_total: max, penalty_pct: 0, penalty_applied: 0, total_after_penalty: ai.total, note_to_student: '', strengths: ai.strengths, improvements: ai.improvements, feedback_edited: false };
    await evaluation(subs.multi, ai, { final, reviewedBy: out.f1, releasedBy: out.f1, totalFinal: ai.total });
    const ev = await one(`select id from public.evaluations where submission_id = $1`, [subs.multi]);
    out.concern = (
      await one(`insert into public.concerns (evaluation_id, student_id, criterion_id, criterion_name, message) values ($1, $2, $3, $4, $5) returning id`, [
        ev.id, students.multi, Q.rubric[0].id, Q.rubric[0].name, 'I think Q2 is right: the extra row is a tie, so it should count.',
      ])
    ).id;
    out.multi_total = ai.total;
    out.concern_criterion = { id: Q.rubric[0].id, name: Q.rubric[0].name, marks: criteria[0].marks, max: Q.rubric[0].max_marks };
  }
  out.subs = subs;

  // ---- Eligibility (closed 5 days ago, in A and B)
  const S = await assignment(`${P} Shared closed`, out.f1, [out.batchA, out.batchB], -5);
  out.shared = S.id;
  out.shared_title = `${P} Shared closed`;
  const sharedAarav = await submission(S.id, students.aarav, out.batchA, 'ai_draft_ready', { hoursAgo: 150 });
  await evaluation(sharedAarav, aiResult(S.rubric, { confidence: 'high' }));
  await submission(S.id, students.multi, out.batchB, 'submitted', { hoursAgo: 130 });
  // Eligible: the 8 queue students + multi = 9 (the late joiner is not); submitted: aarav + multi = 2.
  out.shared_expect = { eligible: 9, submitted: 2 };

  // ---- Open (5 days left): the late joiner counts; aarav submitted (resubmission cases).
  const O = await assignment(`${P} Open`, out.f1, [out.batchA], 5);
  out.open = O.id;
  out.open_title = `${P} Open`;
  out.open_aarav = await submission(O.id, students.aarav, out.batchA, 'ai_draft_ready', { hoursAgo: 5 });
  await evaluation(out.open_aarav, aiResult(O.rubric, { confidence: 'high' }));
  out.open_expect = { eligible: 10, submitted: 1 };

  // ---- A draft for the editor (rubric total checks): a template draft, never published.
  {
    const t = findTemplate('sql-joins-groupby')!;
    const d = await one(
      `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks, status, late_policy,
          late_penalty_pct_per_day, concern_window_days, type_config, sql_schema, sql_seed, is_demo, is_test)
       values ($1, $2, $3, 'DA', 'sql', 'template', $4, $5, 'draft', 'allow', 10, 7, '{}', $6, $7, true, true) returning id`,
      [out.f1, `${P} Draft`, t.draft.problem_statement, { ...t.draft, title: `${P} Draft` }, t.draft.total_marks, t.draft.sql_schema ?? '', t.draft.sql_seed ?? ''],
    );
    out.draft = d.id;
    out.draft_total = t.draft.total_marks;
    out.draft_skill1 = t.draft.rubric[0].max_marks;
  }

  // ---- Preview redaction before the deadline: a secret expected value in the SQL checks.
  const E = await assignment(`${P} Early preview`, out.f1, [out.batchA], 3);
  out.early = E.id;
  out.early_sub = await submission(E.id, students.bela, out.batchA, 'ai_draft_ready', { hoursAgo: 2 });
  {
    const ai = aiResult(E.rubric, { confidence: 'medium', reason: (n) => `AI reason for ${n}: Q2 returned wrong instead of ${SECRET}.` });
    await evaluation(out.early_sub, { ...ai, improvements: [`Q2 needs a filter for 2024 to return ${SECRET}.`] });
    const checks = {
      sql: {
        total: 2,
        matched: 1,
        results: [
          { label: 'Q1', status: 'match', chip: '✓ matches', summary: 'matches', expected_rows: 1, got_rows: 1, got_preview: { columns: ['x'], rows: [['ok']] }, expected_preview: { columns: ['x'], rows: [['ok']] } },
          { label: 'Q2', status: 'mismatch', chip: '× output differs', summary: `expected [${SECRET}], got [wrong]`, expected_rows: 1, got_rows: 1, expected_preview: { columns: ['x'], rows: [[SECRET]] }, got_preview: { columns: ['x'], rows: [['wrong']] } },
        ],
      },
    };
    await pool.query(`insert into public.evidence_bundles (submission_id, type, bundle, checks, size_bytes, ms) values ($1, 'sql', '{}', $2, 10, 1)`, [out.early_sub, JSON.stringify(checks)]);
  }
  return out;
}

export async function drop(run: string) {
  const { rows: cs } = await pool.query<{ id: string }>(`select id from public.cohorts where is_test and name like $1`, [`[test-r12b-${run}]%`]);
  const cohortIds = cs.map((c) => c.id);
  const { rows: as } = await pool.query<{ id: string }>(`select id from public.assignments where is_test and title like $1`, [`[test-r12b-${run}]%`]);
  await deleteTestAssignments(as.map((a) => a.id));
  const { rows: people } = await pool.query<{ id: string }>(`select id from public.profiles where email like $1`, [`%.${run}@r12btest.parakh.dev`]);
  const ids = people.map((p) => p.id);
  if (ids.length) {
    await pool.query(`delete from public.notifications where user_id = any($1::uuid[])`, [ids]);
    await pool.query(`delete from public.cohort_students where student_id = any($1::uuid[])`, [ids]);
    await pool.query(`delete from public.cohort_faculty where faculty_id = any($1::uuid[])`, [ids]);
    await pool.query(`delete from public.profiles where id = any($1::uuid[])`, [ids]);
    for (const id of ids) await supabaseAdmin.auth.admin.deleteUser(id).catch(() => undefined);
  }
  if (cohortIds.length) {
    await pool.query(`delete from public.cohort_students where cohort_id = any($1::uuid[])`, [cohortIds]);
    await pool.query(`delete from public.cohort_faculty where cohort_id = any($1::uuid[])`, [cohortIds]);
    await pool.query(`delete from public.cohorts where id = any($1::uuid[]) and is_test`, [cohortIds]);
  }
  return { batches: cohortIds.length, assignments: as.length, people: ids.length };
}

export { pool };
