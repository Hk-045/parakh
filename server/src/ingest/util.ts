import { pool } from '../lib/db.js';
import { scanEnvFile } from '../safety/secrets.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { SUBMISSION_BUCKET } from '../lib/storage.js';

/**
 * Ingestion = code turns a submission into an "evidence bundle" of facts and line-numbered text.
 * The AI evaluator (Day 3) reads only the bundle. Nothing here is graded.
 */

/** A failure with a message we can show to the student and faculty. permanent = retrying won't help. */
export class IngestError extends Error {
  constructor(
    message: string,
    public readonly permanent = false,
  ) {
    super(message);
  }
}

export interface EvidenceFile {
  path: string;
  /** Lines in the original file */
  lines: number;
  bytes: number;
  truncated: boolean;
  /** "   1| first line" ... (cut at the per-file limit) */
  numbered: string;
}

export const FILE_LIMIT_BYTES = 100 * 1024;
export const BUNDLE_BUDGET_BYTES = 600 * 1024;

/** Line-numbered text, cut at a line boundary when over maxBytes. */
export function numberLines(path: string, text: string, maxBytes = FILE_LIMIT_BYTES): EvidenceFile {
  const bytes = Buffer.byteLength(text, 'utf8');
  const all = text.replace(/\r\n?/g, '\n').split('\n');
  if (all.length > 1 && all[all.length - 1] === '') all.pop();
  const kept: string[] = [];
  let size = 0;
  for (const line of all) {
    const add = Buffer.byteLength(line, 'utf8') + 1;
    if (size + add > maxBytes && kept.length > 0) break;
    kept.push(line.length > 2000 ? `${line.slice(0, 2000)} …[line cut]` : line);
    size += add;
  }
  const width = String(all.length).length;
  return {
    path,
    lines: all.length,
    bytes,
    truncated: kept.length < all.length,
    numbered: kept.map((l, i) => `${String(i + 1).padStart(width)}| ${l}`).join('\n'),
  };
}

export async function addEvent(submissionId: string, stage: string, message: string, level: 'info' | 'success' | 'warning' | 'error' = 'info') {
  await pool.query(`insert into public.evaluation_events (submission_id, stage, message, level) values ($1, $2, $3, $4)`, [submissionId, stage, message, level]);
}

export async function downloadSubmissionFile(path: string): Promise<Buffer> {
  const { data, error } = await supabaseAdmin.storage.from(SUBMISSION_BUCKET).download(path);
  if (error || !data) throw new Error(`Download ${path} failed: ${error?.message ?? 'no data'}`);
  return Buffer.from(await data.arrayBuffer());
}

// ---------------------------------------------------------------------------
// Which files of a repo or zip are worth reading, and in what order.
// ---------------------------------------------------------------------------
const IGNORED_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'venv', '.venv', 'env', '__pycache__', '.next', '.nuxt', 'coverage',
  '.idea', '.vscode', '.pytest_cache', '.mypy_cache', 'target', 'vendor', '.ipynb_checkpoints', '__MACOSX',
]);
const LOCK_FILES = new Set([
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'poetry.lock', 'pipfile.lock', 'cargo.lock', 'composer.lock', 'gemfile.lock', 'bun.lockb', 'uv.lock',
]);
const BINARY_EXT = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'ico', 'webp', 'svg', 'tif', 'tiff', 'psd', 'pdf', 'zip', 'gz', 'tgz', 'rar', '7z', 'tar',
  'exe', 'dll', 'so', 'dylib', 'bin', 'class', 'jar', 'pyc', 'o', 'a', 'woff', 'woff2', 'ttf', 'otf', 'eot', 'mp3', 'mp4', 'wav',
  'mov', 'avi', 'webm', 'pkl', 'pickle', 'h5', 'pt', 'onnx', 'parquet', 'sqlite', 'db', 'xlsx', 'xls', 'docx', 'pptx', 'map', 'min.js',
]);

