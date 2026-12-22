import { datasetMismatch, differentDatasetMessage, type DatasetShape } from '../engines/excel/dataset-match.js';
import { readCells } from '../engines/excel/checks.js';
import { VISION_MAX_PAGES, imageStats } from '../engines/vision/prepare.js';
import JSZip from 'jszip';
import { PDFParse, PasswordException } from 'pdf-parse';
import { guardQuery } from '../engines/sql/guard.js';
import { runSqlMany } from '../engines/sql/runner.js';
import { deployedUrlProblem } from '../ingest/deployed.js';
import { checkRepo, parseRepoUrl } from './github.js';

/**
 * Quick checks before a submission is accepted (Step 11). Code checks facts; nothing here is graded.
 * error   = blocks the submit (we couldn't accept or read the work)
 * warning = allowed, but the student should know (it may cost marks)
 * ok      = what we found
 * hint    = a light nudge, never a warning ("Q4 returned no rows. Is that expected?"): the student's own output only
 */
export type CheckLevel = 'ok' | 'warning' | 'error' | 'hint';
export interface QuickCheck {
  level: CheckLevel;
  text: string;
}

export type SubmissionType = 'sql' | 'excel' | 'notebook' | 'github' | 'dashboard' | 'code';

export interface IncomingFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export interface AcceptedFile {
  name: string;
  mime: string;
  size: number;
  buffer: Buffer;
}

export interface SubmissionInput {
  type: SubmissionType;
  files: IncomingFile[];
  sql_answers?: string[];
  github_url?: string;
  deployed_url?: string;
  insights_text?: string;
  text_answer?: string;
  /** GenAI repos: 3 sample inputs (SAMPLE_PAIRS) with the app's output as text or a screenshot (index into files). */
  sample_outputs?: SamplePair[];
}

export interface SamplePair {
  input: string;
  output?: string;
  image_index?: number;
}

export interface AssignmentForCheck {
  submission_type: SubmissionType;
  sql_schema: string | null;
  sql_seed: string | null;
  question_count: number;
  domain?: string;
  /** Excel: the assignment's dataset, to warn before submit when the workbook is built on another one (round 3 P1-7) */
  dataset?: DatasetShape | null;
}

export interface CheckOutcome {
  checks: QuickCheck[];
  ok: boolean;
  files: AcceptedFile[];
  sql_answers?: { label: string; query: string }[];
  repo?: { url: string; commit_sha: string; branch: string };
  sample_outputs?: SamplePair[];
}

const MB = 1024 * 1024;
/** Same limits as the ingester (ingest/code.ts) so a zip that passes here can also be read later. */
export const ZIP_MAX_FILES = 500;
export const ZIP_MAX_BYTES = 20 * MB;
export const DASHBOARD_MAX_PAGES = 20;

