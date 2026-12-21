// Step 17 checks: the vision engine for dashboards (mock AI, no API cost).
// Run: npm run test:vision -w server [-- http://localhost:4011]
// The API part needs a test server: AI_MOCK=1 WORKER_ENABLED=true JOB_QUEUE=test.
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { createCanvas, loadImage } from '@napi-rs/canvas';

process.env.AI_MOCK = '1'; // before env.ts is loaded (dynamic imports below)
const QUEUE = 'test-inproc';
process.env.JOB_QUEUE = QUEUE;

const { env } = await import('../env.js');
const { pool } = await import('../lib/db.js');
const { supabaseAdmin } = await import('../lib/supabase.js');
const { SUBMISSION_BUCKET } = await import('../lib/storage.js');
const { createClient } = await import('@supabase/supabase-js');
const { findTemplate } = await import('../assignments/templates.js');
const { runIngest } = await import('../ingest/index.js');
const { runEvaluate, __test } = await import('../engines/evaluate/index.js');
const { postprocess } = await import('../engines/evaluate/postprocess.js');
const { aiVisionSchema } = await import('../engines/evaluate/schema.js');
const { crossCheck, parseShown, kpiDatasetMismatch, notRunReport } = await import('../engines/vision/crosscheck.js');
const { visionBlocks, imageStats, VISION_MAX_SIDE } = await import('../engines/vision/prepare.js');

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');
const SAMPLES = new URL('../../../samples/', import.meta.url);
const TEMPLATE = 'dashboard-sales-powerbi';
let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}
const created: string[] = [];
const uploaded: string[] = [];

// ---------------------------------------------------------------------------
const png = (w: number, h: number, draw?: (ctx: ReturnType<ReturnType<typeof createCanvas>['getContext']>) => void) => {
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  if (draw) draw(ctx);
  else {
    ctx.fillStyle = '#118DFF';
    ctx.fillRect(w * 0.1, h * 0.3, w * 0.2, h * 0.6);
    ctx.fillStyle = '#252423';
    ctx.font = '40px sans-serif';
    ctx.fillText('Revenue by region', w * 0.1, h * 0.2);
  }
  return c.toBuffer('image/png');
};
async function pdfWithPages(n: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < n; i++) doc.addPage([600, 400]).drawText(`Dashboard page ${i + 1}`, { x: 50, y: 300, size: 24 });
  return Buffer.from(await doc.save());
}
const VALUE_CHECKS = findTemplate(TEMPLATE)!.draft.value_checks!;
/** Round 4: a 45-row sales dataset (2024 total ₹18.7 lakh), as in the live AI-generated assignment. */
const SMALL_CHECKS = [
  { label: 'Total revenue 2024', expected: '1870000', tolerance: 1 },
  { label: 'Number of orders', expected: '45', tolerance: 0 },
  { label: 'Average order value', expected: '41555.56', tolerance: 0.01 },
  { label: 'Top product by revenue', expected: 'Laptop', tolerance: 0 },
  { label: 'Top region by revenue', expected: 'North', tolerance: 0 },
];
const GOOD_READINGS = [
  { label: 'Total revenue 2024', shown_as: '₹1,15,85,000', page: 1 },
  { label: 'Number of orders', shown_as: '213', page: 1 },
  { label: 'Average order value', shown_as: '₹54,389.67', page: 1 },
  { label: 'Top product by revenue', shown_as: 'Laptop', page: 1 },
  { label: 'Top region by revenue', shown_as: 'East', page: 1 },
];

