import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { readCells } from '../engines/excel/checks.js';
import { SOURCE_BUCKET, removeSources, uploadSource } from '../lib/storage.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { datasetTableXlsx, type ValueCheck } from './excelDataset.js';

/**
 * Datasets for data assignments (audit P0-5, P0-6). Excel, dashboard and notebook assignments need a file the
 * students download. For an AI draft the AI writes the rows and says WHAT to check (e.g. "sum of amount");
 * code builds the file (.xlsx, or .csv for notebooks) and computes every expected value from those rows.
 * Faculty can replace the file with their own; the expected values are computed again from it.
 */

export const DATA_TYPES = ['excel', 'dashboard', 'notebook'] as const;
export const needsDataset = (type: string) => (DATA_TYPES as readonly string[]).includes(type);

/** What to compute for one value check. The AI picks these; code computes the expected value. */
export const valueCheckSpecSchema = z.object({
  label: z.string(),
  /** The question that asks for this exact value ("Q2"). A check no question asks for is never saved. */
  question: z.string(),
  /** sum / average / min / max of a numeric column, count of rows, share of rows (a percentage: rows matching the filter / all rows),
   *  or the top value of `by` ranked by the sum of `column` */
  op: z.enum(['sum', 'average', 'min', 'max', 'count', 'share', 'top']),
  column: z.string(),
  /** top only: the column whose value is the answer (e.g. product); else "" */
  by: z.string(),
  /** Optional filter: only rows where where_column equals where_equals; "" for none */
  where_column: z.string(),
  where_equals: z.string(),
});
export type ValueCheckSpec = z.infer<typeof valueCheckSpecSchema>;

/** The AI's dataset: header, rows as text (code turns numeric text into numbers), and the checks to compute. */
export const aiDatasetSchema = z.object({
  /** e.g. "hr_attrition.xlsx" or "churn.csv"; "" when the assignment needs no dataset */
  file_name: z.string(),
  columns: z.array(z.string()),
  rows: z.array(z.array(z.string())),
  value_checks: z.array(valueCheckSpecSchema),
});
export type AiDataset = z.infer<typeof aiDatasetSchema>;

/** What the draft keeps about its dataset (set by the server only, like origin). */
export const datasetMetaSchema = z.object({
  name: z.string().max(120),
  /** Storage path (assignment-sources bucket); absent for a template's built-in file under samples/ */
  path: z.string().max(300).optional(),
  rows: z.number().int(),
  columns: z.array(z.string().max(120)).max(60),
  /** The first 5 rows, for the editor's preview */
  preview: z.array(z.array(z.union([z.string(), z.number(), z.null()]))).max(5),
  source: z.enum(['ai', 'faculty', 'template']),
  /** How the value checks were computed, so a replaced file can be checked again */
  specs: z.array(valueCheckSpecSchema.extend({ question: z.string().default('') })).max(20).optional(),
});
export type DatasetMeta = z.infer<typeof datasetMetaSchema>;

export type Cell = string | number | null;
export interface Table {
  columns: string[];
  rows: Cell[][];
}

const NUM = /^\s*-?\d+(?:\.\d+)?\s*$/;
const typed = (v: string): Cell => (v === '' ? null : NUM.test(v) ? Number(v) : v);

/** The AI's text rows as a table; rows that do not have one value per column are dropped. */
export function tableFromAi(d: AiDataset): Table {
  const columns = d.columns.map((c) => c.trim()).filter(Boolean);
  return { columns, rows: d.rows.filter((r) => r.length === columns.length).map((r) => r.map((v) => typed(String(v).trim()))) };
}