// ---------------------------------------------------------------------------
// File type rules: extension + MIME + first bytes must agree (like Step 10).
// ---------------------------------------------------------------------------
interface Kind {
  ext: string;
  mimes: string[];
  maxBytes: number;
  magic: (b: Buffer) => boolean;
}
const isZip = (b: Buffer) => b.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
const isOle = (b: Buffer) => b.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
const isText = (b: Buffer) => !b.includes(0);
export const KINDS: Record<string, Kind> = {
  xlsx: { ext: 'xlsx', mimes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], maxBytes: 10 * MB, magic: isZip },
  ipynb: { ext: 'ipynb', mimes: ['application/x-ipynb+json', 'application/json'], maxBytes: 10 * MB, magic: (b) => b.toString('utf8', 0, 64).trimStart().startsWith('{') },
  pdf: { ext: 'pdf', mimes: ['application/pdf', 'application/x-pdf'], maxBytes: 10 * MB, magic: (b) => b.subarray(0, 1024).includes('%PDF-') },
  png: { ext: 'png', mimes: ['image/png'], maxBytes: 5 * MB, magic: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  jpg: { ext: 'jpg', mimes: ['image/jpeg', 'image/jpg'], maxBytes: 5 * MB, magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  jpeg: { ext: 'jpeg', mimes: ['image/jpeg', 'image/jpg'], maxBytes: 5 * MB, magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  py: { ext: 'py', mimes: ['text/x-python', 'text/x-script.python', 'text/plain', 'application/x-python-code', 'application/x-python'], maxBytes: 2 * MB, magic: isText },
  js: { ext: 'js', mimes: ['text/javascript', 'application/javascript', 'application/x-javascript', 'text/plain'], maxBytes: 2 * MB, magic: isText },
  zip: { ext: 'zip', mimes: ['application/zip', 'application/x-zip-compressed', 'application/x-zip'], maxBytes: 10 * MB, magic: isZip },
};

/** What each type accepts (also shown to the student). */
export const TYPE_FILES: Record<SubmissionType, { exts: string[]; maxFiles: number; label: string }> = {
  excel: { exts: ['xlsx'], maxFiles: 1, label: 'one .xlsx file' },
  notebook: { exts: ['ipynb'], maxFiles: 1, label: 'one .ipynb notebook' },
  dashboard: { exts: ['pdf', 'png', 'jpg', 'jpeg'], maxFiles: 5, label: 'one PDF, or up to 5 PNG/JPG screenshots' },
  code: { exts: ['py', 'js', 'zip'], maxFiles: 10, label: '.py, .js or .zip files' },
  sql: { exts: [], maxFiles: 0, label: 'one query per question' },
  github: { exts: [], maxFiles: 0, label: 'a public GitHub repository link' },
};

const extOf = (name: string) => name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
const sizeLabel = (n: number) => (n < MB ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / MB).toFixed(1)} MB`);

/**
 * Round 14 B9: what to do about a file that is too big, by its kind (the limit comes from KINDS):
 * "This ZIP is 32 MB. The limit is 10 MB. Remove node_modules, build files or datasets and upload again."
 */
export function tooBigText(name: string, ext: string, size: number, max: number): string {
  const mb = (n: number) => (n < MB ? sizeLabel(n) : `${String(Math.round((n / MB) * 10) / 10)} MB`);
  const head = (what: string) => `This ${what} is ${mb(size)}. The limit is ${mb(max)}.`;
  if (ext === 'zip') return `${head('ZIP')} Remove node_modules, build files or datasets and upload again.`;
  if (ext === 'ipynb') return `${head('notebook')} Clear very large outputs, but keep the ones your answers need.`;
  if (ext === 'pdf') return `${head('PDF')} Export a smaller PDF or smaller screenshots.`;
  if (['png', 'jpg', 'jpeg'].includes(ext)) return `${head('image')} Export a smaller PDF or smaller screenshots.`;
  if (ext === 'xlsx') return `${head('workbook')} Remove extra sheets or pasted data you don't need, then upload again.`;
  return `${name} is ${sizeLabel(size)}. The limit is ${sizeLabel(max)}.`;
}

/** What the assignment needs, in a sentence ("an .ipynb notebook"), from the type's accepted extensions. */
function neededText(rule: { exts: string[]; label: string }): string {
  const e = rule.exts;
  if (e.length === 1 && e[0] === 'ipynb') return 'an .ipynb notebook';
  if (e.length === 1 && e[0] === 'xlsx') return 'an .xlsx workbook';
  if (e.includes('pdf') && e.includes('png') && !e.includes('py')) return rule.label.startsWith('up to 3') ? rule.label : 'a PDF or PNG/JPG screenshots';
  if (e.includes('py') || e.includes('js') || e.includes('zip')) return `${e.filter((x) => x !== 'jpeg').map((x) => `.${x}`).join(', ').replace(/, ([^,]*)$/, ' or $1')} ${e.length === 1 ? 'file' : 'files'}`;
  return rule.label;
}

/** Round 14 B9: "This assignment needs an .ipynb notebook. You selected a .py file." */
export function wrongTypeText(rule: { exts: string[]; label: string }, ext: string): string {
  return `This assignment needs ${neededText(rule)}. You selected ${ext ? `${/^[aeiou]/i.test(ext) ? 'an' : 'a'} .${ext} file` : 'a file with no extension'}.`;
}

