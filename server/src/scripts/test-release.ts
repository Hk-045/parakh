// Step 21 + 22 checks: release (single, bulk with its skip rules), notification + event, and the student result
// (nothing before release, adjusted criteria with the faculty note, expected SQL rows only after the deadline,
// cohort average only from 5 released results, other students get 404).
// Run: npm run test:release -w server [-- http://localhost:4011]   (needs a test server: AI_MOCK=1 WORKER_ENABLED=true JOB_QUEUE=test)
process.env.AI_MOCK = '1';
process.env.JOB_QUEUE = 'test-inproc';

const { env } = await import('../env.js');
const { pool } = await import('../lib/db.js');
const { createClient } = await import('@supabase/supabase-js');
const { findTemplate } = await import('../assignments/templates.js');
const { bulkDecision, releaseDue } = await import('../routes/review.js');
const { answerSecrets, hideAnswers } = await import('../lib/answer-guard.js');

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');
let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}
const created: string[] = [];
const one = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0];
const SECRET = 'SECRET-ANSWER-777';
/** Random UUIDs can contain "4970" (a79358449701): ids are not values, so they are left out of the leak search. */
const noIds = (t: string) => t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>');

function units() {
  const r = (status: string, confidence: string | null, flags: unknown[] = [], has_ai = true) => ({ status, confidence, flags, has_ai });
  check('bulk high-confidence: high, no flags → released', bulkDecision(r('ai_draft_ready', 'high'), 'high_confidence') === 'ok');
  check('bulk high-confidence: reviewed + high → released', bulkDecision(r('reviewed', 'high'), 'high_confidence') === 'ok');
  check('bulk high-confidence: flagged (even high) → skipped', bulkDecision(r('ai_draft_ready', 'high', [{ type: 'prompt_injection' }]), 'high_confidence') === 'flagged');
  check('bulk high-confidence: low / medium → skipped', bulkDecision(r('ai_draft_ready', 'low'), 'high_confidence') === 'low' && bulkDecision(r('ai_draft_ready', 'medium'), 'high_confidence') === 'medium');
  check('bulk: off-topic never goes out in bulk, even after a review', bulkDecision(r('reviewed', 'low', [{ type: 'off_topic' }]), 'reviewed') === 'off_topic' && bulkDecision(r('ai_draft_ready', 'low', [{ type: 'off_topic' }]), 'high_confidence') === 'off_topic');
  check('bulk high-confidence: manual review / still evaluating → skipped', bulkDecision(r('needs_manual_review', null, [], false), 'high_confidence') === 'manual' && bulkDecision(r('evaluating', null, [], false), 'high_confidence') === 'not_ready');
  check('bulk reviewed: only saved reviews', bulkDecision(r('reviewed', 'low', [{}]), 'reviewed') === 'ok' && bulkDecision(r('ai_draft_ready', 'high'), 'reviewed') === 'not_reviewed');
  check('bulk: released ones are not counted at all', bulkDecision(r('released', 'high'), 'high_confidence') === null);
  check('bulk: a result scheduled to release after the deadline is not counted as waiting (stale "Release all reviewed (1)")', bulkDecision({ ...r('reviewed', 'high'), scheduled: true }, 'reviewed') === null);

  // Audit P0-3a: before the deadline, the words never quote an expected value or spell out the fix.
  const checks = {
    sql: {
      results: [
        { label: 'Q1', status: 'match', got_preview: { rows: [['East', 111000]] }, expected_preview: { rows: [['East', 111000]] } },
        { label: 'Q2', status: 'mismatch', got_preview: { rows: [['Chetan Stores', 5350]] }, expected_preview: { rows: [['Chetan Stores', 3540], ['Bharat Foods', 3556.5]] }, first_diff: { expected: ['Chetan Stores', 3540] } },
        { label: 'Q4', status: 'mismatch', got_preview: { rows: [['West', 10]] }, expected_preview: { rows: [['North', 4970]] } },
      ],
    },
  };
  const sec = answerSecrets(checks, null);
  check('answer guard: expected values the student got wrong are secrets; their own output is not',
    sec.numbers.includes(3540) && sec.numbers.includes(4970) && sec.numbers.includes(3556.5) && !sec.numbers.includes(5350) && !sec.numbers.includes(111000) && sec.words.includes('North') && !sec.words.includes('Chetan Stores'),
    JSON.stringify(sec));
  const reason = 'Q2 shows 5350 instead of 3540 (3,540.00 in the reference), and Q4 should return North with 4970. Q1 is right at 111000.';
  const hidden = hideAnswers(reason, sec, true);
  const BROKEN = /\ba the\b|\bthe the\b|'the expected value'|the expected value|\ban? an?\b|\(shown after the deadline\)/i;
  check('answer guard: a sentence naming an expected value is replaced whole; the rest stays as written',
    !/3540|3,540|4970|North/.test(hidden) && hidden.includes("Q2 and Q4' output differ from the expected result; the exact values open after the deadline.") && hidden.endsWith('Q1 is right at 111000.') && !BROKEN.test(hidden), hidden);
  const fixText = "Add WHERE o.order_date BETWEEN '2024-01-01' AND '2024-12-31' to Q2. Q1 uses GROUP BY r.region_name correctly.";
  check('answer guard: approach and SQL keywords are never touched (no value in them)', hideAnswers(fixText, sec, true) === fixText, hideAnswers(fixText, sec, true));
  const missRow = hideAnswers("Partial: Q4 misses the 'North' row because an INNER JOIN drops it. Use a LEFT JOIN.", sec, true);
  check('answer guard: a missing row name → "misses one or more expected rows", level kept, approach sentence kept',
    missRow === 'Partial: Q4 misses one or more expected rows; the exact rows open after the deadline. Use a LEFT JOIN.' && !BROKEN.test(missRow), missRow);
  const cur = hideAnswers('Q4 shows ₹4,970 and Rs. 3540.', sec, true);
  check('answer guard: currency formats are caught too', !/4,970|3540/.test(cur) && !BROKEN.test(cur), cur);
  const twice = hideAnswers('Q4 should be 4970. Q4 should be 4,970.00 here.', sec, true);
  check('answer guard: the same clean sentence is never repeated', twice === "Q4's output differs from the expected result; the exact values open after the deadline.", twice);
  // Round 3 P2-10: duplicates with a different level prefix collapse; a lower-case start after a removal is capitalised.
  const dupLevel = hideAnswers('Partial: Q4 should be 4970. Q4 should be 3540.', sec, true);
  check('P2-10: the same clean sentence with and without "Partial:" is said once', dupLevel === "Partial: Q4's output differs from the expected result; the exact values open after the deadline.", dupLevel);
  const lower = hideAnswers('(it should total 4970) the join is right.', sec, true);
  check('P2-10: a sentence left starting in lower case gets its capital', lower === 'The join is right.', lower);
  check('P2-10: an untouched line keeps its own case', hideAnswers('o.customer_id joins customers.', sec, true) === 'o.customer_id joins customers.');
  const xl = hideAnswers('Partial: the total should be 4970, and the West region is missing.', sec, false);
  check('P2-11: Excel/dashboard wording says values, not rows', xl === 'Partial: One or more expected values differ; the exact values open after the deadline.' && !/rows/.test(xl), xl);
  // Round 2 P1: a bracketed aside with an expected value goes whole; no bracket is ever left open.
  const paren = hideAnswers('Partial: Q4 is close (e.g. it returns 4970 instead of 3540. One row is off). The rest is right.', sec, true);
  const unbalanced = (t: string) => (t.match(/\(/g) ?? []).length !== (t.match(/\)/g) ?? []).length;
  check('answer guard: an aside in brackets that names an expected value is removed whole, brackets stay balanced',
    !unbalanced(paren) && !/4970|3540/.test(paren) && paren.startsWith('Partial: Q4 is close') && paren.endsWith('The rest is right.') && !BROKEN.test(paren), paren);
  const live = hideAnswers('Partial: two rows differ (e.g. Q4 returns 4970. Expected 3540.', sec, true);
  check('answer guard: an unclosed bracket around a replaced sentence is dropped (live case)', !unbalanced(live) && !/4970|3540/.test(live) && live === 'Partial: two rows differ.', live);
  check('answer guard: a bracket with no expected value is kept as written', hideAnswers('Q1 is right (the join is clean).', sec, true) === 'Q1 is right (the join is clean).');
  check('answer guard: question numbers, years and small counts are never touched', hideAnswers('Q4 in 2024: 3 of 5 rows.', sec, true) === 'Q4 in 2024: 3 of 5 rows.');
}

