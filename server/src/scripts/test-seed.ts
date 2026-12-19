// Step 26 checks: the full demo seed. Idempotent counts, no AI calls on reset, data on every demo account's
// main screens (API level), POSITIVE_ONLY_NAMES, evidence that points at real content, the "Demo data" badge,
// real data left alone, and the reset time.
// Run: npm run test:seed -w server [-- http://localhost:4011]   (needs a test server: AI_MOCK=1 WORKER_ENABLED=true JOB_QUEUE=test)

// Count every request to the AI provider made in this process (the reset runs here, in-process).
let aiCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (/anthropic\.com/i.test(url)) aiCalls++;
  return realFetch(input, init);
}) as typeof fetch;

const { env } = await import('../env.js');
const { pool } = await import('../lib/db.js');
const { createClient } = await import('@supabase/supabase-js');
const { resetDemoData } = await import('../seed/seed.js');
const { positiveOnlyProblems, DEMO_FILES_PREFIX } = await import('../seed/replay.js');
const { POSITIVE_ONLY_NAMES } = await import('../seed/data.js');
const { dataSource } = await import('../lib/analytics.js');
const { SUBMISSION_BUCKET, listUnder, removeFrom, uploadTo } = await import('../lib/storage.js');
const { supabaseAdmin } = await import('../lib/supabase.js');

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');
let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}
const one = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0];

/** Row counts of everything the demo seed makes. */
async function counts() {
  const r = await one(`
    with da as (select id from public.assignments where is_demo),
         ds as (select id from public.submissions where assignment_id in (select id from da))
    select (select count(*) from public.profiles where is_demo)::int as profiles,
           (select count(*) from public.cohorts where is_demo)::int as cohorts,
           (select count(*) from da)::int as assignments,
           (select count(*) from public.rubric_criteria where assignment_id in (select id from da))::int as criteria,
           (select count(*) from ds)::int as submissions,
           (select count(*) from public.submissions where id in (select id from ds) and status = 'released')::int as released,
           (select count(*) from public.evidence_bundles where submission_id in (select id from ds))::int as bundles,
           (select count(*) from public.evaluations where submission_id in (select id from ds))::int as evaluations,
           (select count(*) from public.evaluation_events where submission_id in (select id from ds))::int as events,
           (select count(*) from public.overrides o join public.evaluations e on e.id = o.evaluation_id where e.submission_id in (select id from ds))::int as overrides,
           (select count(*) from public.concerns c join public.evaluations e on e.id = c.evaluation_id where e.submission_id in (select id from ds))::int as concerns,
           (select count(*) from public.notifications where user_id in (select id from public.profiles where is_demo))::int as notifications,
           (select count(*) from public.jobs where submission_id in (select id from ds))::int as jobs`);
  return { ...r, demo_files: (await listUnder(SUBMISSION_BUCKET, DEMO_FILES_PREFIX)).length };
}

function units() {
  check('data source: all demo cohorts → "demo" (badge shown)', dataSource([true, true]) === 'demo');
  check('data source: real cohorts → "real" (no badge)', dataSource([false, false]) === 'real');
  check('data source: both → "mixed"; none → "none"', dataSource([true, false]) === 'mixed' && dataSource([]) === 'none');
}

