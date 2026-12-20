// Step 8 + 10 checks: draft schema and rules, the faculty assignments API, and PDF/DOCX upload.
// Run: npm run test:assignments -w server [-- http://localhost:4000]
// The server under test must run with AI_MOCK=1 (no real AI calls, no cost). Cleans up what it creates.
import { findHints, isHint, moveHintsToGraderNotes } from '../assignments/hints.js';
import { createClient } from '@supabase/supabase-js';
import { env } from '../env.js';
import { pool } from '../lib/db.js';
import { aiDraftSchema, draftProblems, publishProblems, MAX_QUESTIONS, type DraftDoc } from '../assignments/draft.js';
import { convertToDraftDoc, replaceSubmissionLines } from '../assignments/generate.js';
import { readFileSync } from 'node:fs';
import { TEMPLATES, findTemplate } from '../assignments/templates.js';
import { runSql } from '../engines/sql/runner.js';
import { removeSources } from '../lib/storage.js';
import { makeDocx, makePdf } from './fixtures.js';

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

function client(token: string) {
  return async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${API}/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
}

const PDF_MIME = 'application/pdf';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** multipart upload to /faculty/assignments/upload */
async function upload(token: string, file: { name: string; type: string; bytes: Buffer }, fields: Record<string, string>) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append('file', new Blob([new Uint8Array(file.bytes)], { type: file.type }), file.name);
  const res = await fetch(`${API}/api/faculty/assignments/upload`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

/** Audit P0-5/P0-6: AI data assignments get a real dataset file; code computes the expected values from it. */
async function datasetChecks(fa: ReturnType<typeof client>, token: string) {
  const gen = await fa('POST', '/faculty/assignments/drafts', { source: 'prompt', prompt: 'Excel HR attrition analysis for 40 employees', submission_type: 'excel', total_marks: 20, domain: 'DA' });
  check('dataset: AI Excel draft created (201)', gen.status === 201, JSON.stringify(gen.body).slice(0, 200));
  const got = await fa('GET', `/faculty/assignments/${gen.body.id}`);
  const ds = got.body.draft?.dataset;
  check('dataset: the draft has a stored .xlsx with rows and a 5-row preview',
    ds?.name === 'hr_attrition.xlsx' && ds.rows === 24 && ds.preview.length === 5 && ds.source === 'ai' && ds.columns.length === 4, JSON.stringify(ds));
  const vc = got.body.draft?.value_checks ?? [];
  // Expected values come from the rows (mock: 24 employees, salary 30000 + ((k*7919)%50)*1000).
  const salaries = Array.from({ length: 24 }, (_, k) => 30000 + ((k * 7919) % 50) * 1000);
  const total = salaries.reduce((a, b) => a + b, 0);
  const byDept = new Map<string, number>();
  salaries.forEach((s, k) => byDept.set(['Sales', 'Tech', 'HR', 'Ops'][k % 4], (byDept.get(['Sales', 'Tech', 'HR', 'Ops'][k % 4]) ?? 0) + s));
  const top = [...byDept.entries()].sort((a, b) => b[1] - a[1])[0][0];
  check('dataset: value checks computed by code from the rows',
    vc.length === 3 && vc[0].expected === String(total) && vc[1].expected === '5' && vc[2].expected === top, JSON.stringify(vc));
  check('dataset: no public file URL in the draft', !JSON.stringify(got.body).includes('http'), '');
  const dl = await fetch(`${API}/api/faculty/assignments/${gen.body.id}/dataset`, { headers: { Authorization: `Bearer ${token}` } });
  const bytes = Buffer.from(await dl.arrayBuffer());
  check('dataset: Download returns the .xlsx', dl.ok && /spreadsheetml/.test(dl.headers.get('content-type') ?? '') && bytes.subarray(0, 2).toString() === 'PK', String(dl.status));

  // Autosave cannot change the dataset record (server-only, like origin).
  const forged = await fa('PUT', `/faculty/assignments/${gen.body.id}/draft`, { ...got.body.draft, dataset: { ...ds, name: 'evil.xlsx', path: 'someone/else.xlsx' } });
  const after = await fa('GET', `/faculty/assignments/${gen.body.id}`);
  check('dataset: autosave cannot overwrite the dataset record', forged.status === 200 && after.body.draft.dataset.name === 'hr_attrition.xlsx' && after.body.draft.dataset.path === ds.path);

  // "Replace with my file": a CSV with different numbers; expected values are computed again.
  const csv = 'employee_id,department,monthly_salary,left_company\n' + Array.from({ length: 10 }, (_, k) => `${k + 1},${k < 6 ? 'Ops' : 'HR'},1000,${k < 2 ? 'Yes' : 'No'}`).join('\n');
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), 'My Staff.csv');
  const rep = await fetch(`${API}/api/faculty/assignments/${gen.body.id}/dataset`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  const rb = (await rep.json()) as any;
  const rvc = rb.draft?.value_checks ?? [];
  check('dataset: faculty file replaces it and the expected values follow the new rows',
    rep.status === 200 && rb.draft.dataset.name === 'my_staff.csv' && rb.draft.dataset.source === 'faculty' && rb.draft.dataset.rows === 10 &&
      rvc.find((v: any) => v.label === 'Total monthly salary')?.expected === '10000' && rvc.find((v: any) => v.label === 'Top department by salary')?.expected === 'Ops',
    JSON.stringify(rb).slice(0, 300));
  const bad = new FormData();
  bad.append('file', new Blob(['hello'], { type: 'application/pdf' }), 'x.pdf');
  const badRes = await fetch(`${API}/api/faculty/assignments/${gen.body.id}/dataset`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: bad });
  check('dataset: a non-.xlsx/.csv file is refused (400)', badRes.status === 400);

  // Templates: the notebook template ships telco_churn.csv (P0-6).
  const nb = await fa('POST', '/faculty/assignments/drafts', { source: 'template', template_id: 'notebook-churn' });
  const nbGot = await fa('GET', `/faculty/assignments/${nb.body.id}`);
  check('dataset: churn notebook template has telco_churn.csv attached', nbGot.body.draft?.dataset?.name === 'telco_churn.csv' && nbGot.body.draft.dataset.rows === 7043, JSON.stringify(nbGot.body.draft?.dataset ?? null).slice(0, 120));

  // A data task that mentions a dataset but has none: a warning, not a block.
  const nbDraft = { ...nbGot.body.draft };
  delete nbDraft.dataset;
  await pool.query(`update public.assignments set draft = $2 where id = $1`, [nb.body.id, nbDraft]);
  const warn = await fa('PUT', `/faculty/assignments/${nb.body.id}/draft`, nbDraft);
  check('dataset: missing file is warned about in "Checked before you publish"', (warn.body.problems ?? []).some((p: string) => p.startsWith('No dataset attached:')), JSON.stringify(warn.body.problems));
}