/** Problems that make the AI try again (too few rows, checks on columns that don't exist). */
export function datasetProblems(type: string, d: AiDataset, questions?: string[]): string[] {
  if (!needsDataset(type)) return [];
  const p: string[] = [];
  const t = tableFromAi(d);
  if (!d.file_name.trim()) p.push('dataset.file_name is empty: data assignments need a dataset file.');
  if (t.columns.length < 2) p.push('dataset needs at least 2 columns.');
  if (t.rows.length < 20) p.push(`dataset needs at least 20 complete rows (got ${t.rows.length}); every row has one value per column.`);
  if (type !== 'notebook') {
    for (const s of d.value_checks) {
      if (questions && !asksFor(s, questions)) {
        p.push(`value check "${s.label}" is not asked for by question "${s.question}": every value check must be a value one of the questions asks for, linked with that question's number (Q1, Q2 ...). Drop checks no question asks for.`);
        continue;
      }
      const r = computeCheck(t, s, questions ?? []);
      if (r === null) p.push(`value check "${s.label}" cannot be computed from the dataset (check its op, column, by and filter).`);
    }
  }
  return p;
}

/** Words a label and a question share, with common short forms made equal (avg = average, dept = department). */
const SYN: Record<string, string> = { avg: 'average', mean: 'average', dept: 'department', departments: 'department', no: 'count', num: 'count', number: 'count', pct: 'percent', '%': 'percent', percentage: 'percent', emp: 'employee', employees: 'employee', staff: 'employee', yrs: 'years', year: 'years', rate: 'percent' };
const STOP = new Set(['the', 'and', 'for', 'of', 'in', 'all', 'each', 'per', 'by', 'what', 'which', 'how', 'many', 'much', 'total', 'value', 'find', 'show', 'calculate', 'compute', 'is', 'to', 'a', 'an', 'with', 'your', 'answer', 'cell', 'sheet', 'rounded', 'round', 'decimal', 'decimals', 'places', 'place']);
export const words = (s: string) =>
  s.toLowerCase().replace(/%/g, ' % ').split(/[^a-z0-9%]+/).filter(Boolean).map((w) => SYN[w] ?? w).filter((w) => !STOP.has(w));

/** How a question wants a number rounded: decimals, and whether it is a percentage. Default 2 decimals. */
export function roundingFor(question: string): { decimals: number; percent: boolean } {
  const q = question.toLowerCase();
  const percent = /%|\bper ?cent|\bpercentage\b|\brate\b/.test(q);
  const n = q.match(/\b(\d|one|two|three)\s*(?:decimal|dp\b|d\.p\.)/)?.[1];
  const decimals =
    n !== undefined ? ({ one: 1, two: 2, three: 3 } as Record<string, number>)[n] ?? Number(n)
    : /nearest whole|whole number|nearest integer|no decimals|0 decimal/.test(q) ? 0
    : 2;
  return { decimals, percent };
}

/** The question a spec points at ("Q2" -> its text), or null when it names none of the assignment's questions. */
export function questionFor(spec: Pick<ValueCheckSpec, 'question'>, questions: string[]): string | null {
  const m = spec.question.trim().match(/^q?\s*(\d+)$/i);
  if (!m) return null;
  return questions[Number(m[1]) - 1] ?? null;
}

/** A check is kept only when its question exists and talks about the same thing (shares a word with the label). */
export function asksFor(spec: Pick<ValueCheckSpec, 'question' | 'label'>, questions: string[]): boolean {
  const q = questionFor(spec, questions);
  if (q === null) return false;
  const qw = new Set(words(q));
  return words(spec.label).some((w) => qw.has(w));
}

const colIndex = (t: Table, name: string) => t.columns.findIndex((c) => c.toLowerCase() === name.trim().toLowerCase());

/** One expected value from the table, or null when the spec does not fit the table.
 *  `questions` (the task's question texts) set the rounding: the expected value is rounded the way the question asks,
 *  with half a unit of tolerance (1 decimal -> 0.05, whole number -> 0.5, a percentage with 1 decimal -> 0.0005 on the fraction). */