async function main() {
  units();
  const health = await fetch(`${API}/api/health`).then((r) => r.ok).catch(() => false);
  if (!health) {
    failures++;
    console.log(`FAIL  needs a running server at ${API}`);
    return;
  }

  // ---- Real data that the reset must never touch: a real cohort and a file outside demo/.
  const realCohort = (await one(`insert into public.cohorts (name, domain, program, start_date, is_demo, is_test) values ('[test-seed] Real cohort', 'DA', 'ioi', now(), false, false) returning id`)).id;
  const realFile = `test-seed-real/${realCohort}/keep.txt`;
  await uploadTo(SUBMISSION_BUCKET, realFile, Buffer.from('real data'), 'text/plain', true);

  try {
    // ---- Two resets: same counts, no AI calls, fast.
    const before = aiCalls;
    const r1 = await resetDemoData();
    const c1 = await counts();
    const r2 = await resetDemoData();
    const c2 = await counts();
    check('reset makes 0 AI calls (two resets)', aiCalls === before, `${aiCalls - before} calls`);
    check('no jobs queued for the replayed submissions (nothing re-runs the pipeline)', c2.jobs === 0, `${c2.jobs}`);
    const diff = Object.keys(c1).filter((k) => (c1 as any)[k] !== (c2 as any)[k]);
    check('seed is idempotent: the same counts after a second reset', diff.length === 0, diff.length ? diff.map((k) => `${k} ${(c1 as any)[k]}→${(c2 as any)[k]}`).join(', ') : JSON.stringify(c2));
    check('reset finishes within 30 seconds', r1.ms < 30_000 && r2.ms < 30_000, `${r1.ms} ms, ${r2.ms} ms`);
    check('reset summary has the counts the admin sees (cohorts, students, submissions)', r2.cohorts === 4 && r2.students >= 50 && r2.story.submissions === c2.submissions, `${r2.cohorts} cohorts, ${r2.students} students, ${r2.story.submissions} submissions`);
    check('seed volume: 4 cohorts, 8 assignments, 100+ submissions, releases, overrides, 3 concerns',
      c2.cohorts === 4 && c2.assignments === 8 && c2.submissions >= 100 && c2.released >= 60 && c2.overrides >= 20 && c2.concerns === 3, JSON.stringify(c2));
    const overrideShare = (await one(`
      select count(*) filter (where (c->>'edited')::boolean and o.criterion_id is not null)::float / nullif(count(*), 0) as share
        from public.evaluations e join public.submissions s on s.id = e.submission_id join public.assignments a on a.id = s.assignment_id
        cross join lateral jsonb_array_elements(e.final_result->'criteria') c
        left join public.overrides o on o.evaluation_id = e.id and o.criterion_id::text = c->>'criterion_id' and o.source = 'review'
       where a.is_demo and e.released_at is not null`)).share as number;
    check('faculty changed about 15% of released criteria (each with an override row)', overrideShare > 0.08 && overrideShare < 0.25, `${Math.round(overrideShare * 100)}%`);

    // ---- Real data untouched.
    check('a real cohort survives the reset', !!(await one(`select 1 from public.cohorts where id = $1`, [realCohort])));
    const { data: still } = await supabaseAdmin.storage.from(SUBMISSION_BUCKET).list(`test-seed-real/${realCohort}`);
    check('a real stored file survives the reset', !!still?.some((f) => f.name === 'keep.txt'));
    check('replayed files live under demo/ only', (await one(`
      select count(*)::int as n from public.submissions s join public.assignments a on a.id = s.assignment_id
       cross join lateral jsonb_array_elements(s.file_paths) f where a.is_demo and f->>'path' not like 'demo/%'`)).n === 0);

    // ---- Placeholders and ids filled in; every criterion id belongs to the assignment's rubric.
    const leftovers = await one(`
      select count(*)::int as n from public.submissions s join public.assignments a on a.id = s.assignment_id
        left join public.evidence_bundles b on b.submission_id = s.id left join public.evaluations e on e.submission_id = s.id
       where a.is_demo and (s::text like '%{{%' or coalesce(b.bundle::text, '') like '%{{%' or coalesce(e.ai_result::text, '') like '%{{%'
                            or coalesce(e.final_result::text, '') like '%{{%')`);
    check('no fixture placeholders left in submissions, bundles or results', leftovers.n === 0, `${leftovers.n}`);
    const strays = await one(`
      select count(*)::int as n from public.evaluations e join public.submissions s on s.id = e.submission_id
        join public.assignments a on a.id = s.assignment_id
        cross join lateral jsonb_array_elements(e.ai_result->'criteria') c
       where a.is_demo and not exists (select 1 from public.rubric_criteria r where r.assignment_id = a.id and r.id::text = c->>'criterion_id')`);
    check('every AI criterion points at a rubric criterion of its own assignment', strays.n === 0, `${strays.n}`);

    const notes = await one(`
      select count(*)::int as n from public.overrides o join public.evaluations e on e.id = o.evaluation_id
        join public.submissions s on s.id = e.submission_id join public.assignments a on a.id = s.assignment_id
       where a.is_demo and o.faculty_note ilike '%half a mark%' and abs(o.final_marks - o.ai_marks) <> 0.5`);
    check('faculty notes name the amount they changed ("half a mark" only on a 0.5 change)', notes.n === 0, `${notes.n}`);
    await evidenceChecks();
    await positiveChecks();
    await screenChecks();
  } finally {
    await pool.query(`delete from public.cohorts where id = $1`, [realCohort]);
    await removeFrom(SUBMISSION_BUCKET, [realFile]);
  }
}

