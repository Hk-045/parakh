import JSZip from 'jszip';
import { readExcel } from '../../submissions/checks.js';

/**
 * Excel verification (CLAUDE.md §8 excel): facts from the workbook itself, no AI.
 * - Value checks: each expected answer is searched for in every cell (answers can sit anywhere),
 *   formula cells first; raw-data sheets are skipped so "Laptop" in the data doesn't count.
 * - Structural checks: typed numbers in formula columns, error cells, hardcoded numbers in formulas,
 *   charts (type, title, axis titles), plus facts: functions used, pivot tables, conditional formatting.
 */

export interface ValueCheckInput {
  label: string;
  expected: string;
  tolerance?: number;
}

export type ExcelStatus = 'pass' | 'warn' | 'fail' | 'skipped';

export interface ExcelCheck {
  id: string;
  kind: 'value' | 'structure';
  label: string;
  status: ExcelStatus;
  /** One line for faculty and the AI */
  detail: string;
  /** Sheet!Cell references this check points at (found cell, typed cells, error cells...) */
  cells: string[];
  expected?: string;
  found?: { ref: string; via: 'formula' | 'typed'; formula?: string; value: string } | null;
}

export interface ChartFact {
  type: string;
  title: string | null;
  axes: number;
  axis_titles: number;
  series: number;
}

export interface ExcelCheckReport {
  checked_at: string;
  /** false when the file was saved without calculated results */
  values_available: boolean;
  total: number;
  passed: number;
  checks: ExcelCheck[];
  charts: ChartFact[];
  functions: string[];
  pivot_tables: number;
  conditional_formats: number;
  formula_count: number;
  raw_data_sheets: string[];
}

