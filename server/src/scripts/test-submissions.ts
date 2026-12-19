// Step 11 checks: student assignment list, quick checks and submit.
// Run: npm run test:submissions -w server [-- http://localhost:4000]
// Needs the API running. Creates its own demo assignments (straight in the database, so deadlines can be
// in the past) and removes them, their submissions and files at the end. Uses GitHub (GITHUB_TOKEN) for repo checks.
import { deleteTestAssignments } from './testCleanup.js';
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { env } from '../env.js';
import { pool } from '../lib/db.js';
import { findTemplate } from '../assignments/templates.js';
import { latePenalty } from '../submissions/checks.js';
import { repoLookupError, parseRepoUrl } from '../submissions/github.js';
import { SUBMISSION_BUCKET, removeFrom } from '../lib/storage.js';

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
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

function as(token: string) {
  const json = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${API}/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const form = async (path: string, fields: Record<string, string>, files: { name: string; type: string; bytes: Buffer }[] = []) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    for (const f of files) fd.append('files', new Blob([new Uint8Array(f.bytes)], { type: f.type }), f.name);
    const res = await fetch(`${API}/api${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  return { json, form };
}

const created: string[] = [];

/** A demo assignment for IOI DA, made from a template, written straight to the database. */
async function makeAssignment(templateId: string, opts: { deadlineMs: number; policy?: 'allow' | 'hard'; pct?: number; status?: 'published' | 'draft' }) {
  const t = findTemplate(templateId)!.draft;
  const fa = (await pool.query(`select id from public.profiles where email = 'faculty.a@parakh.demo'`)).rows[0].id;
  const cohort = (await pool.query(`select id from public.cohorts where is_demo and domain = 'DA' order by start_date limit 1`)).rows[0].id;
  const status = opts.status ?? 'published';
  const draft = { ...t, origin: { source: 'template', template_id: templateId } };
  const { rows } = await pool.query(
    `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks,
        status, deadline, late_policy, late_penalty_pct_per_day, sql_schema, sql_seed, type_config, published_at, is_demo)
     values ($1, $2, $3, $4, $5, 'template', $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, true) returning id`,
    [
      fa, `[test] ${t.title}`, t.problem_statement, t.domain, t.submission_type, draft, t.total_marks, status,
      new Date(Date.now() + opts.deadlineMs).toISOString(), opts.policy ?? 'allow', opts.pct ?? 10,
      t.submission_type === 'sql' ? t.sql_schema : null, t.submission_type === 'sql' ? t.sql_seed : null,
      { type_notes: t.type_notes, questions: t.submission_type === 'sql' ? [] : t.questions.map((q, i) => ({ label: `Q${i + 1}`, prompt: q.prompt })) },
      status === 'published' ? new Date().toISOString() : null,
    ],
  );
  const id = rows[0].id as string;
  created.push(id);
  for (const [i, c] of t.rubric.entries()) {
    await pool.query(`insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position) values ($1,$2,$3,$4,$5,$6)`, [id, c.name, c.description, c.max_marks, JSON.stringify(c.levels), i]);
  }
  if (t.submission_type === 'sql') {
    for (const [i, q] of t.questions.entries()) {
      await pool.query(`insert into public.sql_questions (assignment_id, label, prompt, reference_query, order_matters, position) values ($1,$2,$3,$4,$5,$6)`, [id, `Q${i + 1}`, q.prompt, q.reference_query, q.order_matters, i]);
    }
  }
  if (status === 'published') await pool.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [id, cohort]);
  return id;
}

function unitChecks() {
  const d = new Date('2026-01-10T18:00:00Z');
  const at = (mins: number) => new Date(d.getTime() + mins * 60_000);
  check('late penalty: on time = 0%', latePenalty(at(0), d, 10).pct === 0 && !latePenalty(at(0), d, 10).isLate);
  check('late penalty: 1 minute late = day 1 = 10%', latePenalty(at(1), d, 10).pct === 10);
  check('late penalty: 24h + 1 minute late = 2 days = 20%', latePenalty(at(24 * 60 + 1), d, 10).pct === 20);
  check('late penalty: capped at 100%', latePenalty(at(60 * 24 * 30), d, 10).pct === 100);
  check('repo: private repo gives a clear error', /private/.test(repoLookupError(200, { private: true }) ?? ''));
  check('repo: missing repo gives a clear error', /couldn't find/.test(repoLookupError(404, null) ?? ''));
  check('repo: public repo passes', repoLookupError(200, { private: false }) === null);
  const sub = parseRepoUrl('https://github.com/acme/shop.git/tree/main/server/api');
  check('repo: /tree/<branch>/<subfolder> links are understood', sub?.repo === 'shop' && sub.branch === 'main' && sub.path === 'server/api', JSON.stringify(sub));
  check('repo: non-GitHub links are rejected', parseRepoUrl('https://gitlab.com/a/b') === null);
}

async function apiChecks() {
  const s1 = as(await tokenFor('student1@parakh.demo')); // IOI DA + DS
  const s2 = as(await tokenFor('student2@parakh.demo')); // FSD + GenAI
  const fa = as(await tokenFor('faculty.a@parakh.demo'));
  const fb = as(await tokenFor('faculty.b@parakh.demo'));
  const DAY = 86_400_000;

  const open = await makeAssignment('sql-joins-groupby', { deadlineMs: 2 * DAY });
  const hard = await makeAssignment('sql-joins-groupby', { deadlineMs: -2 * 3600_000, policy: 'hard' });
  const late = await makeAssignment('sql-joins-groupby', { deadlineMs: -30 * 3600_000, policy: 'allow', pct: 10 });
  const draft = await makeAssignment('sql-joins-groupby', { deadlineMs: 2 * DAY, status: 'draft' });
  const excel = await makeAssignment('excel-sales-dashboard', { deadlineMs: 2 * DAY });
  const repo = await makeAssignment('github-fsd-crud', { deadlineMs: 2 * DAY });

  const good = findTemplate('sql-joins-groupby')!.samples!.good.sql_answers!;
  const sqlFields = (answers: string[]) => ({ sql_answers: JSON.stringify(answers) });

  // Access
  const other = await s2.form(`/student/assignments/${open}/submissions`, sqlFields(good));
  check("student from another cohort can't submit (403)", other.status === 403, other.body.error);
  const otherView = await s2.json('GET', `/student/assignments/${open}`);
  check("student from another cohort can't open it (403)", otherView.status === 403);
  const onDraft = await s1.form(`/student/assignments/${draft}/submissions`, sqlFields(good));
  check("can't submit to a draft assignment (403)", onDraft.status === 403, onDraft.body.error);
  const facultyTry = await fa.json('GET', '/student/assignments');
  check('faculty cannot use the student API (403)', facultyTry.status === 403);

  // List
  const list = await s1.json('GET', '/student/assignments');
  const ids = (list.body.assignments ?? []).map((a: any) => a.id);
  check('list: only published assignments of my cohorts', ids.includes(open) && !ids.includes(draft), `${ids.length} listed`);
  const deadlines = (list.body.assignments ?? []).map((a: any) => new Date(a.deadline).getTime());
  check('list: sorted by deadline', deadlines.every((t: number, i: number) => i === 0 || t >= deadlines[i - 1]));
  check('list: hard deadline passed = closed', list.body.assignments?.find((a: any) => a.id === hard)?.closed === true);
  const s2list = await s2.json('GET', '/student/assignments');
  check("list: another cohort's student doesn't see it", !(s2list.body.assignments ?? []).some((a: any) => a.id === open));

  // Audit P1-12: size limits are known up front and enforced by the server too.
  const exDetail = await s1.json('GET', `/student/assignments/${excel}`);
  check('detail: the size limit per file type is sent with the form', exDetail.body.accepts?.max_bytes?.xlsx === 10 * 1024 * 1024, JSON.stringify(exDetail.body.accepts));
  const big = { name: 'huge.xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: Buffer.alloc(12 * 1024 * 1024, 1) };
  const bigCheck = await s1.form(`/student/assignments/${excel}/check`, {}, [big]);
  const bigSubmit = await s1.form(`/student/assignments/${excel}/submissions`, {}, [big]);
  check('a 12 MB file is refused by the server (413 on check and on submit)', bigCheck.status === 413 && bigSubmit.status === 413 && /10 MB/.test(bigSubmit.body.error), `${bigCheck.status} ${bigSubmit.status} ${bigSubmit.body.error}`);

  // Detail: no reference queries or expected output
  const detail = await s1.json('GET', `/student/assignments/${open}`);
  const raw = JSON.stringify(detail.body);
  check('detail: questions, rubric and tables shown', detail.body.questions?.length === 5 && detail.body.rubric?.length === 4 && detail.body.tables?.length === 3);
  check('detail: no reference query or expected output leaks', !raw.includes('reference_query') && !raw.includes('SUM(o.amount) AS total_revenue') && !raw.includes('expected'));

  // Run
  const run = await s1.json('POST', `/student/assignments/${open}/run-sql`, { query: 'SELECT region_name FROM regions ORDER BY region_id' });
  check('run: returns only my own output', run.body.ok === true && run.body.row_count === 4 && run.body.columns?.[0] === 'region_name' && !('expected' in run.body));
  const runBad = await s1.json('POST', `/student/assignments/${open}/run-sql`, { query: 'SELECT 1; DROP TABLE orders' });
  check('run: multiple statements rejected', runBad.body.ok === false && /one statement/i.test(runBad.body.error), runBad.body.error);

  // SQL blocking checks
  const empty = await s1.form(`/student/assignments/${open}/submissions`, sqlFields([good[0], '', good[2], good[3], good[4]]));
  check('empty SQL answer blocks submit (422)', empty.status === 422 && /Q2 has no answer/.test(empty.body.error), empty.body.error);
  const multi = await s1.form(`/student/assignments/${open}/submissions`, sqlFields([good[0], good[1], 'SELECT 1; SELECT 2', good[3], good[4]]));
  check('multiple statements in one answer block submit (422)', multi.status === 422 && /^Q3: Only one statement/.test(multi.body.error), multi.body.error);
  const broken = await s1.form(`/student/assignments/${open}/check`, sqlFields([good[0], good[1], good[2], 'SELECT nope FROM orders', good[4]]));
  check('a query that does not run is only a warning', broken.body.ok === true && broken.body.checks.some((c: any) => c.level === 'warning' && /^Q4 doesn't run/.test(c.text)));
  const noRows = await s1.form(`/student/assignments/${open}/check`, sqlFields([good[0], 'SELECT * FROM orders WHERE 1 = 0', good[2], good[3], good[4]]));
  const hint = noRows.body.checks?.find((c: any) => c.level === 'hint');
  check('a query with 0 rows gets a light hint about the student\'s own output only', noRows.body.ok === true && hint?.text === 'Q2 returned no rows. Is that expected?' && !noRows.body.checks.some((c: any) => c.level === 'warning' && /^Q2/.test(c.text)), JSON.stringify(noRows.body.checks));

  // Sample answers are no longer served in the product (they live in the public parakh-samples repo).
  const gone = await s1.json('GET', `/student/assignments/${open}/samples/mistakes`);
  check('no sample-answer endpoint in the product (404)', gone.status === 404, String(gone.status));

  // Submit + resubmit
  const first = await s1.form(`/student/assignments/${open}/submissions`, sqlFields(good));
  check('submit: on time (201) with a receipt', first.status === 201 && /^PK-[A-Z2-9]{5}$/.test(first.body.receipt_code ?? '') && first.body.is_late === false, JSON.stringify(first.body));
  const second = await s1.form(`/student/assignments/${open}/submissions`, sqlFields(findTemplate('sql-joins-groupby')!.samples!.mistakes.sql_answers!));
  check('resubmit allowed before the deadline', second.status === 201 && second.body.receipt_code !== first.body.receipt_code);
  const rows = (await pool.query(`select id, is_latest, status from public.submissions where assignment_id = $1 order by submitted_at`, [open])).rows;
  check('resubmit: only the latest is marked latest; the old one stays as history',
    rows.length === 2 && rows[0].is_latest === false && rows[1].is_latest === true && rows[1].id === second.body.id && rows[1].status === 'submitted');
  const receipt = await s1.json('GET', `/student/submissions/${second.body.id}`);
  check('receipt: my submission with time and answers', receipt.status === 200 && receipt.body.receipt_code === second.body.receipt_code && receipt.body.sql_answers?.length === 5);
  check('receipt: names who the work is with (a faculty of the cohort)', typeof receipt.body.faculty_name === 'string' && receipt.body.faculty_name.length > 0, receipt.body.faculty_name);
  const notMine = await s2.json('GET', `/student/submissions/${second.body.id}`);
  check("receipt: another student can't see it (404)", notMine.status === 404);
  const facList = await fa.json('GET', '/faculty/assignments');
  const row = facList.body.find?.((a: any) => a.id === open);
  check('faculty list shows "Submitted 1 / N"', row?.submitted === 1 && row.students > 1, `${row?.submitted} / ${row?.students}`);

  // Deadline
  const closed = await s1.form(`/student/assignments/${hard}/submissions`, sqlFields(good));
  check('hard deadline passed: submit blocked (403)', closed.status === 403 && /doesn't accept late work/.test(closed.body.error), closed.body.error);
  const lateSub = await s1.form(`/student/assignments/${late}/submissions`, sqlFields(good));
  check('late submit allowed with -10%/day: 30h late = 2 days = 20%',
    lateSub.status === 201 && lateSub.body.is_late === true && lateSub.body.late_penalty_pct === 20 && lateSub.body.days_late === 2, JSON.stringify(lateSub.body));

  // Files
  const typedXlsx = readFileSync(new URL('../../../samples/excel-sales-dashboard-mistakes.xlsx', import.meta.url));
  const goodXlsx = readFileSync(new URL('../../../samples/excel-sales-dashboard-good.xlsx', import.meta.url));
  const txt = await s1.form(`/student/assignments/${excel}/submissions`, {}, [{ name: 'answers.txt', type: 'text/plain', bytes: Buffer.from('hello') }]);
  check('wrong file type rejected (422)', txt.status === 422 && /wrong file type/.test(txt.body.error), txt.body.error);
  const fake = await s1.form(`/student/assignments/${excel}/submissions`, {}, [{ name: 'book.xlsx', type: XLSX, bytes: Buffer.from('not really a spreadsheet') }]);
  check('a renamed file is rejected (422)', fake.status === 422, fake.body.error);
  const typed = await s1.form(`/student/assignments/${excel}/check`, {}, [{ name: 'dash.xlsx', type: XLSX, bytes: typedXlsx }]);
  const warn = typed.body.checks?.find((c: any) => c.level === 'warning');
  check('Excel typed number gives a warning, submit still allowed', typed.body.ok === true && /Cell D12 on sheet "Calc" holds a typed number where a formula is expected/.test(warn?.text ?? ''), warn?.text);
  const goodCheck = await s1.form(`/student/assignments/${excel}/check`, {}, [{ name: 'dash.xlsx', type: XLSX, bytes: goodXlsx }]);
  check('Excel good answer: no warnings', goodCheck.body.ok === true && !goodCheck.body.checks.some((c: any) => c.level !== 'ok'), JSON.stringify(goodCheck.body.checks));
  const xsub = await s1.form(`/student/assignments/${excel}/submissions`, {}, [{ name: 'dash.xlsx', type: XLSX, bytes: typedXlsx }]);
  check('Excel submit stores the file (201)', xsub.status === 201, xsub.body.error);
  if (xsub.body.id) {
    const link = await s1.json('GET', `/submissions/${xsub.body.id}/files/0`);
    const file = link.body.url ? Buffer.from(await (await fetch(link.body.url)).arrayBuffer()) : Buffer.alloc(0);
    check('file: the student gets a signed link to the same file', link.status === 200 && file.equals(typedXlsx));
    check('file: their faculty can open it', (await fa.json('GET', `/submissions/${xsub.body.id}/files/0`)).status === 200);
    check("file: other faculty can't (404)", (await fb.json('GET', `/submissions/${xsub.body.id}/files/0`)).status === 404);
    check("file: other students can't (404)", (await s2.json('GET', `/submissions/${xsub.body.id}/files/0`)).status === 404);
    const path = (await pool.query(`select file_paths->0->>'path' as p from public.submissions where id = $1`, [xsub.body.id])).rows[0].p;
    const pub = await fetch(`${env.SUPABASE_URL}/storage/v1/object/public/${SUBMISSION_BUCKET}/${path}`);
    check('file: the bucket is private', !pub.ok);
  }

  // Repo
  const missing = await s1.form(`/student/assignments/${repo}/submissions`, { github_url: 'https://github.com/octocat/parakh-no-such-repo-1234' });
  check('missing or private repo blocks submit (422)', missing.status === 422 && /couldn't find this repository/.test(missing.body.error), missing.body.error);
  const notGh = await s1.form(`/student/assignments/${repo}/check`, { github_url: 'https://example.com/me/app' });
  check('a non-GitHub link is an error', notGh.body.ok === false);
  const pub = await s1.form(`/student/assignments/${repo}/check`, { github_url: 'https://github.com/octocat/Hello-World' });
  check('public repo passes and the commit is locked', pub.body.ok === true && pub.body.checks.some((c: any) => /commit [0-9a-f]{7} locked/.test(c.text)), JSON.stringify(pub.body.checks));

  const stats = await s1.json('GET', '/student/assignments');
  check('home stats: waiting for review counts my submissions', stats.body.stats?.waiting_for_review >= 3, JSON.stringify(stats.body.stats));
}

async function cleanup() {
  if (created.length === 0) return;
  const { rows } = await pool.query(
    `select f->>'path' as path from public.submissions s cross join lateral jsonb_array_elements(s.file_paths) f where s.assignment_id = any($1)`,
    [created],
  );
  await removeFrom(SUBMISSION_BUCKET, rows.map((r) => r.path));
  const del = await deleteTestAssignments(created);
  console.log(`      cleaned up ${del} test assignment(s) and ${rows.length} file(s)`);
}

async function main() {
  unitChecks();
  try {
    await apiChecks();
  } finally {
    await cleanup();
  }
  await pool.end();
  console.log(failures ? `\n${failures} check(s) failed.` : '\nAll submission checks passed.');
  process.exit(failures ? 1 : 0);
}

main().catch(async (e) => {
  console.error(e);
  await cleanup().catch(() => {});
  await pool.end().catch(() => {});
  process.exit(1);
});
