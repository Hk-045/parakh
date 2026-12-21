// Step 16 checks: the Excel engine (value checks, structural checks, AI facts, disagreement, student gating).
// Run: npm run test:excel -w server [-- http://localhost:4011]
// The API part needs a test server: AI_MOCK=1 WORKER_ENABLED=true JOB_QUEUE=test.
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';

process.env.AI_MOCK = '1'; // before env.ts is loaded (dynamic imports below)
const QUEUE = 'test-inproc';
process.env.JOB_QUEUE = QUEUE;

const { env } = await import('../env.js');
const { pool } = await import('../lib/db.js');
const { supabaseAdmin } = await import('../lib/supabase.js');
const { SUBMISSION_BUCKET } = await import('../lib/storage.js');
const { createClient } = await import('@supabase/supabase-js');
const { findTemplate } = await import('../assignments/templates.js');
const { computeChecks, roundingFor } = await import('../assignments/dataset.js');
const { salesValueChecks, cleanOrders } = await import('../assignments/excelDataset.js');
const { runIngest } = await import('../ingest/index.js');
const { runEvaluate, __test } = await import('../engines/evaluate/index.js');
const { checkWorkbook, excelEventLine, hardcodedNumbers, readCells, rangeCells, EXTERNAL_REF } = await import('../engines/excel/checks.js');

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');
const SAMPLES = new URL('../../../samples/', import.meta.url);
let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}
const created: string[] = [];
const uploaded: string[] = [];

// ---------------------------------------------------------------------------
// A tiny .xlsx builder: [ref, value, formula?] per cell. Strings are inline; a formula with a text value is t="str".
type CellSpec = [ref: string, value: string | number | null, formula?: string];
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function cellXml([ref, value, formula]: CellSpec): string {
  const f = formula ? `<f>${esc(formula.replace(/^=/, ''))}</f>` : '';
  if (value === null) return `<c r="${ref}">${f}<v></v></c>`;
  if (typeof value === 'number') return `<c r="${ref}">${f}<v>${value}</v></c>`;
  if (/^#/.test(value)) return `<c r="${ref}" t="e">${f}<v>${esc(value)}</v></c>`;
  if (formula) return `<c r="${ref}" t="str">${f}<v>${esc(value)}</v></c>`;
  return `<c r="${ref}" t="inlineStr"><is><t>${esc(value)}</t></is></c>`;
}
async function book(sheets: { name: string; cells: CellSpec[] }[], extra: Record<string, string> = {}): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
  );
  sheets.forEach((s, i) => {
    const rows = new Map<number, CellSpec[]>();
    for (const c of s.cells) {
      const r = Number(c[0].replace(/^[A-Z]+/, ''));
      rows.set(r, [...(rows.get(r) ?? []), c]);
    }
    const data = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([r, cs]) => `<row r="${r}">${cs.map(cellXml).join('')}</row>`).join('');
    zip.file(`xl/worksheets/sheet${i + 1}.xml`, `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${data}</sheetData>${extra[`cf:${s.name}`] ?? ''}</worksheet>`);
  });
  for (const [path, xml] of Object.entries(extra)) if (!path.startsWith('cf:')) zip.file(path, xml);
  return zip.generateAsync({ type: 'nodebuffer' });
}
const chartXml = (title: string | null, type = 'bar') =>
  `<?xml version="1.0"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart>${title ? `<c:title><c:tx><c:rich><a:p><a:r><a:t>${title}</a:t></a:r></a:p></c:rich></c:tx></c:title>` : ''}<c:plotArea><c:${type}Chart><c:ser><c:idx val="0"/></c:ser></c:${type}Chart><c:catAx><c:axId val="1"/>${title ? '<c:title><c:tx><c:rich><a:p><a:r><a:t>Region</a:t></a:r></a:p></c:rich></c:tx></c:title>' : ''}</c:catAx><c:valAx><c:axId val="2"/></c:valAx></c:plotArea></c:chart></c:chartSpace>`;

/** Calc sheet: three amounts, a total next to its label, a text answer next to its label. */
const calc = (over: Partial<Record<'total' | 'top', CellSpec>> = {}): CellSpec[] => [
  ['A1', 100, '=50*2'],
  ['A2', 200, '=A1*2'],
  ['A3', 300, '=A1+A2'],
  ['C1', 'Total revenue'],
  over.total ?? ['D1', 600, '=SUM(A1:A3)'],
  ['C2', 'Top product'],
  over.top ?? ['D2', 'Laptop', '=INDEX(F1:F2,1)'],
];