interface Cell {
  sheet: string;
  ref: string;
  value: string | null;
  /** n | s | str | b | e | inlineStr */
  type: string;
  formula?: string;
}

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
const unxml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const NUMERIC = /^\s*[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?\s*$/;
const ERROR = /^#(REF!|DIV\/0!|N\/A|VALUE!|NAME\?|NUM!|NULL!|SPILL!|CALC!)/;
const fmt = (v: string) => (NUMERIC.test(v) ? String(Math.round(Number(v) * 100) / 100) : v);

/** Every cell of every sheet: cached value, type and formula. */
export async function readCells(buf: Buffer): Promise<{ sheets: { name: string; cells: Cell[]; xml: string }[]; zip: JSZip }> {
  const zip = await JSZip.loadAsync(buf);
  const shared: string[] = [];
  const sst = await zip.file('xl/sharedStrings.xml')?.async('string');
  if (sst) for (const si of sst.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(unxml([...si[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
  const workbook = (await zip.file('xl/workbook.xml')?.async('string')) ?? '';
  const rels = (await zip.file('xl/_rels/workbook.xml.rels')?.async('string')) ?? '';
  const targets = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], 'Id');
    const target = attr(m[0], 'Target');
    if (id && target) targets.set(id, target.replace(/^\/?xl\//, '').replace(/^\//, ''));
  }
  const sheets: { name: string; cells: Cell[]; xml: string }[] = [];
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const name = unxml(attr(m[0], 'name') ?? 'Sheet');
    const target = targets.get(attr(m[0], 'r:id') ?? '');
    const xml = (target ? await zip.file(`xl/${target}`)?.async('string') : undefined) ?? '';
    const cells: Cell[] = [];
    for (const c of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(c[1], 'r');
      if (!ref) continue;
      const inner = c[2] ?? '';
      const type = attr(c[1], 't') ?? 'n';
      const raw = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      const inline = inner.match(/<is>([\s\S]*?)<\/is>/)?.[1];
      const value =
        type === 's' && raw !== undefined ? (shared[Number(raw)] ?? '') : inline ? unxml(inline.replace(/<[^>]+>/g, '')) : raw !== undefined && raw !== '' ? unxml(raw) : null;
      const f = inner.match(/<f[^>]*>([\s\S]*?)<\/f>/)?.[1] ?? (/<f\b[^>]*\/>/.test(inner) ? '(shared formula)' : undefined);
      cells.push({ sheet: name, ref, value, type, formula: f !== undefined ? `=${unxml(f)}` : undefined });
    }
    sheets.push({ name, cells, xml });
  }
  return { sheets, zip };
}

const rowOf = (ref: string) => Number(ref.replace(/^[A-Z]+/, ''));
const colOf = (ref: string) => ref.replace(/\d+$/, '').split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const quoteSheet = (s: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s) ? s : `'${s}'`);
export const cellRef = (sheet: string, ref: string) => `${quoteSheet(sheet)}!${ref}`;

/** Numbers typed into a formula, e.g. =B2*1.18. Small counts, 100/1000 and years are fine. */
export function hardcodedNumbers(formula: string): string[] {
  const body = formula
    .replace(/"[^"]*"/g, '""')
    .replace(/('[^']+'|[A-Za-z_][\w.]*)!/g, '')
    .replace(/\$?[A-Z]{1,3}\$?\d+(:\$?[A-Z]{1,3}\$?\d+)?/g, 'R')
    .replace(/\$?[A-Z]{1,3}:\$?[A-Z]{1,3}/g, 'R')
    .replace(/\b[A-Z][A-Z0-9.]*\(/g, '(');
  const out: string[] = [];
  for (const m of body.matchAll(/(?<![\w.])(\d+(?:\.\d+)?)(?![\w.])/g)) {
    const n = Number(m[1]);
    const ok = (Number.isInteger(n) && (n <= 12 || n === 100 || n === 1000 || (n >= 1900 && n <= 2100)));
    if (!ok) out.push(m[1]);
  }
  return out;
}

/** A formula that reads another workbook: '[Book2.xlsx]Sheet1'!A1, [1]Sheet1!A1 or a path. */
export const EXTERNAL_REF = /\[[^\]]*\]\s*[^!]*!|'[A-Za-z]:\\[^']*'!|'?https?:\/\/[^']*'?!/;

/** Cells of an A1 range on one sheet ("Sheet1!$B$2:$B$13", "'My data'!$B$2"), at most 5,000. */
export function rangeCells(range: string): { sheet: string; refs: string[] } | null {
  const m = range.replace(/\$/g, '').match(/^(?:'((?:[^']|'')+)'|([^!]+))!([A-Z]{1,3})(\d+)(?::([A-Z]{1,3})(\d+))?$/);
  if (!m) return null;
  const sheet = (m[1] ?? m[2]).replace(/''/g, "'");
  const col = (c: string) => c.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  const letters = (n: number) => { let t = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) t = String.fromCharCode(65 + ((n - 1) % 26)) + t; return t; };
  const c1 = col(m[3]), r1 = Number(m[4]), c2 = m[5] ? col(m[5]) : c1, r2 = m[6] ? Number(m[6]) : r1;
  const refs: string[] = [];
  for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) {
    refs.push(`${letters(c)}${r}`);
    if (refs.length >= 5000) return { sheet, refs };
  }
  return { sheet, refs };
}

const tokens = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3);