/** Checks each file's type and size. Returns errors for bad files. */
function checkFileTypes(rule: { exts: string[]; maxFiles: number; label: string }, files: IncomingFile[]): QuickCheck[] {
  const out: QuickCheck[] = [];
  if (files.length > rule.maxFiles) out.push({ level: 'error', text: `Upload ${rule.label}. You added ${files.length} files.` });
  for (const f of files) {
    const ext = extOf(f.originalname);
    const kind = KINDS[ext];
    if (['pbix', 'pbit', 'twbx', 'twb'].includes(ext) && rule.exts.includes('pdf')) {
      out.push({ level: 'error', text: `${f.originalname}: Power BI and Tableau files can't be read here. Export your dashboard as PDF (File → Export → PDF) and upload that.` });
      continue;
    }
    if (!kind || !rule.exts.includes(ext)) {
      out.push({ level: 'error', text: wrongTypeText(rule, ext) });
      continue;
    }
    if (!kind.mimes.includes(f.mimetype)) {
      out.push({ level: 'error', text: `${f.originalname}: the file type (${f.mimetype || 'unknown'}) doesn't match .${ext}. Save it again as .${ext}.` });
      continue;
    }
    if (f.size === 0) out.push({ level: 'error', text: `${f.originalname} is empty.` });
    else if (f.size > kind.maxBytes) out.push({ level: 'error', text: tooBigText(f.originalname, ext, f.size, kind.maxBytes) });
    else if (ext === 'xlsx' && isOle(f.buffer)) out.push({ level: 'error', text: `${f.originalname} is password-protected or an old .xls file. Remove the password and save as .xlsx.` });
    else if (!kind.magic(f.buffer)) out.push({ level: 'error', text: `${f.originalname} is named .${ext} but its content isn't. Save or export it again, then upload.` });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Excel: read the zip XML directly (sheets, formulas, charts, pivots, typed numbers).
// ---------------------------------------------------------------------------
export interface ExcelFacts {
  sheets: string[];
  formulas: number;
  /** Cells holding a value or a formula, on every sheet */
  filled: number;
  charts: number;
  pivots: number;
  typedInFormulaColumns: { sheet: string; cell: string }[];
}

const MAX_XLSX_UNCOMPRESSED = 100 * MB;

function attr(tag: string, name: string): string | undefined {
  return tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
}

export async function readExcel(buf: Buffer): Promise<ExcelFacts> {
  const zip = await JSZip.loadAsync(buf);
  let total = 0;
  zip.forEach((_p, f) => {
    total += (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
  });
  if (total > MAX_XLSX_UNCOMPRESSED) throw new Error('too_large');
  const workbook = await zip.file('xl/workbook.xml')?.async('string');
  if (!workbook) throw new Error('not_workbook');
  const rels = (await zip.file('xl/_rels/workbook.xml.rels')?.async('string')) ?? '';
  const targets = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], 'Id');
    const target = attr(m[0], 'Target');
    if (id && target) targets.set(id, target.replace(/^\/?xl\//, '').replace(/^\//, ''));
  }

  const facts: ExcelFacts = { sheets: [], formulas: 0, filled: 0, charts: 0, pivots: 0, typedInFormulaColumns: [] };
  zip.forEach((p) => {
    if (/^xl\/charts\/chart\d+\.xml$/.test(p)) facts.charts++;
    if (/^xl\/pivotTables\/pivotTable\d+\.xml$/.test(p)) facts.pivots++;
  });

  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], 'name') ?? 'Sheet';
    const rid = attr(m[0], 'r:id');
    const target = rid ? targets.get(rid) : undefined;
    facts.sheets.push(name);
    if (!target) continue;
    const xml = await zip.file(`xl/${target}`)?.async('string');
    if (!xml) continue;

    // Per column: numeric cells with a formula vs typed numbers.
    const cols = new Map<string, { formula: number; typed: string[] }>();
    for (const c of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(c[1], 'r');
      if (!ref) continue;
      const inner = c[2] ?? '';
      const t = attr(c[1], 't') ?? 'n';
      const hasFormula = /<f[\s>/]/.test(inner);
      if (hasFormula) facts.formulas++;
      if (hasFormula || /<v>[^<]+<\/v>|<is>/.test(inner)) facts.filled++;
      if (t !== 'n') continue; // strings, booleans, errors
      const hasValue = /<v>[^<]*<\/v>/.test(inner);
      const col = ref.replace(/\d+/g, '');
      const entry = cols.get(col) ?? { formula: 0, typed: [] };
      if (hasFormula) entry.formula++;
      else if (hasValue) entry.typed.push(ref);
      cols.set(col, entry);
    }
    // A column where most numbers are formulas, but some are typed: those typed ones look wrong.
    for (const { formula, typed } of cols.values()) {
      if (formula >= 2 && typed.length > 0 && formula / (formula + typed.length) >= 0.6) {
        for (const cell of typed) facts.typedInFormulaColumns.push({ sheet: name, cell });
      }
    }
  }
  return facts;
}