export function computeCheck(t: Table, s: ValueCheckSpec, questions: string[] = []): ValueCheck | null {
  const q = questionFor(s, questions);
  const { decimals, percent } = roundingFor(q ?? '');
  const link = q !== null ? { question: `Q${s.question.trim().match(/\d+/)![0]}` } : {};
  const all = t.rows;
  let rows = t.rows;
  if (s.where_column.trim()) {
    const w = colIndex(t, s.where_column);
    if (w === -1) return null;
    rows = rows.filter((r) => String(r[w] ?? '').toLowerCase() === s.where_equals.trim().toLowerCase());
  }
  if (s.op === 'count') return { label: s.label, expected: String(rows.length), tolerance: 0, ...link };
  if (s.op === 'share') {
    if (!s.where_column.trim() || !all.length) return null;
    // A percentage: the question's decimals apply to the percent, so the fraction gets two more.
    const d = q !== null ? decimals : 1;
    const f = rows.length / all.length;
    return { label: s.label, expected: (Math.round(f * 10 ** (d + 2)) / 10 ** (d + 2)).toFixed(d + 2), tolerance: 0.5 / 10 ** (d + 2), percent: true, ...link };
  }
  const c = colIndex(t, s.column);
  if (c === -1) return null;
  const nums = rows.map((r) => r[c]).filter((v): v is number => typeof v === 'number');
  if (!nums.length) return null;
  const decimalsIn = nums.some((n) => !Number.isInteger(n));
  if (s.op === 'top') {
    const b = colIndex(t, s.by);
    if (b === -1) return null;
    const sums = new Map<string, number>();
    for (const r of rows) if (typeof r[c] === 'number' && r[b] !== null) sums.set(String(r[b]), (sums.get(String(r[b])) ?? 0) + (r[c] as number));
    const sorted = [...sums.entries()].sort((x, y) => y[1] - x[1]);
    if (!sorted.length || (sorted[1] && sorted[1][1] === sorted[0][1])) return null; // a tie has no single answer
    return { label: s.label, expected: sorted[0][0], tolerance: 0, ...link };
  }
  const value =
    s.op === 'sum' ? nums.reduce((a, b) => a + b, 0) : s.op === 'average' ? nums.reduce((a, b) => a + b, 0) / nums.length : s.op === 'min' ? Math.min(...nums) : Math.max(...nums);
  // An exact whole number stays as it is; anything else is rounded the way the question asks (default 2 decimals).
  const tolerance = 0.5 / 10 ** decimals;
  if (Number.isInteger(value) && !decimalsIn) return { label: s.label, expected: String(value), tolerance, ...link };
  return { label: s.label, expected: value.toFixed(decimals), tolerance, ...link };
}

/**
 * Round 3 P1-9: the number of rows of the whole file is not something to work out (anyone who opens it sees it),
 * and a task that states it would then "give away" that answer. A count with no filter is never a value check.
 */
export const isDatasetSize = (s: Pick<ValueCheckSpec, 'op' | 'where_column'>) => s.op === 'count' && !s.where_column.trim();

/** Checks for the task. With questions given, a check no question asks for is dropped (final audit P1). */
export const computeChecks = (t: Table, specs: ValueCheckSpec[], questions?: string[]) =>
  specs
    .filter((s) => !isDatasetSize(s))
    .filter((s) => !questions || asksFor(s, questions))
    .map((s) => computeCheck(t, s, questions ?? []))
    .filter((v): v is ValueCheck => !!v);