/** A SQL assignment in the demo DA cohort (faculty A) and five submissions in different states. */
async function fixture() {
  const t = findTemplate('sql-joins-groupby')!;
  const fa = (await one(`select id from public.profiles where email = 'faculty.a@parakh.demo'`)).id;
  const s1 = (await one(`select id from public.profiles where email = 'student1@parakh.demo'`)).id;
  const s3 = (await one(`select id from public.profiles where email = 'student3@parakh.demo'`)).id;
  const cohort = (await one(`select id from public.cohorts where is_demo and domain = 'DA' order by start_date limit 1`)).id;
  const others = (
    await pool.query(
      `select cs.student_id from public.cohort_students cs join public.profiles p on p.id = cs.student_id
        where cs.cohort_id = $1 and p.email like 'student.%@parakh.demo' order by p.email limit 3`,
      [cohort],
    )
  ).rows.map((r) => r.student_id as string);
  if (others.length < 3) throw new Error('The demo DA cohort needs 3 fictional students. Run "Reset demo data".');
  const a = await one(
    `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks,
        status, deadline, late_policy, late_penalty_pct_per_day, concern_window_days, type_config, sql_schema, sql_seed, published_at, is_demo)
     values ($1, '[test-release] Sales SQL', $2, 'DA', 'sql', 'template', $3, $4, 'published', now() + interval '2 days', 'allow', 10, 7, '{}', $5, $6, now(), true) returning id, title`,
    [fa, t.draft.problem_statement, t.draft, t.draft.total_marks, t.draft.sql_schema ?? '', t.draft.sql_seed ?? ''],
  );
  created.push(a.id);
  const rubric: { id: string; name: string; max_marks: number }[] = [];
  for (const [i, c] of t.draft.rubric.entries()) {
    const r = await one(`insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position) values ($1,$2,$3,$4,$5,$6) returning id`, [a.id, c.name, c.description, c.max_marks, JSON.stringify(c.levels), i]);
    rubric.push({ id: r.id, name: c.name, max_marks: c.max_marks });
  }
  await pool.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [a.id, cohort]);

  const sqlCheck = {
    total: 2,
    matched: 1,
    results: [
      { label: 'Q1', status: 'match', chip: '✓', summary: 'matches the expected output (1 row).', expected_rows: 1, got_rows: 1, expected_preview: { columns: ['region', 'revenue'], rows: [['East', 111]] }, got_preview: { columns: ['region', 'revenue'], rows: [['East', 111]] }, order_matters: false },
      { label: 'Q2', status: 'mismatch', chip: '× output differs', summary: `output differs: expected 1 row, got 1; First difference: expected [${SECRET}], got [wrong].`, expected_rows: 1, got_rows: 1, expected_preview: { columns: ['x', 'revenue'], rows: [[SECRET, 4970]] }, got_preview: { columns: ['x', 'revenue'], rows: [['wrong', 10]] }, order_matters: false },
    ],
  };
  const ai = (confidence: string, flags: object[], off = 1) => ({
    relevance: 'relevant' as const,
    requirements: [],
    relevance_note: '',
    criteria: rubric.map((r) => ({ criterion_id: r.id, name: r.name, marks: Math.max(r.max_marks - off, 0), max_marks: r.max_marks, reason: `AI reason for ${r.name}: Q2 returned wrong instead of ${SECRET}.`, evidence: [{ question: 'Q2', quote: `returns wrong; expected ${SECRET} with ₹4,970 revenue` }], confidence, notes: [] })),
    total: rubric.reduce((s, r) => s + Math.max(r.max_marks - off, 0), 0),
    max_total: rubric.reduce((s, r) => s + r.max_marks, 0),
    strengths: ['Clean joins across orders and regions.'],
    improvements: [`Q2 needs a filter for 2024 to return ${SECRET}.`],
    confidence,
    flags,
    badge: 'verified',
  });
  const mk = async (student: string, minutesAgo: number, result: ReturnType<typeof ai>) => {
    const s = await one(
      `insert into public.submissions (assignment_id, student_id, cohort_id, type, file_paths, sql_answers, status, is_latest, is_late, late_penalty_pct, receipt_code, checks, submitted_at)
       values ($1, $2, $3, 'sql', '[]', $4, 'ai_draft_ready', true, false, 0, 'PK-T' || substr(md5(random()::text), 1, 6), '[]', now() - make_interval(mins => $5)) returning id`,
      [a.id, student, cohort, JSON.stringify([{ label: 'Q1', query: 'select region, sum(amount) from orders group by region' }, { label: 'Q2', query: 'select 1' }]), minutesAgo],
    );
    await pool.query(`insert into public.evaluations (submission_id, ai_result, total_ai, confidence, badge, flags, model) values ($1, $2, $3, $4, 'verified', $5, 'mock')`, [
      s.id, JSON.stringify(result), result.total, result.confidence, JSON.stringify(result.flags),
    ]);
    await pool.query(`insert into public.evidence_bundles (submission_id, type, bundle, size_bytes, ms, checks) values ($1, 'sql', '{}', 2, 1, $2)`, [s.id, JSON.stringify({ sql: sqlCheck })]);
    await pool.query(`insert into public.evaluation_events (submission_id, stage, message, level) values ($1, 'verify_detail', 'Q2 × output differs', 'warning')`, [s.id]);
    await pool.query(`insert into public.evaluation_events (submission_id, stage, message, level) values ($1, 'ai_done', $2, 'info')`, [s.id, `AI draft ready: Q2 should total 4970`]);
    return s.id as string;
  };
  const ids = {
    harish: await mk(s1, 50, ai('high', [])),
    riya: await mk(s3, 45, ai('medium', [])),
    flagged: await mk(others[0], 40, ai('low', [{ type: 'prompt_injection', detail: 'Possible prompt injection: Q2 comment', source: 'code' }], 3)),
    low: await mk(others[1], 30, ai('low', [], 2)),
    medium: await mk(others[2], 20, ai('medium', [], 2)),
  };
  return { a, rubric, ids, s1 };
}