async function unitChecks() {
  const n = (s: string) => parseShown(s)?.value;
  check('parse: ₹1,15,85,000 (Indian grouping) = 11585000', n('₹1,15,85,000') === 11585000);
  check('parse: units Cr / L / K / M and Rs.', n('₹1.16 Cr') === 11600000 && n('115.85 L') === 11585000 && n('54.4K') === 54400 && n('11.59M') === 11590000 && n('Rs. 54,389.67') === 54389.67, `${n('₹1.16 Cr')} ${n('115.85 L')} ${n('54.4K')} ${n('11.59M')}`);
  check('parse: text is not a number', parseShown('Laptop') === null && parseShown('') === null);

  const all = crossCheck(GOOD_READINGS, VALUE_CHECKS);
  check('cross-check: all five KPIs match (number, Indian format, text)', all.matched === 5 && all.total === 5, all.results.map((r) => r.status).join(','));
  check('…line reads "KPI \'Total revenue 2024\' read as ₹1,15,85,000 on page 1 → matches expected ✓"', all.results[0].line === "KPI 'Total revenue 2024' read as ₹1,15,85,000 on page 1 → matches expected ✓", all.results[0].line);
  const rounded = crossCheck([{ label: 'Total revenue 2024', shown_as: '₹1.16 Cr', page: 1 }], VALUE_CHECKS.slice(0, 1));
  check('cross-check: "₹1.16 Cr" matches 11585000 as rounded on the dashboard', rounded.results[0].status === 'match' && rounded.results[0].rounded === true, rounded.results[0].line);
  const wrong = crossCheck([{ ...GOOD_READINGS[0], shown_as: '₹86,26,150' }, ...GOOD_READINGS.slice(1, 3), { label: 'top product', shown_as: 'laptop', page: 2 }], VALUE_CHECKS);
  const st = wrong.results.map((r) => r.status);
  check('cross-check: wrong total ✗, missing KPI "not shown", text match ignores case', st[0] === 'mismatch' && st[3] === 'match' && st[4] === 'not_shown' && wrong.matched === 3, `${st.join(',')} · ${wrong.results[0].line}`);

  // Round 4: KPI totals far from the dataset's → a different dataset (same policy as workbooks).
  const other = kpiDatasetMismatch(crossCheck([{ ...GOOD_READINGS[0], shown_as: '₹1.16 Cr' }, ...GOOD_READINGS.slice(1)], SMALL_CHECKS));
  check('different dataset: ₹1.16 Cr and 213 orders on a 45-row dataset (₹18.7 lakh) → mismatch, about 5–6×', !!other && /5–6×/.test(other.short) && !/1870000|\b45\b/.test(other.short), JSON.stringify(other));
  check('…one wrong KPI (₹86,26,150 vs 1.16 Cr) is a mismatch, not another dataset', kpiDatasetMismatch(wrong) === null);
  check('…all KPIs right → no dataset mismatch', kpiDatasetMismatch(all) === null);
  const nr = notRunReport(crossCheck(GOOD_READINGS, SMALL_CHECKS));
  check('…value checks "not run": nothing counts as checked', nr.total === 0 && nr.matched === 0 && nr.results.every((r) => r.status === 'not_run'));

  // Confidence cap and badge (postprocess)
  const rubric = [
    { id: 'c1', name: 'Accuracy', max_marks: 5 },
    { id: 'c2', name: 'Layout', max_marks: 5 },
  ];
  const index = { files: {}, questions: [], sheets: {}, pages: 2, samples: 0 };
  const ai = (evidence: object[] = [{ page: 1, visual: 'Total revenue 2024 KPI card' }], marks = 5) => ({
    relevance: 'relevant' as const,
    requirements: [],
    relevance_note: '',
    criteria: rubric.map((r) => ({ criterion_id: r.id, marks, max_marks: r.max_marks, reason: 'ok', evidence: evidence as never, confidence: 'high' as const })),
    total: 0,
    strengths: [],
    improvements: [],
    confidence: 'high' as const,
    flags: [],
  });
  const pp = (a: ReturnType<typeof ai>, vision?: { crossChecked: number; allMatch: boolean }, failedRefs?: Record<string, string>) =>
    postprocess({ ai: a, rubric, index, latePenaltyPct: 0, engineRan: false, fallbackUsed: false, cutRatio: 0, vision, failedRefs });
  const noCross = pp(ai(), { crossChecked: 0, allMatch: false });
  check('vision without cross-checks → badge ai_read, confidence capped at medium, no auto-release', noCross.badge === 'ai_read' && noCross.confidence === 'medium' && !noCross.auto_release_ok, `${noCross.badge} ${noCross.confidence}`);
  const allMatch = pp(ai(), { crossChecked: 5, allMatch: true });
  check('vision with every cross-check matching → high allowed', allMatch.confidence === 'high' && allMatch.badge === 'ai_read');
  const someWrong = pp(ai([{ page: 2, visual: 'Revenue by region' }], 3), { crossChecked: 5, allMatch: false });
  check('vision with a cross-check mismatch → medium', someWrong.confidence === 'medium' && /not every KPI matches/.test(someWrong.confidence_reasons.join()), someWrong.confidence_reasons.join('; '));
  const badPage = pp(ai([{ page: 3, visual: 'Map' }]), { crossChecked: 5, allMatch: true });
  check('evidence on a page that does not exist is removed → that criterion low', badPage.criteria.every((c) => c.evidence.length === 0 && c.confidence === 'low') && !/does not exist/.test(badPage.criteria[0].notes.join()) /* Round 6: that bookkeeping goes to the server log, not to faculty */, badPage.criteria[0].notes.join());
  const noPage = pp(ai([{ visual: 'Revenue chart' }]), { crossChecked: 5, allMatch: true });
  check('a visual without its page is removed', noPage.criteria[0].evidence.length === 0 && noPage.criteria[0].confidence === 'low' && !/needs its page/.test(noPage.criteria[0].notes.join()));
  const disagree = pp(ai(), { crossChecked: 5, allMatch: false }, { 'kpi:Total revenue 2024': 'the dashboard shows ₹86,26,150, expected 11585000' });
  check('full marks citing the KPI card that differs → "AI and code check disagree", low', disagree.flags.some((f) => f.type === 'ai_code_disagree' && /86,26,150/.test(f.detail)) && disagree.confidence === 'low', JSON.stringify(disagree.flags).slice(0, 160));
  // Round 4: "AI and code disagree" only on correctness criteria, on every engine: Chart choice / Layout cite the wrong KPI card → no flag.
  const vis = postprocess({ ai: ai(), rubric: [{ id: 'c1', name: 'Chart choice', max_marks: 5, category: 'visuals' }, { id: 'c2', name: 'Layout', max_marks: 5 }], index, latePenaltyPct: 0, engineRan: false, fallbackUsed: false, cutRatio: 0, vision: { crossChecked: 5, allMatch: false }, failedRefs: { 'kpi:Total revenue 2024': 'the dashboard shows ₹86,26,150, expected 11585000' } });
  check('full marks on Chart choice / Layout citing the KPI card that differs → no "AI and code check disagree"', !vis.flags.some((f) => f.type === 'ai_code_disagree') && vis.criteria.every((c) => c.confidence !== 'low'), JSON.stringify(vis.flags).slice(0, 160));
  const kpiAcc = postprocess({ ai: ai(), rubric: [{ id: 'c1', name: 'KPI accuracy', max_marks: 5 }, { id: 'c2', name: 'Layout', max_marks: 5 }], index, latePenaltyPct: 0, engineRan: false, fallbackUsed: false, cutRatio: 0, vision: { crossChecked: 5, allMatch: false }, failedRefs: { 'kpi:Total revenue 2024': 'the dashboard shows ₹86,26,150, expected 11585000' } });
  check('…but full marks on "KPI accuracy" citing it → disagreement', kpiAcc.flags.some((f) => f.type === 'ai_code_disagree' && /KPI accuracy/.test(f.detail)));
  check('schema: a vision answer needs visuals and kpi_readings', !aiVisionSchema.safeParse(ai()).success && aiVisionSchema.safeParse({ ...ai(), visuals: [], kpi_readings: [] }).success);

  // Page cap and image size
  const twelve = await visionBlocks([{ name: 'long.pdf', mime: 'application/pdf', buffer: await pdfWithPages(12) }]);
  const doc = twelve.blocks.find((b) => b.type === 'document') as { source: { data: string } } | undefined;
  const sentPages = doc ? (await PDFDocument.load(Buffer.from(doc.source.data, 'base64'))).getPageCount() : 0;
  check('page cap: a 12-page PDF → the AI gets the first 10, noted for the report', twelve.pages_total === 12 && twelve.pages_sent === 10 && sentPages === 10 && /first 10 of 12/.test(twelve.note ?? ''), `${sentPages} · ${twelve.note}`);
  const big = await visionBlocks([{ name: 'big.png', mime: 'image/png', buffer: png(3200, 1800) }]);
  const img = big.blocks.find((b) => b.type === 'image') as { source: { data: string } } | undefined;
  const dims = img ? await loadImage(Buffer.from(img.source.data, 'base64')) : null;
  check(`image resize: 3200×1800 → longest side ${VISION_MAX_SIDE}`, big.images_resized === 1 && dims?.width === VISION_MAX_SIDE && dims.height === Math.round(1800 * (VISION_MAX_SIDE / 3200)), `${dims?.width}×${dims?.height}`);
  const many = await visionBlocks(Array.from({ length: 11 }, (_, i) => ({ name: `s${i}.png`, mime: 'image/png', buffer: png(900, 500) })));
  check('page cap: 11 screenshots → 10 sent', many.pages_sent === 10 && many.blocks.filter((b) => b.type === 'image').length === 10);
  const flat = await imageStats(png(1200, 700, () => undefined));
  const small = await imageStats(png(600, 400));
  check('image checks: one flat colour is "empty"; a 600 px image is small', flat.flat && !small.flat && small.width === 600);
}