const csvCell = (v: Cell) => (v === null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
export const tableCsv = (t: Table) => [t.columns, ...t.rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';

/** A .csv or .xlsx file (by extension) from a table. */
export async function tableFile(t: Table, name: string): Promise<{ buffer: Buffer; mime: string }> {
  if (/\.csv$/i.test(name)) return { buffer: Buffer.from(tableCsv(t), 'utf8'), mime: 'text/csv' };
  return { buffer: await datasetTableXlsx(t.columns, t.rows), mime: XLSX_MIME };
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const datasetMime = (name: string) => (/\.csv$/i.test(name) ? 'text/csv' : XLSX_MIME);

/** The file name: safe characters, the right extension for the assignment type. */
export function datasetName(raw: string, type: string): string {
  const ext = type === 'notebook' ? '.csv' : '.xlsx';
  const base = (raw.replace(/\.[a-z0-9]+$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'dataset').slice(0, 60);
  return `${base}${ext}`;
}

function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') row.push(cell), (cell = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((c) => c !== '')) out.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c !== '')) out.push(row);
  return out;
}

/** A faculty file (.csv or the first sheet of an .xlsx) as a table: the first row is the header. */
export async function readTable(buffer: Buffer, name: string): Promise<Table> {
  let grid: string[][];
  if (/\.csv$/i.test(name)) grid = parseCsv(buffer.toString('utf8').replace(/^\uFEFF/, ''));
  else {
    const { sheets } = await readCells(buffer);
    const first = sheets.find((s) => s.cells.length) ?? sheets[0];
    if (!first) throw new Error('The workbook has no sheets.');
    const rowOf = (ref: string) => Number(ref.replace(/^[A-Z]+/, ''));
    const colOf = (ref: string) => ref.replace(/\d+$/, '').split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
    const byRow = new Map<number, string[]>();
    for (const c of first.cells) {
      const r = rowOf(c.ref);
      const row = byRow.get(r) ?? [];
      row[colOf(c.ref) - 1] = c.value ?? '';
      byRow.set(r, row);
    }
    grid = [...byRow.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => Array.from(r, (v) => v ?? ''));
  }
  if (grid.length < 2) throw new Error('The file needs a header row and at least one data row.');
  const columns = grid[0].map((c) => c.trim());
  while (columns.length && !columns[columns.length - 1]) columns.pop();
  if (columns.length < 1) throw new Error('The first row must name the columns.');
  return { columns, rows: grid.slice(1).map((r) => columns.map((_, i) => typed(String(r[i] ?? '').trim()))) };
}

/** The draft's record of its dataset. */
export function datasetMeta(t: Table, name: string, source: DatasetMeta['source'], path?: string, specs?: ValueCheckSpec[]): DatasetMeta {
  return {
    name,
    ...(path ? { path } : {}),
    rows: t.rows.length,
    columns: t.columns.slice(0, 60),
    preview: t.rows.slice(0, 5).map((r) => r.slice(0, 60).map((v) => (typeof v === 'string' ? v.slice(0, 120) : v))),
    source,
    ...(specs?.length ? { specs } : {}),
  };
}

/** Builds the file from the AI's rows, stores it, and returns the draft's dataset record and computed checks. */
export async function storeAiDataset(ownerId: string, type: string, d: AiDataset, questions: string[]): Promise<{ meta: DatasetMeta; checks: ValueCheck[] } | null> {
  if (!needsDataset(type)) return null;
  const t = tableFromAi(d);
  if (t.rows.length === 0) return null;
  const name = datasetName(d.file_name, type);
  const path = `${ownerId}/datasets/${randomUUID()}/${name}`;
  const file = await tableFile(t, name);
  await uploadSource(path, file.buffer, file.mime);
  const specs = type === 'notebook' ? [] : d.value_checks.filter((x) => asksFor(x, questions) && !isDatasetSize(x));
  return { meta: datasetMeta(t, name, 'ai', path, specs), checks: computeChecks(t, specs, questions) };
}

/** The dataset file's bytes: from storage, or a template's built-in file under samples/. */
export async function datasetBytes(meta: Pick<DatasetMeta, 'name' | 'path'>, samplesDir: URL): Promise<Buffer> {
  if (!meta.path) return readFile(new URL(meta.name, samplesDir));
  const { data, error } = await supabaseAdmin.storage.from(SOURCE_BUCKET).download(meta.path);
  if (error || !data) throw new Error(`Download ${meta.path} failed: ${error?.message ?? 'no data'}`);
  return Buffer.from(await data.arrayBuffer());
}

export const removeDataset = (meta?: Pick<DatasetMeta, 'path'> | null) => (meta?.path ? removeSources([meta.path]) : Promise.resolve());

/** "Uses a dataset" in the task text, for the missing-file warning. */
export const MENTIONS_DATA = /\b(dataset|data ?set|csv|\.xlsx|spreadsheet of|table of \d+|\d+\s+(?:rows|records|employees|orders|customers|transactions))\b/i;