async function api() {
  const health = await fetch(`${API}/api/health`).then((r) => r.ok).catch(() => false);
  if (!health) {
    failures++;
    console.log(`FAIL  API checks need a test server at ${API} (AI_MOCK=1 WORKER_ENABLED=true JOB_QUEUE=test)`);
    return;
  }
  const token = async (email: string) => {
    const c = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
    return (await c.auth.signInWithPassword({ email, password: env.DEMO_PASSWORD })).data.session!.access_token;
  };
  const [fa, fb, st1, st3] = await Promise.all(['faculty.a', 'faculty.b', 'student1', 'student3'].map((u) => token(`${u}@parakh.demo`)));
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

  const { a, rubric, ids, s1 } = await fixture();

  // Before release: nothing.
  const before = await call(st1, 'GET', `/student/submissions/${ids.harish}`);
  check('before release: the student gets the submission but no result', before.status === 200 && before.json.result === null && !/AI reason|final_result|total_ai/.test(before.text));
  const evBefore = await call(st1, 'GET', `/submissions/${ids.harish}/events`);
  check('before release: per-question details stay hidden in the pipeline', !evBefore.text.includes('Q2 × output differs'));

  // Bulk: high confidence only.
  const prev = await call(fa, 'GET', `/faculty/review/assignments/${a.id}/release?mode=high_confidence`);
  // Round 3 P1-5: "Preview as student" goes through the same answer guard as the student API.
  const pv = await call(fa, 'POST', `/faculty/review/${ids.low}/preview`, { version: 0, criteria: rubric.map((c) => ({ criterion_id: c.id, marks: null, note: '' })), note_to_student: `Q2 should be ${SECRET}.`, strengths: [], improvements: [`Filter 2024 to get ${SECRET}`] });
  // Round 12B #4: the preview is the student's own result object ({ receipt, result, unmarked }); unmarked skills are listed.
  // Round 12D #4: the AI's words are guarded exactly as before; the faculty's own words (note, a point they wrote)
  // go out verbatim, and the preview warns them, naming where and what.
  {
    const r = pv.json?.result ?? {};
    const aiOnly = JSON.stringify({ ...r, note_to_student: null, improvements: (r.improvements ?? []).filter((t: string) => t !== `Filter 2024 to get ${SECRET}`) });
    check('preview as student before the deadline: no expected value in any AI text (reasons, evidence, feedback, checks)',
      pv.status === 200 && !aiOnly.includes(SECRET) && !/4,?970/.test(noIds(aiOnly)) && !!r.answers_hidden_until && pv.json.unmarked?.length === rubric.length, aiOnly.slice(0, 200));
    check('preview before the deadline: the faculty note and their own point are shown word for word',
      r.note_to_student === `Q2 should be ${SECRET}.` && (r.improvements ?? []).includes(`Filter 2024 to get ${SECRET}`), JSON.stringify([r.note_to_student, r.improvements]));
    const w = (pv.json?.protected_warnings ?? []) as { where: string; values: string[] }[];
    check('preview before the deadline: a warning names each place the faculty text holds an expected value',
      w.some((x) => x.where === 'Note to the student' && x.values.some((v) => v.includes(SECRET))) && w.some((x) => x.where.startsWith('What to improve') && x.values.some((v) => v.includes(SECRET))), JSON.stringify(w));
  }
  check('bulk preview: 1 high-confidence result; flagged, low and medium are skipped', prev.json?.count === 1 && prev.json.ids[0] === ids.harish && prev.json.skipped.flagged === 1 && prev.json.skipped.low === 1 && prev.json.skipped.medium === 2, JSON.stringify(prev.json?.skipped));
  const sneaky = await call(fa, 'POST', `/faculty/review/assignments/${a.id}/release`, { mode: 'high_confidence', ids: [ids.harish, ids.flagged, ids.low, ids.medium] });
  check('bulk release: only the eligible one goes, even if the browser sends more ids', sneaky.json?.released === 1, JSON.stringify(sneaky.json));
  const st = (await pool.query(`select id, status from public.submissions where id = any($1)`, [Object.values(ids)])).rows;
  const statusOf = (id: string) => st.find((r) => r.id === id)?.status;
  check('bulk release: flagged / low / medium are still waiting', statusOf(ids.flagged) === 'ai_draft_ready' && statusOf(ids.low) === 'ai_draft_ready' && statusOf(ids.medium) === 'ai_draft_ready' && statusOf(ids.harish) === 'released');

  const ev = await one(
    `select e.released_at, e.released_by, e.final_result, e.total_final::float as total_final, extract(epoch from (e.concerns_close_at - e.released_at))::int as window_s, p.email
       from public.evaluations e join public.profiles p on p.id = e.released_by where e.submission_id = $1`,
    [ids.harish],
  );
  check('release: released_at, released_by, final_result = the AI draft (nobody edited it)', !!ev?.released_at && ev.email === 'faculty.a@parakh.demo' && ev.final_result?.source === 'ai_draft' && ev.final_result.criteria.every((c: any) => !c.edited) && ev.total_final === ev.final_result.total_after_penalty);
  check('release: the concern window starts (7 days)', ev?.window_s === 7 * 86400, String(ev?.window_s));
  const notif = await one(`select title, link, type from public.notifications where user_id = $1 and link = $2`, [s1, `/student/submissions/${ids.harish}`]);
  check('release: notification "Result released: <assignment>" for the student', notif?.title === `Result released: ${a.title}` && notif.type === 'result_released', JSON.stringify(notif));
  const evAfter = await call(st1, 'GET', `/submissions/${ids.harish}/events`);
  check('release: a "released" event, and the pipeline status is released', evAfter.json?.status === 'released' && evAfter.json.events.some((e: any) => e.stage === 'released'));

  // Student result (before the deadline).
  const r1 = await call(st1, 'GET', `/student/submissions/${ids.harish}`);
  const res = r1.json?.result;
  check('after release: the student gets the result', r1.status === 200 && !!res && res.criteria.length === rubric.length && res.total_after_penalty === ev.total_final);
  check('result: badge "Verified · 2 queries run", released by Prof. Neha Rao, not marked as reviewed', res?.badge_label === 'Verified · 2 queries run' && res.released_by_name === 'Prof. Neha Rao' && res.reviewed === false, `${res?.badge_label} ${res?.released_by_name}`);
  check('result: Done well and Improve next come through', res?.strengths?.[0]?.startsWith('Clean joins') && res.improvements.length === 1 && res.improvements[0].includes('after the deadline'));
  check('result: Q1 ✓ / Q2 ✗ chips and the student\'s own output', res?.sql?.results?.[0]?.status === 'match' && res.sql.results[1].status === 'mismatch' && res.sql.results[1].got_preview?.rows?.[0]?.[0] === 'wrong');
  check('before the deadline: the expected rows are hidden everywhere in the response (rows, reasons, feedback)', res?.sql?.expected_visible === false && res.sql.results[1].expected_preview === null && !r1.text.includes(SECRET) && res.criteria[0].reason.includes('after the deadline'));
  // Audit P0-3: the WHOLE student JSON (evidence tooltips, chips, events included), not only the reasons.
  const ev1 = await call(st1, 'GET', `/submissions/${ids.harish}/events`);
  const all = r1.text + ev1.text;
  check('before the deadline: no expected value anywhere in the student JSON (result + events)',
    !all.includes(SECRET) && !/4970|4,970/.test(noIds(all)) && res.criteria[0].evidence[0].quote.includes('after the deadline'), all.match(/.{40}(?:4970|4,970|SECRET).{20}/)?.[0] ?? '');
  check('redaction reads cleanly: no "₹the expected value", no doubled phrase',
    !/₹\s?the expected|the expected value|\ba the\b|\bthe the\b|\(shown after the deadline\)/.test(all), res.criteria[0].evidence[0].quote);
  check('cohort average hidden with fewer than 5 released results', res?.cohort_average === null);
  check('no confidence or internal AI fields reach the student', !/"confidence"|ai_result|confidence_reasons|"flags"/.test(r1.text));

  // Another student, another faculty member.
  check('another student: 404 on this result', (await call(st3, 'GET', `/student/submissions/${ids.harish}`)).status === 404);
  check('a faculty member of another cohort: 404 on release', (await call(fb, 'POST', `/faculty/review/${ids.low}/release`, { version: 0 })).status === 404);

  // Riya: faculty edits one criterion with a note, then releases (single).
  const m = rubric.map((c, i) => ({ criterion_id: c.id, marks: i === 0 ? c.max_marks - 2 : c.max_marks - 1, note: i === 0 ? 'Q2 misses the 2024 filter.' : '' }));
  const saved = await call(fa, 'PUT', `/faculty/review/${ids.riya}`, { version: 0, criteria: m, note_to_student: 'Recheck date filters next time.' });
  check('review saved before release', saved.status === 200 && saved.json.version === 1);
  const prevR = await call(fa, 'GET', `/faculty/review/assignments/${a.id}/release?mode=reviewed`);
  check('bulk preview "reviewed": exactly the reviewed one', prevR.json?.count === 1 && prevR.json.ids[0] === ids.riya);
  check('release with a stale version → 409', (await call(fa, 'POST', `/faculty/review/${ids.riya}/release`, { version: 0 })).status === 409);
  const rel = await call(fa, 'POST', `/faculty/review/${ids.riya}/release`, { version: 1 });
  check('single release → 200 released', rel.status === 200 && rel.json.status === 'released', rel.text.slice(0, 160));
  const rr = (await call(st3, 'GET', `/student/submissions/${ids.riya}`)).json?.result;
  check('edited criterion: "Adjusted by your faculty" with the faculty note; others not adjusted', rr?.criteria[0].adjusted === true && rr.criteria[0].faculty_note === 'Q2 misses the 2024 filter.' && rr.criteria.slice(1).every((c: any) => !c.adjusted && !c.faculty_note));
  check('reviewed result: "reviewed" true and the note to the student', rr?.reviewed === true && rr.note_to_student === 'Recheck date filters next time.');

  // After release: no direct edits, no second release.
  check('released: a second release → 409', (await call(fa, 'POST', `/faculty/review/${ids.riya}/release`, { version: 1 })).status === 409);
  check('released: saving marks directly → 409 (changes go through concerns)', (await call(fa, 'PUT', `/faculty/review/${ids.riya}`, { version: 1, criteria: m, note_to_student: '' })).status === 409);

  // Round 3 P1-4: Edit marks → Save (draft) → Re-release. The student sees the old result until the re-release.
  const m2 = m.map((c, i) => (i === 0 ? { ...c, marks: c.marks + 1, note: 'Rechecked: the filter is there.' } : c));
  check('re-release: a stale version → 409', (await call(fa, 'POST', `/faculty/review/${ids.riya}/rerelease`, { version: 0, criteria: m2, note_to_student: 'x' })).status === 409);
  check('re-release: an unreleased submission → 409', (await call(fa, 'POST', `/faculty/review/${ids.low}/rerelease`, { version: 0, criteria: m2, note_to_student: '' })).status === 409);
  const draftR = await call(fa, 'PUT', `/faculty/review/${ids.riya}/draft`, { base_version: 1, criteria: m2, note_to_student: 'Updated note.' });
  const stillOld = (await call(st3, 'GET', `/student/submissions/${ids.riya}`)).json?.result;
  check('re-release: after Save the student still sees the released marks', draftR.status === 200 && stillOld?.criteria[0].marks === m[0].marks, String(stillOld?.criteria[0].marks));
  const rer = await call(fa, 'POST', `/faculty/review/${ids.riya}/rerelease`, { version: 1, criteria: m2, note_to_student: 'Updated note.' });
  const nu = (await call(st3, 'GET', `/student/submissions/${ids.riya}`)).json?.result;
  check('re-release: 200, the student sees the new mark and note, status stays released', rer.status === 200 && nu?.criteria[0].marks === m2[0].marks && nu.note_to_student === 'Updated note.' && nu.criteria[0].faculty_note === 'Rechecked: the filter is there.', `${rer.status} ${nu?.criteria[0].marks}`);
  const ovr = await one(`select count(*)::int as n from public.overrides o join public.evaluations e on e.id = o.evaluation_id where e.submission_id = $1 and o.final_marks = $2`, [ids.riya, m2[0].marks]);
  const nt = await one(`select title from public.notifications where link = $1 order by created_at desc limit 1`, [`/student/submissions/${ids.riya}`]);
  check('re-release: an override row for the moved mark and a "Result updated" notification', ovr.n === 1 && nt?.title === `Result updated: ${a.title}`, `${ovr.n} ${nt?.title}`);
  // Round 4: the original release time stays (the concern window counts from it); the update is shown apart.
  const fr = (await call(fa, 'GET', `/faculty/review/${ids.riya}`)).json?.review;
  check('re-release: released_at unchanged, rereleased_at set and later, faculty and student both get it',
    fr?.released_at === rel.json?.released_at && !!fr?.rereleased_at && Date.parse(fr.rereleased_at) >= Date.parse(fr.released_at) && nu?.rereleased_at === fr.rereleased_at && !!fr.rereleased_by_name,
    JSON.stringify({ released_at: fr?.released_at, before: rel.json?.released_at, rereleased_at: fr?.rereleased_at, student: nu?.rereleased_at }));

  // Audit P0-3b: "Release after the deadline" schedules; the worker releases at the deadline.
  const sch = await call(fa, 'POST', `/faculty/review/${ids.medium}/release`, { version: 0, when: 'after_deadline' });
  check('release after the deadline: scheduled, not released', sch.status === 200 && sch.json?.status === 'scheduled' && !!sch.json.release_at, sch.text.slice(0, 200));
  check('scheduled: the student still sees no result', (await one(`select status from public.submissions where id = $1`, [ids.medium])).status === 'ai_draft_ready');
  const q = await call(fa, 'GET', `/faculty/review/assignments/${a.id}/queue`);
  check('scheduled: the queue shows it as done (release_at), not left to review', !!q.json?.items?.find((i: any) => i.id === ids.medium)?.release_at);
  check('scheduled: cancel works, then nothing to cancel → 409',
    (await call(fa, 'DELETE', `/faculty/review/${ids.medium}/scheduled-release`)).status === 200 && (await call(fa, 'DELETE', `/faculty/review/${ids.medium}/scheduled-release`)).status === 409);
  await call(fa, 'POST', `/faculty/review/${ids.medium}/release`, { version: 0, when: 'after_deadline' });
  await pool.query(`update public.evaluations set release_at = now() - interval '1 minute' where submission_id = $1`, [ids.medium]);
  const n = await releaseDue();
  const relMed = await one(`select e.released_at, e.release_at, s.status from public.evaluations e join public.submissions s on s.id = e.submission_id where s.id = $1`, [ids.medium]);
  check('at the deadline the worker releases it (same release: status, event, notification)', n >= 1 && relMed.status === 'released' && !!relMed.released_at && relMed.release_at === null, JSON.stringify(relMed));

  // Cohort average from 5 released results (single releases of the rest, including the flagged one after review by eye).
  for (const id of [ids.flagged, ids.low, ids.medium]) await call(fa, 'POST', `/faculty/review/${id}/release`, { version: 0 });
  const r5 = (await call(st1, 'GET', `/student/submissions/${ids.harish}`)).json?.result;
  const avg = (await one(`select avg(e.total_final)::float as a from public.evaluations e join public.submissions s on s.id = e.submission_id where s.assignment_id = $1`, [a.id])).a;
  check('cohort average shown once 5 results are released', r5?.cohort_average === Math.round(avg * 10) / 10, `${r5?.cohort_average} vs ${avg}`);

  // After the deadline: the expected rows open.
  await pool.query(`update public.assignments set deadline = now() - interval '1 hour' where id = $1`, [a.id]);
  const r2 = await call(st1, 'GET', `/student/submissions/${ids.harish}`);
  check('after the deadline: expected rows, the full summary and the full reasons are shown', r2.json?.result?.sql?.expected_visible === true && r2.json.result.sql.results[1].expected_preview?.rows?.[0]?.[0] === SECRET && r2.json.result.criteria[0].reason.includes(SECRET));

  const list = await call(st1, 'GET', '/student/results');
  check('Results page: the released result is listed with its score', list.json?.results?.some((x: any) => x.submission_id === ids.harish && x.total === ev.total_final));
  const home = await call(st1, 'GET', '/student/assignments');
  check('student home: results released and average score count it', home.json?.stats?.results_released >= 1 && home.json.stats.average_pct !== null);
}

async function main() {
  try {
    console.log('— Bulk release rules');
    units();
    console.log('— API');
    await api();
  } finally {
    if (created.length) await (await import('./testCleanup.js')).deleteTestAssignments(created);
    await pool.end();
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll release checks passed');
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