async function unitChecks() {
  const vc = [
    { label: 'Total revenue', expected: '600', tolerance: 1 },
    { label: 'Top product', expected: 'laptop', tolerance: 0 },
  ];
  const r1 = await checkWorkbook(await book([{ name: 'Calc', cells: calc() }]), vc);
  const v1 = r1.checks.find((c) => c.label === 'Total revenue')!;
  // Part B: external workbook links; chart series over the wrong range.
  check('external refs: [Book2.xlsx]Sheet1!A1 and [1]Sheet1!A1 yes, Sheet1!A1 no',
    EXTERNAL_REF.test("='[Book2.xlsx]Sheet1'!A1") && EXTERNAL_REF.test('=[1]Sheet1!B2*2') && !EXTERNAL_REF.test('=Sheet1!A1+SUM(B1:B3)'));
  check('rangeCells: quoted sheet, $ signs, 2D range', JSON.stringify(rangeCells("'My data'!$B$2:$C$3")) === JSON.stringify({ sheet: 'My data', refs: ['B2', 'C2', 'B3', 'C3'] }));
  const ext = await checkWorkbook(await book([{ name: 'Calc', cells: [...calc(), ['E1', 600, "'[Totals.xlsx]Sheet1'!A1"]] }]), vc);
  check('a formula reading another workbook → "External links" fails', ext.checks.find((c) => c.id === 'external_links')?.status === 'fail', ext.checks.find((c) => c.id === 'external_links')?.detail);
  check('no external formulas → "External links" passes', r1.checks.find((c) => c.id === 'external_links')?.status === 'pass');
  const serChart = (f: string) => chartXml('Revenue').replace('<c:ser><c:idx val="0"/></c:ser>', `<c:ser><c:idx val="0"/><c:val><c:numRef><c:f>${f}</c:f></c:numRef></c:val></c:ser>`);
  const okRange = await checkWorkbook(await book([{ name: 'Calc', cells: calc() }], { 'xl/charts/chart1.xml': serChart('Calc!$A$1:$A$3') }), vc);
  const badRange = await checkWorkbook(await book([{ name: 'Calc', cells: calc() }], { 'xl/charts/chart1.xml': serChart('Calc!$C$1:$C$2') }), vc);
  check('chart series over numbers → pass; over text/blank cells → warn', okRange.checks.find((c) => c.id === 'chart_ranges')?.status === 'pass' && badRange.checks.find((c) => c.id === 'chart_ranges')?.status === 'warn', badRange.checks.find((c) => c.id === 'chart_ranges')?.detail);
  check('value found via formula → ✓ with Sheet!Cell', v1.status === 'pass' && v1.found?.ref === 'Calc!D1' && v1.found.via === 'formula', v1.detail);
  const t1 = r1.checks.find((c) => c.label === 'Top product')!;
  check('text match ignores case ("laptop" = "Laptop")', t1.status === 'pass' && t1.found?.ref === 'Calc!D2', t1.detail);

  const typed = await checkWorkbook(await book([{ name: 'Calc', cells: calc({ total: ['D1', 600] }) }]), vc);
  const v2 = typed.checks.find((c) => c.label === 'Total revenue')!;
  check('value found but typed → ⚠ "typed in, not a formula"', v2.status === 'warn' && v2.found?.via === 'typed' && /typed in/.test(v2.detail), v2.detail);

  const missing = await checkWorkbook(await book([{ name: 'Calc', cells: calc() }]), [{ label: 'Profit margin', expected: '0.25', tolerance: 0 }]);
  check('value not found → ✗ "not found in the workbook"', missing.checks[0].status === 'fail' && /not found/.test(missing.checks[0].detail) && missing.checks[0].cells.length === 0, missing.checks[0].detail);
  const wrong = await checkWorkbook(await book([{ name: 'Calc', cells: calc({ total: ['D1', 500, '=SUM(A1:A2)+A3-100'] }) }]), vc);
  const w = wrong.checks.find((c) => c.label === 'Total revenue')!;
  check('labelled answer wrong → ✗ with the cell and its formula', w.status === 'fail' && w.cells[0] === 'Calc!D1' && /holds 500 \(=SUM\(A1:A2\)\+A3-100\)/.test(w.detail), w.detail);
  const elsewhere = await checkWorkbook(await book([{ name: 'Calc', cells: [...calc({ total: ['D1', 500, '=SUM(A1:A2)'] }), ['F5', 600, '=SUM(A1:A3)']] }]), vc);
  const e = elsewhere.checks.find((c) => c.label === 'Total revenue')!;
  check('right number elsewhere but the labelled answer is wrong → still ✗, one plain message (no "does appear ... but not as the answer")',
    e.status === 'fail' && e.cells[0] === 'Calc!D1' && !/appear/.test(e.detail), e.detail);

  // Final audit P1: table lookup (row label x column header), never a header as the answer, question rounding.
  const hr = await checkWorkbook(await book([{ name: 'Summary', cells: [
    ['A1', 'Department'], ['B1', 'Headcount'], ['C1', 'Leavers'], ['D1', 'Avg tenure (years)'],
    ['A2', 'Sales'], ['B2', 6, '=COUNTIF(A1:A3,"x")'], ['C2', 4, '=COUNTIFS(A1:A3,"x")'], ['D2', 1.4, '=AVERAGEIFS(A1:A3,A1:A3,">0")'],
    ['A3', 'IT'], ['B3', 9, '=COUNTIF(A1:A3,"y")'], ['C3', 5, '=COUNTIFS(A1:A3,"y")'], ['D3', 1.4, '=AVERAGEIFS(A1:A3,A1:A3,">0")'],
    ['A6', 'Average tenure of all employees'], ['B6', 1.39, '=AVERAGE(A1:A3)'],
  ] }]), [
    { label: 'IT headcount', expected: '9', tolerance: 0, question: 'Q1' },
    { label: 'Average tenure', expected: '1.4', tolerance: 0.05, question: 'Q2' },
  ]);
  const itH = hr.checks.find((c) => c.label === 'IT headcount')!;
  check('table lookup: "IT" x "Headcount" reads B3 (not the header C1 "Leavers")', itH.status === 'pass' && itH.found?.ref === 'Summary!B3', itH.detail);
  const ten = hr.checks.find((c) => c.label === 'Average tenure')!;
  check('rounding: 1.39 passes a 1-decimal check of 1.4 (tolerance 0.05)', ten.status === 'pass', ten.detail);
  const hdr = await checkWorkbook(await book([{ name: 'S', cells: [['A1', 'Leavers'], ['B1', 'Count'], ['A2', 'All'], ['B2', 'n/a']] }]), [{ label: 'Leavers', expected: '12', tolerance: 0 }]);
  check('a header or text cell is never taken as a number answer', hdr.checks[0].status === 'fail' && !/holds Count/.test(hdr.checks[0].detail), hdr.checks[0].detail);
  const pct = await checkWorkbook(await book([{ name: 'S', cells: [['A1', 'Attrition rate'], ['B1', 0.6, '=C1/D1']] }]), [{ label: 'Attrition rate', expected: '0.600', tolerance: 0.0005, percent: true }]);
  const pct2 = await checkWorkbook(await book([{ name: 'S', cells: [['A1', 'Attrition rate'], ['B1', 60, '=C1/D1*100']] }]), [{ label: 'Attrition rate', expected: '0.600', tolerance: 0.0005, percent: true }]);
  check('percent: 0.6 and 60 both match an expected 60.0%', pct.checks[0].status === 'pass' && pct2.checks[0].status === 'pass', `${pct.checks[0].detail} | ${pct2.checks[0].detail}`);
  const rr = [roundingFor('Average tenure in years, rounded to 1 decimal place.'), roundingFor('Attrition rate as a percentage with 1 decimal.'), roundingFor('How many employees left?'), roundingFor('Total salary to the nearest whole number.')];
  check('rounding read from the question (1 dp, % 1 dp, default 2, whole)', rr[0].decimals === 1 && rr[1].percent && rr[1].decimals === 1 && rr[2].decimals === 2 && rr[3].decimals === 0, JSON.stringify(rr));
  const tbl = { columns: ['dept', 'tenure', 'left'], rows: [['IT', 1, 'Yes'], ['IT', 2, 'No'], ['HR', 1.17, 'Yes'], ['HR', 1.4, 'Yes'], ['Ops', 1.38, 'No']] as any[] };
  const qs = ['How many employees are there in IT?', 'What is the average tenure of all employees in years, rounded to 1 decimal place?', 'What is the attrition rate as a percentage with 1 decimal?'];
  const specs = [
    { label: 'Average tenure', question: 'Q2', op: 'average' as const, column: 'tenure', by: '', where_column: '', where_equals: '' },
    { label: 'Attrition rate', question: 'Q3', op: 'share' as const, column: '', by: '', where_column: 'left', where_equals: 'Yes' },
    { label: 'Total tenure of everyone', question: '', op: 'sum' as const, column: 'tenure', by: '', where_column: '', where_equals: '' },
    { label: 'Average salary', question: 'Q1', op: 'average' as const, column: 'tenure', by: '', where_column: '', where_equals: '' },
  ];
  const ccq = computeChecks(tbl, specs, qs);
  check('computed checks: rounded as the question asks, with question links',
    ccq.length === 2 && ccq[0].expected === '1.4' && ccq[0].tolerance === 0.05 && ccq[0].question === 'Q2' && ccq[1].expected === '0.600' && ccq[1].percent === true && Math.abs(ccq[1].tolerance - 0.0005) < 1e-12,
    JSON.stringify(ccq));
  check('a check no question asks for is dropped (no link, or a question about something else)', !ccq.some((c) => /Total tenure|salary/.test(c.label)), JSON.stringify(ccq.map((c) => c.label)));
  const sizeQ = ['How many employees are in the file?', 'How many employees in IT?'];
  const sizeChecks = computeChecks(tbl, [
    { label: 'Number of employees', question: 'Q1', op: 'count', column: '', by: '', where_column: '', where_equals: '' },
    { label: 'IT headcount', question: 'Q2', op: 'count', column: '', by: '', where_column: 'dept', where_equals: 'IT' },
  ], sizeQ);
  check('P1-9: no value check for the size of the whole file (a count needs a filter); a filtered count stays', sizeChecks.length === 1 && sizeChecks[0].label === 'IT headcount' && sizeChecks[0].expected === '2', JSON.stringify(sizeChecks));
  const tolOk = await checkWorkbook(await book([{ name: 'Calc', cells: calc() }]), [{ label: 'Total revenue', expected: '600.4', tolerance: 0.5 }]);
  const tolBad = await checkWorkbook(await book([{ name: 'Calc', cells: calc() }]), [{ label: 'Total revenue', expected: '600.4', tolerance: 0.1 }]);
  check('tolerance: 600 vs 600.4 passes at ±0.5, fails at ±0.1', tolOk.checks[0].status === 'pass' && tolBad.checks[0].status === 'fail');

  const nocache = await checkWorkbook(await book([{ name: 'Calc', cells: [['A1', null, '=1+1'], ['A2', null, '=A1*3'], ['C1', 'Total revenue'], ['D1', null, '=SUM(A1:A2)']] }]), vc);
  check('no cached values → values_available false, value checks skipped (not failed)', !nocache.values_available && nocache.checks.filter((c) => c.kind === 'value').every((c) => c.status === 'skipped') && nocache.total === nocache.checks.length - 2, `${nocache.values_available} ${nocache.total}`);
  check('…event line says "skipped (values not available)"', excelEventLine(nocache.checks[0]) === 'Total revenue · skipped (values not available)');

  const errs = await checkWorkbook(await book([{ name: 'Calc', cells: [...calc(), ['E1', '#DIV/0!', '=A1/0'], ['E2', '#REF!', '=#REF!+1']] }]), []);
  const ec = errs.checks.find((c) => c.id === 'error_cells')!;
  check('error cells (#DIV/0!, #REF!) → ✗ with their cells', ec.status === 'fail' && ec.cells.join() === 'Calc!E1,Calc!E2', ec.detail);
  const hard = await checkWorkbook(await book([{ name: 'Calc', cells: [...calc(), ['E1', 708, '=D1*1.18']] }]), []);
  const hc = hard.checks.find((c) => c.id === 'hardcoded')!;
  check('hardcoded number in a formula (=D1*1.18) → ⚠', hc.status === 'warn' && hc.cells.includes('Calc!E1') && /1\.18/.test(hc.detail), hc.detail);
  check('small counts, 100 and years are not "hardcoded"', hardcodedNumbers('=ROUND(A1/B1,2)*100').length === 0 && hardcodedNumbers('=SUMIFS(B:B,C:C,2024)').length === 0 && hardcodedNumbers('=A1*0.18').join() === '0.18');
  const typedCol = await checkWorkbook(await book([{ name: 'Calc', cells: [['B1', 1, '=1'], ['B2', 2, '=B1+1'], ['B3', 3, '=B2+1'], ['B4', 99]] }]), []);
  const tc = typedCol.checks.find((c) => c.id === 'typed_numbers')!;
  check('typed number in a formula column → ⚠ with the cell', tc.status === 'warn' && tc.cells.join() === 'Calc!B4', tc.detail);

  const charts = await checkWorkbook(
    await book([{ name: 'Calc', cells: calc() }], {
      'xl/charts/chart1.xml': chartXml('Monthly revenue', 'line'),
      'xl/charts/chart2.xml': chartXml(null),
      'xl/pivotTables/pivotTable1.xml': '<?xml version="1.0"?><pivotTableDefinition name="P1"/>',
      'cf:Calc': '<conditionalFormatting sqref="A1:A3"><cfRule type="colorScale" priority="1"/></conditionalFormatting>',
    }),
    [],
  );
  const cc = charts.checks.find((c) => c.id === 'charts')!;
  check('chart without a title → ⚠ "(no title)"; the titled one is read', cc.status === 'warn' && charts.charts[0].title === 'Monthly revenue' && charts.charts[0].type === 'line' && charts.charts[1].title === null && /\(no title\)/.test(cc.detail), cc.detail);
  check('axis titles counted (1 of 2 on the titled chart, 0 of 2 on the other)', charts.charts[0].axis_titles === 1 && charts.charts[0].axes === 2 && charts.charts[1].axis_titles === 0);
  check('pivot table detected', charts.pivot_tables === 1);
  check('conditional formatting and functions listed', charts.conditional_formats === 1 && charts.functions.includes('SUM') && charts.functions.includes('INDEX'), `${charts.conditional_formats} ${charts.functions}`);
  const none = await checkWorkbook(await book([{ name: 'Calc', cells: calc() }]), []);
  check('no charts → ⚠ "no charts"', none.checks.find((c) => c.id === 'charts')!.status === 'warn');

  // The bundled samples, against the template's value checks (computed by code from the dataset).
  const checks = salesValueChecks();
  const total = cleanOrders().reduce((n, o) => n + o.amount, 0);
  check('template value checks come from the dataset (total = sum of cleaned orders)', checks[0].expected === String(total) && checks[1].expected === String(cleanOrders().length), `${checks[0].expected} ${checks[1].expected}`);
  const good = await checkWorkbook(await readFile(new URL('excel-sales-dashboard-good.xlsx', SAMPLES)), checks);
  check('sample "good": every check passes', good.passed === good.total && good.total === checks.length + 6 && good.charts.length === 2 && good.charts.every((c) => c.title), `${good.passed}/${good.total}`);
  const bad = await checkWorkbook(await readFile(new URL('excel-sales-dashboard-mistakes.xlsx', SAMPLES)), checks);
  const st = (id: string) => bad.checks.find((c) => c.id === id || c.label === id);
  check('sample "mistakes": total ✗ in Calc!I2, typed Calc!D12 ⚠, a chart without a title ⚠', st('Total revenue 2024')?.status === 'fail' && st('Total revenue 2024')?.cells[0] === 'Calc!I2' && st('typed_numbers')?.cells.includes('Calc!D12') === true && st('charts')?.status === 'warn' && bad.charts.some((c) => !c.title), `${bad.passed}/${bad.total}`);

  // Round 2 P1: totals on an "All" row; a long text note read in full.
  const hr2 = findTemplate('excel-hr-attrition-v2')!;
  const v2Buf = await readFile(new URL('excel-hr-attrition-v2-good.xlsx', SAMPLES));
  const v2r = await checkWorkbook(v2Buf, hr2.draft.value_checks as never);
  const v2c = (l: string) => v2r.checks.find((c) => c.label === l);
  check('total locator: "Total leavers" reads the All row (Summary!C6), not the first department (C2)', v2c('Total leavers')?.status === 'pass' && v2c('Total leavers')?.cells[0] === 'Summary!C6', v2c('Total leavers')?.detail);
  check('total locator: "Overall attrition rate" reads Summary!D6 (All row), not D2', v2c('Overall attrition rate')?.status === 'pass' && v2c('Overall attrition rate')?.cells[0] === 'Summary!D6', v2c('Overall attrition rate')?.detail);
  check('total locator: a department check still uses its own row ("Engineering headcount" -> Summary!B3)', v2c('Engineering headcount')?.cells[0] === 'Summary!B3', v2c('Engineering headcount')?.detail);
  const { ingestExcel } = await import('../ingest/excel.js');
  const xl = await ingestExcel(v2Buf);
  const note = xl.sheets.find((x) => x.name === 'Insights')?.first_rows[0]?.cells.A ?? '';
  check('a 387-character insight cell reaches the AI in full (was cut at 100)', note.length === 387 && note.endsWith('first-year targets.'), `${note.length} chars`);

  // Round 3 P1-7: one "different dataset" policy. The sales workbooks on a 40-row HR dataset all get the same verdict.
  const { datasetMismatch, differentDatasetMessage } = await import('../engines/excel/dataset-match.js');
  const { readCells } = await import('../engines/excel/checks.js');
  const sales = { name: 'sales_data.xlsx', rows: 219, columns: ['order_id', 'order_date', 'region', 'product', 'quantity', 'amount'] };
  const hr40 = { name: 'hr_attrition.xlsx', rows: 40, columns: ['employee_id', 'department', 'salary', 'left_company'] };
  const sheetsOf = async (f: string) => (await readCells(await readFile(new URL(f, SAMPLES)))).sheets;
  const goodS = await sheetsOf('excel-sales-dashboard-good.xlsx');
  check('dataset match: the sales workbook on the sales dataset (213 cleaned of 219) is not a mismatch', datasetMismatch(goodS, sales) === null);
  const verdicts = await Promise.all(['excel-sales-dashboard-mistakes.xlsx', 'adversarial/excel-all-typed.xlsx', 'excel-sales-dashboard-good.xlsx'].map(async (f) => datasetMismatch(await sheetsOf(f), hr40)));
  check('dataset match: mistakes, all-typed and good sales workbooks on a 40-row dataset → the same "213 rows vs 40"', verdicts.every((v) => v?.short === '213 rows vs 40' && v.sheet === 'Data'), JSON.stringify(verdicts.map((v) => v?.short)));
  check('dataset match: one student message', differentDatasetMessage(verdicts[0]!) === "Your Data sheet doesn't match the assignment dataset (213 rows vs 40).", differentDatasetMessage(verdicts[0]!));
  check('dataset match: same columns, far fewer rows → mismatch', datasetMismatch(goodS, { ...sales, rows: 900 })?.short === '213 rows vs 900');
  const { runQuickChecks } = await import('../submissions/checks.js');
  const buf = await readFile(new URL('excel-sales-dashboard-mistakes.xlsx', SAMPLES));
  const qc = await runQuickChecks({ submission_type: 'excel', sql_schema: null, sql_seed: null, question_count: 0, dataset: hr40 }, { type: 'excel', files: [{ originalname: 'dashboard.xlsx', buffer: buf, size: buf.length, mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } as never] });
  check('pre-submit: "Your Data sheet doesn\'t match the assignment dataset (213 rows vs 40)" as a warning (submit still allowed)', qc.ok && qc.checks.some((c) => c.level === 'warning' && c.text.startsWith("Your Data sheet doesn't match the assignment dataset (213 rows vs 40).")), JSON.stringify(qc.checks.map((c) => c.text)));
}