// ---------------------------------------------------------------------------
const ids = async () => ({
  fa: (await pool.query(`select id from public.profiles where email = 'faculty.a@parakh.demo'`)).rows[0].id as string,
  s1: (await pool.query(`select id from public.profiles where email = 'student1@parakh.demo'`)).rows[0].id as string,
  cohort: (await pool.query(`select id from public.cohorts where is_demo and domain = 'DA' order by start_date limit 1`)).rows[0].id as string,
});

async function makeAssignment(valueChecks: boolean | typeof VALUE_CHECKS = true) {
  const t = findTemplate(TEMPLATE)!;
  const { fa, cohort } = await ids();
  const {
    rows: [a],
  } = await pool.query(
    `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks,
        status, deadline, late_policy, late_penalty_pct_per_day, type_config, published_at, is_demo)
     values ($1, '[test-vision] Dashboard', $2, 'DA', 'dashboard', 'template', $3, $4, 'published', now() + interval '2 days', 'allow', 10, $5, now(), true)
     returning id`,
    [fa, t.draft.problem_statement, { ...t.draft, origin: { source: 'template', template_id: t.id } }, t.draft.total_marks, JSON.stringify({ type_notes: t.draft.type_notes, value_checks: valueChecks === true ? t.draft.value_checks : valueChecks || [] })],
  );
  created.push(a.id);
  for (const [i, c] of t.draft.rubric.entries()) {
    await pool.query(`insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position) values ($1,$2,$3,$4,$5,$6)`, [a.id, c.name, c.description, c.max_marks, JSON.stringify(c.levels), i]);
  }
  await pool.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [a.id, cohort]);
  return a.id as string;
}

