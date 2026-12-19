import { findTemplate } from '../../assignments/templates.js';
import { datasetBytes, readTable } from '../../assignments/dataset.js';
import type { readCells } from './checks.js';

/**
 * Round 3 P1-7: one policy for a workbook built on a different dataset than the assignment's. Code compares the
 * student's data sheet with the assignment's dataset (its columns and its row count); a mismatch gets one flag
 * ("Different dataset"), one student message, and one marks rule (correctness criteria 0, others marked as usual).
 */
export interface DatasetShape {
  name: string;
  rows: number;
  columns: string[];
}

const SAMPLES_DIR = new URL('../../../../samples/', import.meta.url);

/** The assignment's dataset: the draft's own record, or a template's built-in file. null when there is none. */
export async function assignmentDatasetShape(a: { submission_type: string; draft?: any }): Promise<DatasetShape | null> {
  const own = a.draft?.dataset as { name?: string; path?: string; rows?: number; columns?: string[] } | undefined;
  if (own?.name && typeof own.rows === 'number' && own.columns?.length) return { name: own.name, rows: own.rows, columns: own.columns };
  const t = a.draft?.origin?.template_id ? findTemplate(a.draft.origin.template_id) : undefined;
  const name = own?.name ?? (t?.draft.submission_type === a.submission_type ? t?.dataset : undefined);
  if (!name) return null;
  try {
    const table = await readTable(await datasetBytes({ name, path: own?.path }, SAMPLES_DIR), name);
    return { name, rows: table.rows.length, columns: table.columns };
  } catch {
    return null;
  }
}

type Sheets = Awaited<ReturnType<typeof readCells>>['sheets'];
const norm = (s: string) => s.trim().toLowerCase().replace(/[\s_]+/g, '_');
const rowOf = (ref: string) => Number(ref.replace(/^[A-Z]+/, ''));

/** Rows the student kept may be fewer (duplicates removed, blanks cleaned), never many more. */
const rowsFit = (got: number, want: number) => got >= Math.floor(want * 0.7) && got <= want + 2;

/**
 * null when the workbook's data matches the assignment's dataset (or there is nothing to compare);
 * otherwise the facts: "the Data sheet has 213 rows; hr_attrition.xlsx has 40".
 */
export function datasetMismatch(sheets: Sheets, shape: DatasetShape): { sheet: string; rows: number; detail: string; short: string } | null {
  if (!shape.columns.length || shape.rows < 1) return null;
  const want = new Set(shape.columns.map(norm));
  // The sheet whose header row (one of its first 5 rows) shares the most of the dataset's columns.
  let best: { sheet: string; overlap: number; rows: number } | null = null;
  let biggest: { sheet: string; rows: number } | null = null;
  for (const s of sheets) {
    const byRow = new Map<number, string[]>();
    for (const c of s.cells) if (c.value !== null && c.value !== undefined && String(c.value).trim() !== '') byRow.set(rowOf(c.ref), [...(byRow.get(rowOf(c.ref)) ?? []), String(c.value)]);
    const rowNums = [...byRow.keys()].sort((x, y) => x - y);
    if (!rowNums.length) continue;
    if (!biggest || rowNums.length - 1 > biggest.rows) biggest = { sheet: s.name, rows: rowNums.length - 1 };
    for (const r of rowNums.slice(0, 5)) {
      const overlap = (byRow.get(r) ?? []).filter((v) => want.has(norm(v))).length / want.size;
      const rows = rowNums.filter((x) => x > r).length;
      if (!best || overlap > best.overlap) best = { sheet: s.name, overlap, rows };
    }
  }
  const header = best && best.overlap >= 0.6 ? best : null;
  if (header) {
    if (rowsFit(header.rows, shape.rows)) return null;
    return {
      sheet: header.sheet,
      rows: header.rows,
      detail: `the ${header.sheet} sheet has ${header.rows} rows; ${shape.name} has ${shape.rows}`,
      short: `${header.rows} rows vs ${shape.rows}`,
    };
  }
  // No sheet has the dataset's columns. Renamed headers with the right number of rows are not called a mismatch,
  // and neither is a workbook with no data table at all (under 10 rows): that is missing data, not other data.
  if (!biggest || biggest.rows < 10 || rowsFit(biggest.rows, shape.rows)) return null;
  return {
    sheet: biggest.sheet,
    rows: biggest.rows,
    detail: `the ${biggest.sheet} sheet has ${biggest.rows} rows and none of the columns of ${shape.name} (${shape.columns.slice(0, 4).join(', ')}${shape.columns.length > 4 ? ', …' : ''}); ${shape.name} has ${shape.rows} rows`,
    short: `${biggest.rows} rows vs ${shape.rows}`,
  };
}

/** The one student-facing sentence (pipeline, pre-submit warning), for a workbook sheet or a dashboard (Round 4). */
export const differentDatasetMessage = (m: { sheet?: string; short: string }) =>
  `Your ${m.sheet ? `${m.sheet} sheet` : 'dashboard'} doesn't match the assignment dataset (${m.short}).`;