/** Evidence cites things that exist in the replayed content: files and line ranges, cells, sheets, pages, questions. */
async function evidenceChecks() {
  const { rows } = await pool.query(`
    select s.type, s.sql_answers, b.bundle, b.checks, e.ai_result from public.submissions s join public.assignments a on a.id = s.assignment_id
      join public.evaluations e on e.submission_id = s.id left join public.evidence_bundles b on b.submission_id = s.id where a.is_demo`);
  let refs = 0;
  const bad: string[] = [];
  for (const r of rows) {
    const b = r.bundle ?? {};
    const files = new Map<string, number>(((b.files ?? []) as { path: string; lines?: number }[]).map((f) => [f.path, f.lines ?? Infinity]));
    const cells = (b.cells ?? []).length;
    const sheets = new Set(((b.sheets ?? []) as { name: string }[]).map((s) => s.name));
    const labels = new Set(((r.sql_answers ?? []) as { label: string }[]).map((a) => a.label));
    for (const c of r.ai_result.criteria) {
      for (const ev of c.evidence as Record<string, any>[]) {
        refs++;
        if (ev.question && !labels.has(ev.question)) bad.push(`${r.type}: ${ev.question}`);
        if (ev.page && (ev.page < 1 || ev.page > (b.pages ?? 0))) bad.push(`${r.type}: page ${ev.page}`);
        if (ev.sheet && !sheets.has(ev.sheet)) bad.push(`${r.type}: sheet ${ev.sheet}`);
        if (ev.file && /^cell \d+$/.test(ev.file)) {
          if (Number(ev.file.slice(5)) > cells) bad.push(`${r.type}: ${ev.file}`);
        } else if (ev.file && files.size) {
          if (!files.has(ev.file)) bad.push(`${r.type}: ${ev.file}`);
          else if (ev.line_end && ev.line_end > files.get(ev.file)!) bad.push(`${r.type}: ${ev.file}:${ev.line_end}`);
        }
        // SQL quotes come from the student's own query text or from the verified result for that question.
        if (r.type === 'sql' && ev.quote && ev.question) {
          const q = ((r.sql_answers ?? []) as { label: string; query: string }[]).find((a) => a.label === ev.question)?.query ?? '';
          const result = JSON.stringify(((r.checks?.sql?.results ?? []) as { label: string }[]).find((x) => x.label === ev.question) ?? {});
          // JSON escapes (\n, \") go too: the runner's own error text ('column "x" does not exist') is quoted from JSON.
          const norm = (x: string) => x.replace(/\\n/g, ' ').replace(/[\s"'()\[\],\\]+/g, ' ').trim().toLowerCase();
          const quote = norm(String(ev.quote).replace(/(\.\.\.|…)\s*$/, ''));
          // An elided quote ("FROM orders o JOIN customers c ... GROUP BY") counts when every piece is in the query, in order.
          const pieces = String(ev.quote).split(/\.\.\.|…/).map(norm).filter(Boolean);
          const inOrder = (text: string) => { let at = 0; for (const p of pieces) { const i = text.indexOf(p, at); if (i < 0) return false; at = i + p.length; } return true; };
          if (!norm(q).includes(quote) && !norm(result).includes(quote) && !quoteParts(quote).every((p) => norm(result).includes(p)) && !inOrder(norm(q))) {
            bad.push(`sql quote not in ${ev.question}: ${ev.quote}`);
          }
        }
      }
    }
  }
  check('evidence points at real content (files + lines, cells, sheets, pages, questions, SQL quotes)', bad.length === 0 && refs > 200, bad.slice(0, 5).join('; ') || `${refs} references checked`);
}

/** "expected X, got Y": both halves must be in the verified result. */
function quoteParts(quote: string): string[] {
  return quote.split(/\b(?:expected|got)\b/).map((p) => p.trim()).filter((p) => p.length > 2);
}

async function positiveChecks() {
  check('POSITIVE_ONLY_NAMES: no negative role for real colleagues in the seeded data', (await positiveOnlyProblems(pool)).length === 0, (await positiveOnlyProblems(pool)).join('; '));
  // The guard really catches a broken rule (made inside a transaction that is rolled back).
  const db = await pool.connect();
  try {
    await db.query('begin');
    await db.query(`update public.submissions set is_late = true where student_id = (select id from public.profiles where email = 'student1@parakh.demo') and is_latest`);
    await db.query(`update public.evaluations set flags = '[{"type":"prompt_injection"}]' where submission_id in (
                      select id from public.submissions where student_id = (select id from public.profiles where email = 'student2@parakh.demo'))`);
    const problems = await positiveOnlyProblems(db);
    check('the guard catches a late or flagged real colleague (the seed would roll back)',
      problems.some((p) => p.startsWith('Harish Kumar: late')) && problems.some((p) => p.startsWith('Arman: flagged')), problems.slice(0, 3).join('; '));
  } finally {
    await db.query('rollback');
    db.release();
  }
  const negatives = await pool.query(`
    select p.name from public.profiles p join public.submissions s on s.student_id = p.id join public.evaluations e on e.submission_id = s.id
     where p.is_demo and e.flags @> '[{"type":"prompt_injection"}]'`);
  check('the prompt-injection flag belongs to Kabir Sethi (fictional)', negatives.rows.length === 1 && negatives.rows[0].name === 'Kabir Sethi', negatives.rows.map((r) => r.name).join(', '));
  check('real colleagues list is the one in data.ts', POSITIVE_ONLY_NAMES.includes('Harish Kumar') && POSITIVE_ONLY_NAMES.includes('Arman'));
}

async function screenChecks() {
  const token = async (email: string) => {
    const c = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
    const { data, error } = await c.auth.signInWithPassword({ email, password: env.DEMO_PASSWORD });
    if (error || !data.session) throw new Error(`sign-in ${email}: ${error?.message}`);
    return data.session.access_token;
  };
  const accounts = ['admin', 'faculty.a', 'faculty.b', 'student1', 'student2', 'student3', 'head.da', 'head.org'];
  const t = Object.fromEntries(await Promise.all(accounts.map(async (a) => [a, await token(`${a}@parakh.demo`)] as const)));
  const get = async (who: string, path: string) => {
    const r = await fetch(`${API}/api${path}`, { headers: { Authorization: `Bearer ${t[who]}` } });
    if (r.status !== 200) throw new Error(`${who} GET ${path} → ${r.status}`);
    return (await r.json()) as any;
  };

  // Every demo account: 2-4 unread notifications.
  for (const a of accounts) {
    const n = await get(a, '/notifications');
    check(`${a}: 2-4 unread notifications`, n.unread >= 2 && n.unread <= 4, `${n.unread} unread`);
  }

  // Admin
  const cohorts = await get('admin', '/admin/cohorts');
  check('admin: 4 demo cohorts with faculty and students', cohorts.length >= 4 && cohorts.filter((c: any) => c.is_demo).every((c: any) => c.student_count > 0 && c.faculty_count > 0));

  // Faculty A (Prof. Neha Rao): 8-12 to review, a low-confidence or flagged one first, 1 open concern, cohort progress.
  const fa = await get('faculty.a', '/faculty/assignments');
  const toReview = fa.reduce((s: number, a: any) => s + a.to_review, 0);
  check('Neha Rao: 8-12 submissions to review', toReview >= 8 && toReview <= 12, `${toReview}`);
  const nb = fa.find((a: any) => a.title === 'Customer churn prediction');
  const q1 = await get('faculty.a', `/faculty/review/assignments/${nb.id}/queue`);
  check('Neha Rao: the notebook queue starts with a manual-review, flagged or low-confidence submission',
    q1.items[0] && (q1.items[0].status === 'needs_manual_review' || q1.items[0].flags.length > 0 || q1.items[0].confidence === 'low'), `${q1.items[0]?.student_name} ${q1.items[0]?.status} ${q1.items[0]?.confidence}`);
  const concerns = await get('faculty.a', '/faculty/concerns/summary');
  check('Neha Rao: 1 open concern', concerns.open_count === 1, `${concerns.open_count}`);
  const glance = await get('faculty.a', '/faculty/cohorts-glance');
  const da = (glance.items ?? []).find((c: any) => /Analytics/.test(c.name));
  const progress = await get('faculty.a', `/cohorts/${da?.id ?? cohorts.find((c: any) => c.domain === 'DA' && c.is_demo).id}/progress`);
  check('Neha Rao: cohort progress grid is filled (students × assignments with scores)', progress.students?.length >= 10 && progress.assignments?.length >= 3,
    `${progress.students?.length} students, ${progress.assignments?.length} assignments`);

  // Faculty B (Adfar Rasheed): Kabir Sethi's flagged submission first in the FSD queue.
  const fb = await get('faculty.b', '/faculty/assignments');
  const fsd = fb.find((a: any) => a.title === 'Full-stack task manager (CRUD)');
  const q2 = await get('faculty.b', `/faculty/review/assignments/${fsd.id}/queue`);
  check('Adfar Rasheed: Kabir Sethi (prompt injection) is first in the FSD queue',
    q2.items[0]?.student_name === 'Kabir Sethi' && q2.items[0].flags.some((f: any) => f.type === 'prompt_injection'), q2.items[0]?.student_name);
  // Audit 14: varied marks, only 2-3 flagged (a partial match is a note, not a flag), Tanya's off-topic link at 0.
  // Counted among the work still waiting (the queue's default "To review" view); results the faculty already
  // reviewed and released may carry a flag they looked at.
  const blocking = q2.items.filter((i: any) => i.status !== 'released' && (i.flags ?? []).some((f: any) => f.type !== 'partial_match'));
  check('Adfar Rasheed: 2-3 flagged in the FSD queue', blocking.length >= 2 && blocking.length <= 3, blocking.map((i: any) => i.student_name).join(', '));
  const marks = new Set(q2.items.map((i: any) => i.total_ai).filter((t: any) => t !== null && t !== undefined));
  check('Adfar Rasheed: FSD queue marks vary (4+ distinct totals)', marks.size >= 4, [...marks].join(', '));
  const tanya = q2.items.find((i: any) => i.student_name === 'Tanya Kapoor');
  check('Tanya Kapoor (fictional): off-topic link scored 0 and flagged off-topic',
    !!tanya && Number(tanya.total_ai) === 0 && tanya.flags.some((f: any) => f.type === 'off_topic'), tanya ? `${tanya.total_ai}` : 'missing');

  // Harish Kumar: 3 released results (65-90%, none at 100%), two with the concern window open, one closed;
  // the SQL result with one question ✗ (its own questions, not the practice's); the SQL practice open and not submitted.
  const s1 = await get('student1', '/student/assignments');
  const joins = s1.assignments.find((a: any) => a.title === 'Joins and GROUP BY practice');
  check('Harish Kumar: "Joins and GROUP BY practice" is open and not submitted', !!joins && !joins.latest && !joins.closed);
  const res1 = await get('student1', '/student/results');
  const pcts = res1.results.map((r: any) => (r.total / r.max_total) * 100);
  check('Harish Kumar: 3 released results between 65% and 90% (none at 100%)',
    res1.results.length === 3 && pcts.every((p: number) => p >= 65 && p <= 90), pcts.map((p: number) => Math.round(p)).join(', '));
  const details1 = await Promise.all(res1.results.map((r: any) => get('student1', `/student/submissions/${r.submission_id}`)));
  const openWindows = details1.filter((d: any) => d.result?.concerns_open).length;
  check('Harish Kumar: 2 results with the concern window open, 1 closed', openWindows === 2 && details1.length - openWindows === 1, `${openWindows} open`);
  const sqlRes = details1.find((d: any) => d.result?.sql);
  const failed = (sqlRes?.result.sql.results ?? []).filter((r: any) => r.status !== 'match').map((r: any) => r.label);
  check('Harish Kumar: SQL result about 6.5-8/10 with one question ✗ and "Improve next"',
    !!sqlRes && failed.length === 1 && sqlRes.result.total / sqlRes.result.max_total >= 0.65 && sqlRes.result.total / sqlRes.result.max_total <= 0.8 && sqlRes.result.improvements.length > 0,
    sqlRes ? `${sqlRes.result.total}/${sqlRes.result.max_total}, ✗ ${failed.join(', ')}` : 'no SQL result');
  // The released check-in must not hand out the open practice's answers (expected rows show after its deadline).
  const sqlAssignmentQs = async (id: string) => ((await get('student1', `/student/assignments/${id}`)).questions ?? []).map((q: any) => q.prompt);
  const checkinQs = await sqlAssignmentQs(sqlRes?.assignment_id ?? sqlRes?.submission?.assignment_id ?? res1.results.find((r: any) => r.submission_type === 'sql')?.assignment_id);
  const practiceQs = await sqlAssignmentQs(joins.id);
  check('SQL check-in asks different questions from the open practice (no answer leak)',
    checkinQs.length === 5 && practiceQs.length === 5 && checkinQs.every((q: string) => !practiceQs.includes(q)), `${checkinQs.length} vs ${practiceQs.length}`);
  check('Harish Kumar: the Excel result keeps the typed-number point',
    details1.some((d: any) => (d.result?.checks ?? []).some((c: any) => /typed/i.test(`${c.label} ${c.detail}`) && c.status !== 'pass')));
  check('Harish Kumar: no random faculty edits on his results', details1.every((d: any) => d.result.criteria.every((c: any) => !c.adjusted)));
  // A judge may release a held draft: it must stay inside the same 65-90% band (no 100% for a real colleague).
  const held = (await pool.query(`
    select a.title, e.total_ai, (select sum((c->>'max_marks')::numeric) from jsonb_array_elements(e.ai_result->'criteria') c) as max
      from public.evaluations e join public.submissions s on s.id = e.submission_id join public.assignments a on a.id = s.assignment_id
      join public.profiles p on p.id = s.student_id
     where a.is_demo and p.name in ('Harish Kumar', 'Arman') and s.is_latest and e.released_at is null and e.total_ai is not null`)).rows;
  check('Harish Kumar and Arman: drafts waiting for review are also 65-90% (safe if a judge releases them)',
    held.every((h: any) => Number(h.total_ai) / Number(h.max) >= 0.65 && Number(h.total_ai) / Number(h.max) <= 0.9),
    held.map((h: any) => `${h.title} ${h.total_ai}/${h.max}`).join('; '));
  const res2 = await get('student2', '/student/results');
  check('Arman: released results between 65% and 90% (same rule as Harish)', res2.results.length >= 1 && res2.results.every((r: any) => r.total / r.max_total >= 0.65 && r.total / r.max_total <= 0.9),
    res2.results.map((r: any) => Math.round((r.total / r.max_total) * 100)).join(', '));
  const res3 = await get('student3', '/student/results');
  check('Riya Sharma: has released results', res3.results.length >= 1);

  // Heads
  const org = await get('head.org', '/head/overview?days=30');
  const k = org.kpis;
  check('Himanshu (org head): all 6 KPI cards have data',
    k.assignments > 0 && k.submissions > 0 && k.pending_review > 0 && k.late_or_missing > 0 && k.average !== null && k.concerns_total > 0, JSON.stringify(k));
  check('Himanshu: trend arrows have a previous period', Object.keys(org.trends).length >= 3, Object.keys(org.trends).join(', '));
  const statuses = org.cohorts.map((c: any) => c.status).sort();
  check('Himanshu: one cohort at risk, one on watch, the rest on track', statuses.filter((s: string) => s === 'at_risk').length === 1 && statuses.filter((s: string) => s === 'watch').length === 1 && statuses.filter((s: string) => s === 'on_track').length === 2, statuses.join(', '));
  check('Himanshu: heatmap, histogram and at-risk students are filled', org.heatmap.cells.length >= 8 && org.distribution.total >= 20 && org.at_risk.total >= 2 && org.at_risk.total <= 4, `${org.heatmap.cells.length} cells, ${org.distribution.total} results, ${org.at_risk.total} at risk`);
  check('Himanshu: at-risk students are fictional, each with a reason', org.at_risk.top.every((s: any) => !POSITIVE_ONLY_NAMES.includes(s.name) && s.reasons.length > 0), org.at_risk.top.map((s: any) => `${s.name}: ${s.reasons}`).join('; '));
  check('Himanshu: AI accuracy card has enough data', org.accuracy.enough && org.accuracy.kept_pct > 60 && org.accuracy.kept_pct < 100, `${org.accuracy.kept_pct}% kept`);
  const org90 = await get('head.org', '/head/overview?days=90');
  const avgs = [...org.cohorts, ...org90.cohorts].map((c: any) => c.average);
  check('every cohort average is 65-85% (30 and 90 days)', avgs.every((v: any) => v !== null && v >= 65 && v <= 85), [...org.cohorts, ...org90.cohorts].map((c: any) => `${c.name} ${c.average}`).join(', '));
  check('accuracy card: demo data is labelled "demo" for the badge', org.scope.data === 'demo');
  const daHead = await get('head.da', '/head/overview?days=30');
  check('Meera Krishnan (DA head): only DA cohorts, with data', daHead.cohorts.length >= 1 && daHead.cohorts.every((c: any) => c.domain === 'DA') && daHead.kpis.average !== null && daHead.distribution.total > 0);
}

try {
  await main();
} catch (e) {
  failures++;
  console.log(`FAIL  ${(e as Error).message}`);
}
await pool.end();
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll seed checks passed.');
process.exitCode = failures ? 1 : 0;