async function excelChecks(f: IncomingFile, dataset?: DatasetShape | null): Promise<QuickCheck[]> {
  let facts: ExcelFacts;
  try {
    facts = await readExcel(f.buffer);
  } catch (e) {
    const msg = (e as Error).message;
    if (msg === 'too_large') return [{ level: 'error', text: 'This workbook is too large to read. Remove unused sheets or data, then upload again.' }];
    return [{ level: 'error', text: "This Excel file can't be opened. Save it again as .xlsx (Excel Workbook), then upload." }];
  }
  if (facts.filled === 0 && facts.charts === 0) return [{ level: 'error', text: 'This workbook is empty: no values, formulas or charts. Open the file you worked in, save it, then upload that.' }];
  const out: QuickCheck[] = [{ level: 'ok', text: 'Excel file, opens fine' }];
  if (dataset) {
    const m = await readCells(f.buffer).then((r) => datasetMismatch(r.sheets, dataset), () => null);
    if (m) out.push({ level: 'warning', text: `${differentDatasetMessage(m)} Build your workbook on ${dataset.name} from this page, or correctness can't be checked.` });
  }
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const found = [plural(facts.sheets.length, 'sheet'), plural(facts.formulas, 'formula'), plural(facts.charts, 'chart')];
  if (facts.pivots) found.push(plural(facts.pivots, 'pivot table'));
  out.push({ level: 'ok', text: `${found.join(', ')} found` });
  if (facts.formulas === 0) {
    out.push({ level: 'warning', text: 'No formulas found. Calculations typed in as numbers may cost marks.' });
  }
  const multi = facts.sheets.length > 1;
  for (const t of facts.typedInFormulaColumns.slice(0, 3)) {
    out.push({
      level: 'warning',
      text: `Cell ${t.cell}${multi ? ` on sheet "${t.sheet}"` : ''} holds a typed number where a formula is expected. You can still submit, but this may cost marks.`,
    });
  }
  const more = facts.typedInFormulaColumns.length - 3;
  if (more > 0) out.push({ level: 'warning', text: `${more} more typed ${more === 1 ? 'number' : 'numbers'} in formula columns.` });
  return out;
}

// ---------------------------------------------------------------------------
// Notebook
// ---------------------------------------------------------------------------
interface NbCell {
  cell_type?: string;
  outputs?: { output_type?: string; ename?: string }[];
  execution_count?: number | null;
}