export type SkipReason = 'ignored folder' | 'lock file' | 'binary or image' | 'secrets file' | 'too large' | 'over budget' | 'not text';

/** Why a path is skipped, or null to keep it. */
export function skipReason(path: string): SkipReason | null {
  const parts = path.split('/');
  if (parts.slice(0, -1).some((p) => IGNORED_DIRS.has(p.toLowerCase()))) return 'ignored folder';
  const name = parts[parts.length - 1].toLowerCase();
  if (LOCK_FILES.has(name)) return 'lock file';
  if (name === '.env' || (name.startsWith('.env.') && !/\.(example|sample|template)$/.test(name))) return 'secrets file';
  if (name.endsWith('.min.js') || name.endsWith('.map')) return 'binary or image';
  const ext = name.includes('.') ? name.split('.').pop()! : '';
  if (BINARY_EXT.has(ext) || name === '.ds_store') return 'binary or image';
  return null;
}

/** Higher = read first: README, manifests, entry files, prompts, routes, models, then the rest. */
export function priority(path: string): number {
  const p = path.toLowerCase();
  const name = p.split('/').pop()!;
  const depth = p.split('/').length - 1;
  let score = 10;
  if (/^readme(\.|$)/.test(name)) score = 100;
  else if (['package.json', 'requirements.txt', 'pyproject.toml', 'setup.py', 'pipfile', 'environment.yml', '.env.example'].includes(name)) score = 90;
  else if (/^(index|main|app|server)\.(js|jsx|ts|tsx|py|mjs|cjs)$/.test(name)) score = 80;
  else if (/prompt/.test(p)) score = 78;
  else if (/(^|\/)(routes?|controllers?|api|handlers?|views)\//.test(p) || /routes?\.(js|ts|py)$/.test(name)) score = 70;
  else if (/(^|\/)(models?|schemas?|entities|db|database|migrations)\//.test(p) || /models?\.(js|ts|py)$/.test(name)) score = 65;
  else if (/(^|\/)(middlewares?|auth|services?|lib|utils?|rag|chains?|agents?)\//.test(p)) score = 55;
  else if (/\.(js|jsx|ts|tsx|py|java|go|rb|php|cs|sql|ipynb)$/.test(name)) score = 45;
  else if (/(^|\/)(tests?|__tests__|spec)\//.test(p) || /\.(test|spec)\./.test(name)) score = 30;
  else if (/\.(json|ya?ml|toml|ini|cfg|md|html|css|scss|txt)$/.test(name)) score = 25;
  return score - Math.min(depth, 5);
}

const GENAI_IMPORT = /\b(?:import\s+(?:openai|anthropic|google\.generativeai|cohere)|from\s+(?:openai|anthropic|langchain[\w.]*|llama_index[\w.]*|google\.generativeai|transformers|sentence_transformers|chromadb|pinecone|faiss)\s+import|require\(['"](?:openai|@anthropic-ai\/sdk|langchain|@langchain\/[\w-]+|@google\/generative-ai|cohere-ai)['"]\)|from\s+['"](?:openai|@anthropic-ai\/sdk|langchain|@langchain\/[\w-]+|@google\/generative-ai|ai|cohere-ai)['"])/g;
const PROMPT_HINT = /(you are (?:a|an) [^"'`\n]{3,80}|system[_ ]?prompt|prompt_template|PromptTemplate|ChatPromptTemplate|role["']?\s*:\s*["']system["'])/gi;

export interface GenAiSignals {
  libraries: string[];
  files_with_llm_calls: string[];
  prompt_snippets: { path: string; line: number; text: string }[];
}

/** LLM libraries and prompt strings found in the files (for GenAI rubrics). */
export function genAiSignals(files: { path: string; text: string }[]): GenAiSignals {
  const libs = new Set<string>();
  const callers = new Set<string>();
  const snippets: GenAiSignals['prompt_snippets'] = [];
  for (const f of files) {
    for (const m of f.text.matchAll(GENAI_IMPORT)) {
      const lib = m[0].match(/openai|anthropic|langchain|llama_index|generative-?ai|generativeai|cohere|transformers|sentence_transformers|chromadb|pinecone|faiss|\bai\b/i)?.[0];
      if (lib) libs.add(lib.toLowerCase().replace('generativeai', 'google-generative-ai').replace('generative-ai', 'google-generative-ai'));
      callers.add(f.path);
    }
    if (/\.(md|txt)$/i.test(f.path) && !/prompt/i.test(f.path)) continue;
    for (const m of f.text.matchAll(PROMPT_HINT)) {
      if (snippets.length >= 20) break;
      const line = f.text.slice(0, m.index).split('\n').length;
      snippets.push({ path: f.path, line, text: f.text.split('\n')[line - 1].trim().slice(0, 200) });
    }
  }
  return { libraries: [...libs].sort(), files_with_llm_calls: [...callers].sort(), prompt_snippets: snippets };
}

export interface EnvSecret {
  path: string;
  line: number;
  key: string;
  masked: string;
  label: string;
}

/**
 * Committed .env files (skipped as "secrets file"): read only to record their secret-looking values,
 * masked. The file itself never goes into the evidence bundle or to the AI.
 */
export async function readEnvSecrets(skipped: { path: string; reason: SkipReason }[], read: (path: string) => Promise<Buffer>): Promise<EnvSecret[]> {
  const out: EnvSecret[] = [];
  for (const s of skipped.filter((x) => x.reason === 'secrets file').slice(0, 5)) {
    try {
      const buf = await read(s.path);
      if (buf.length > 20_000 || buf.subarray(0, 2000).includes(0)) continue;
      for (const f of scanEnvFile(buf.toString('utf8'))) out.push({ path: s.path, ...f });
    } catch {
      // unreadable: the .env is still reported as committed
    }
  }
  return out.slice(0, 30);
}

/** Reads a list of candidate files under a total budget, best first (8 reads at a time). */
export async function collectFiles(
  candidates: { path: string; size: number }[],
  read: (path: string) => Promise<Buffer>,
  budget = BUNDLE_BUDGET_BYTES,
): Promise<{ files: EvidenceFile[]; texts: { path: string; text: string }[]; skipped: { path: string; reason: SkipReason }[] }> {
  const skipped: { path: string; reason: SkipReason }[] = [];
  const keep: { path: string; size: number }[] = [];
  for (const c of candidates) {
    const r = skipReason(c.path);
    if (r) skipped.push({ path: c.path, reason: r });
    else if (c.size > 5 * 1024 * 1024) skipped.push({ path: c.path, reason: 'too large' });
    else keep.push(c);
  }
  keep.sort((a, b) => priority(b.path) - priority(a.path) || a.path.localeCompare(b.path));
  const files: EvidenceFile[] = [];
  const texts: { path: string; text: string }[] = [];
  let used = 0;
  let i = 0;
  while (i < keep.length && used < budget) {
    // Read a batch in parallel, then add in priority order.
    const batch = keep.slice(i, i + 8);
    i += batch.length;
    const bufs = await Promise.all(batch.map((c) => read(c.path)));
    batch.forEach((c, k) => {
      const buf = bufs[k];
      if (used >= budget) return void skipped.push({ path: c.path, reason: 'over budget' });
      if (buf.subarray(0, 8000).includes(0)) return void skipped.push({ path: c.path, reason: 'not text' });
      const text = buf.toString('utf8');
      const file = numberLines(c.path, text, Math.min(FILE_LIMIT_BYTES, budget - used));
      used += Buffer.byteLength(file.numbered, 'utf8');
      files.push(file);
      texts.push({ path: c.path, text });
    });
  }
  for (const c of keep.slice(i)) skipped.push({ path: c.path, reason: 'over budget' });
  return { files, texts, skipped };
}