/** One ingested latest submission of the given file on a dashboard assignment. */
async function fixture(file: Buffer, name: string, mime: string, opts: { valueChecks?: boolean | typeof VALUE_CHECKS } = {}) {
  const assignmentId = await makeAssignment(opts.valueChecks ?? true);
  const { s1, cohort } = await ids();
  const path = `test-vision/${randomUUID()}-${name}`;
  const up = await supabaseAdmin.storage.from(SUBMISSION_BUCKET).upload(path, file, { contentType: mime });
  if (up.error) throw new Error(`upload: ${up.error.message}`);
  uploaded.push(path);
  const {
    rows: [s],
  } = await pool.query(
    `insert into public.submissions (assignment_id, student_id, cohort_id, type, file_paths, insights_text, status, is_latest, is_late, late_penalty_pct, receipt_code, checks)
     values ($1, $2, $3, 'dashboard', $4, 'East leads revenue.', 'submitted', true, false, 0, 'PK-V' || substr(md5(random()::text), 1, 6), '[]') returning id`,
    [assignmentId, s1, cohort, JSON.stringify([{ path, name, mime, size: file.length }])],
  );
  await pool.query(`insert into public.jobs (submission_id, kind, queue, status, attempts) values ($1, 'ingest', $2, 'done', 1)`, [s.id, QUEUE]);
  await runIngest(s.id);
  const pics = (await pool.query(`select bundle->'page_images' as p from public.evidence_bundles where submission_id = $1`, [s.id])).rows[0]?.p ?? [];
  for (const p of pics as { path: string }[]) uploaded.push(p.path);
  return { assignmentId, submissionId: s.id as string, pages: pics.length as number };
}
const evalRow = async (id: string) => (await pool.query(`select * from public.evaluations where submission_id = $1`, [id])).rows[0];
const stages = async (id: string) => (await pool.query(`select stage, message from public.evaluation_events where submission_id = $1 order by id`, [id])).rows;

