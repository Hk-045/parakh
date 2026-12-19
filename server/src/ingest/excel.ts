import JSZip from 'jszip';
import { readExcel } from '../submissions/checks.js';
import { IngestError } from './util.js';

/** What the evaluator gets from an .xlsx: formulas, answer cells, the top of each data range, charts. */
export interface ExcelEvidence {
  sheets: {
    name: string;
    dimension: string | null;
    cell_count: number;
    formula_count: number;
    /** Every formula cell (up to the limit): address, formula, cached value */
    formulas: { cell: string; formula: string; value: string | null; display?: string }[];
    /** The first rows of the sheet as values (header + 4 data rows) */
    first_rows: { row: number; cells: Record<string, string> }[];
    /** Text cells below the first rows (labels, written insights); empty on raw-data sheets with many text cells */
    text_cells?: { cell: string; text: string }[];
    truncated: boolean;
  }[];
  charts: { file: string; types: string[]; title: string | null; series: { name: string | null; categories: string | null; values: string | null }[] }[];
  pivot_tables: number;
  typed_numbers_in_formula_columns: { sheet: string; cell: string }[];
  summary: string;
}

const MAX_FORMULAS_PER_SHEET = 400;
const FIRST_ROWS = 5;
const MAX_TEXT_CELLS = 60;

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
const unxml = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/**
 * Percentage formats per cell style (final audit P3): style index -> decimals, for cells shown as "60.0%".
 * Built-in formats 9 (0%) and 10 (0.00%), and custom formats with a % sign.
 */
async function percentStyles(zip: JSZip): Promise<Map<number, number>> {
  const xml = (await zip.file('xl/styles.xml')?.async('string')) ?? '';
  const custom = new Map<number, string>();
  for (const m of xml.matchAll(/<numFmt\b[^>]*>/g)) {
    const id = Number(attr(m[0], 'numFmtId'));
    const code = unxml(attr(m[0], 'formatCode') ?? '');
    if (Number.isFinite(id)) custom.set(id, code);
  }
  const out = new Map<number, number>();
  const xfs = xml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? '';
  [...xfs.matchAll(/<xf\b[^>]*\/?>/g)].forEach((m, i) => {
    const id = Number(attr(m[0], 'numFmtId') ?? 0);
    const code = id === 9 ? '0%' : id === 10 ? '0.00%' : custom.get(id) ?? '';
    if (!code.includes('%')) return;
    out.set(i, code.match(/\.(0+)%/)?.[1].length ?? 0);
  });
  return out;
}
/** Longest text cell sent on (round 2 P1: was 100 in first rows, 600 elsewhere). */
const TEXT_CELL_MAX = 2000;
const pctText = (v: string, decimals: number) => `${(Number(v) * 100).toFixed(decimals)}%`;