// ---------------------------------------------------------------------------
const ids = async () => ({
  fa: (await pool.query(`select id from public.profiles where email = 'faculty.a@parakh.demo'`)).rows[0].id as string,
  s1: (await pool.query(`select id from public.profiles where email = 'student1@parakh.demo'`)).rows[0].id as string,
  cohort: (await pool.query(`select id from public.cohorts where is_demo and domain = 'DA' order by start_date limit 1`)).rows[0].id as string,
});

/** A published Excel assignment (template, with value checks) and one ingested latest submission of the given workbook. */
async function fixture(workbook: Buffer, name: string) {
  const t = findTemplate('excel-sales-dashboard')!;
  const { fa, s1, cohort } = await ids();
  const {
    rows: [a],
  } = await pool.query(
    `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks,
        status, deadline, late_policy, late_penalty_pct_per_day, type_config, published_at, is_demo)
     values ($1, '[test-excel] Excel', $2, 'DA', 'excel', 'template', $3, $4, 'published', now() + interval '2 days', 'allow', 10, $5, now(), true)
     returning id`,
    [fa, t.draft.problem_statement, { ...t.draft, origin: { source: 'template', template_id: t.id } }, t.draft.total_marks, JSON.stringify({ type_notes: t.draft.type_notes, value_checks: t.draft.value_checks })],
  );
  created.push(a.id);
  for (const [i, c] of t.draft.rubric.entries()) {
    await pool.query(`insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position) values ($1,$2,$3,$4,$5,$6)`, [a.id, c.name, c.description, c.max_marks, JSON.stringify(c.levels), i]);
  }
  await pool.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [a.id, cohort]);
  const path = `test-excel/${randomUUID()}.xlsx`;
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const up = await supabaseAdmin.storage.from(SUBMISSION_BUCKET).upload(path, workbook, { contentType: mime });
  if (up.error) throw new Error(`upload: ${up.error.message}`);
  uploaded.push(path);
  const {
    rows: [s],
  } = await pool.query(
    `insert into public.submissions (assignment_id, student_id, cohort_id, type, file_paths, status, is_latest, is_late, late_penalty_pct, receipt_code, checks)
     values ($1, $2, $3, 'excel', $4, 'submitted', true, false, 0, 'PK-X' || substr(md5(random()::text), 1, 6), '[]') returning id`,
    [a.id, s1, cohort, JSON.stringify([{ path, name, mime, size: workbook.length }])],
  );
  await pool.query(`insert into public.jobs (submission_id, kind, queue, status, attempts) values ($1, 'ingest', $2, 'done', 1)`, [s.id, QUEUE]);
  await runIngest(s.id);
  return { assignmentId: a.id as string, submissionId: s.id as string };
}
const evalRow = async (id: string) => (await pool.query(`select * from public.evaluations where submission_id = $1`, [id])).rows[0];
const stages = async (id: string) => (await pool.query(`select stage, message from public.evaluation_events where submission_id = $1 order by id`, [id])).rows;