async function uploadChecks() {
  const faToken = await tokenFor('faculty.a@parakh.demo');
  const fa = client(faToken);
  const stToken = await tokenFor('student1@parakh.demo');
  const sqlFields = { submission_type: 'sql', total_marks: '20', domain: 'DA' };
  const countMine = async () =>
    (await pool.query(`select count(*)::int n from public.assignments where created_by = (select id from public.profiles where email = 'faculty.a@parakh.demo')`)).rows[0].n as number;

  // Valid PDF without tables or rubric: SQL draft with AI-made sample data and an AI-suggested rubric.
  const pdf = makePdf([
    'Retail sales analysis - SQL test',
    'Answer every question with one query.',
    'Q1. List the customers from Delhi.',
    'Q2. Show total sales per region, highest first.',
  ]);
  const up = await upload(faToken, { name: 'sales-test.pdf', type: PDF_MIME, bytes: pdf }, { ...sqlFields, instruction: 'Keep all questions.' });
  check('upload: valid PDF creates a draft (201)', up.status === 201 && !!up.body.id, up.body.error);
  if (up.body.id) {
    const got = await fa('GET', `/faculty/assignments/${up.body.id}`);
    const origin = got.body.draft?.origin;
    check('upload: draft title comes from the document', got.body.draft?.title === 'Retail sales analysis - SQL test', got.body.draft?.title);
    check('upload: origin records the file and what the AI added',
      origin?.source === 'upload' && origin.file_name === 'sales-test.pdf' && origin.rubric_ai_suggested === true && origin.sample_data_ai_generated === true,
      JSON.stringify(origin));
    check('upload: total marks as chosen', got.body.draft?.total_marks === 20);
    check('upload: SQL self-check ran automatically', got.body.sql_check?.results?.length === got.body.draft?.questions?.length, JSON.stringify(got.body.sql_check?.summary ?? got.body.sql_check));
    check('upload: file info returned without the storage path',
      got.body.source_file?.name === 'sales-test.pdf' && got.body.source_file?.mime === PDF_MIME && !JSON.stringify(got.body).includes('assignment-sources') && got.body.type_config?.source_file === undefined);
    const row = (await pool.query(`select source, type_config->'source_file'->>'path' as path from public.assignments where id = $1`, [up.body.id])).rows[0];
    check('upload: stored as source=upload with a private file path', row.source === 'upload' && /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/.test(row.path ?? ''), JSON.stringify(row));
    const link = await fa('GET', `/faculty/assignments/${up.body.id}/source-url`);
    check('upload: "View original" gives a short-lived signed URL', link.status === 200 && /token=/.test(link.body.url ?? '') && link.body.expires_in <= 600, link.body.error);
    if (link.body.url) {
      const file = await fetch(link.body.url);
      const bytes = Buffer.from(await file.arrayBuffer());
      check('upload: signed URL serves the original PDF', file.ok && bytes.equals(pdf));
    }
    const other = await client(await tokenFor('faculty.b@parakh.demo'))('GET', `/faculty/assignments/${up.body.id}/source-url`);
    check("upload: another faculty member can't get the file link (404)", other.status === 404);
    const unsigned = await fetch(`${env.SUPABASE_URL}/storage/v1/object/public/assignment-sources/${row.path}`);
    check('upload: the bucket is private (no public URL)', !unsigned.ok, String(unsigned.status));
  }

  // Valid DOCX with its own rubric and tables -> those flags are false.
  const docx = await makeDocx([
    'Joins practice',
    'Tables: CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT, city TEXT);',
    'Q1. List customers from Pune.',
    'Rubric: correctness 10, style 10.',
  ]);
  const upD = await upload(faToken, { name: 'joins.docx', type: DOCX_MIME, bytes: docx }, sqlFields);
  check('upload: valid DOCX creates a draft (201)', upD.status === 201 && !!upD.body.id, upD.body.error);
  if (upD.body.id) {
    const got = await fa('GET', `/faculty/assignments/${upD.body.id}`);
    const origin = got.body.draft?.origin;
    check('upload: DOCX rubric and sample data kept from the document',
      origin?.file_name === 'joins.docx' && origin.rubric_ai_suggested === false && origin.sample_data_ai_generated === false && got.body.source_file?.mime === DOCX_MIME,
      JSON.stringify(origin));
  }

  // Round 3 P0: the document's own marks win over the form's default; a total the faculty typed that differs is a
  // conflict, and publishing waits for a choice.
  const marksDoc = await makeDocx(['Sales dashboard review', 'Build a sales dashboard in Power BI and export it as PDF.', 'Marking: 20 marks: KPI accuracy 8, chart choice 4, readability 4, insights 4.']);
  const dashFields = { submission_type: 'dashboard', total_marks: '10', domain: 'DA' };
  const upM = await upload(faToken, { name: 'dash20.docx', type: DOCX_MIME, bytes: marksDoc }, { ...dashFields, total_marks_explicit: '0' });
  const gM = upM.body.id ? await fa('GET', `/faculty/assignments/${upM.body.id}`) : { body: {} as any };
  const sumM = (gM.body.draft?.rubric ?? []).reduce((t: number, r: any) => t + r.max_marks, 0);
  check('upload marks: document says 20, form left at its default 10 -> the draft is 20 marks, no conflict',
    gM.body.draft?.total_marks === 20 && sumM === 20 && !gM.body.draft?.origin?.marks_conflict && gM.body.draft?.origin?.document_total_marks === 20, `${gM.body.draft?.total_marks} / ${sumM}`);
  const upX = await upload(faToken, { name: 'dash20.docx', type: DOCX_MIME, bytes: marksDoc }, { ...dashFields, total_marks_explicit: '1' });
  const gX = upX.body.id ? await fa('GET', `/faculty/assignments/${upX.body.id}`) : { body: {} as any };
  check('upload marks: document 20 vs a typed 10 -> conflict recorded and listed as a problem',
    gX.body.draft?.origin?.marks_conflict?.document === 20 && gX.body.draft?.origin?.marks_conflict?.form === 10 && (gX.body.problems ?? []).some((p: string) => /document says 20 marks, the form says 10/i.test(p)), JSON.stringify(gX.body.draft?.origin));
  if (upX.body.id) {
    const daC = ((await fa('GET', '/faculty/cohorts')).body as any[]).find((c) => c.domain === 'DA');
    const pubX = await fa('POST', `/faculty/assignments/${upX.body.id}/publish`, { cohort_ids: [daC.id], deadline: new Date(Date.now() + 864e5).toISOString(), late_policy: 'penalty' });
    check('upload marks: publish is refused while the conflict stands', pubX.status === 400 && /document says 20 marks/i.test(pubX.body.error ?? ''), `${pubX.status} ${pubX.body.error ?? ''}`.slice(0, 160));
    const { marks_conflict: _c, ...origin } = gX.body.draft.origin;
    const settled = await fa('PUT', `/faculty/assignments/${upX.body.id}/draft`, { ...gX.body.draft, total_marks: 20, origin });
    check('upload marks: picking one total settles the conflict', settled.status === 200 && !(settled.body.problems ?? []).some((p: string) => /document says/i.test(p)), JSON.stringify(settled.body.problems ?? settled.body).slice(0, 200));
  }

  const before = await countMine();
  const wrong = await upload(faToken, { name: 'notes.txt', type: 'text/plain', bytes: Buffer.from('Q1. Some question text that is long enough.') }, sqlFields);
  check('upload: wrong file type is rejected (415)', wrong.status === 415 && /PDF or a Word/.test(wrong.body.error), wrong.body.error);
  const fake = await upload(faToken, { name: 'fake.pdf', type: PDF_MIME, bytes: Buffer.from('this is not a pdf at all, just text') }, sqlFields);
  check('upload: a renamed non-PDF is rejected (415)', fake.status === 415, fake.body.error);
  const mimeMismatch = await upload(faToken, { name: 'a.pdf', type: 'image/png', bytes: pdf }, sqlFields);
  check('upload: extension and MIME must match (415)', mimeMismatch.status === 415, mimeMismatch.body.error);
  const big = Buffer.concat([pdf, Buffer.alloc(10 * 1024 * 1024 + 1, 0x20)]);
  const tooBig = await upload(faToken, { name: 'big.pdf', type: PDF_MIME, bytes: big }, sqlFields);
  check('upload: file over 10 MB is rejected (413)', tooBig.status === 413 && /10 MB/.test(tooBig.body.error), tooBig.body.error);
  const blank = await upload(faToken, { name: 'blank.pdf', type: PDF_MIME, bytes: makePdf(Array(120).fill('x'), { blank: true }) }, sqlFields);
  check('upload: empty PDF gives a clear error (422)', blank.status === 422 && /empty/.test(blank.body.error), blank.body.error);
  const blankDocx = await upload(faToken, { name: 'blank.docx', type: DOCX_MIME, bytes: await makeDocx(['', ' ']) }, sqlFields);
  check('upload: empty DOCX gives a clear error (422)', blankDocx.status === 422 && /empty/.test(blankDocx.body.error), blankDocx.body.error);
  const notAssignment = await upload(faToken, { name: 'notice.pdf', type: PDF_MIME, bytes: makePdf(['Holiday notice for all staff members [mock:not-assignment]']) }, sqlFields);
  check('upload: a document that is not an assignment gives a clear error (422)', notAssignment.status === 422 && /couldn't find an assignment/.test(notAssignment.body.error), notAssignment.body.error);
  const noType = await upload(faToken, { name: 'a.pdf', type: PDF_MIME, bytes: pdf }, { total_marks: '20', domain: 'DA' });
  check('upload: missing submission type gives a readable 400', noType.status === 400 && /submission type/.test(noType.body.error), noType.body.error);
  check('upload: failed uploads save nothing', (await countMine()) === before);

  const student = await upload(stToken, { name: 'a.pdf', type: PDF_MIME, bytes: pdf }, sqlFields);
  check('upload: a student gets 403', student.status === 403, String(student.status));
}

function unitChecks() {
  const sqlT = findTemplate('sql-joins-groupby')!.draft;

  const missing = aiDraftSchema.safeParse({ ...sqlT, rubric: undefined });
  check('zod: AI draft without a rubric is rejected', !missing.success);
  const wrongType = aiDraftSchema.safeParse({ ...sqlT, rubric: [{ name: 'x', description: '', max_marks: '4', levels: [] }] });
  check('zod: marks given as text are rejected', !wrongType.success);
  check('zod: a complete draft is accepted', aiDraftSchema.safeParse({ ...sqlT, grader_notes: '', dataset: { file_name: '', columns: [], rows: [], value_checks: [] } }).success);

  for (const t of TEMPLATES) {
    const p = draftProblems(t.draft);
    check(`template "${t.id}" passes the publish rules`, p.length === 0, p.join(' '));
  }

  const bad: DraftDoc = structuredClone(sqlT);
  bad.rubric[0].max_marks = 5;
  const p = draftProblems(bad);
  check('rubric total mismatch is reported', p.some((m) => m.includes('add up to 11') && m.includes('total is 10')), p.join(' '));

  const noRef: DraftDoc = structuredClone(sqlT);
  noRef.questions[1].reference_query = '';
  check('SQL question without a reference query is reported', draftProblems(noRef).some((m) => m.startsWith('Q2')));

  // Final audit P0: the hint guard.
  for (const t of TEMPLATES) check(`template "${t.id}" has no method hints in student text`, findHints(t.draft).length === 0, JSON.stringify(findHints(t.draft)));
  const leaky = ['One course has no enrollments, so Q1 needs a LEFT JOIN (or equivalent).', 'Q2 needs 100.0 (not integer division) and ROUND(..., 1).',
    "Q4 should use strftime('%Y-%m', enrolled_on).", "Q4 should use julianday() to get the days.", 'An INNER JOIN drops it.'];
  check('hint guard: every live leak is caught', leaky.every(isHint), leaky.filter((x) => !isHint(x)).join(' | '));
  const fine = ['List every course with its number of enrollments.', 'Show the top 3 customers by total spend, highest first.',
    'Write queries in SQLite syntax.', 'Full marks when every answer gives the right result.', 'Students who are not in the list get no marks.'];
  check('hint guard: plain task text is not flagged', !fine.some(isHint), fine.filter(isHint).join(' | '));
  const moved = moveHintsToGraderNotes({ ...sqlT, problem_statement: `${sqlT.problem_statement} Q1 needs a LEFT JOIN.` });
  check('hint guard: move keeps the task and puts the hint in grader notes',
    moved.moved === 1 && moved.draft.problem_statement === sqlT.problem_statement.trim() && moved.draft.grader_notes === 'Task: Q1 needs a LEFT JOIN.', JSON.stringify(moved.draft.grader_notes));

  round8Checks();
}

/** Round 8: a draft like the live "Data Toolkit" one (35 questions, total 10, 2-level criteria) publishes; limits are named. */
export function toolkitDraft(questions = 35): DraftDoc {
  const nb = structuredClone(findTemplate('notebook-churn')!.draft);
  const lv = (max: number, n: number) => Array.from({ length: n }, (_, k) => ({ label: `L${k}`, description: 'd', marks: Math.round((max * (n - 1 - k)) / (n - 1) * 2) / 2 }));
  return {
    ...nb,
    title: 'Assignment Questions: Data Toolkit',
    total_marks: 10,
    questions: Array.from({ length: questions }, (_, k) => ({ prompt: `Question ${k + 1} about NumPy or Pandas.`, reference_query: '', order_matters: false })),
    rubric: [
      { name: 'Theory answers', description: 'Full marks when …', max_marks: 3, levels: lv(3, 4), category: nb.rubric[0].category },
      { name: 'Practical code', description: 'Full marks when …', max_marks: 3, levels: lv(3, 4), category: nb.rubric[0].category },
      { name: 'Charts', description: 'Full marks when …', max_marks: 2, levels: lv(2, 3), category: nb.rubric[0].category },
      { name: 'Notebook run in order', description: 'Full marks when …', max_marks: 1, levels: lv(1, 2), category: nb.rubric[0].category },
      { name: 'Headings', description: 'Full marks when …', max_marks: 1, levels: lv(1, 2), category: nb.rubric[0].category },
    ],
  };
}

function round8Checks() {
  const ok = publishProblems(toolkitDraft());
  check('R8: 35 questions, total 10, 2-level criteria → publishable (no problems)', ok.length === 0, ok.join(' | '));

  const over = publishProblems(toolkitDraft(MAX_QUESTIONS + 1));
  check('R8: too many questions → "Questions: the draft has 61 questions; the most is 60"',
    over.length === 1 && over[0].startsWith(`Questions: the draft has ${MAX_QUESTIONS + 1} questions; the most is ${MAX_QUESTIONS}`), over.join(' | '));

  const longQ = toolkitDraft();
  longQ.questions[11].prompt = 'x'.repeat(4001);
  const lq = publishProblems(longQ);
  check('R8: Q12 text too long → "Q12: question text is longer than 4,000 characters."', lq[0] === 'Q12: question text is longer than 4,000 characters.', lq.join(' | '));

  const manyLevels = toolkitDraft();
  manyLevels.rubric[2].levels = Array.from({ length: 7 }, (_, k) => ({ label: `L${k}`, description: 'd', marks: 0 }));
  const ml = publishProblems(manyLevels);
  check('R8: 7 levels → "Criterion 3 (Charts): 7 levels; the most is 6."', ml[0] === 'Criterion 3 (Charts): 7 levels; the most is 6.', ml.join(' | '));

  const all = [...over, ...lq, ...ml];
  check('R8: no problem is generic ("incomplete", "fill in every field")', all.length > 0 && !all.some((m) => /incomplete|fill in every field/i.test(m)), all.join(' | '));
  const routeSrc = readFileSync(new URL('../routes/faculty.ts', import.meta.url), 'utf8');
  check('R8: the publish route has no generic "draft is incomplete" path left', !/draft is incomplete|fill in every field/i.test(routeSrc));

  // Item 2: the paper's own submission line is replaced by the chosen type's.
  const lms = 'Save the document as a PDF, and then upload it to the LMS.';
  const r = replaceSubmissionLines({ problem_statement: `Answer the questions on NumPy and Pandas. ${lms}`, type_notes: '', grader_notes: '', submission_type: 'notebook' });
  check('R8: LMS/PDF line leaves the task, the .ipynb line is added, the original is in grader notes',
    !/LMS|PDF/.test(r.problem_statement) && /\.ipynb/.test(r.problem_statement) && (r.grader_notes ?? '').includes(lms), JSON.stringify(r));
  const keep = [
    ['Build a chatbot. Users upload a PDF and ask questions about it. Convert the PDF to text chunks.', 'github'],
    ['Export your dashboard as a PDF and write three insights.', 'dashboard'],
    ['Submit one Jupyter notebook (.ipynb) with outputs saved.', 'notebook'],
  ] as const;
  check('R8: task lines that are not about handing in the paper stay', keep.every(([t, ty]) => replaceSubmissionLines({ problem_statement: t, type_notes: '', grader_notes: '', submission_type: ty }).removed.length === 0));
  const nb = findTemplate('notebook-churn')!.draft;
  const conv = convertToDraftDoc(
    { ...nb, problem_statement: `Data Toolkit. ${lms}`, grader_notes: '', dataset: { file_name: '', columns: [], rows: [], value_checks: [] },
      document_is_assignment: true, rubric_from_document: false, sample_data_from_document: false, document_total_marks: null, document_marks: [] } as never,
    { doc: { kind: 'pdf', name: 'Data Toolkit Assignment.pdf', size: 1, buffer: Buffer.alloc(0), content: '', text: '' } as never, submission_type: 'notebook', total_marks: nb.total_marks, domain: 'DS' },
  );
  check('R8: an upload draft (convertToDraftDoc) has no PDF/LMS line in the student task', !/LMS|as a PDF/.test(conv.problem_statement) && /\.ipynb/.test(conv.problem_statement) && (conv.grader_notes ?? '').includes(lms), conv.problem_statement);
}

async function templateSqlCheck() {
  // The SQL template's reference queries run on its schema + sample data.
  const t = findTemplate('sql-joins-groupby')!.draft;
  const counts = await Promise.all(
    t.questions.map(async (q) => {
      const r = await runSql({ schema: t.sql_schema, seed: t.sql_seed, query: q.reference_query });
      return r.ok ? r.rowCount : -1;
    }),
  );
  check('SQL template: every reference query runs and returns rows', counts.every((n) => n > 0), `rows=${counts.join(',')}`);
}

async function apiChecks(startedAt: Date) {
  const health = await fetch(`${API}/api/health`).then((r) => r.json() as any);
  if (health.ai !== 'mock') {
    console.log('FAIL  the server under test must run with AI_MOCK=1 (it reports ai=' + health.ai + '); skipping API checks to avoid real AI cost');
    failures++;
    return;
  }

  const fa = client(await tokenFor('faculty.a@parakh.demo'));
  const fb = client(await tokenFor('faculty.b@parakh.demo'));
  const st = client(await tokenFor('student1@parakh.demo'));

  check('student cannot create an assignment (403)', (await st('POST', '/faculty/assignments/drafts', { source: 'template', template_id: 'sql-joins-groupby' })).status === 403);
  check('student cannot list faculty assignments (403)', (await st('GET', '/faculty/assignments')).status === 403);

  const created = await fa('POST', '/faculty/assignments/drafts', { source: 'template', template_id: 'sql-joins-groupby' });
  check('create draft from template', created.status === 201 && !!created.body.id, JSON.stringify(created.body));
  const id = created.body.id;

  const got = await fa('GET', `/faculty/assignments/${id}`);
  check('draft loads with no problems', got.status === 200 && got.body.status === 'draft' && got.body.problems.length === 0);

  const draft: DraftDoc = got.body.draft;
  const broken = structuredClone(draft);
  broken.rubric[0].max_marks = 5;
  const saved = await fa('PUT', `/faculty/assignments/${id}/draft`, broken);
  check('autosave accepts a mid-edit draft and reports the mismatch', saved.status === 200 && saved.body.rubric_total === 11 && saved.body.problems.length > 0);

  const myCohorts = (await fa('GET', '/faculty/cohorts')).body as any[];
  const da = myCohorts.find((c) => c.domain === 'DA');
  const otherCohort = ((await fb('GET', '/faculty/cohorts')).body as any[]).find((c) => c.domain === 'FSD');
  const future = new Date(Date.now() + 3 * 86400_000).toISOString();

  const mismatch = await fa('POST', `/faculty/assignments/${id}/publish`, { cohort_ids: [da.id], deadline: future, late_policy: 'penalty' });
  check('publish refused while the rubric does not add up (400)', mismatch.status === 400 && /add up to 11/.test(mismatch.body.error), mismatch.body.error);

  const fixed = await fa('PUT', `/faculty/assignments/${id}/draft`, draft);
  check('fixed draft saves with no problems', fixed.status === 200 && fixed.body.problems.length === 0);

  await round8Api(fa, da.id, future);

  // Audit P0-2: a model answer's output in the task text blocks publishing, with a clear message.
  const run = await fa('POST', `/faculty/assignments/${id}/check-sql`);
  const answers = (run.body.results as any[]).flatMap((r, i) => (r.sample_rows ?? []).flat().filter((v: unknown) => typeof v === 'number' && Math.abs(v) >= 10 && !(v >= 1900 && v <= 2100) && !draft.sql_seed.includes(String(v))).map((v: number) => ({ v, q: i + 1 })));
  check('check-sql returns problems too (none for the template)', Array.isArray(run.body.problems) && run.body.problems.length === 0, JSON.stringify(run.body.problems));
  if (answers.length) {
    const { v, q } = answers[0];
    const leaky = { ...structuredClone(draft), problem_statement: `${draft.problem_statement} Hint: the answer to Q${q} is ${Number(v).toLocaleString('en-IN')}.` };
    const lsave = await fa('PUT', `/faculty/assignments/${id}/draft`, leaky);
    const leak = (lsave.body.problems as string[]).find((p) => p.startsWith('Answer shown to students:'));
    check('a model answer in the task description is reported in "Checked before you publish"', !!leak && leak.includes('the task description') && leak.includes(`Q${q}'s model answer`), JSON.stringify(lsave.body.problems));
    const blocked = await fa('POST', `/faculty/assignments/${id}/publish`, { cohort_ids: [da.id], deadline: future, late_policy: 'penalty' });
    check('publish is blocked while the task text gives away an answer (400)', blocked.status === 400 && /Answer shown to students/.test(blocked.body.error), blocked.body.error);
    await fa('PUT', `/faculty/assignments/${id}/draft`, draft);
  } else check('the template has numeric answers to test the leak check with', false);

  const foreign = await fa('POST', `/faculty/assignments/${id}/publish`, { cohort_ids: [otherCohort.id], deadline: future, late_policy: 'penalty' });
  check("faculty cannot publish to another faculty's cohort (403)", foreign.status === 403, foreign.body.error);

  const past = await fa('POST', `/faculty/assignments/${id}/publish`, { cohort_ids: [da.id], deadline: new Date(Date.now() - 3600_000).toISOString(), late_policy: 'none' });
  check('deadline in the past is refused (400)', past.status === 400);

  const pub = await fa('POST', `/faculty/assignments/${id}/publish`, { cohort_ids: [da.id], deadline: future, late_policy: 'penalty' });
  check('publish to own cohort', pub.status === 200 && pub.body.students === da.student_ids.length, `students=${pub.body.students}`);

  const rows = await pool.query(
    `select a.status, a.late_policy, a.late_penalty_pct_per_day::float as pct,
            (select count(*) from public.rubric_criteria where assignment_id = a.id)::int as criteria,
            (select count(*) from public.sql_questions where assignment_id = a.id)::int as questions,
            (select count(*) from public.assignment_cohorts where assignment_id = a.id)::int as cohorts
       from public.assignments a where a.id = $1`,
    [id],
  );
  const r = rows.rows[0];
  check('published rows written (rubric, SQL questions, cohort, late policy)', r.status === 'published' && r.criteria === 4 && r.questions === 5 && r.cohorts === 1 && r.late_policy === 'allow' && r.pct === 10, JSON.stringify(r));

  const again = await Promise.all([1, 2].map(() => fa('POST', `/faculty/assignments/${id}/publish`, { cohort_ids: [da.id], deadline: new Date(Date.now() + 7 * 86400000).toISOString(), late_policy: 'penalty' })));
  const crit = (await pool.query(`select count(*)::int n from public.rubric_criteria where assignment_id = $1`, [id])).rows[0].n;
  check('publish again (double click / retry): 200 "already published", nothing written twice',
    again.every((r) => r.status === 200 && r.body.already_published === true) && crit === 4, JSON.stringify(again.map((r) => r.body)) + ` criteria=${crit}`);
  check('published assignment can no longer be edited (409)', (await fa('PUT', `/faculty/assignments/${id}/draft`, draft)).status === 409);

  const list = await fa('GET', '/faculty/assignments');
  const item = (list.body as any[]).find((x) => x.id === id);
  check('list shows it with 0 / N submitted', !!item && item.submitted === 0 && item.students === da.student_ids.length && item.cohorts[0].id === da.id);

  check("other faculty can't open it (404)", (await fb('GET', `/faculty/assignments/${id}`)).status === 404);

  const gen = await fa('POST', '/faculty/assignments/drafts', { source: 'prompt', prompt: 'SQL on joins and GROUP BY, 5 questions', submission_type: 'sql', total_marks: 20, domain: 'DA' });
  check('AI generate (mocked) creates a valid draft', gen.status === 201 && gen.body.ai?.mock === true, JSON.stringify(gen.body).slice(0, 200));
  const genGot = await fa('GET', `/faculty/assignments/${gen.body.id}`);
  check('generated draft adds up to the requested total', genGot.body.problems?.length === 0 && genGot.body.draft.total_marks === 20);

  // Final audit P0: grader hints never reach students.
  const hinted = await fa('POST', '/faculty/assignments/drafts', { source: 'prompt', prompt: 'SQL on joins, 5 questions [mock:hints]', submission_type: 'sql', total_marks: 10, domain: 'DA' });
  const hg = await fa('GET', `/faculty/assignments/${hinted.body.id}`);
  const hd = hg.body.draft;
  check('hints: an AI draft that leaks the method has it moved to grader notes',
    hinted.status === 201 && !/LEFT JOIN|integer division/.test(`${hd.problem_statement}\n${hd.type_notes}`) && /LEFT JOIN/.test(hd.grader_notes ?? '') && /integer division/.test(hd.grader_notes ?? ''),
    JSON.stringify({ ps: hd?.problem_statement, tn: hd?.type_notes, gn: hd?.grader_notes }));
  hd.rubric[1].description = 'Q3 should use a HAVING clause; full marks when the method is right.';
  const hs = await fa('PUT', `/faculty/assignments/${hinted.body.id}/draft`, hd);
  check('hints: a faculty edit with a method hint is warned about (not blocked)',
    (hs.body.problems ?? []).some((p: string) => p.startsWith('Hint shown to students: [rubric.1.description]')), JSON.stringify(hs.body.problems));
  await fa('POST', `/faculty/assignments/${hinted.body.id}/check-sql`);
  const hp = await fa('POST', `/faculty/assignments/${hinted.body.id}/publish`, { cohort_ids: [da.id], deadline: future, late_policy: 'penalty' });
  check('hints: publish goes ahead with a hint warning', hp.status === 200, hp.body.error);
  const facultyView = await fa('GET', `/faculty/assignments/${hinted.body.id}`);
  check('hints: grader notes stored and returned to faculty', /LEFT JOIN/.test(facultyView.body.grader_notes ?? ''), String(facultyView.body.grader_notes));
  const sv = await st('GET', `/student/assignments/${hinted.body.id}`);
  const studentJson = JSON.stringify(sv.body);
  check('hints: student JSON has no grader notes, "LEFT JOIN", "integer division" or "grader_notes"',
    sv.status === 200 && !/LEFT JOIN|integer division|grader_notes|INNER JOIN drops/.test(studentJson), studentJson.slice(0, 300));

  const before = (await pool.query(`select count(*)::int n from public.assignments where created_by = (select id from public.profiles where email = 'faculty.a@parakh.demo')`)).rows[0].n;
  const badTotal = await fa('POST', '/faculty/assignments/drafts', { source: 'prompt', prompt: 'SQL practice [mock:bad-total]', submission_type: 'sql', total_marks: 10, domain: 'DA' });
  check('AI draft whose marks do not add up: clear error after one retry (422)', badTotal.status === 422 && /add up/.test(badTotal.body.error), badTotal.body.error);
  const badJson = await fa('POST', '/faculty/assignments/drafts', { source: 'prompt', prompt: 'SQL practice [mock:bad-json]', submission_type: 'sql', total_marks: 10, domain: 'DA' });
  check('AI answer that is not valid JSON: clear error (422)', badJson.status === 422 && /JSON/.test(badJson.body.error), badJson.body.error);
  const after = (await pool.query(`select count(*)::int n from public.assignments where created_by = (select id from public.profiles where email = 'faculty.a@parakh.demo')`)).rows[0].n;
  check('failed generations save nothing', before === after);

  const short = await fa('POST', '/faculty/assignments/drafts', { source: 'prompt', prompt: 'sql', submission_type: 'sql', total_marks: 10, domain: 'DA' });
  check('too-short prompt gives a readable 400', short.status === 400 && /^Describe the assignment in at least 15 characters/.test(short.body.error), short.body.error);

  await datasetChecks(fa, await tokenFor('faculty.a@parakh.demo'));
  await uploadChecks();

}

/** Cleanup: everything faculty A/B created during this run (and the files they uploaded). Only is_test rows,
 *  so a live user's work in the same minutes is never touched. */
/** Round 8: the 35-question draft publishes; a draft over a limit is refused field by field, never generically. */
async function round8Api(fa: ReturnType<typeof client>, cohortId: string, deadline: string) {
  const mk = await fa('POST', '/faculty/assignments/drafts', { source: 'template', template_id: 'notebook-churn' });
  const id = mk.body.id;
  const saved35 = await fa('PUT', `/faculty/assignments/${id}/draft`, toolkitDraft());
  check('R8 API: the 35-question draft saves with no problems', saved35.status === 200 && saved35.body.problems.length === 0, JSON.stringify(saved35.body.problems ?? saved35.body));

  const tooMany = await fa('PUT', `/faculty/assignments/${id}/draft`, toolkitDraft(MAX_QUESTIONS + 1));
  check('R8 API: autosave over the limit is refused with the field named', tooMany.status === 400 && tooMany.body.details?.problems?.[0]?.startsWith('Questions:'), JSON.stringify(tooMany.body));

  // A stored draft over the limit (as the old generator could make): written directly, as only the server could.
  await pool.query(`update public.assignments set draft = $2 where id = $1 and is_test`, [id, toolkitDraft(MAX_QUESTIONS + 1)]);
  const got = await fa('GET', `/faculty/assignments/${id}`);
  check('R8 API: the editor checks list names the limit (no green tick)', got.body.problems?.some((p: string) => p.startsWith('Questions:')), JSON.stringify(got.body.problems));
  const refused = await fa('POST', `/faculty/assignments/${id}/publish`, { cohort_ids: [cohortId], deadline, late_policy: 'penalty' });
  check('R8 API: publish refuses it with a specific field error, not the generic one',
    refused.status === 400 && refused.body.details?.problems?.[0]?.startsWith(`Questions: the draft has ${MAX_QUESTIONS + 1} questions`) && !/incomplete|fill in every field/i.test(refused.body.error),
    JSON.stringify(refused.body));

  await fa('PUT', `/faculty/assignments/${id}/draft`, toolkitDraft());
  const pub = await fa('POST', `/faculty/assignments/${id}/publish`, { cohort_ids: [cohortId], deadline, late_policy: 'penalty' });
  check('R8 API: the 35-question, total-10, 2-level draft publishes', pub.status === 200 && pub.body.students > 0, JSON.stringify(pub.body));
}

async function cleanup(startedAt: Date) {
  const { rows: files } = await pool.query(
    `select p as path from public.assignments a
       cross join lateral (values (a.type_config->'source_file'->>'path'), (a.draft->'dataset'->>'path')) v(p)
      where a.is_test and a.created_at >= $1 and p is not null
        and a.created_by in (select id from public.profiles where email in ('faculty.a@parakh.demo', 'faculty.b@parakh.demo'))`,
    [startedAt],
  );
  await removeSources(files.map((f) => f.path));
  await pool.query(
    `delete from public.notifications where is_test and type = 'assignment_published' and created_at >= $1`,
    [startedAt],
  );
  const del = await pool.query(
    `delete from public.assignments where is_test and created_at >= $1
        and created_by in (select id from public.profiles where email in ('faculty.a@parakh.demo', 'faculty.b@parakh.demo'))`,
    [startedAt],
  );
  console.log(`      cleaned up ${del.rowCount} test assignment(s)`);
}

async function main() {
  const startedAt = new Date(Date.now() - 1000);
  unitChecks();
  await templateSqlCheck();
  try {
    await apiChecks(startedAt);
  } finally {
    await cleanup(startedAt);
  }
  await pool.end();
  console.log(failures ? `\n${failures} check(s) failed.` : '\nAll assignment checks passed.');
  process.exit(failures ? 1 : 0);
}

main().catch(async (e) => {
  console.error(e);
  await pool.end().catch(() => {});
  process.exit(1);
});