export async function ingestExcel(buf: Buffer): Promise<ExcelEvidence> {
  let facts;
  try {
    facts = await readExcel(buf);
  } catch (e) {
    throw new IngestError(
      (e as Error).message === 'too_large' ? 'The workbook is too large to read.' : "The Excel file couldn't be opened.",
      true,
    );
  }
  const zip = await JSZip.loadAsync(buf);
  const shared: string[] = [];
  const sst = await zip.file('xl/sharedStrings.xml')?.async('string');
  if (sst) {
    for (const si of sst.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      shared.push(unxml([...si[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
    }
  }
  const workbook = (await zip.file('xl/workbook.xml')?.async('string')) ?? '';
  const rels = (await zip.file('xl/_rels/workbook.xml.rels')?.async('string')) ?? '';
  const percent = await percentStyles(zip);
  const targets = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], 'Id');
    const target = attr(m[0], 'Target');
    if (id && target) targets.set(id, target.replace(/^\/?xl\//, '').replace(/^\//, ''));
  }

  const sheets: ExcelEvidence['sheets'] = [];
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const name = unxml(attr(m[0], 'name') ?? 'Sheet');
    const target = targets.get(attr(m[0], 'r:id') ?? '');
    const xml = target ? await zip.file(`xl/${target}`)?.async('string') : undefined;
    const sheet: ExcelEvidence['sheets'][number] = {
      name,
      dimension: xml?.match(/<dimension ref="([^"]+)"/)?.[1] ?? null,
      cell_count: 0,
      formula_count: 0,
      formulas: [],
      first_rows: [],
      truncated: false,
    };
    if (xml) {
      const rows = new Map<number, Record<string, string>>();
      const texts: { cell: string; text: string; row: number }[] = [];
      for (const c of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(c[1], 'r');
        if (!ref) continue;
        sheet.cell_count++;
        const inner = c[2] ?? '';
        const t = attr(c[1], 't');
        const raw = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        const inline = inner.match(/<is>([\s\S]*?)<\/is>/)?.[1];
        const value =
          t === 's' && raw !== undefined ? (shared[Number(raw)] ?? '') : inline ? unxml(inline.replace(/<[^>]+>/g, '')) : raw !== undefined ? unxml(raw) : null;
        const f = inner.match(/<f[^>]*>([\s\S]*?)<\/f>/)?.[1] ?? (/<f\b[^>]*\/>/.test(inner) ? '(shared formula)' : undefined);
        const style = Number(attr(c[1], 's') ?? -1);
        const display = value !== null && percent.has(style) && /^-?\d+(\.\d+)?(e-?\d+)?$/i.test(value) ? pctText(value, percent.get(style)!) : undefined;
        if (f !== undefined) {
          sheet.formula_count++;
          if (sheet.formulas.length < MAX_FORMULAS_PER_SHEET) sheet.formulas.push({ cell: ref, formula: `=${unxml(f)}`, value, ...(display ? { display } : {}) });
          else sheet.truncated = true;
        }
        const row = Number(ref.replace(/^[A-Z]+/, ''));
        // Round 2 P1: a text cell (a written insight or note) is kept up to 2000 characters, here and in the AI's
        // context; numbers and short values keep the 100-character limit.
        const isText = f === undefined && (t === 's' || t === 'inlineStr' || t === 'str');
        if (isText && value && value.trim()) texts.push({ cell: ref, text: value.slice(0, TEXT_CELL_MAX), row });
        if (value !== null && value !== '' && (rows.size < FIRST_ROWS || rows.has(row))) {
          const r = rows.get(row) ?? {};
          if (Object.keys(r).length < 30) r[ref.replace(/\d+$/, '')] = (display ?? value).slice(0, isText ? TEXT_CELL_MAX : 100);
          rows.set(row, r);
        }
      }
      sheet.first_rows = [...rows.entries()].sort((a, b) => a[0] - b[0]).slice(0, FIRST_ROWS).map(([row, cells]) => ({ row, cells }));
      // Labels and written insights further down; a raw data sheet (many text cells) sends none.
      const later = texts.filter((x) => !sheet.first_rows.some((r) => r.row === x.row));
      sheet.text_cells = later.length <= MAX_TEXT_CELLS ? later.map(({ cell, text }) => ({ cell, text })) : [];
    }
    sheets.push(sheet);
  }

  // Chart XML may use the c: prefix (Excel) or a default namespace (openpyxl).
  const charts: ExcelEvidence['charts'] = [];
  const chartFiles = Object.keys(zip.files).filter((p) => /^xl\/charts\/chart\d+\.xml$/.test(p)).sort();
  for (const file of chartFiles) {
    const xml = (await zip.file(file)!.async('string')) ?? '';
    const types = [...new Set([...xml.matchAll(/<(?:c:)?(\w+Chart)[\s>]/g)].map((m) => m[1].replace(/Chart$/, '')))];
    const titleXml = xml.match(/<(?:c:)?title>([\s\S]*?)<\/(?:c:)?title>/)?.[1];
    const title = titleXml ? unxml([...titleXml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((t) => t[1]).join('')) || null : null;
    const series = [...xml.matchAll(/<(?:c:)?ser>([\s\S]*?)<\/(?:c:)?ser>/g)].slice(0, 20).map((s) => ({
      name: s[1].match(/<(?:c:)?tx>[\s\S]*?<(?:c:)?f>([\s\S]*?)<\/(?:c:)?f>/)?.[1] ?? s[1].match(/<(?:c:)?tx>[\s\S]*?<(?:c:)?v>([\s\S]*?)<\/(?:c:)?v>/)?.[1] ?? null,
      categories: s[1].match(/<(?:c:)?cat>[\s\S]*?<(?:c:)?f>([\s\S]*?)<\/(?:c:)?f>/)?.[1] ?? null,
      values: s[1].match(/<(?:c:)?val>[\s\S]*?<(?:c:)?f>([\s\S]*?)<\/(?:c:)?f>/)?.[1] ?? null,
    }));
    charts.push({ file: file.replace('xl/', ''), types, title, series });
  }

  const formulas = sheets.reduce((n, s) => n + s.formula_count, 0);
  const summary = `${sheets.length} ${sheets.length === 1 ? 'sheet' : 'sheets'}, ${formulas} formulas, ${charts.length} ${charts.length === 1 ? 'chart' : 'charts'}${
    facts.pivots ? `, ${facts.pivots} pivot ${facts.pivots === 1 ? 'table' : 'tables'}` : ''
  } found`;
  return { sheets, charts, pivot_tables: facts.pivots, typed_numbers_in_formula_columns: facts.typedInFormulaColumns, summary };
}