type Mock = Parameters<typeof __test.setMock>[0];
const fullMarks = (cite: object): Mock => ({ rubric }) => ({
  relevance: 'relevant' as const,
  requirements: [],
  relevance_note: '',
  criteria: rubric.map((c) => ({ criterion_id: c.id, marks: c.max_marks, max_marks: c.max_marks, reason: 'All correct.', evidence: [cite], confidence: 'high' })),
  total: 0,
  strengths: [],
  improvements: [],
  confidence: 'high',
  flags: [],
});

async function flowChecks() {
  // Mistakes sample: facts reach the AI; full marks citing the wrong total → disagreement.
  const mis = await fixture(await readFile(new URL('excel-sales-dashboard-mistakes.xlsx', SAMPLES)), 'dashboard.xlsx');
  let facts = '';
  const mock = fullMarks({ check: 'Total revenue 2024' });
  __test.setMock((ctx) => {
    facts = ctx.facts;
    return mock!(ctx);
  });
  await runEvaluate(mis.submissionId);
  __test.setMock(null);
  const me = await evalRow(mis.submissionId);
  check('the AI gets "Verified facts" with the wrong total (Calc!I2 ✗) and the untitled chart', /Verified facts/.test(facts) && /Total revenue 2024 \(expected 11585000\): Calc!I2 \(next to/.test(facts) && /\(no title\)/.test(facts) && /Calc!D12/.test(facts), facts.split('\n').find((l) => l.includes('Total revenue')));
  check('full marks citing the ✗ value check → low confidence + "AI and code check disagree"', me.flags.some((f: { type: string; detail: string }) => f.type === 'ai_code_disagree' && /AI and code check disagree/.test(f.detail) && /Total revenue 2024/.test(f.detail)) && me.confidence === 'low', JSON.stringify(me.flags).slice(0, 200));
  check('badge verified; {check} evidence kept', me.badge === 'verified' && me.ai_result.criteria[0].evidence.some((e: { check?: string }) => e.check === 'Total revenue 2024'));
  const ev = await stages(mis.submissionId);
  const vd = ev.filter((x) => x.stage === 'verify_detail').map((x) => x.message);
  check('pipeline: one verify_detail per check, then "Verified with code · 11 checks"', vd.length === 11 && vd.includes('Total revenue 2024 ✗ wrong value in Calc!I2') && ev.find((x) => x.stage === 'verify_done')?.message === 'Verified with code · 11 checks', vd.join(' | '));
  const saved = (await pool.query(`select checks from public.evidence_bundles where submission_id = $1`, [mis.submissionId])).rows[0]?.checks?.excel;
  check('Excel check saved with the evidence (8 of 11 pass)', saved?.total === 11 && saved.passed === 8, `${saved?.passed}/${saved?.total}`);

  const bundle = (await pool.query(`select bundle from public.evidence_bundles where submission_id = $1`, [mis.submissionId])).rows[0]?.bundle;
  const dash = bundle?.sheets?.find((x: { name: string }) => x.name === 'Dashboard');
  const data = bundle?.sheets?.find((x: { name: string }) => x.name === 'Data');
  check('digest: text below the first rows (written insights) reaches the AI; raw data sheets send none', dash?.text_cells?.some((t: { cell: string; text: string }) => t.cell === 'A8' && /^Insights:/.test(t.text)) && data?.text_cells?.length === 0, JSON.stringify(dash?.text_cells ?? null).slice(0, 120));

  // The AI copies the label with "(expected …)": still a valid citation, still a disagreement.
  const copied = await fixture(await readFile(new URL('excel-sales-dashboard-mistakes.xlsx', SAMPLES)), 'dashboard.xlsx');
  __test.setMock(fullMarks({ check: 'Total revenue 2024 (expected 11585000)' }));
  await runEvaluate(copied.submissionId);
  const ce = await evalRow(copied.submissionId);
  check('citing "Total revenue 2024 (expected 11585000)" is kept as evidence and still flags the disagreement', ce.ai_result.criteria[0].evidence.length === 1 && ce.flags.some((f: { type: string }) => f.type === 'ai_code_disagree'), JSON.stringify(ce.ai_result.criteria[0].notes));
  const chartsCite = await fixture(await readFile(new URL('excel-sales-dashboard-mistakes.xlsx', SAMPLES)), 'dashboard.xlsx');
  __test.setMock(fullMarks({ check: 'Charts' }));
  await runEvaluate(chartsCite.submissionId);
  const che = await evalRow(chartsCite.submissionId);
  check('full marks citing the "Charts" check (a chart has no title) → disagreement', che.flags.some((f: { type: string; detail: string }) => f.type === 'ai_code_disagree' && /no title/.test(f.detail)), JSON.stringify(che.flags).slice(0, 200));

  // Full marks citing a typed cell → disagreement too; citing a passing check → none.
  const typedCite = await fixture(await readFile(new URL('excel-sales-dashboard-mistakes.xlsx', SAMPLES)), 'dashboard.xlsx');
  __test.setMock(fullMarks({ sheet: 'Calc', cell: 'D12' }));
  await runEvaluate(typedCite.submissionId);
  const te = await evalRow(typedCite.submissionId);
  check('full marks citing the typed cell Calc!D12 → disagreement flag', te.flags.some((f: { type: string }) => f.type === 'ai_code_disagree'));
  const good = await fixture(await readFile(new URL('excel-sales-dashboard-good.xlsx', SAMPLES)), 'dashboard.xlsx');
  __test.setMock(fullMarks({ check: 'Total revenue 2024' }));
  await runEvaluate(good.submissionId);
  const ge = await evalRow(good.submissionId);
  check('good sample, full marks citing a ✓ check → no flags, high confidence, verified', ge.flags.length === 0 && ge.confidence === 'high' && ge.badge === 'verified', JSON.stringify(ge.flags));

  // No cached values: value checks skipped, AI judges the formulas, NOT a flag.
  const raw = await book([{ name: 'Calc', cells: [['A1', null, '=1+1'], ['A2', null, '=A1*3'], ['C1', 'Total revenue 2024'], ['D1', null, '=SUM(A1:A2)']] }], { 'xl/charts/chart1.xml': chartXml('Revenue') });
  const nc = await fixture(raw, 'not-recalculated.xlsx');
  let ncFacts = '';
  const mock2 = fullMarks({ sheet: 'Calc', cell: 'D1' });
  __test.setMock((ctx) => {
    ncFacts = ctx.facts;
    return mock2!(ctx);
  });
  await runEvaluate(nc.submissionId);
  __test.setMock(null);
  const ne = await evalRow(nc.submissionId);
  check('no cached values → facts say "Values not available", value checks skipped', /Values not available/.test(ncFacts) && /skipped|values not available/.test(ncFacts));
  check('…and it is not a flag (confidence high, verified)', ne.flags.length === 0 && ne.confidence === 'high' && ne.badge === 'verified', JSON.stringify(ne.flags));

  return { mistakes: mis, good };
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
  const id = mistakes.submissionId;
  const seen = [await get(s1, `/submissions/${id}/events`), await get(s1, `/student/submissions/${id}`), await get(s1, `/student/assignments`), await get(s1, `/student/assignments/${mistakes.assignmentId}`)];
  const leak = seen.filter((r) => /verify_detail|excel_check|Calc!|wrong value|typed in|no title|11585000|8626150|ai_result|total_ai/.test(r.text));
  const evs = JSON.parse(seen[0].text);
  check('student before release: only "Verified with code · 11 checks", no check details or expected values', seen.every((r) => r.status === 200) && leak.length === 0 && evs.events.some((e: { stage: string; message: string }) => e.stage === 'verify_done' && e.message === 'Verified with code · 11 checks'), leak[0]?.text.slice(0, 160));
  const panel = JSON.parse((await get(fa, `/faculty/submissions/${id}`)).text);
  const total = panel.excel_check?.checks?.find((c: { label: string }) => c.label === 'Total revenue 2024');
  check('faculty panel: excel_check with ✓/⚠/✗, Sheet!Cell and charts', total?.status === 'fail' && total.cells[0] === 'Calc!I2' && panel.excel_check.charts.length === 2 && panel.excel_check.checks.some((c: { id: string; cells: string[] }) => c.id === 'typed_numbers' && c.cells.includes('Calc!D12')));
  const fev = await get(fa, `/submissions/${id}/events`);
  check('faculty: per-check events', /Total revenue 2024 ✗ wrong value in Calc!I2/.test(fev.text));
  await pool.query(`update public.submissions set status = 'released' where id = $1`, [id]);
  const after = await get(s1, `/submissions/${id}/events`);
  check('student after release: per-check results visible', /Total revenue 2024 ✗ wrong value in Calc!I2/.test(after.text));

  // Dataset download (template assignments)
  const a = JSON.parse(seen[3].text);
  const dl = await fetch(`${API}/api/student/assignments/${mistakes.assignmentId}/dataset`, { headers: { Authorization: `Bearer ${s1}` } });
  const buf = Buffer.from(await dl.arrayBuffer());
  const sheet = dl.status === 200 ? (await readCells(buf)).sheets[0] : undefined;
  const n = sheet ? new Set(sheet.cells.map((c) => c.ref.replace(/^[A-Z]+/, ''))).size - 1 : -1;
  check('student: dataset sales_data.xlsx (Round 13 #11b: the name the instructions use) with its row count and months; download is the raw orders (with duplicates)', a.dataset === "sales_data.xlsx" && a.dataset_info?.rows === cleanOrders().length + 6 && /2024/.test(a.dataset_info?.dates ?? '') && dl.status === 200 && buf.subarray(0, 2).toString() === 'PK' && n === cleanOrders().length + 6, `${a.dataset} ${dl.status} rows ${n}`);
}

async function main() {
  try {
    console.log('— Unit: value checks, structural checks, charts, samples');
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
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll Excel checks passed');
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