export async function checkWorkbook(buf: Buffer, valueChecks: ValueCheckInput[]): Promise<ExcelCheckReport> {
  const { sheets, zip } = await readCells(buf);
  const facts = await readExcel(buf);
  const all = sheets.flatMap((s) => s.cells);
  const formulas = all.filter((c) => c.formula);
  const valuesAvailable = formulas.length === 0 || formulas.some((c) => c.value !== null);

  // Raw data sheets (many rows, few formulas) are not where answers live.
  const raw = sheets
    .filter((s) => {
      const rows = new Set(s.cells.map((c) => rowOf(c.ref))).size;
      const f = s.cells.filter((c) => c.formula).length;
      return rows >= 50 && f / Math.max(1, s.cells.length) < 0.3;
    })
    .map((s) => s.name);
  const answerCells = all.filter((c) => !raw.includes(c.sheet) && c.value !== null && c.value !== '');

  const checks: ExcelCheck[] = [];
  valueChecks.forEach((vc, i) => {
    const id = `value_${i + 1}`;
    const base = { id, kind: 'value' as const, label: vc.label, expected: vc.expected };
    if (!valuesAvailable) {
      checks.push({ ...base, status: 'skipped', detail: 'values not available: the file was saved without calculated results. Judge the formulas.', cells: [], found: null });
      return;
    }
    const num = NUMERIC.test(vc.expected);
    const tol = Math.max(vc.tolerance ?? 0, 1e-9);
    const match = (c: Cell) =>
      num ? c.value !== null && NUMERIC.test(c.value) && Math.abs(Number(c.value) - Number(vc.expected)) <= tol : c.value!.trim().toLowerCase() === vc.expected.trim().toLowerCase();
    // 1. The student's own labelled answer: the value next to a cell that reads like the check's label.
    const want = tokens(vc.label);
    const labelled = answerCells
      .filter((c) => !NUMERIC.test(c.value!))
      .map((c) => ({ c, score: want.length ? want.filter((t) => tokens(c.value!).includes(t)).length / want.length : 0 }))
      .filter((x) => x.score >= 0.6)
      .sort((a, b) => b.score - a.score);
    let answer: { label: Cell; cell: Cell } | null = null;
    for (const { c: label } of labelled) {
      const row = rowOf(label.ref);
      const col = colOf(label.ref);
      const next = answerCells
        .filter((c) => c !== label && c.sheet === label.sheet && ((rowOf(c.ref) === row && colOf(c.ref) > col && colOf(c.ref) <= col + 3) || (colOf(c.ref) === col && rowOf(c.ref) === row + 1)))
        .sort((a, b) => rowOf(a.ref) - rowOf(b.ref) || colOf(a.ref) - colOf(b.ref))[0];
      if (next) {
        answer = { label, cell: next };
        break;
      }
    }
    const found = (best: Cell, extra = '') => {
      const via = best.formula ? 'formula' : 'typed';
      const where = cellRef(best.sheet, best.ref);
      checks.push({
        ...base,
        status: via === 'formula' ? 'pass' : 'warn',
        detail: (via === 'formula' ? `found in ${where} (formula ${best.formula}) ✓` : `found in ${where}, but typed in, not a formula ⚠`) + extra,
        cells: [where],
        found: { ref: where, via, formula: best.formula, value: best.value! },
      });
    };
    const hits = answerCells.filter(match);
    const elsewhere = hits.find((c) => c.formula) ?? hits[0];
    if (answer && match(answer.cell)) return found(answer.cell);
    if (answer) {
      // The labelled answer is wrong, even if the right number happens to appear somewhere else.
      const where = cellRef(answer.cell.sheet, answer.cell.ref);
      const also = elsewhere ? ` The expected value does appear in ${cellRef(elsewhere.sheet, elsewhere.ref)}${elsewhere.formula ? ` (${elsewhere.formula})` : ''}, but not as the answer.` : '';
      checks.push({
        ...base,
        status: 'fail',
        detail: `${where} next to "${answer.label.value}" holds ${fmt(answer.cell.value!)}${answer.cell.formula ? ` (${answer.cell.formula})` : ' (typed)'} ✗.${also}`,
        cells: [where],
        found: null,
      });
      return;
    }
    // 2. No labelled answer: the value anywhere in the workbook, formula cells first.
    if (elsewhere) return found(elsewhere);
    checks.push({ ...base, status: 'fail', detail: 'not found in the workbook ✗', cells: [], found: null });
  });

  // Structural checks (always)
  const typed = facts.typedInFormulaColumns.map((t) => cellRef(t.sheet, t.cell));
  checks.push({
    id: 'typed_numbers',
    kind: 'structure',
    label: 'Typed numbers',
    status: typed.length ? 'warn' : 'pass',
    detail: typed.length ? `${typed.join(', ')} ${typed.length === 1 ? 'is a typed number' : 'are typed numbers'} in a formula column ⚠` : 'no typed numbers in formula columns ✓',
    cells: typed,
  });
  const errors = all.filter((c) => c.type === 'e' || (c.value !== null && ERROR.test(c.value)));
  checks.push({
    id: 'error_cells',
    kind: 'structure',
    label: 'Error cells',
    status: errors.length ? 'fail' : 'pass',
    detail: errors.length ? `${errors.length} error ${errors.length === 1 ? 'cell' : 'cells'}: ${errors.slice(0, 8).map((c) => `${cellRef(c.sheet, c.ref)} ${c.value}`).join(', ')} ✗` : 'no error cells (#REF!, #DIV/0!, #N/A, #VALUE!) ✓',
    cells: errors.slice(0, 20).map((c) => cellRef(c.sheet, c.ref)),
  });
  const hard = formulas
    .filter((c) => c.formula !== '=(shared formula)')
    .map((c) => ({ c, nums: hardcodedNumbers(c.formula!) }))
    .filter((x) => x.nums.length);
  checks.push({
    id: 'hardcoded',
    kind: 'structure',
    label: 'Hardcoded numbers',
    status: hard.length ? 'warn' : 'pass',
    detail: hard.length
      ? `numbers typed into ${hard.length} ${hard.length === 1 ? 'formula' : 'formulas'}: ${hard.slice(0, 5).map((x) => `${cellRef(x.c.sheet, x.c.ref)} ${x.c.formula}`).join(', ')} ⚠`
      : 'no hardcoded numbers in formulas ✓',
    cells: hard.slice(0, 20).map((x) => cellRef(x.c.sheet, x.c.ref)),
  });
  // Formulas that read another workbook: the values come from a file we (and the faculty) don't have.
  const external = formulas.filter((c) => EXTERNAL_REF.test(c.formula ?? ''));
  const linkParts = Object.keys(zip.files).filter((p) => /^xl\/externalLinks\/externalLink\d+\.xml$/.test(p)).length;
  checks.push({
    id: 'external_links',
    kind: 'structure',
    label: 'External links',
    status: external.length || linkParts ? 'fail' : 'pass',
    detail: external.length || linkParts
      ? `${external.length ? `${external.length} ${external.length === 1 ? 'formula reads' : 'formulas read'} another workbook (${external.slice(0, 3).map((c) => `${cellRef(c.sheet, c.ref)} ${c.formula}`).join(', ')})` : `${linkParts} link(s) to other workbooks`}: those values can't be checked from this file ✗`
      : 'no links to other workbooks ✓',
    cells: external.slice(0, 20).map((c) => cellRef(c.sheet, c.ref)),
  });

  const charts: ChartFact[] = [];
  const seriesRanges: { chart: number; range: string; cells: number; numbers: number; sheetFound: boolean }[] = [];
  for (const file of Object.keys(zip.files).filter((p) => /^xl\/charts\/chart\d+\.xml$/.test(p)).sort()) {
    const xml = await zip.file(file)!.async('string');
    const plot = xml.match(/<(?:c:)?plotArea>([\s\S]*)<\/(?:c:)?plotArea>/)?.[1] ?? xml;
    const types = [...new Set([...plot.matchAll(/<(?:c:)?(\w+)Chart[\s>]/g)].map((m) => m[1]))];
    // The chart title sits outside the plot area; axis titles sit inside their axis.
    const outside = xml.replace(/<(?:c:)?plotArea>[\s\S]*<\/(?:c:)?plotArea>/, '');
    const titleXml = outside.match(/<(?:c:)?title>([\s\S]*?)<\/(?:c:)?title>/)?.[1];
    const title = titleXml ? unxml([...titleXml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((t) => t[1]).join('')) || null : null;
    const axes = [...plot.matchAll(/<(?:c:)?(catAx|valAx|dateAx|serAx)>([\s\S]*?)<\/(?:c:)?\1>/g)];
    // Series values: the cells each series plots. A series over empty or text cells plots nothing real.
    for (const ser of plot.matchAll(/<(?:c:)?ser>([\s\S]*?)<\/(?:c:)?ser>/g)) {
      const f = ser[1].match(/<(?:c:)?val>[\s\S]*?<(?:c:)?f>([\s\S]*?)<\/(?:c:)?f>/)?.[1];
      const range = f ? rangeCells(unxml(f)) : null;
      if (!f || !range) continue;
      const sheet = sheets.find((x) => x.name === range.sheet);
      const byRef = new Map((sheet?.cells ?? []).map((c) => [c.ref, c]));
      const numbers = range.refs.filter((r) => { const v = byRef.get(r)?.value; return v != null && NUMERIC.test(v); }).length;
      seriesRanges.push({ chart: charts.length + 1, range: unxml(f), cells: range.refs.length, numbers, sheetFound: !!sheet });
    }
    charts.push({
      type: types.join('/') || 'chart',
      title,
      axes: axes.length,
      axis_titles: axes.filter((a) => /<(?:c:)?title>/.test(a[2])).length,
      series: [...plot.matchAll(/<(?:c:)?ser>/g)].length,
    });
  }
  const untitled = charts.filter((c) => !c.title).length;
  checks.push({
    id: 'charts',
    kind: 'structure',
    label: 'Charts',
    status: charts.length === 0 || untitled ? 'warn' : 'pass',
    detail:
      charts.length === 0
        ? 'no charts ⚠'
        : `${charts.length} ${charts.length === 1 ? 'chart' : 'charts'}: ${charts.map((c) => `${c.type}${c.title ? ` '${c.title}'` : ' (no title)'}, axis titles ${c.axis_titles} of ${c.axes}`).join('; ')} ${untitled ? '⚠' : '✓'}`,
    cells: [],
  });

  // A series whose cells are mostly not numbers (blank, headers, text) plots the wrong range.
  const badRanges = seriesRanges.filter((r) => !r.sheetFound || r.numbers === 0 || r.numbers / r.cells < 0.5);
  if (seriesRanges.length) {
    checks.push({
      id: 'chart_ranges',
      kind: 'structure',
      label: 'Chart data ranges',
      status: badRanges.length ? 'warn' : 'pass',
      detail: badRanges.length
        ? `${badRanges.map((r) => `chart ${r.chart} plots ${r.range}: ${r.sheetFound ? `${r.numbers} of ${r.cells} cells are numbers` : 'that sheet does not exist'}`).join('; ')} ⚠`
        : `every chart series plots numbers (${seriesRanges.map((r) => r.range).slice(0, 4).join(', ')}) ✓`,
      cells: badRanges.map((r) => r.range).slice(0, 10),
    });
  }

  const functions = [...new Set(formulas.flatMap((c) => [...(c.formula ?? '').matchAll(/\b([A-Z][A-Z0-9.]*)\(/g)].map((m) => m[1].replace(/^_XLFN\./, ''))))].sort();
  const conditional = sheets.reduce((n, s) => n + [...s.xml.matchAll(/<conditionalFormatting\b/g)].length, 0);
  return {
    checked_at: new Date().toISOString(),
    values_available: valuesAvailable,
    total: checks.filter((c) => c.status !== 'skipped').length,
    passed: checks.filter((c) => c.status === 'pass').length,
    checks,
    charts,
    functions,
    pivot_tables: facts.pivots,
    conditional_formats: conditional,
    formula_count: formulas.length,
    raw_data_sheets: raw,
  };
}

/** Pipeline event line (faculty only before release): "Total revenue 2024 ✓ Calc!I2" */
export function excelEventLine(c: ExcelCheck): string {
  if (c.status === 'skipped') return `${c.label} · skipped (values not available)`;
  if (c.kind === 'value') {
    if (c.status === 'pass') return `${c.label} ✓ ${c.found!.ref}`;
    if (c.status === 'warn') return `${c.label} ⚠ typed in ${c.found!.ref}`;
    return c.cells[0] ? `${c.label} ✗ wrong value in ${c.cells[0]}` : `${c.label} ✗ not found`;
  }
  const mark = c.status === 'pass' ? '✓' : c.status === 'warn' ? '⚠' : '✗';
  if (c.status === 'pass') return `${c.label} ${mark}`;
  if (c.id === 'charts') return `${c.label} ${mark} ${c.detail.replace(/ [⚠✓]$/, '')}`;
  return `${c.label} ${mark} ${c.cells.slice(0, 4).join(', ')}`;
}

/** The "Verified facts" block for the AI. */
export function excelFacts(r: ExcelCheckReport): string {
  const lines = r.checks.map((c) => `- ${c.label}${c.kind === 'value' ? ` (expected ${fmt(c.expected!)})` : ''}: ${c.detail}`);
  if (!r.values_available) lines.unshift('- Values not available: the file was saved without calculated results, so value checks were skipped. Judge the calculations from the formulas (not a fault of the student).');
  lines.push(`- Functions used: ${r.functions.join(', ') || 'none'} · ${r.formula_count} formulas · pivot tables: ${r.pivot_tables} · conditional formatting: ${r.conditional_formats} ${r.conditional_formats === 1 ? 'range' : 'ranges'}`);
  if (r.raw_data_sheets.length) lines.push(`- Raw data sheets (not searched for answers): ${r.raw_data_sheets.join(', ')}`);
  return `Verified facts (code read every cell of the workbook; expected values were computed by code from the dataset):\n${lines.join('\n')}`;
}
