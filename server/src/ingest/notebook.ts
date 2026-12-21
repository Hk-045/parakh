import { IngestError, numberLines } from './util.js';

/** Notebook cells as the evaluator sees them: source with line numbers, outputs as text, no base64 images. */
export interface NotebookEvidence {
  language: string | null;
  cells: {
    index: number;
    type: 'markdown' | 'code' | 'raw';
    execution_count: number | null;
    source: string;
    outputs: { kind: string; text: string; truncated: boolean }[];
    images: number;
    /** Round 13 #9c: saved images smaller than 50×50 px (blank or broken charts) */
    blank_images?: { width: number; height: number }[];
    error: { ename: string; evalue: string } | null;
  }[];
  code_cells: number;
  markdown_cells: number;
  not_run: number[];
  out_of_order: boolean;
  errors: { cell: number; ename: string; evalue: string }[];
  metrics: { cell: number; text: string }[];
  summary: string;
}

const MAX_OUTPUT_CHARS = 2000;
/** Round 13 #9c: a saved chart smaller than this (either side, in px) is treated as missing or blank. */
export const BLANK_IMAGE_PX = 50;

/** Width and height of a base64 PNG from its IHDR header (no image library), or null if it is not a PNG. */
export function pngSize(b64: unknown): { width: number; height: number } | null {
  const text = Array.isArray(b64) ? b64.join('') : typeof b64 === 'string' ? b64 : '';
  if (!text) return null;
  const head = Buffer.from(text.replace(/\s+/g, '').slice(0, 64), 'base64');
  if (head.length < 24 || head.readUInt32BE(0) !== 0x89504e47 || head.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}
const MAX_CELL_BYTES = 20 * 1024;
const join = (v: unknown) => (Array.isArray(v) ? v.join('') : typeof v === 'string' ? v : '');
// Strip ANSI colour codes from tracebacks.
const noAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');
const METRIC = /\b(accuracy|acc|auc|roc[_ -]?auc|f1(?:[_ -]score)?|precision|recall|rmse|mae|mse|r2|r\^2|r-squared|log ?loss)\b[^\n]{0,40}?[:=]?\s*-?\d+(?:\.\d+)?/gi;

interface RawOutput {
  output_type?: string;
  text?: unknown;
  data?: Record<string, unknown>;
  ename?: string;
  evalue?: string;
  traceback?: string[];
}

export function ingestNotebook(buf: Buffer): NotebookEvidence {
  let nb: { cells?: { cell_type?: string; source?: unknown; outputs?: RawOutput[]; execution_count?: number | null }[]; metadata?: { kernelspec?: { language?: string }; language_info?: { name?: string } } };
  try {
    nb = JSON.parse(buf.toString('utf8'));
  } catch {
    throw new IngestError("The notebook isn't valid .ipynb JSON.", true);
  }
  if (!Array.isArray(nb.cells)) throw new IngestError('The notebook has no cells.', true);

  const ev: NotebookEvidence = {
    language: nb.metadata?.language_info?.name ?? nb.metadata?.kernelspec?.language ?? null,
    cells: [],
    code_cells: 0,
    markdown_cells: 0,
    not_run: [],
    out_of_order: false,
    errors: [],
    metrics: [],
    summary: '',
  };
  const counts: number[] = [];
  nb.cells.forEach((c, i) => {
    const type = c.cell_type === 'code' ? 'code' : c.cell_type === 'markdown' ? 'markdown' : 'raw';
    const index = i + 1;
    const src = join(c.source);
    const cell: NotebookEvidence['cells'][number] = {
      index,
      type,
      execution_count: type === 'code' ? (c.execution_count ?? null) : null,
      source: type === 'code' ? numberLines(`cell ${index}`, src, MAX_CELL_BYTES).numbered : src.slice(0, MAX_CELL_BYTES),
      outputs: [],
      images: 0,
      error: null,
    };
    if (type === 'code') {
      ev.code_cells++;
      if (typeof c.execution_count === 'number') counts.push(c.execution_count);
      const outs = c.outputs ?? [];
      if (c.execution_count == null && outs.length === 0) ev.not_run.push(index);
      for (const o of outs) {
        if (o.output_type === 'error') {
          cell.error = { ename: o.ename ?? 'Error', evalue: noAnsi(o.evalue ?? '').slice(0, 300) };
          ev.errors.push({ cell: index, ...cell.error });
          const tb = noAnsi((o.traceback ?? []).join('\n'));
          cell.outputs.push({ kind: 'error', text: tb.slice(-MAX_OUTPUT_CHARS), truncated: tb.length > MAX_OUTPUT_CHARS });
          continue;
        }
        const data = o.data ?? {};
        for (const k of Object.keys(data)) if (k.startsWith('image/')) cell.images++;
        const size = pngSize(data['image/png']);
        if (size && (size.width < BLANK_IMAGE_PX || size.height < BLANK_IMAGE_PX)) (cell.blank_images ??= []).push(size);
        const text = o.output_type === 'stream' ? join(o.text) : join(data['text/plain']);
        if (text) {
          cell.outputs.push({ kind: o.output_type ?? 'output', text: text.slice(0, MAX_OUTPUT_CHARS), truncated: text.length > MAX_OUTPUT_CHARS });
          for (const m of text.matchAll(METRIC)) if (ev.metrics.length < 30) ev.metrics.push({ cell: index, text: m[0].trim() });
        }
      }
    } else if (type === 'markdown') ev.markdown_cells++;
    ev.cells.push(cell);
  });
  ev.out_of_order = counts.some((n, i) => i > 0 && n < counts[i - 1]);
  const parts = [`${ev.code_cells} code cells`, `${ev.markdown_cells} markdown cells`];
  if (ev.errors.length) parts.push(`${ev.errors.length} ${ev.errors.length === 1 ? 'error' : 'errors'} in outputs`);
  if (ev.not_run.length) parts.push(`${ev.not_run.length} not run`);
  ev.summary = parts.join(', ');
  return ev;
}