function notebookChecks(f: IncomingFile): QuickCheck[] {
  let nb: { cells?: NbCell[]; nbformat?: number };
  try {
    nb = JSON.parse(f.buffer.toString('utf8'));
  } catch {
    return [{ level: 'error', text: "This notebook can't be opened (it isn't valid .ipynb JSON). Download it again from Jupyter or Colab (File → Download → .ipynb)." }];
  }
  if (!Array.isArray(nb.cells)) return [{ level: 'error', text: 'This file has no notebook cells. Upload the .ipynb from Jupyter or Colab.' }];
  const code = nb.cells.filter((c) => c.cell_type === 'code');
  const md = nb.cells.filter((c) => c.cell_type === 'markdown');
  if (code.length === 0) return [{ level: 'error', text: 'This notebook has no code cells.' }];
  const withOutputs = code.filter((c) => (c.outputs ?? []).length > 0);
  const out: QuickCheck[] = [{ level: 'ok', text: `Notebook opens fine: ${code.length} code cells, ${md.length} markdown cells` }];
  if (withOutputs.length === 0) {
    out.push({ level: 'warning', text: 'No outputs saved. Run all cells before submitting (Kernel → Restart & Run All), then save and upload again.' });
  } else {
    out.push({ level: 'ok', text: `Outputs saved in ${withOutputs.length} of ${code.length} code cells` });
  }
  const neverRun = code.map((c, i) => (c.execution_count == null && (c.outputs ?? []).length === 0 ? i + 1 : 0)).filter(Boolean);
  if (withOutputs.length > 0 && neverRun.length > 0) {
    const list = neverRun.length > 1 ? `cells ${neverRun.slice(0, -1).join(', ')} and ${neverRun.at(-1)} were` : `cell ${neverRun[0]} was`;
    out.push({ level: 'warning', text: `Code ${list} never run. Run all cells before submitting.` });
  }
  code.forEach((c, i) => {
    const err = (c.outputs ?? []).find((o) => o.output_type === 'error');
    if (err) out.push({ level: 'warning', text: `Code cell ${i + 1} shows an error${err.ename ? ` (${err.ename})` : ''}. Fix it, or explain it in a markdown cell.` });
  });
  const counts = code.map((c) => c.execution_count).filter((n): n is number => typeof n === 'number');
  if (counts.some((n, i) => i > 0 && n < counts[i - 1])) {
    out.push({ level: 'warning', text: 'Cells were run out of order. Restart and run all cells top to bottom so the results are reproducible.' });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Dashboard (PDF or screenshots) and code
// ---------------------------------------------------------------------------
async function pdfPages(buf: Buffer): Promise<number | 'locked' | 'broken'> {
  const parser = new PDFParse({ data: new Uint8Array(buf) });
  try {
    return (await parser.getInfo()).total;
  } catch (e) {
    return e instanceof PasswordException || (e as Error)?.name === 'PasswordException' ? 'locked' : 'broken';
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}

async function dashboardChecks(files: IncomingFile[], insights: string): Promise<QuickCheck[]> {
  const pdfs = files.filter((f) => extOf(f.originalname) === 'pdf');
  // Round 14 B9: two PDFs say exactly that.
  if (pdfs.length > 1) return [{ level: 'error', text: 'Upload one PDF only. Remove the extra file.' }];
  if (pdfs.length > 0 && files.length > 1) return [{ level: 'error', text: 'Upload either one PDF or up to 5 screenshots, not both.' }];
  const out: QuickCheck[] = [];
  if (pdfs.length === 1) {
    const pages = await pdfPages(pdfs[0].buffer);
    if (pages === 'locked') return [{ level: 'error', text: 'This PDF is password-protected. Export it again without a password.' }];
    if (pages === 'broken') return [{ level: 'error', text: "This PDF can't be opened. Export it again from Power BI or Tableau." }];
    if (pages > DASHBOARD_MAX_PAGES) return [{ level: 'error', text: `This PDF has ${pages} pages. Export only the dashboard pages (at most ${DASHBOARD_MAX_PAGES}).` }];
    out.push({ level: 'ok', text: `PDF opens fine, ${pages} ${pages === 1 ? 'page' : 'pages'}` });
    if (pages > VISION_MAX_PAGES) out.push({ level: 'warning', text: `Only the first ${VISION_MAX_PAGES} pages are read. Put the dashboard pages first.` });
  } else {
    for (const f of files) {
      const st = await imageStats(f.buffer).catch(() => null);
      if (!st) return [{ level: 'error', text: `${f.originalname} can't be opened as an image. Take the screenshot again and save it as PNG or JPG.` }];
      if (st.flat) return [{ level: 'error', text: `${f.originalname} looks empty (one flat colour). Upload a screenshot of your dashboard.` }];
      if (st.width < 800) out.push({ level: 'warning', text: `${f.originalname} is ${st.width} px wide. This image may be too small to read.` });
    }
    out.push({ level: 'ok', text: `${files.length} ${files.length === 1 ? 'screenshot' : 'screenshots'} (PNG/JPG)` });
  }
  if (insights.trim().length < 40) out.push({ level: 'warning', text: 'Optional: add your key insights in a few sentences. The AI reads them with your dashboard.' });
  else out.push({ level: 'ok', text: 'Key insights added' });
  return out;
}

/** The name as written in the zip (JSZip cleans "../" out of .name, so check the original). */
export const zipEntryName = (e: JSZip.JSZipObject) => (e as unknown as { unsafeOriginalName?: string }).unsafeOriginalName ?? e.name;

/** A zip entry that could write outside its folder: "..", absolute paths, drive letters. */
export function unsafeZipPath(name: string): boolean {
  const n = name.replace(/\\/g, '/');
  return n.startsWith('/') || /^[a-z]:/i.test(n) || n.split('/').includes('..');
}

const CODE_EXT = /\.(py|js|jsx|ts|tsx|java|c|cpp|cs|go|rb|php|sql|r|ipynb|html|css)$/i;
const IGNORED_DIR = /(^|\/)(node_modules|\.git|dist|build|venv|\.venv|__pycache__)\//;

async function codeChecks(files: IncomingFile[], pasted: string): Promise<QuickCheck[]> {
  if (files.length === 0) {
    return pasted.trim().length >= 10
      ? [{ level: 'ok', text: `Pasted code, ${pasted.split('\n').length} lines` }]
      : [{ level: 'error', text: 'Upload your code files or paste your code.' }];
  }
  const out: QuickCheck[] = [];
  let codeFiles = 0;
  for (const f of files) {
    if (extOf(f.originalname) !== 'zip') {
      codeFiles++;
      continue;
    }
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(f.buffer);
    } catch {
      out.push({ level: 'error', text: `${f.originalname} can't be opened. Zip the folder again, then upload.` });
      continue;
    }
    const entries = Object.values(zip.files).filter((e) => !e.dir);
    let total = 0;
    for (const e of entries) total += (e as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
    if (entries.some((e) => unsafeZipPath(zipEntryName(e)))) {
      out.push({ level: 'error', text: `${f.originalname} contains unsafe file paths. Zip your project folder normally, then upload.` });
    } else if (entries.length > ZIP_MAX_FILES || total > ZIP_MAX_BYTES) {
      out.push({ level: 'error', text: `${f.originalname} is too large once unzipped (limit ${ZIP_MAX_FILES} files, 20 MB). Leave out node_modules, venv and data files.` });
    } else {
      const n = entries.filter((e) => CODE_EXT.test(e.name) && !IGNORED_DIR.test(e.name)).length;
      const nested = entries.filter((e) => /\.(zip|rar|7z|tar|gz|tgz)$/i.test(e.name)).length;
      if (n === 0 && nested) out.push({ level: 'error', text: `${f.originalname} holds another archive (${nested === 1 ? 'a zip' : `${nested} archives`}) instead of your code. Unzip it, zip your project folder once, then upload.` });
      else if (n === 0) out.push({ level: 'error', text: `${f.originalname} has no code files in it.` });
      else if (nested) out.push({ level: 'warning', text: `${f.originalname} also holds ${nested === 1 ? 'an archive' : `${nested} archives`} inside; ${nested === 1 ? "it isn't" : "they aren't"} opened, so only the code outside ${nested === 1 ? 'it' : 'them'} is read.` });
      codeFiles += n;
    }
  }
  if (!out.some((c) => c.level === 'error')) out.unshift({ level: 'ok', text: `${codeFiles} code ${codeFiles === 1 ? 'file' : 'files'} found` });
  return out;
}

// ---------------------------------------------------------------------------
// SQL answers: empty and multi-statement answers block; a query that doesn't run is only a warning.
// ---------------------------------------------------------------------------
/** Round 14 A5: "Q3, Q4 and Q5 are blank. You can still submit; blank questions get no marks." (same words on the client) */
export function blankQuestionsText(labels: string[]): string {
  const list = labels.length < 2 ? labels[0] : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
  return `${list} ${labels.length === 1 ? 'is' : 'are'} blank. You can still submit; blank questions get no marks.`;
}

async function sqlChecks(a: AssignmentForCheck, answers: string[]): Promise<{ checks: QuickCheck[]; answers: { label: string; query: string }[] }> {
  const out: QuickCheck[] = [];
  const list = Array.from({ length: a.question_count }, (_, i) => ({ label: `Q${i + 1}`, query: (answers[i] ?? '').trim() }));
  if (answers.length > a.question_count) out.push({ level: 'error', text: `This assignment has ${a.question_count} questions; you sent ${answers.length} answers.` });
  let runs = 0;
  const notRun: QuickCheck[] = [];
  const hints: QuickCheck[] = [];
  // Round 14 A5: a blank question is allowed (it gets no marks); all blank is not a submission.
  const blank = list.filter((q) => !q.query).map((q) => q.label);
  if (blank.length === list.length) return { checks: [{ level: 'error', text: 'Answer at least one question.' }], answers: list };
  const runnable = list.filter((q) => guardQuery(q.query).ok);
  // Round 2 P2: every runnable answer in one worker on one loaded sample database.
  const results = await runSqlMany({ schema: a.sql_schema ?? '', seed: a.sql_seed ?? '', queries: runnable.map((q) => q.query) });
  const resultOf = new Map(runnable.map((q, i) => [q.label, results[i]]));
  for (const q of list) {
    if (!q.query) continue;
    const g = guardQuery(q.query);
    if (!g.ok) {
      out.push({ level: 'error', text: `${q.label}: ${g.error}` });
      continue;
    }
    const r = resultOf.get(q.label)!;
    if (r.ok) runs++;
    else notRun.push({ level: 'warning', text: `${q.label} doesn't run on the sample data: ${r.error} You can still submit, but it will likely lose marks.` });
    // Only the student's own output: an empty result may be right, so this is a question, not a warning.
    if (r.ok && r.rowCount === 0) hints.push({ level: 'hint', text: `${q.label} returned no rows. Is that expected?` });
  }
  const answered = list.length - blank.length;
  if (!out.some((c) => c.level === 'error')) out.push({
      level: 'ok',
      // A query that runs is not a correct answer: say only what was checked.
      text: `${runs === answered && !blank.length ? `All ${runs}` : `${runs} of ${answered}`} ${answered === 1 ? 'query' : 'queries'} ran on sample data. Correctness is checked after submission.`,
    });
  const blankLine: QuickCheck[] = blank.length ? [{ level: 'warning', text: blankQuestionsText(blank) }] : [];
  return { checks: [...out, ...blankLine, ...notRun, ...hints], answers: list };
}

// ---------------------------------------------------------------------------
/** GenAI repos may attach up to 3 screenshots of the app's output. */
// Round 12D #5: plus, optionally, the PDF the student tested their app with (its samples are checked against it).
export const GENAI_SCREENSHOTS = { exts: ['png', 'jpg', 'jpeg', 'pdf'], maxFiles: 4, label: "up to 3 PNG/JPG screenshots of your app's output, and the PDF you tested with (optional)" };

/** GenAI evidence: how many sample input/output pairs the task, the form and the rubric ask for. */
export const SAMPLE_PAIRS = 3;

export function samplePairChecks(raw: SamplePair[], imageCount: number): { checks: QuickCheck[]; pairs: SamplePair[] } {
  const pairs = raw
    .map((p) => ({ input: (p.input ?? '').trim(), output: (p.output ?? '').trim() || undefined, image_index: p.image_index }))
    .filter((p) => p.input || p.output || p.image_index !== undefined);
  const out: QuickCheck[] = [];
  if (pairs.length > 3) return { checks: [{ level: 'error', text: 'Add at most 3 sample input/output pairs.' }], pairs };
  pairs.forEach((p, i) => {
    if (!p.input) out.push({ level: 'error', text: `Sample ${i + 1}: add the input you gave your app.` });
    const img = p.image_index;
    if (img !== undefined && (!Number.isInteger(img) || img < 0 || img >= imageCount)) out.push({ level: 'error', text: `Sample ${i + 1}: the screenshot is missing. Attach it again.` });
    else if (!p.output && img === undefined) out.push({ level: 'error', text: `Sample ${i + 1}: add your app's output as text or a screenshot.` });
  });
  // One count everywhere (task, form, rubric): 3 pairs, entered here. README examples don't count.
  if (pairs.length < SAMPLE_PAIRS) {
    const more = SAMPLE_PAIRS - pairs.length;
    out.push({ level: 'warning', text: `Add ${more} more sample input/output ${more === 1 ? 'pair' : 'pairs'}: the task asks for ${SAMPLE_PAIRS}, and they are part of the marks. Examples only in your README don't count.` });
  } else if (!out.length) {
    out.push({ level: 'ok', text: `${pairs.length} sample input/output pairs added` });
  }
  return { checks: out, pairs };
}

/** Round 12D #17: Google Drive / OneDrive / Dropbox links pasted where a GitHub repository link belongs. */
export function cloudHost(url: string): string | null {
  let h = '';
  try {
    h = new URL(url.trim()).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (/(^|\.)(drive|docs)\.google\.com$/.test(h)) return 'Google Drive';
  if (/(^|\.)onedrive\.live\.com$|(^|\.)1drv\.ms$|\.sharepoint\.com$/.test(h)) return 'OneDrive';
  if (/(^|\.)dropbox\.com$/.test(h)) return 'Dropbox';
  return null;
}

async function githubChecks(url: string, deployed: string): Promise<{ checks: QuickCheck[]; repo?: CheckOutcome['repo'] }> {
  const ref = parseRepoUrl(url);
  if (!ref) {
    // Round 12D #17: a file-sharing link is a common mix-up; say which one it is.
    const host = cloudHost(url);
    if (host) return { checks: [{ level: 'error', text: `This looks like a ${host} link — paste your GitHub repository link.` }] };
    return { checks: [{ level: 'error', text: 'Paste a GitHub repository link, like https://github.com/your-name/your-project.' }] };
  }
  const out: QuickCheck[] = [];
  if (deployed) {
    const problem = deployedUrlProblem(deployed);
    if (problem) return { checks: [{ level: 'error', text: problem }] };
  }
  const v = await checkRepo(ref);
  if (!v.ok) return { checks: [{ level: 'error', text: v.error }] };
  out.push({ level: 'ok', text: `Public repository found · branch ${v.branch}, commit ${v.commitSha.slice(0, 7)} locked for evaluation` });
  if (!v.hasReadme) out.push({ level: 'warning', text: 'No README found. Add one with what the app does and how to run it; it is part of the marks.' });
  else out.push({ level: 'ok', text: 'README found' });
  return { checks: out, repo: { url: ref.url, commit_sha: v.commitSha, branch: v.branch } };
}

export async function runQuickChecks(a: AssignmentForCheck, input: SubmissionInput): Promise<CheckOutcome> {
  const type = a.submission_type;
  const files = input.files ?? [];
  let checks: QuickCheck[] = [];
  const result: CheckOutcome = { checks, ok: false, files: [] };

  const genai = type === 'github' && a.domain === 'GenAI';
  if (genai) {
    checks.push(...checkFileTypes(GENAI_SCREENSHOTS, files));
  } else if (type === 'sql' || type === 'github') {
    if (files.length) checks.push({ level: 'error', text: type === 'sql' ? 'SQL answers are typed in the boxes, not uploaded.' : 'Paste the repository link instead of uploading files.' });
  } else {
    checks.push(...checkFileTypes(TYPE_FILES[type], files));
  }

  if (!checks.some((c) => c.level === 'error')) {
    if (type === 'excel') {
      if (files.length !== 1) checks.push({ level: 'error', text: 'Upload your .xlsx file.' });
      else checks.push(...(await excelChecks(files[0], a.dataset)));
    } else if (type === 'notebook') {
      if (files.length !== 1) checks.push({ level: 'error', text: 'Upload your .ipynb notebook.' });
      else checks.push(...notebookChecks(files[0]));
    } else if (type === 'dashboard') {
      if (files.length === 0) checks.push({ level: 'error', text: 'Upload a PDF export or screenshots of your dashboard.' });
      else checks.push(...(await dashboardChecks(files, input.insights_text ?? '')));
    } else if (type === 'code') {
      checks.push(...(await codeChecks(files, input.text_answer ?? '')));
    } else if (type === 'sql') {
      const r = await sqlChecks(a, input.sql_answers ?? []);
      checks.push(...r.checks);
      result.sql_answers = r.answers;
    } else if (type === 'github') {
      if (!input.github_url?.trim()) checks.push({ level: 'error', text: 'Paste your GitHub repository link.' });
      else {
        const r = await githubChecks(input.github_url.trim(), input.deployed_url?.trim() ?? '');
        checks.push(...r.checks);
        result.repo = r.repo;
      }
      if (genai) {
        // Screenshots come first (samples point at them by index); the tested PDF, if any, comes last.
        const pdfs = files.filter((f) => extOf(f.originalname) === 'pdf');
        const images = files.length - pdfs.length;
        const pairs = samplePairChecks(input.sample_outputs ?? [], images);
        checks.push(...pairs.checks);
        result.sample_outputs = pairs.pairs;
        if (pdfs.length > 1) checks.push({ level: 'error', text: 'Attach one PDF: the one you tested your app with.' });
        else if (images > 3) checks.push({ level: 'error', text: 'Attach at most 3 screenshots.' });
        else if (pdfs.length === 1 && files[files.length - 1] !== pdfs[0]) checks.push({ level: 'error', text: "Couldn't read the order of your files. Remove the PDF and attach it again." });
        else if (pdfs.length === 1) checks.push({ level: 'ok', text: `PDF you tested with attached (${pdfs[0].originalname}): your sample answers are checked against it.` });
        else if (pairs.pairs.length) checks.push({ level: 'hint', text: 'Optional: attach the PDF you tested with, so your sample answers can be checked against it.' });
      }
    }
  }

  checks = checks.sort((x, y) => (x.level === 'error' ? 0 : 1) - (y.level === 'error' ? 0 : 1));
  result.checks = checks;
  result.ok = !checks.some((c) => c.level === 'error');
  result.files = files.map((f) => ({ name: f.originalname.slice(0, 200), mime: f.mimetype, size: f.size, buffer: f.buffer }));
  return result;
}

/** Late penalty at submit time: X% per started day after the deadline, at most 100%. */
export function latePenalty(submittedAt: Date, deadline: Date, pctPerDay: number): { isLate: boolean; daysLate: number; pct: number } {
  const ms = submittedAt.getTime() - deadline.getTime();
  if (ms <= 0) return { isLate: false, daysLate: 0, pct: 0 };
  const daysLate = Math.ceil(ms / 86_400_000);
  return { isLate: true, daysLate, pct: Math.min(100, daysLate * pctPerDay) };
}