type Mock = Parameters<typeof __test.setMock>[0];
const visionMock = (readings: typeof GOOD_READINGS, cite: object = { page: 1, visual: 'Monthly revenue line chart' }, marks?: number, flags: { type: string; detail: string }[] = []): Mock => ({ rubric }) => ({
  relevance: 'relevant' as const,
  requirements: [],
  relevance_note: '',
  criteria: rubric.map((c) => ({ criterion_id: c.id, marks: marks ?? c.max_marks - 1, max_marks: c.max_marks, reason: 'Read from the dashboard.', evidence: [cite], confidence: 'high' })),
  total: 0,
  strengths: [],
  improvements: [],
  confidence: 'high',
  flags,
  visuals: [{ page: 1, type: 'line', title: 'Monthly revenue 2024', shows: 'revenue by month', labels_clear: true, legend_clear: true, filters: ['Year = 2024'], kpis: [], issues: [] }],
  kpi_readings: readings,
});

async function flowChecks() {
  const goodPdf = await readFile(new URL('dashboard-sales-good.pdf', SAMPLES));
  const g = await fixture(goodPdf, 'dashboard.pdf', 'application/pdf');
  check('ingest: page pictures of the PDF saved for faculty (2 pages)', g.pages === 2, String(g.pages));
  let facts = '';
  let block = '';
  const m = visionMock(GOOD_READINGS);
  __test.setMock((ctx) => {
    facts = ctx.facts;
    block = ctx.system;
    return m!(ctx);
  });
  await runEvaluate(g.submissionId);
  __test.setMock(null);
  const ge = await evalRow(g.submissionId);
  check('good dashboard: badge ai_read (never "verified")', ge.badge === 'ai_read');
  check('every KPI cross-checked and matching → confidence high allowed', ge.confidence === 'high' && ge.ai_result.cross_check?.matched === 5, `${ge.confidence} ${ge.ai_result.cross_check?.matched}`);
  check('visuals and page counts saved; report records pages sent', ge.ai_result.visuals?.length === 1 && ge.ai_result.vision?.pages_sent === 2 && ge.ingestion_report.vision?.pages_sent === 2);
  check('the AI is told code cannot verify dashboards; expected values are in the assignment block', /Code cannot read values in a dashboard/.test(facts) && /Total revenue 2024: 11585000/.test(block));
  const gev = await stages(g.submissionId);
  check('events: one cross-check line per KPI, no "Verified with code"', gev.filter((e) => e.stage === 'crosscheck_detail').length === 5 && !gev.some((e) => e.stage === 'verify_done'), gev.map((e) => e.stage).join(','));

  // Mistakes: the AI reads the wrong total → mismatch, medium; full marks citing that KPI card → disagreement.
  const badPdf = await readFile(new URL('dashboard-sales-mistakes.pdf', SAMPLES));
  const b = await fixture(badPdf, 'dashboard.pdf', 'application/pdf');
  const wrongReadings = [{ ...GOOD_READINGS[0], shown_as: '₹86,26,150' }, ...GOOD_READINGS.slice(1)];
  __test.setMock(visionMock(wrongReadings, { page: 2, visual: 'Revenue share by month pie' }));
  await runEvaluate(b.submissionId);
  const be = await evalRow(b.submissionId);
  check('mistakes: total ✗ in the cross-check, confidence medium (not high)', be.ai_result.cross_check.matched === 4 && be.ai_result.cross_check.results[0].status === 'mismatch' && be.confidence === 'medium', `${be.confidence} ${be.ai_result.cross_check.matched}`);
  const b2 = await fixture(badPdf, 'dashboard.pdf', 'application/pdf');
  __test.setMock(visionMock(wrongReadings, { page: 1, visual: 'Total revenue 2024 KPI card' }, 5));
  await runEvaluate(b2.submissionId);
  const b2e = await evalRow(b2.submissionId);
  check('full marks citing the wrong KPI card → "AI and code check disagree"', b2e.flags.some((f: { type: string }) => f.type === 'ai_code_disagree') && b2e.confidence === 'low');

  // Round 4 live case: the full sales dashboard (213 orders, ₹1.16 Cr) on a 45-row sales assignment (₹18.7 lakh).
  const od = await fixture(goodPdf, 'dashboard.pdf', 'application/pdf', { valueChecks: SMALL_CHECKS });
  __test.setMock(visionMock([{ ...GOOD_READINGS[0], shown_as: '₹1.16 Cr' }, ...GOOD_READINGS.slice(1)], { page: 1, visual: 'Total revenue 2024 KPI card' }, 5, [
    { type: 'suspicious', detail: 'The figures are 5–6× the dataset totals; the dashboard may have been built from a different dataset.' },
  ]));
  await runEvaluate(od.submissionId);
  const ode = await evalRow(od.submissionId);
  const odc = (name: string) => ode.ai_result.criteria.find((c: { name: string }) => c.name === name);
  check('different dataset (dashboard): one "Different dataset" flag, no Suspicious, no "AI and code disagree"',
    ode.flags.filter((f: { type: string }) => f.type === 'different_dataset').length === 1 && !ode.flags.some((f: { type: string }) => f.type === 'suspicious' || f.type === 'ai_code_disagree'), JSON.stringify(ode.flags).slice(0, 300));
  check('…Accuracy 0 (correctness), Choice of visuals keeps its marks', odc('Accuracy').marks === 0 && /dashboard uses a different dataset/.test(odc('Accuracy').reason) && odc('Choice of visuals').marks === 5, `${odc('Accuracy').marks} ${odc('Choice of visuals').marks}`);
  check('…value checks "not run"', ode.ai_result.cross_check.total === 0 && ode.ai_result.cross_check.results.every((r: { status: string }) => r.status === 'not_run'));
  const ode2 = await stages(od.submissionId);
  check('…one student line, the same wording as Excel: "Your dashboard doesn\'t match the assignment dataset (…)"',
    ode2.filter((e) => e.stage === 'crosscheck_detail').length === 1 && /^Your dashboard doesn't match the assignment dataset \(its figures are/.test(ode2.find((e) => e.stage === 'crosscheck_detail')!.message), ode2.map((e) => e.message).join(' | ').slice(0, 300));

  // No value checks on the assignment → no cross-check → at most medium.
  const n = await fixture(goodPdf, 'dashboard.pdf', 'application/pdf', { valueChecks: false });
  __test.setMock(visionMock(GOOD_READINGS));
  await runEvaluate(n.submissionId);
  const ne = await evalRow(n.submissionId);
  check('no value checks → confidence capped at medium, no cross-check', ne.confidence === 'medium' && !ne.ai_result.cross_check, ne.confidence);

  // 12-page PDF: the AI reads 10; a citation of page 11 is removed.
  const long = await fixture(await pdfWithPages(12), 'long.pdf', 'application/pdf');
  __test.setMock(visionMock(GOOD_READINGS, { page: 11, visual: 'Appendix table' }));
  await runEvaluate(long.submissionId);
  __test.setMock(null);
  const le = await evalRow(long.submissionId);
  check('12-page PDF: 10 pages sent, page pictures for 10, page 11 evidence removed', le.ingestion_report.vision?.pages_sent === 10 && le.ingestion_report.vision?.pages_total === 12 && long.pages === 10 && le.ai_result.criteria.every((c: { evidence: unknown[] }) => c.evidence.length === 0), `${le.ingestion_report.vision?.pages_sent} ${long.pages}`);
  const lev = await stages(long.submissionId);
  check('ingest event says only the first 10 of 12 pages are read', lev.some((e) => e.message === 'Only the first 10 of 12 pages are read'));

  // PNG screenshot: one page, picture saved.
  const shot = await fixture(await readFile(new URL('dashboard-sales-screenshot.png', SAMPLES)), 'dashboard.png', 'image/png');
  await runEvaluate(shot.submissionId);
  const se = await evalRow(shot.submissionId);
  check('PNG screenshot: one page, picture saved, default mock evaluates (ai_read)', shot.pages === 1 && se?.badge === 'ai_read' && se.ai_result.vision?.pages_sent === 1);
  return { mistakes: b };
}

// ---------------------------------------------------------------------------
async function apiChecks(mistakes: { submissionId: string; assignmentId: string }) {
  const health = await fetch(`${API}/api/health`).then((r) => r.ok).catch(() => false);
  if (!health) {
    failures++;
    console.log(`FAIL  API checks need a test server at ${API} (AI_MOCK=1 WORKER_ENABLED=true JOB_QUEUE=test)`);
    return;
  }
  const anon = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const token = async (email: string) => (await anon.auth.signInWithPassword({ email, password: env.DEMO_PASSWORD })).data.session!.access_token;
  const s1 = await token('student1@parakh.demo');
  const fa = await token('faculty.a@parakh.demo');
  const get = async (t: string, path: string) => {
    const r = await fetch(`${API}/api${path}`, { headers: { Authorization: `Bearer ${t}` } });
    return { status: r.status, text: await r.text() };
  };
  const quick = async (files: { name: string; type: string; bytes: Buffer }[]) => {
    const fd = new FormData();
    fd.append('insights_text', 'East leads revenue; May is the best month; laptops bring most of the revenue.');
    for (const f of files) fd.append('files', new Blob([new Uint8Array(f.bytes)], { type: f.type }), f.name);
    const r = await fetch(`${API}/api/student/assignments/${mistakes.assignmentId}/check`, { method: 'POST', headers: { Authorization: `Bearer ${s1}` }, body: fd });
    return (await r.json()) as { ok: boolean; checks: { level: string; text: string }[] };
  };
  const pbix = await quick([{ name: 'sales.pbix', type: 'application/octet-stream', bytes: Buffer.from('PK\u0003\u0004 fake') }]);
  check('.pbix → error with export guidance', !pbix.ok && pbix.checks.some((c) => c.level === 'error' && /Export your dashboard as PDF \(File → Export → PDF\) and upload that/.test(c.text)), JSON.stringify(pbix.checks));
  const twbx = await quick([{ name: 'sales.twbx', type: 'application/octet-stream', bytes: Buffer.from('PK\u0003\u0004 fake') }]);
  check('.twbx → the same guidance', !twbx.ok && twbx.checks.some((c) => /File → Export → PDF/.test(c.text)));
  const small = await quick([{ name: 'small.png', type: 'image/png', bytes: png(600, 400) }]);
  check('a 600 px screenshot → warning "This image may be too small to read."', small.ok && small.checks.some((c) => c.level === 'warning' && /may be too small to read/.test(c.text)), JSON.stringify(small.checks));
  const empty = await quick([{ name: 'blank.png', type: 'image/png', bytes: png(1200, 700, () => undefined) }]);
  check('a one-colour screenshot → error (looks empty)', !empty.ok && empty.checks.some((c) => c.level === 'error' && /looks empty/.test(c.text)), JSON.stringify(empty.checks));
  const fine = await quick([{ name: 'ok.png', type: 'image/png', bytes: png(1600, 900) }]);
  check('a normal 1600 px screenshot passes', fine.ok && !fine.checks.some((c) => c.level !== 'ok'), JSON.stringify(fine.checks));

  // Students see nothing of the AI reading or the cross-check before release.
  const id = mistakes.submissionId;
  const seen = [await get(s1, `/submissions/${id}/events`), await get(s1, `/student/submissions/${id}`), await get(s1, `/student/assignments`), await get(s1, `/student/assignments/${mistakes.assignmentId}`)];
  const leak = seen.filter((r) => /crosscheck|cross_check|kpi_readings|"visuals"|86,26,150|11585000|value_checks|ai_result|total_ai|page_images/.test(r.text));
  check('student before release: no cross-check, KPI readings, visuals or marks', seen.every((r) => r.status === 200) && leak.length === 0, leak[0]?.text.slice(0, 160));
  const panel = JSON.parse((await get(fa, `/faculty/submissions/${id}`)).text);
  check('faculty panel: page pictures (signed links), cross-check and visuals', panel.pages?.length === 2 && /^https?:/.test(panel.pages[0].url ?? '') && panel.evaluation?.ai_result?.cross_check?.results?.[0]?.status === 'mismatch' && panel.evaluation.ai_result.visuals.length > 0);
  const pic = panel.pages?.[0]?.url ? await fetch(panel.pages[0].url) : null;
  check('…the page picture opens (PNG)', pic?.status === 200 && pic.headers.get('content-type') === 'image/png');
  const fev = await get(fa, `/submissions/${id}/events`);
  check('faculty sees the cross-check events', /KPI 'Total revenue 2024' read as ₹86,26,150/.test(fev.text));
  await pool.query(`update public.submissions set status = 'released' where id = $1`, [id]);
  check('student after release, before the deadline: cross-check lines (they name the expected value) stay hidden', !/KPI 'Total revenue 2024'/.test((await get(s1, `/submissions/${id}/events`)).text));
  const dl = (await pool.query(`select deadline from public.assignments where id = $1`, [mistakes.assignmentId])).rows[0].deadline;
  await pool.query(`update public.assignments set deadline = now() - interval '1 hour' where id = $1`, [mistakes.assignmentId]);
  check('student after release and the deadline: cross-check lines visible', /KPI 'Total revenue 2024'/.test((await get(s1, `/submissions/${id}/events`)).text));
  await pool.query(`update public.assignments set deadline = $2 where id = $1`, [mistakes.assignmentId, dl]);

  // Template extras: the dataset to download (sample answers are not served in the product).
  const a = JSON.parse(seen[3].text);
  check('student: dataset offered, no sample answers in the API', a.dataset === 'sales_data.xlsx' /* Round 13 #11b: the name the instructions use */ && !('sample_kinds' in a) && !('samples_available' in a), a.dataset);
}

async function main() {
  try {
    console.log('— Unit: cross-check, confidence cap, evidence, page cap, image checks');
    await unitChecks();
    console.log('— Evaluation flow (in-process, mock AI)');
    const { mistakes } = await flowChecks();
    console.log('— API');
    await apiChecks(mistakes);
  } finally {
    if (created.length) await (await import('./testCleanup.js')).deleteTestAssignments(created);
    if (uploaded.length) await supabaseAdmin.storage.from(SUBMISSION_BUCKET).remove(uploaded);
    await pool.end();
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll vision checks passed');
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
