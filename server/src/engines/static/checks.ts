import { ML_CHECK_IDS, WEB_TASK_RE, modellingCode, modellingTask } from './applicable.js';
/**
 * Static checks (CLAUDE.md §8, domain-aware repo checks): code READS the submission, it never runs it.
 * Every finding is a heuristic with a file:line or cell reference. The AI gets them as facts it may
 * disagree with (giving its reason); they never earn a "verified" badge.
 */

/** na = not applicable to this kind of project (e.g. routes in a CLI tool): never counted, never lowers confidence. */
/** unverified: the check could not look (e.g. a notebook saved without outputs): never shown as a pass. */
export type StaticStatus = 'pass' | 'warn' | 'fail' | 'info' | 'na' | 'unverified';
export type StaticGroup = 'structure' | 'api' | 'auth' | 'quality' | 'security' | 'genai' | 'ds';

export interface StaticRef {
  file?: string;
  line_start?: number;
  line_end?: number;
  /** Notebook cell number (1-based, as in the evidence) */
  cell?: number;
}

export interface StaticCheck {
  id: string;
  group: StaticGroup;
  label: string;
  status: StaticStatus;
  /** One line for faculty and the AI */
  detail: string;
  refs: StaticRef[];
  /** The check found something MISSING: full marks on a related criterion drops to medium confidence */
  missing?: boolean;
  /** Words that tie this check to rubric criteria (name/description) */
  topics: string[];
}

export interface PromptFound {
  path: string;
  line_start: number;
  line_end: number;
  text: string;
}

export interface CellFlag {
  cell: number;
  kind: 'error' | 'leakage' | 'out_of_order' | 'not_run';
  detail: string;
}

export interface StaticReport {
  checked_at: string;
  /** What was read: a repo / code digest, or a notebook */
  kind: 'repo' | 'notebook' | 'code';
  /** What the project is, detected from the code: decides which checks apply. */
  project?: ProjectKind;
  /** Why we think so, e.g. "process.argv at summarise.js:9" */
  project_reason?: string;
  domains: ('fsd' | 'genai' | 'ds')[];
  total: number;
  passed: number;
  checks: StaticCheck[];
  prompts: PromptFound[];
  cells: CellFlag[];
  metrics: { cell: number; text: string }[];
}

// ---------------------------------------------------------------------------------------------
// Sources

export interface SrcFile {
  path: string;
  lines: string[];
}

/** "  12| code" → "code" (the digest keeps line numbers on the left). */
export function unnumber(numbered: string): string[] {
  return numbered.split('\n').map((l) => l.replace(/^\s*\d+\| ?/, ''));
}

const ref = (file: string, line: number, end = line): StaticRef => ({ file, line_start: line, line_end: end });
export const refText = (r: StaticRef) =>
  r.cell !== undefined ? `cell ${r.cell}${r.line_start ? `:${r.line_start}` : ''}` : `${r.file}:${r.line_start}${r.line_end && r.line_end !== r.line_start ? `-${r.line_end}` : ''}`;
const refsText = (rs: StaticRef[], max = 4) => rs.slice(0, max).map(refText).join(', ') + (rs.length > max ? ` and ${rs.length - max} more` : '');

/** Every line of every file that matches. */
function grep(files: SrcFile[], re: RegExp, filter?: (f: SrcFile) => boolean): { file: string; line: number; text: string }[] {
  const out: { file: string; line: number; text: string }[] = [];
  for (const f of files) {
    if (filter && !filter(f)) continue;
    f.lines.forEach((t, i) => {
      re.lastIndex = 0;
      if (re.test(t)) out.push({ file: f.path, line: i + 1, text: t.trim() });
    });
  }
  return out;
}

const isCode = (f: SrcFile) => /\.(m?[jt]sx?|cjs|py)$/i.test(f.path);
const isClient = (f: SrcFile) => /(^|\/)(client|frontend|web|public|static|src\/pages|src\/components)\//i.test(f.path) || /\.(jsx|tsx)$/i.test(f.path);
const isServer = (f: SrcFile) => isCode(f) && !isClient(f);

// ---------------------------------------------------------------------------------------------
// Project kind: a web app, a command-line tool, a library, or a notebook.

export type ProjectKind = 'web' | 'cli' | 'library' | 'notebook' | 'script';
export const PROJECT_LABEL: Record<ProjectKind, string> = { web: 'web app', cli: 'command-line tool', library: 'library', notebook: 'notebook', script: 'standalone script' };

/**
 * Round 14 A2: the task asks for a web app or an API (task, rubric, grader notes or requirements). Then routes, HTTP
 * validation, error middleware and auth are judged even if the submission has none (missing is a real finding).
 */
export function webTask(task: string | undefined): boolean {
  return !!task && WEB_TASK_RE.test(task);
}

const WEB_FRAMEWORK = /\b(require\(\s*['"](express|koa|fastify|@hapi\/hapi|next)['"]\s*\)|from\s+['"](express|koa|fastify|next(\/[\w-]+)?|@hapi\/hapi)['"]|from\s+(fastapi|flask|django|starlette)\b|import\s+(fastapi|flask|django|streamlit|gradio)\b|from\s+(streamlit|gradio)\b)/;
const CLI_SIGNAL = /\bprocess\.argv\b|\bsys\.argv\b|\bargparse\b|\bArgumentParser\(|^\s*import\s+click\b|@click\.command|\btyper\.(Typer|run)\b|\bcommander\b|\byargs\b|\bparseArgs\(|\breadline\.createInterface\(|^\s*\w+\s*=\s*input\(/;

export function detectProject(files: SrcFile[], routes: Route[], clientServerSplit: boolean, opts: { scriptFallback?: boolean } = {}): { kind: ProjectKind; reason: string } {
  const code = files.filter(isCode);
  if (routes.length) return { kind: 'web', reason: `${routes.length} HTTP ${routes.length === 1 ? 'route' : 'routes'} (${routes[0].file}:${routes[0].line})` };
  const web = grep(code, WEB_FRAMEWORK);
  if (web.length) return { kind: 'web', reason: `${web[0].text.match(WEB_FRAMEWORK)![0]} at ${web[0].file}:${web[0].line}` };
  if (clientServerSplit) return { kind: 'web', reason: 'client and server folders' };
  if (files.some((f) => /\.html?$/i.test(f.path)) && code.some(isClient)) return { kind: 'web', reason: 'HTML pages with client code' };
  const cli = grep(code, CLI_SIGNAL);
  const pkgBin = files.find((f) => /(^|\/)package\.json$/.test(f.path) && f.lines.some((l) => /"bin"\s*:/.test(l)));
  if (cli.length) return { kind: 'cli', reason: `${cli[0].text.match(CLI_SIGNAL)![0].trim()} at ${cli[0].file}:${cli[0].line}` };
  if (pkgBin) return { kind: 'cli', reason: `"bin" in ${pkgBin.path}` };
  const lib = files.find((f) => /(^|\/)(setup\.py|pyproject\.toml|package\.json)$/.test(f.path) && f.lines.some((l) => /"(main|exports|module)"\s*:|\[project\]|setup\(/.test(l)));
  if (lib && code.length) return { kind: 'library', reason: `a package (${lib.path}) with no server, no CLI entry` };
  // Round 14 A2: a few code files with no server, no HTML and no CLI entry are a script, not an app (the caller
  // decides when this applies: code uploads and small repos whose task does not ask for a web app).
  if (opts.scriptFallback) return { kind: 'script', reason: `${code.length} code ${code.length === 1 ? 'file' : 'files'} with no server, routes or HTML` };
  return { kind: 'web', reason: 'no CLI or library signals, so checked as an app' };
}

const na = (id: string, group: StaticGroup, label: string, project: ProjectKind, topics: string[]): StaticCheck => ({
  id,
  group,
  label,
  status: 'na',
  detail: `not applicable: this is a ${PROJECT_LABEL[project]}`,
  refs: [],
  topics,
});

// ---------------------------------------------------------------------------------------------
// FSD: routes, CRUD, auth, validation, errors, README, .env

export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  file: string;
  line: number;
}

const EXPRESS_ROUTE = /\b([A-Za-z_$][\w$]*)\.(get|post|put|patch|delete)\(\s*(['"`])([^'"`]*)\3\s*,/;
const NOT_A_SERVER = /^(api|axios|http|https|client|request|instance|fetch|supertest|agent|res|response|cache|map|params|headers|searchParams|store|db|redis|session|localStorage|sessionStorage|cookies|config|env|form|formData|url|obj|object|data|item|items)$/i;
const PY_ROUTE = /@\s*([A-Za-z_]\w*)\.(get|post|put|patch|delete)\(\s*['"]([^'"]*)['"]/;
const FLASK_ROUTE = /@\s*([A-Za-z_]\w*)\.route\(\s*['"]([^'"]*)['"](?:[^)]*methods\s*=\s*[[(]([^\])]*)[\])])?/;

export function findRoutes(files: SrcFile[]): Route[] {
  const out: Route[] = [];
  for (const f of files.filter(isServer)) {
    f.lines.forEach((t, i) => {
      if (/^\s*(\/\/|#|\*)/.test(t)) return;
      const e = t.match(EXPRESS_ROUTE);
      if (e && !NOT_A_SERVER.test(e[1]) && (e[4].startsWith('/') || e[4] === '*')) out.push({ method: e[2].toUpperCase() as Route['method'], path: e[4] || '/', file: f.path, line: i + 1 });
      const p = t.match(PY_ROUTE);
      if (p && p[3].startsWith('/')) out.push({ method: p[2].toUpperCase() as Route['method'], path: p[3], file: f.path, line: i + 1 });
      const fl = t.match(FLASK_ROUTE);
      if (fl) {
        const methods = fl[3] ? [...fl[3].matchAll(/['"](\w+)['"]/g)].map((m) => m[1].toUpperCase()) : ['GET'];
        for (const m of methods) if (['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(m)) out.push({ method: m as Route['method'], path: fl[2], file: f.path, line: i + 1 });
      }
    });
  }
  return withMounts(files, out);
}

/** Path of a module relative to the importing file ("server/index.js" + "./routes/todos" -> "server/routes/todos"). */
function resolveModule(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const parts = from.split('/').slice(0, -1);
  for (const seg of spec.split('/')) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/').replace(/\.(?:[cm]?[jt]s)$/, '').replace(/\/index$/, '');
}
const stemOf = (path: string) => path.replace(/\.(?:[cm]?[jt]s)$/, '').replace(/\/index$/, '');

/**
 * Express routers mounted with app.use('/api/todos', todosRouter): their routes get the mount prefix, so the list
 * reads "GET /api/todos" and "PATCH /api/todos/:id", not "GET /" and "PATCH /:id" (final audit P3). One level deep.
 */
function withMounts(files: SrcFile[], routes: Route[]): Route[] {
  const mounts = new Map<string, string>(); // module stem -> prefix
  for (const f of files.filter(isServer)) {
    const vars = new Map<string, string>();
    for (const t of f.lines) {
      const imp = t.match(/(?:const|let|var)\s+(\w+)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/) ?? t.match(/^\s*import\s+(\w+)\s+from\s+['"]([^'"]+)['"]/);
      if (imp) {
        const m = resolveModule(f.path, imp[2]);
        if (m) vars.set(imp[1], m);
      }
    }
    for (const t of f.lines) {
      const use = t.match(/\b\w+\.use\(\s*['"`](\/[^'"`]*)['"`]\s*,\s*(?:[\w.]+\s*,\s*)*(?:require\(\s*['"]([^'"]+)['"]\s*\)|(\w+))\s*\)/);
      if (!use) continue;
      const mod = use[2] ? resolveModule(f.path, use[2]) : vars.get(use[3]);
      if (mod) mounts.set(mod, use[1].replace(/\/+$/, ''));
    }
  }
  if (!mounts.size) return routes;
  return routes.map((r) => {
    const prefix = mounts.get(stemOf(r.file));
    if (prefix === undefined) return r;
    const path = r.path === '/' || r.path === '' ? prefix || '/' : `${prefix}${r.path.startsWith('/') ? '' : '/'}${r.path}`;
    return { ...r, path };
  });
}

const NOT_CRUD = /^(login|logout|register|signup|signin|sign-up|sign-in|auth|me|refresh|token|health|healthz|ping|status|chat|ask|query|upload|ingest|search|stats|metrics|webhook|callback|docs|openapi\.json|index)$/i;

/** Resource name of a route: last fixed path segment, or the router file's name for "/" and "/:id". */
export function resourceOf(r: Route): string {
  const segs = r.path
    .split('/')
    .filter((s) => s && !/^[:{<]/.test(s) && !/^\*$/.test(s) && !/^(api|v\d+)$/i.test(s));
  if (segs.length) return segs[segs.length - 1].toLowerCase();
  const stem = r.file.split('/').pop()!.replace(/\.[^.]+$/, '').toLowerCase();
  return /^(index|app|main|server|routes?)$/.test(stem) ? '/' : stem;
}

function crudCheck(routes: Route[]): StaticCheck {
  const by = new Map<string, Route[]>();
  for (const r of routes) {
    const k = resourceOf(r);
    if (NOT_CRUD.test(k) || k === '/') continue;
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  const resources = [...by.entries()].filter(([, rs]) => rs.length >= 2);
  const topics = ['crud', 'api', 'route', 'endpoint', 'rest', 'backend', 'functional', 'feature'];
  if (!resources.length) {
    return { id: 'crud', group: 'api', label: 'CRUD', status: 'info', detail: routes.length ? 'no resource with two or more routes (nothing to compare)' : 'no routes, so no CRUD to check', refs: [], topics };
  }
  const parts: string[] = [];
  const refs: StaticRef[] = [];
  let incomplete = false;
  for (const [name, rs] of resources) {
    const has = { read: rs.some((r) => r.method === 'GET'), create: rs.some((r) => r.method === 'POST'), update: rs.some((r) => r.method === 'PUT' || r.method === 'PATCH'), del: rs.some((r) => r.method === 'DELETE') };
    const missing = [!has.read && 'GET', !has.create && 'POST', !has.update && 'PUT/PATCH', !has.del && 'DELETE'].filter(Boolean);
    if (missing.length) incomplete = true;
    parts.push(missing.length ? `/${name} is missing ${missing.join(', ')}` : `complete for /${name}`);
    const lines = rs.map((r) => r.line);
    refs.push(ref(rs[0].file, Math.min(...lines), Math.max(...lines)));
  }
  return { id: 'crud', group: 'api', label: 'CRUD', status: incomplete ? 'warn' : 'pass', detail: parts.join('; '), refs, missing: incomplete, topics };
}

const JWT = /\bjsonwebtoken\b|\bjwt\.(sign|verify|encode|decode)\(|OAuth2PasswordBearer|create_access_token|flask_jwt_extended|jose\b|\bjwtVerify\(/;
const SESSION = /express-session|cookie-session|flask_login|login_user\(|SessionMiddleware|req\.session\b|iron-session|next-auth/;
const PASSPORT = /\bpassport\b/;
const HASH = /\bbcrypt(js)?\b|\bargon2\b|passlib|generate_password_hash|check_password_hash|pbkdf2|\bscrypt\b|hashpw\(/;
const PLAIN_PASSWORD =
  /(\.password\s*(===?|!==?)\s*\w)|((===?|!==?)\s*[\w.]*\.password\b(?!_))|INSERT\s+INTO\s+\w+\s*\([^)]*\bpassword\b(?!_)[^)]*\)|\bpassword\s*:\s*(req\.body\.password|body\.password|password\b)\s*[,}]|\[['"]password['"]\]\s*==\s*/i;

function authChecks(files: SrcFile[], routes: Route[], fsdDomain: boolean): StaticCheck[] {
  const server = files.filter(isServer);
  const jwt = grep(server, JWT);
  const session = grep(server, SESSION);
  const passport = grep(server, PASSPORT);
  const hash = grep(server, HASH);
  const kinds = [jwt.length && 'JWT', session.length && 'session', passport.length && 'passport'].filter(Boolean) as string[];
  const out: StaticCheck[] = [];
  const topics = ['auth', 'login', 'security', 'password', 'protected', 'user'];
  if (kinds.length) {
    const r = [...jwt, ...session, ...passport].slice(0, 4).map((m) => ref(m.file, m.line));
    out.push({ id: 'auth', group: 'auth', label: 'Auth', status: 'pass', detail: `${kinds.join(' + ')}${hash.length ? ' + password hashing' : ''} (${refsText(r)})`, refs: r, topics });
  } else if (routes.length && (fsdDomain || grep(server, /\b(password|login|signup|register)\b/i).length)) {
    out.push({ id: 'auth', group: 'auth', label: 'Auth', status: 'warn', detail: 'no authentication found (no JWT, session or passport)', refs: [], missing: true, topics });
  } else if (routes.length) {
    out.push({ id: 'auth', group: 'auth', label: 'Auth', status: 'info', detail: 'no authentication (the app has no users or logins)', refs: [], topics });
  }
  const mentions = grep(server, /\bpassword\b/i);
  if (mentions.length) {
    const plain = grep(server, PLAIN_PASSWORD).filter((m) => !/hash|bcrypt|argon|compare\(/i.test(m.text));
    if (hash.length) {
      const r = hash.slice(0, 3).map((m) => ref(m.file, m.line));
      out.push({ id: 'password_hashing', group: 'auth', label: 'Password hashing', status: 'pass', detail: `${hash[0].text.match(HASH)?.[0] ?? 'hashing'} used (${refsText(r)})`, refs: r, topics: ['password', 'security', 'auth'] });
    } else if (plain.length) {
      const r = plain.slice(0, 3).map((m) => ref(m.file, m.line));
      out.push({ id: 'password_hashing', group: 'auth', label: 'Password hashing', status: 'fail', detail: `passwords look stored or compared in plain text (${refsText(r)}); no bcrypt/argon2 found`, refs: r, missing: true, topics: ['password', 'security', 'auth'] });
    } else {
      out.push({ id: 'password_hashing', group: 'auth', label: 'Password hashing', status: 'warn', detail: 'passwords are handled, but no hashing library (bcrypt/argon2) was found', refs: [], missing: true, topics: ['password', 'security', 'auth'] });
    }
  }
  return out;
}

const VALIDATION_LIB = /\b(zod|joi|yup|express-validator|celebrate|class-validator|ajv|pydantic|BaseModel|marshmallow|wtforms|cerberus|valibot|superstruct)\b/;
const MANUAL_400 = /status\(\s*400\s*\)|HTTPException\(\s*status_code\s*=\s*(400|422)|abort\(\s*400|,\s*400\s*\)?\s*$|status_code\s*=\s*400/;

const CLI_ARG_CHECK = /if\s*\(\s*!\s*\w+[^)]*\)\s*\{?|if\s+not\s+\w+|if\s+len\(\s*sys\.argv\s*\)|process\.exit\(\s*[1-9]|sys\.exit\(\s*[1-9'"]|parser\.error\(|\.add_argument\(|\.requiredOption\(|\.demandOption\(|required\s*=\s*True/;

function validationCheck(files: SrcFile[], project: ProjectKind = 'web'): StaticCheck {
  const server = files.filter(isServer);
  const lib = grep(server, VALIDATION_LIB);
  const manual = grep(server, MANUAL_400);
  const topics = ['validation', 'validate', 'input', 'robust'];
  if (project === 'cli' || project === 'library') {
    if (lib.length) {
      const r = lib.slice(0, 3).map((m) => ref(m.file, m.line));
      return { id: 'validation', group: 'quality', label: 'Input validation', status: 'pass', detail: `${lib[0].text.match(VALIDATION_LIB)?.[0]} (${refsText(r)})`, refs: r, topics };
    }
    const checks = grep(server, CLI_ARG_CHECK);
    if (checks.length) {
      const r = checks.slice(0, 4).map((m) => ref(m.file, m.line));
      return { id: 'validation', group: 'quality', label: 'Input validation', status: 'pass', detail: `input checked in ${checks.length} ${checks.length === 1 ? 'place' : 'places'} (${refsText(r)})`, refs: r, topics };
    }
    return { id: 'validation', group: 'quality', label: 'Input validation', status: 'info', detail: 'no explicit input checks found', refs: [], topics };
  }
  if (lib.length) {
    const r = lib.slice(0, 3).map((m) => ref(m.file, m.line));
    return { id: 'validation', group: 'quality', label: 'Input validation', status: 'pass', detail: `${lib[0].text.match(VALIDATION_LIB)?.[0]} (${refsText(r)})`, refs: r, topics };
  }
  if (manual.length) {
    const r = manual.slice(0, 4).map((m) => ref(m.file, m.line));
    return { id: 'validation', group: 'quality', label: 'Input validation', status: 'pass', detail: `manual checks: 400 responses in ${manual.length} ${manual.length === 1 ? 'place' : 'places'} (${refsText(r)}); no schema library`, refs: r, topics };
  }
  return { id: 'validation', group: 'quality', label: 'Input validation', status: 'warn', detail: 'none found (no schema library, no 400 responses)', refs: [], missing: true, topics };
}

/** Calls to an LLM or another service over the network: the places that most need error handling. */
const EXTERNAL_CALL = /\b(?:requests\.(?:get|post|put|patch|delete)|httpx\.(?:get|post)|urllib\.request\.urlopen)\s*\(|\bfetch\s*\(|\baxios(?:\.(?:get|post|put|patch|delete))?\s*\(/;

/**
 * Round 14 A2: a call is handled only when a try block really covers it (Python: an enclosing "try:" at a smaller
 * indent, before any def/class; JS/TS: an enclosing "try {" by brace depth; or a .catch( on the call within a few
 * lines). A try somewhere else in the file does not count.
 */
export function insideTry(lines: string[], idx: number, python: boolean): boolean {
  if (lines.slice(idx, idx + 6).some((l) => /\.catch\s*\(/.test(l))) return true;
  if (python) {
    const indent = (l: string) => l.match(/^\s*/)![0].replace(/\t/g, '    ').length;
    let min = indent(lines[idx] ?? '');
    for (let j = idx - 1; j >= 0 && min > 0; j--) {
      const l = lines[j];
      if (!l.trim() || /^\s*#/.test(l)) continue;
      const ind = indent(l);
      if (ind >= min) continue;
      min = ind;
      if (/^\s*try\s*:/.test(l)) return true;
      if (/^\s*(?:async\s+)?(?:def|class)\s/.test(l)) return false;
    }
    return false;
  }
  let depth = 0;
  for (let j = idx - 1; j >= 0; j--) {
    const l = lines[j].replace(/\/\/.*$/, '');
    for (let k = l.length - 1; k >= 0; k--) {
      if (l[k] === '}') depth++;
      else if (l[k] === '{') {
        if (depth > 0) depth--;
        else if (/\btry\s*$/.test(l.slice(0, k))) return true;
      }
    }
  }
  return false;
}

/** LLM and network calls not covered by any try (file:line). */
export function uncoveredCalls(files: SrcFile[], re: RegExp): { file: string; line: number }[] {
  return grep(files.filter(isCode), re)
    .filter((c) => !/^\s*(?:#|\/\/|\*)/.test(c.text))
    .filter((c) => !insideTry(files.find((f) => f.path === c.file)!.lines, c.line - 1, /\.py$/i.test(c.file)))
    .map((c) => ({ file: c.file, line: c.line }));
}

function errorHandlingCheck(files: SrcFile[], project: ProjectKind = 'web'): StaticCheck {
  const server = files.filter(isServer);
  const web = project === 'web';
  const middleware = web ? grep(server, /\(\s*err\w*\s*,\s*req\w*\s*,\s*res\w*\s*,\s*next\w*\s*\)|exception_handler|errorhandler\(|@app\.errorhandler/) : [];
  const tries = grep(server, /\btry\s*\{|^\s*try\s*:/);
  const topics = ['error', 'robust', 'handling', 'quality'];
  const parts: string[] = [];
  if (middleware.length) parts.push(`error middleware (${refsText(middleware.slice(0, 2).map((m) => ref(m.file, m.line)))})`);
  if (tries.length) parts.push(`${tries.length} try/${/\.py$/i.test(tries[0].file) ? 'except' : 'catch'} ${tries.length === 1 ? 'block' : 'blocks'}`);
  const r = [...middleware, ...tries].slice(0, 4).map((m) => ref(m.file, m.line));
  // Round 14 A2: an API or LLM call outside every try is not handled, whatever else the code catches.
  const outside = uncoveredCalls(files, new RegExp(`${LLM_CALL.source}|${EXTERNAL_CALL.source}`));
  if (outside.length) {
    const o = outside.slice(0, 3).map((c) => ref(c.file, c.line));
    return { id: 'error_handling', group: 'quality', label: 'Error handling', status: 'warn', detail: `${parts.length ? `${parts.join(', ')}, but the` : 'The'} API ${outside.length === 1 ? 'call' : 'calls'} at ${refsText(o)} ${outside.length === 1 ? 'is' : 'are'} outside any try block`, refs: o, missing: true, topics };
  }
  if (parts.length) return { id: 'error_handling', group: 'quality', label: 'Error handling', status: 'pass', detail: parts.join(', '), refs: r, topics };
  return { id: 'error_handling', group: 'quality', label: 'Error handling', status: 'warn', detail: web ? 'none found (no error middleware, no try/catch)' : 'no try/except or try/catch found', refs: [], missing: true, topics };
}

const RUN_STEPS = /\b(npm (install|i|ci|start|run \w+)|yarn( install| start| dev)?|pnpm (install|dev|start)|pip install|python3? [\w/.-]+\.py|uvicorn |flask run|streamlit run|docker(-| )compose up|node [\w/.-]+\.js|poetry install)\b/i;

/** "python app.py", "node server.js", "streamlit run ui/app.py": the file the README tells people to run. */
const RUN_FILE = /\b(?:python3?|py|node|streamlit\s+run|nodemon|ts-node|tsx)\s+(?:-\S+\s+)*((?:\.\/)?[\w./-]+\.(?:py|m?js|cjs|ts))\b/gi;

/** Round 14 A2: files the README says to run that are not in the submission (only when every path is known). */
export function missingRunFiles(readme: SrcFile, known: string[]): { file: string; line: number; command: string }[] {
  const have = known.map((p) => p.replace(/^\.\//, '').toLowerCase());
  const out: { file: string; line: number; command: string }[] = [];
  readme.lines.forEach((l, i) => {
    for (const m of l.matchAll(RUN_FILE)) {
      const f = m[1].replace(/^\.\//, '');
      const low = f.toLowerCase();
      const found = have.some((p) => p === low || p.endsWith(`/${low}`));
      if (!found && !out.some((o) => o.file === f)) out.push({ file: f, line: i + 1, command: m[0].trim() });
    }
  });
  return out;
}

function readmeCheck(files: SrcFile[], hasReadme: boolean, known?: string[]): StaticCheck {
  const topics = ['readme', 'documentation', 'docs', 'setup', 'run steps', 'instructions'];
  const readme = files.find((f) => /(^|\/)readme(\.\w+)?$/i.test(f.path) && f.path.split('/').length <= 2);
  if (!readme && !hasReadme) return { id: 'readme', group: 'structure', label: 'README run steps', status: 'fail', detail: 'no README', refs: [], missing: true, topics };
  const steps = readme ? grep([readme], RUN_STEPS) : [];
  const absent = readme && known ? missingRunFiles(readme, known) : [];
  if (absent.length) {
    const r = absent.slice(0, 3).map((a) => ref(readme!.path, a.line));
    return { id: 'readme', group: 'structure', label: 'README run steps', status: 'warn', detail: `the README says to run ${absent.map((a) => `\`${a.command}\``).slice(0, 3).join(', ')}, but ${absent.map((a) => a.file).slice(0, 3).join(', ')} ${absent.length === 1 ? 'is' : 'are'} not in the submission (${refsText(r)})`, refs: r, missing: true, topics };
  }
  if (steps.length) {
    const r = [ref(readme!.path, steps[0].line, steps[Math.min(steps.length, 4) - 1].line)];
    return { id: 'readme', group: 'structure', label: 'README run steps', status: 'pass', detail: `run steps found: ${[...new Set(steps.map((s) => s.text.match(RUN_STEPS)![0].trim()))].slice(0, 4).join(', ')} (${refsText(r)})`, refs: r, topics };
  }
  return { id: 'readme', group: 'structure', label: 'README run steps', status: 'warn', detail: 'README has no install or start commands', refs: readme ? [ref(readme.path, 1)] : [], missing: true, topics };
}

function envCheck(envCommitted: string[], hasExample: boolean): StaticCheck {
  const topics = ['security', 'secret', 'env', 'config'];
  if (envCommitted.length) {
    return { id: 'env_committed', group: 'security', label: '.env committed', status: 'fail', detail: `${envCommitted.join(', ')} is in the repository (only .env.example should be); its values were masked before the AI saw anything`, refs: envCommitted.map((f) => ({ file: f })), missing: true, topics };
  }
  return { id: 'env_committed', group: 'security', label: '.env committed', status: 'pass', detail: `no .env file committed${hasExample ? '; .env.example present' : ''}`, refs: [], topics };
}

// ---------------------------------------------------------------------------------------------
// GenAI: prompts, LLM call handling, RAG, guardrails

const PROMPT_VAR = /\b([A-Za-z_]*(prompt|PROMPT|Prompt|instructions|INSTRUCTIONS|template|TEMPLATE)[A-Za-z_]*)\s*[:=]\s*(f|r|rf|fr)?("""|'''|`|"|')/;
const SYSTEM_ROLE = /role["']?\s*[:=]\s*["']system["']/;
const PROMPTISH = /\b(you are|you're|your task|answer|context|respond|reply|assistant|question|do not|don't|never|always|only use|use only|must|summari[sz]e|translate|classify|extract|write|instructions?|bullet|format|json)\b/i;
/** A name that says "this is a prompt" (SYSTEM_PROMPT, promptTemplate, INSTRUCTIONS), not just "template" or "prompt_file". */
const STRONG_PROMPT_NAME = /(^|_)(system_?prompt|prompt|instructions)$|^(system|user)?Prompt$|Prompt$|PROMPT$/;

/** Prompt text in the code: prompt files, variables named like prompt or template, system messages. */
export function extractPrompts(files: SrcFile[]): PromptFound[] {
  const out: PromptFound[] = [];
  const add = (p: PromptFound) => {
    if (out.length < 10 && p.text.trim().length >= 20 && !out.some((o) => o.path === p.path && o.line_start === p.line_start)) out.push({ ...p, text: p.text.trim().slice(0, 1500) });
  };
  for (const f of files) {
    if (/(^|\/)prompts?\//i.test(f.path) && /\.(txt|md|j2|jinja|prompt|tmpl)$/i.test(f.path)) {
      add({ path: f.path, line_start: 1, line_end: f.lines.length, text: f.lines.join('\n') });
      continue;
    }
    if (!isCode(f)) continue;
    for (let i = 0; i < f.lines.length; i++) {
      const t = f.lines[i];
      const m = t.match(PROMPT_VAR);
      const sys = SYSTEM_ROLE.test(t);
      if (!m && !sys) continue;
      // Collect the string literal (possibly multi-line) that starts here or on the next "content" line.
      let start = i;
      if (sys && !m) {
        const contentAt = [i, i + 1, i + 2].find((k) => k < f.lines.length && /content["']?\s*[:=]/.test(f.lines[k]));
        if (contentAt === undefined) continue;
        start = contentAt;
      }
      const line = f.lines[start];
      const q = (m && start === i ? m[4] : line.match(/("""|'''|`|"|')/)?.[1]) ?? '"';
      const from = line.indexOf(q, m && start === i ? line.indexOf(m[0]) : line.search(/content["']?\s*[:=]/)) + q.length;
      let text = '';
      let end = start;
      const rest = line.slice(from);
      const close = rest.indexOf(q);
      if (close >= 0 && (q.length === 1 ? true : true)) {
        text = rest.slice(0, close);
      } else {
        text = rest;
        for (let k = start + 1; k < Math.min(f.lines.length, start + 80); k++) {
          const c = f.lines[k].indexOf(q);
          if (c >= 0) {
            text += '\n' + f.lines[k].slice(0, c);
            end = k;
            break;
          }
          text += '\n' + f.lines[k];
          end = k;
        }
      }
      // A variable named prompt that holds a file name or a short label is not a prompt.
      const words = text.trim().split(/\s+/).length;
      const named = !!m && STRONG_PROMPT_NAME.test(m[1]) && words >= 6 && !/^[\w./-]+\.(txt|md|j2|prompt)$/.test(text.trim());
      if (!sys && !named && !PROMPTISH.test(text)) continue;
      if (!sys && words < 4) continue;
      add({ path: f.path, line_start: start + 1, line_end: end + 1, text });
      i = end;
    }
  }
  return out;
}

const LLM_CALL = /\.(chat\.completions\.create|completions\.create|messages\.create|responses\.create|generate_content|generateContent|invoke|ainvoke|stream)\(|\b(ChatOpenAI|ChatAnthropic|ChatGoogleGenerativeAI|AzureChatOpenAI)\(/;

function genaiChecks(files: SrcFile[], prompts: PromptFound[]): StaticCheck[] {
  const out: StaticCheck[] = [];
  out.push(
    prompts.length
      ? { id: 'prompts', group: 'genai', label: 'Prompts', status: 'pass', detail: `${prompts.length} ${prompts.length === 1 ? 'prompt' : 'prompts'} found (${refsText(prompts.map((p) => ref(p.path, p.line_start, p.line_end)))})`, refs: prompts.map((p) => ref(p.path, p.line_start, p.line_end)), topics: ['prompt'] }
      : { id: 'prompts', group: 'genai', label: 'Prompts', status: 'warn', detail: 'no prompt text found in the code or a prompts/ folder', refs: [], missing: true, topics: ['prompt'] },
  );

  const calls = grep(files.filter(isCode), LLM_CALL);
  const topicsLlm = ['llm', 'error', 'robust', 'retry', 'reliab', 'handling'];
  if (calls.length) {
    const callFiles = [...new Set(calls.map((c) => c.file))].map((p) => files.find((f) => f.path === p)!);
    const anyIn = (re: RegExp) => callFiles.some((f) => f.lines.some((l) => re.test(l)));
    const parts = {
      // Round 14 A2: ✓ only when a try really covers every call (a try elsewhere in the file does not count).
      'error handling': calls.every((c) => insideTry(files.find((x) => x.path === c.file)!.lines, c.line - 1, /\.py$/i.test(c.file))),
      retries: anyIn(/retry|retries|tenacity|backoff|max_retries|maxRetries/i),
      timeout: anyIn(/timeout/i),
      max_tokens: anyIn(/max_tokens|maxTokens|max_output_tokens|max_new_tokens|maxOutputTokens/),
    };
    const missing = Object.entries(parts).filter(([, v]) => !v).map(([k]) => k);
    const r = calls.slice(0, 3).map((c) => ref(c.file, c.line));
    out.push({
      id: 'llm_handling',
      group: 'genai',
      label: 'LLM call handling',
      status: missing.length === 0 ? 'pass' : parts['error handling'] ? 'warn' : 'fail',
      detail: `${calls.length} LLM ${calls.length === 1 ? 'call' : 'calls'} (${refsText(r)}): ${Object.entries(parts).map(([k, v]) => `${k} ${v ? '✓' : '✗'}`).join(', ')}`,
      refs: r,
      missing: missing.length > 0,
      topics: topicsLlm,
    });
  } else {
    out.push({ id: 'llm_handling', group: 'genai', label: 'LLM call handling', status: 'warn', detail: 'no LLM API call found in the code that was read', refs: [], missing: true, topics: topicsLlm });
  }

  const pieces: [string, RegExp][] = [
    ['chunking', /TextSplitter|chunk_size|chunk_overlap|def\s+chunk|chunkText|split_text|chunks?\s*=\s*\[/],
    ['embeddings', /[Ee]mbedding|embed\(|embed_documents|embed_query|SentenceTransformer|text-embedding|encode\(/],
    ['vector store', /\b(faiss|FAISS|chroma|Chroma|pinecone|Pinecone|pgvector|qdrant|Qdrant|weaviate|milvus|lancedb|VectorStore|vectorstore)\b/],
    ['retrieval', /top_k|topK|\bk\s*=\s*\d|similarity_search|as_retriever|\bretriev|cosine/i],
  ];
  const found = pieces.map(([name, re]) => ({ name, hits: grep(files.filter(isCode), re) }));
  const have = found.filter((p) => p.hits.length);
  const topicsRag = ['rag', 'retriev', 'chunk', 'embed', 'vector', 'context'];
  if (!have.length) {
    out.push({ id: 'rag', group: 'genai', label: 'RAG pieces', status: 'info', detail: 'no RAG pieces found (chunking, embeddings, vector store, retrieval)', refs: [], topics: topicsRag });
  } else {
    const r = have.map((p) => ref(p.hits[0].file, p.hits[0].line));
    const lacking = found.filter((p) => !p.hits.length && p.name !== 'vector store').map((p) => p.name);
    out.push({
      id: 'rag',
      group: 'genai',
      label: 'RAG pieces',
      status: lacking.length ? 'warn' : 'pass',
      detail: found.map((p) => `${p.name} ${p.hits.length ? `✓ ${refText(ref(p.hits[0].file, p.hits[0].line))}` : p.name === 'vector store' ? 'none (in-memory search)' : '✗'}`).join(', '),
      refs: r,
      missing: lacking.length > 0,
      topics: topicsRag,
    });
  }

  const appFiles = files.filter((f) => !/(^|\/)(tests?|__tests__|spec)\/|(^|\/)readme|\.(test|spec)\.\w+$|(^|\/)test_\w+\.py$/i.test(f.path));
  const injection = [
    ...grep(appFiles, /ignore (all |any )?(previous|prior|above)|prompt injection|do not follow (any )?instructions|treat .{0,40} as (data|untrusted)|never follow instructions|only (answer|use)[^.\n]{0,30}(context|provided|document)|use only (facts|information|text)[^.\n]{0,40}(document|context|provided)|\bis data,? not instructions|\bdata,? not (an? )?instructions?/i),
  ];
  const moderation = grep(appFiles.filter(isCode), /moderations?\.create|moderation|content[_ ]?filter|guardrails?/i);
  const inputGuard = grep(appFiles.filter(isServer), /len\(\s*\w+\s*\)\s*[<>]=?\s*\d|\.length\s*[<>]=?\s*\d{2,}|max_length\s*=|maxLength|constr\(|Field\([^)]*max_length|\.slice\(\s*0\s*,\s*(MAX_\w+|\d{3,})\s*\)|\[:\s*(MAX_\w+|\d{3,})\s*\]/);
  const parts = [injection.length && 'injection defense', moderation.length && 'moderation', inputGuard.length && 'input limits'].filter(Boolean) as string[];
  const r = [...injection, ...moderation, ...inputGuard].slice(0, 4).map((m) => ref(m.file, m.line));
  out.push(
    parts.length
      ? { id: 'guardrails', group: 'genai', label: 'Guardrails', status: injection.length ? 'pass' : 'warn', detail: `${parts.join(', ')} (${refsText(r)})${injection.length ? '' : '; no prompt-injection defense found'}`, refs: r, missing: !injection.length, topics: ['guardrail', 'safety', 'injection', 'security', 'moderation'] }
      : { id: 'guardrails', group: 'genai', label: 'Guardrails', status: 'warn', detail: 'none found (no injection defense, moderation or input limits)', refs: [], missing: true, topics: ['guardrail', 'safety', 'injection', 'security', 'moderation'] },
  );
  return out;
}

// ---------------------------------------------------------------------------------------------
// DS: notebook run state, leakage, split / CV / random_state, metrics

export interface DsCell {
  /** Notebook cell number, or undefined for a .py file */
  cell?: number;
  file?: string;
  type: 'code' | 'markdown';
  lines: string[];
  execution_count?: number | null;
  has_outputs?: boolean;
}

const TRANSFORMER = /\b(StandardScaler|MinMaxScaler|RobustScaler|MaxAbsScaler|Normalizer|OneHotEncoder|OrdinalEncoder|LabelEncoder|TargetEncoder|SimpleImputer|KNNImputer|IterativeImputer|PCA|TruncatedSVD|TfidfVectorizer|CountVectorizer|SelectKBest|PolynomialFeatures|KBinsDiscretizer|SMOTE)\s*\(/;
/** Round 14 A2: resampling (oversampling or undersampling). Before the split, copies of test rows reach training. */
const RESAMPLE_START = /(?:^|[^.\w])resample\s*\(|\.sample\s*\(/g;
/** Round 14.1: the arguments of the call whose "(" is at `open`, with nested brackets kept (".sample((y == 0).sum(), replace=True)"). */
function callArgs(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return text.slice(open + 1);
}
/** fit_resample, or resample(...) / .sample(...) with replace=True anywhere in its (balanced) arguments. */
export function isResampleCall(text: string): boolean {
  if (/\.fit_resample\s*\(/.test(text)) return true;
  for (const m of text.matchAll(RESAMPLE_START)) {
    const open = (m.index ?? 0) + m[0].length - 1;
    if (/\breplace\s*=\s*True\b/.test(callArgs(text, open))) return true;
  }
  return false;
}
/** Bracket depth change of a line (strings are rare enough here to ignore). */
const depthOf = (t: string) => (t.match(/[([{]/g)?.length ?? 0) - (t.match(/[)\]}]/g)?.length ?? 0);
export const LEAKAGE_NOTHING_FOUND = 'No leakage pattern found by this check (it looks at scaler/model fitting and resampling only)';
const MODEL = /\b(LogisticRegression|LinearRegression|Ridge|Lasso|ElasticNet|RandomForest\w*|GradientBoosting\w*|DecisionTree\w*|XGB\w*|LGBM\w*|CatBoost\w*|SVC|SVR|KNeighbors\w*|GaussianNB|MLP\w*|AdaBoost\w*|ExtraTrees\w*)\s*\(/;
const FIT = /\b([A-Za-z_]\w*)\.(fit_transform|fit_resample|fit)\(\s*([^,)]*)/;
const TRANSFORMER_NAME = /scaler|encoder|imputer|vectori[sz]er|pca|normali[sz]er|selector|smote|poly|sampler|adasyn/i;

const where = (c: DsCell, line: number): StaticRef => (c.cell !== undefined ? { cell: c.cell, line_start: line, line_end: line } : ref(c.file!, line));
const whereText = (c: DsCell, line: number) => (c.cell !== undefined ? `Cell ${c.cell}` : `${c.file}:${line}`);

export function dsChecks(cells: DsCell[], notebook: { not_run: number[]; errors: { cell: number; ename: string; evalue: string }[]; metrics: { cell: number; text: string }[] } | null): { checks: StaticCheck[]; flags: CellFlag[] } {
  const checks: StaticCheck[] = [];
  const flags: CellFlag[] = [];
  const code = cells.filter((c) => c.type === 'code');

  if (notebook) {
    // Run state. A check passes only on evidence: without execution counts or saved outputs there is nothing to read.
    const topicsRun = ['run', 'reproduc', 'execution', 'quality', 'clean', 'error', 'notebook'];
    const codeWithSource = code.filter((c) => c.lines.some((l) => l.trim()));
    const counted = codeWithSource.filter((c) => typeof c.execution_count === 'number');
    const withOutputs = codeWithSource.filter((c) => c.has_outputs);
    const neverRun = notebook.not_run.length;
    const notRunAtAll = codeWithSource.length > 0 && (neverRun >= codeWithSource.length || (counted.length === 0 && withOutputs.length === 0));
    if (notRunAtAll) {
      checks.push({ id: 'not_run', group: 'ds', label: 'Notebook run', status: 'fail', detail: 'not run: no outputs saved, so nothing can be read from the results', refs: [], missing: true, topics: topicsRun });
    } else if (neverRun) {
      checks.push({ id: 'not_run', group: 'ds', label: 'Notebook run', status: 'warn', detail: `${neverRun} code ${neverRun === 1 ? 'cell was' : 'cells were'} never run (cells ${notebook.not_run.join(', ')})`, refs: notebook.not_run.map((n) => ({ cell: n })), missing: true, topics: topicsRun });
    } else if (codeWithSource.length && withOutputs.length === 0) {
      checks.push({ id: 'not_run', group: 'ds', label: 'Notebook run', status: 'warn', detail: 'cells have execution counts but no saved outputs, so the results cannot be read', refs: [], missing: true, topics: topicsRun });
    } else {
      checks.push({ id: 'not_run', group: 'ds', label: 'Notebook run', status: 'pass', detail: 'every code cell has run', refs: [], topics: topicsRun });
    }
    for (const n of notebook.not_run) flags.push({ cell: n, kind: 'not_run', detail: 'never run' });

    // Execution order: a cell whose count is lower than the run cell just above it. Needs execution counts.
    let prev: { cell: number; count: number } | null = null;
    const late: { cell: number; count: number; above: { cell: number; count: number } }[] = [];
    for (const c of code) {
      if (typeof c.execution_count !== 'number') continue;
      if (prev && c.execution_count < prev.count) late.push({ cell: c.cell!, count: c.execution_count, above: prev });
      prev = { cell: c.cell!, count: c.execution_count };
    }
    if (late.length) {
      checks.push({ id: 'order', group: 'ds', label: 'Execution order', status: 'warn', detail: `${late.map((l) => `Cell ${l.cell} was run (count ${l.count}) before cell ${l.above.cell} (count ${l.above.count})`).join('; ')}, so ${late.length === 1 ? 'its output' : 'their outputs'} may be stale. Restart and run all to be sure the results reproduce.`, refs: late.map((l) => ({ cell: l.cell })), missing: true, topics: topicsRun });
      for (const l of late) flags.push({ cell: l.cell, kind: 'out_of_order', detail: `ran as [${l.count}], but cell ${l.above.cell} above it ran as [${l.above.count}]` });
    } else if (counted.length === 0) {
      checks.push({ id: 'order', group: 'ds', label: 'Execution order', status: 'unverified', detail: 'Unverified (notebook was not run): no execution counts saved', refs: [], topics: topicsRun });
    } else if (counted.length < codeWithSource.length) {
      const n = codeWithSource.length - counted.length;
      checks.push({ id: 'order', group: 'ds', label: 'Execution order', status: 'unverified', detail: `Partly verified: the ${counted.length} cells that ran are in order; ${n} ${n === 1 ? 'cell has' : 'cells have'} no execution count`, refs: [], topics: topicsRun });
    } else {
      checks.push({ id: 'order', group: 'ds', label: 'Execution order', status: 'pass', detail: 'cells ran top to bottom (this is the run order only; it does not show the outputs are right)', refs: [], topics: topicsRun });
    }

    // Tracebacks: read from saved outputs, so "none" means something only when outputs were saved.
    if (notebook.errors.length) {
      checks.push({ id: 'tracebacks', group: 'ds', label: 'Errors in outputs', status: 'fail', detail: notebook.errors.map((e) => `Cell ${e.cell}: traceback ${e.ename}${e.evalue ? `: ${e.evalue.slice(0, 80)}` : ''}`).join('; '), refs: notebook.errors.map((e) => ({ cell: e.cell })), missing: true, topics: topicsRun });
      for (const e of notebook.errors) flags.push({ cell: e.cell, kind: 'error', detail: `${e.ename}: ${e.evalue.slice(0, 120)}` });
    } else if (withOutputs.length === 0) {
      checks.push({ id: 'tracebacks', group: 'ds', label: 'Errors in outputs', status: 'unverified', detail: 'Unverified (notebook was not run): no outputs saved, so errors cannot be read', refs: [], topics: topicsRun });
    } else if (neverRun) {
      checks.push({ id: 'tracebacks', group: 'ds', label: 'Errors in outputs', status: 'unverified', detail: `Partly verified: no tracebacks in the cells that ran; ${neverRun} ${neverRun === 1 ? 'cell' : 'cells'} never ran, so errors there are unknown`, refs: [], topics: topicsRun });
    } else {
      checks.push({ id: 'tracebacks', group: 'ds', label: 'Errors in outputs', status: 'pass', detail: 'no tracebacks in the saved outputs', refs: [], topics: topicsRun });
    }
  }

  // Statements in notebook order.
  const stmts: { c: DsCell; line: number; text: string; pos: number }[] = [];
  code.forEach((c, ci) =>
    c.lines.forEach((t, li) => {
      if (/^\s*(from|import)\s/.test(t)) return; // imports mention names without using them
      stmts.push({ c, line: li + 1, text: t.replace(/#.*$/, ''), pos: ci * 100000 + li });
    }),
  );
  const split = stmts.find((s) => /\btrain_test_split\s*\(/.test(s.text));
  const topicsSplit = ['split', 'validation', 'evaluation', 'model', 'test'];
  checks.push(
    split
      ? { id: 'split', group: 'ds', label: 'Train/test split', status: 'pass', detail: `train_test_split at ${whereText(split.c, split.line)}`, refs: [where(split.c, split.line)], topics: topicsSplit }
      : { id: 'split', group: 'ds', label: 'Train/test split', status: 'fail', detail: 'no train_test_split found: the model may be scored on its own training data', refs: [], missing: true, topics: topicsSplit },
  );

  // Leakage: a transformer fitted before the split, or a transformer/model fitted on all of X after it.
  const transformers = new Set<string>();
  const models = new Set<string>();
  for (const s of stmts) {
    const assign = s.text.match(/^\s*([A-Za-z_]\w*)\s*=\s*(.*)$/);
    if (!assign) continue;
    if (TRANSFORMER.test(assign[2])) transformers.add(assign[1]);
    else if (MODEL.test(assign[2])) models.add(assign[1]);
  }
  const leaks: { s: (typeof stmts)[number]; call: string; why: string }[] = [];
  const topicsLeak = ['leak', 'preprocess', 'scaling', 'pipeline', 'feature', 'model', 'validation', 'evaluation'];
  if (split) {
    // Round 14 A2: resampling before the split whose result flows into train_test_split (names followed through
    // assignments; a fit_resample whose result can't be followed counts, as before).
    const lhs = (t: string) => (t.match(/^\s*([A-Za-z_][\w\s,()[\]]*?)\s*=(?!=)/)?.[1] ?? '').split(/[\s,()[\]]+/).filter(Boolean);
    const words = (t: string) => new Set(t.match(/\b[A-Za-z_]\w*\b/g) ?? []);
    const resampled = new Set<number>();
    // Round 14.1: a call that spans lines is read whole (same cell, until its brackets close).
    const full = (s: (typeof stmts)[number]) => {
      let text = s.text;
      let depth = depthOf(text);
      for (let i = stmts.indexOf(s) + 1; depth > 0 && i < stmts.length && stmts[i].c === s.c && i - stmts.indexOf(s) <= 12; i++) {
        text += ` ${stmts[i].text.trim()}`;
        depth += depthOf(stmts[i].text);
      }
      return text;
    };
    // "a = ...; b = ..." is two statements.
    const parts = (t: string) => t.split(';').filter((x) => x.trim());
    const splitText = full(split);
    for (const s of stmts) {
      if (s.pos >= split.pos) break;
      const text = full(s);
      if (!isResampleCall(text)) continue;
      const tainted = new Set(parts(text).flatMap((x) => (isResampleCall(x) ? lhs(x) : [])));
      for (const t of stmts) {
        if (t.pos <= s.pos || t.pos >= split.pos) continue;
        for (const part of parts(full(t))) {
          const rhs = part.replace(/^[^=]*=(?!=)/, '');
          if ([...words(rhs)].some((w) => tainted.has(w))) for (const n of lhs(part)) tainted.add(n);
        }
      }
      const flows = !tainted.size || [...words(splitText.replace(/^[^=]*=(?!=)/, ''))].some((w) => tainted.has(w));
      if (flows) {
        resampled.add(s.pos);
        leaks.push({ s, call: s.text.trim().slice(0, 80), why: `resamples the data before train_test_split (${whereText(split.c, split.line)}), so copies of test rows end up in training` });
      }
    }
    for (const s of stmts) {
      const m = s.text.match(FIT);
      if (!m || /\bcross_val|GridSearch|Pipeline\(/.test(s.text) || resampled.has(s.pos)) continue;
      const [, obj, method, argRaw] = m;
      const arg = argRaw.trim();
      const isTransformer = transformers.has(obj) || (TRANSFORMER_NAME.test(obj) && !models.has(obj)) || TRANSFORMER.test(s.text);
      const isModel = models.has(obj);
      const usesTrain = /train/i.test(arg);
      const wholeData = /^(X|x|df|data|dataset|features|X_all|X_full|df\[|data\[|X\.|df\.)/.test(arg) && !usesTrain;
      const call = `${obj}.${method}(${arg})`;
      if (isTransformer && s.pos < split.pos && !usesTrain) leaks.push({ s, call, why: `before train_test_split (${whereText(split.c, split.line)})` });
      else if ((isTransformer || isModel) && s.pos > split.pos && wholeData) leaks.push({ s, call, why: 'on all the data after the split, so the test rows are seen' });
    }
    if (leaks.length) {
      checks.push({
        id: 'leakage',
        group: 'ds',
        label: 'Data leakage',
        status: 'fail',
        detail: leaks.map((l) => `${whereText(l.s.c, l.s.line)}: ${l.call} ${l.why} → leakage`).join('; '),
        refs: leaks.map((l) => where(l.s.c, l.s.line)),
        missing: true,
        topics: topicsLeak,
      });
      for (const l of leaks) if (l.s.c.cell !== undefined) flags.push({ cell: l.s.c.cell, kind: 'leakage', detail: `${l.call} ${l.why}` });
    } else {
      const fits = stmts.filter((s) => FIT.test(s.text) && s.pos > split.pos);
      // Round 14 A2: absence of a pattern is not proof: say what the check looked at.
      checks.push({ id: 'leakage', group: 'ds', label: 'Data leakage', status: 'pass', detail: fits.length ? `${LEAKAGE_NOTHING_FOUND}: preprocessing and models are fitted after the split, on training data` : 'no fit before the split found', refs: fits.slice(0, 2).map((s) => where(s.c, s.line)), topics: topicsLeak });
    }
  } else {
    checks.push({ id: 'leakage', group: 'ds', label: 'Data leakage', status: 'info', detail: "can't be checked without a train/test split", refs: [], topics: topicsLeak });
  }

  const cv = stmts.find((s) => /\b(cross_val_score|cross_validate|cross_val_predict|KFold|StratifiedKFold|GridSearchCV|RandomizedSearchCV|TimeSeriesSplit)\b/.test(s.text));
  checks.push(
    cv
      ? { id: 'cv', group: 'ds', label: 'Cross-validation', status: 'pass', detail: `${cv.text.match(/cross_val_score|cross_validate|cross_val_predict|StratifiedKFold|KFold|GridSearchCV|RandomizedSearchCV|TimeSeriesSplit/)![0]} at ${whereText(cv.c, cv.line)}`, refs: [where(cv.c, cv.line)], topics: ['cross', 'validation', 'evaluation', 'robust'] }
      : { id: 'cv', group: 'ds', label: 'Cross-validation', status: 'warn', detail: 'no cross-validation found (one split only)', refs: [], missing: true, topics: ['cross', 'validation', 'evaluation', 'robust'] },
  );
  const seed = stmts.find((s) => /random_state\s*=\s*(?!None\b)[\w.]+|\b(RANDOM_STATE|SEED|RANDOM_SEED)\s*=\s*\d|np\.random\.seed\(|random\.seed\(|torch\.manual_seed\(|set_seed\(/.test(s.text));
  checks.push(
    seed
      ? { id: 'random_state', group: 'ds', label: 'random_state', status: 'pass', detail: `fixed at ${whereText(seed.c, seed.line)}`, refs: [where(seed.c, seed.line)], topics: ['reproduc', 'random'] }
      : { id: 'random_state', group: 'ds', label: 'random_state', status: 'warn', detail: 'no random_state or seed: results change on every run', refs: [], missing: true, topics: ['reproduc', 'random'] },
  );

  const eda = stmts.filter((s) => /\.(describe|info|value_counts|isnull|isna|corr|hist|nunique)\(|\b(sns|plt)\.\w+\(|\.plot\(/.test(s.text));
  checks.push(
    eda.length >= 2
      ? { id: 'eda', group: 'ds', label: 'EDA', status: 'pass', detail: `${eda.length} exploration steps (describe, value_counts, plots…) from ${whereText(eda[0].c, eda[0].line)}`, refs: eda.slice(0, 3).map((s) => where(s.c, s.line)), topics: ['eda', 'explor', 'understand', 'visuali'] }
      : { id: 'eda', group: 'ds', label: 'EDA', status: 'warn', detail: 'little or no exploration (describe, value_counts, plots)', refs: [], missing: true, topics: ['eda', 'explor', 'understand', 'visuali'] },
  );

  if (notebook) {
    const topicsMetrics = ['metric', 'evaluation', 'report', 'interpret', 'result'];
    if (notebook.metrics.length) {
      const first = Math.min(...notebook.metrics.map((m) => m.cell));
      checks.push({ id: 'metrics', group: 'ds', label: 'Printed metrics', status: 'pass', detail: notebook.metrics.slice(0, 6).map((m) => `${m.text} (cell ${m.cell})`).join(', '), refs: [...new Set(notebook.metrics.map((m) => m.cell))].slice(0, 4).map((c) => ({ cell: c })), topics: topicsMetrics });
      const explained = cells.find((c) => c.type === 'markdown' && (c.cell ?? 0) > first && c.lines.join(' ').split(/\s+/).filter(Boolean).length >= 15 && /accura|precision|recall|f1|auc|rmse|r2|score|metric|model|churn|predict/i.test(c.lines.join(' ')));
      checks.push(
        explained
          ? { id: 'interpretation', group: 'ds', label: 'Metrics explained', status: 'pass', detail: `a written interpretation follows the metrics (cell ${explained.cell})`, refs: [{ cell: explained.cell }], topics: ['interpret', 'insight', 'conclusion', 'report', 'communicat'] }
          : { id: 'interpretation', group: 'ds', label: 'Metrics explained', status: 'warn', detail: 'metrics are printed, but no markdown cell after them explains what they mean', refs: [], missing: true, topics: ['interpret', 'insight', 'conclusion', 'report', 'communicat'] },
      );
    } else {
      checks.push({ id: 'metrics', group: 'ds', label: 'Printed metrics', status: 'warn', detail: 'no metric (accuracy, precision, recall, f1, roc_auc, rmse, r2) in the saved outputs', refs: [], missing: true, topics: topicsMetrics });
    }
  }
  return { checks, flags };
}

// ---------------------------------------------------------------------------------------------
// Entry points

function summarise(kind: StaticReport['kind'], domains: StaticReport['domains'], checks: StaticCheck[], prompts: PromptFound[], cells: CellFlag[], metrics: { cell: number; text: string }[]): StaticReport {
  const counted = checks.filter((c) => c.status !== 'na');
  return { checked_at: new Date().toISOString(), kind, domains, total: counted.length, passed: counted.filter((c) => c.status === 'pass').length, checks, prompts, cells, metrics };
}

/** Repos and code uploads (FSD / GenAI, plus DS checks for scikit-learn scripts). */
export function checkRepo(input: {
  kind: 'repo' | 'code';
  files: SrcFile[];
  domain: string;
  hasReadme: boolean;
  envCommitted: string[];
  hasEnvExample: boolean;
  clientServerSplit: boolean;
  genaiLibraries: string[];
  /** Round 14 A2: the assignment's words (task, rubric, grader notes). Undefined (older callers): every check, as before. */
  task?: string;
  /** Every path in the submission, when all are known (for "README runs a file that is not there"). */
  knownPaths?: string[];
}): StaticReport {
  const { files } = input;
  const routes = findRoutes(files);
  const genai = input.domain === 'GenAI' || input.genaiLibraries.length > 0;
  const sklearnFiles = files.filter((f) => /\.py$/.test(f.path) && f.lines.some((l) => /\bsklearn\b|train_test_split/.test(l)));
  const ds = input.domain === 'DS' || sklearnFiles.length > 0;
  const fsd = input.domain === 'FSD' || genai || routes.length > 0 || !ds;
  // Final audit P2: a GenAI project is judged as a GenAI app: no client/server, CRUD or login checks
  // (an FSD assignment that uses an LLM still gets them).
  const genaiOnly = genai && input.domain !== 'FSD';
  // Round 14 A2: web checks (routes, HTTP validation, middleware, auth, README) only when the task asks for a web app
  // or the code is one (routes, a web framework, client/server folders, HTML pages). A code upload or a small repo
  // with none of these is a script. No AI call, and not by file extension alone.
  const taskKnown = input.task !== undefined;
  const askedWeb = webTask(input.task);
  const fewFiles = files.filter(isCode).length <= 3;
  const project = detectProject(files, routes, input.clientServerSplit, { scriptFallback: taskKnown && !askedWeb && (input.kind === 'code' || fewFiles) });
  const isApp = project.kind === 'web';
  const isScript = project.kind === 'script';
  const asks = (re: RegExp) => !!input.task && re.test(input.task);
  const readme = files.some((f) => /(^|\/)readme(\.\w+)?$/i.test(f.path)) || input.hasReadme;
  const wantReadme = !taskKnown || !isScript || readme || asks(/\breadme|documentation|run steps|how to run|instructions to run|setup steps/i);
  const hasCalls = grep(files.filter(isCode), new RegExp(`${LLM_CALL.source}|${EXTERNAL_CALL.source}`)).length > 0;
  const wantErrors = !isScript || hasCalls || asks(/\berror|exception|robust|try\s*\/?\s*(?:except|catch)/i);
  const wantValidation = !isScript || asks(/\bvalidat|input check|invalid input|sanitis|sanitiz/i);
  const checks: StaticCheck[] = [];
  const domains: StaticReport['domains'] = [];
  if (fsd) {
    if (!genaiOnly) domains.push('fsd');
    if (!genaiOnly) checks.push({
      id: 'structure',
      group: 'structure',
      label: 'Structure',
      status: 'info',
      detail: !isApp
        ? `${PROJECT_LABEL[project.kind]} (${project.reason})`
        : input.clientServerSplit
          ? 'client and server in separate folders'
          : 'one app folder (no separate client/ and server/)',
      refs: [],
      topics: ['structure', 'organi', 'architecture'],
    });
    const lines = routes.map((r) => r.line);
    const files2 = [...new Set(routes.map((r) => r.file))];
    const routeTopics = ['route', 'api', 'endpoint', 'rest', 'backend'];
    if (!isScript) checks.push(
      !isApp
        ? na('routes', 'api', 'Routes', project.kind, routeTopics)
        : routes.length
        ? {
            id: 'routes',
            group: 'api',
            label: 'Routes',
            status: 'pass',
            detail: `${routes.length} (${files2.map((f) => { const ls = routes.filter((r) => r.file === f).map((r) => r.line); return refText(ref(f, Math.min(...ls), Math.max(...ls))); }).join(', ')}): ${routes.slice(0, 12).map((r) => `${r.method} ${r.path}`).join(', ')}${routes.length > 12 ? ' …' : ''}`,
            refs: files2.map((f) => { const ls = routes.filter((r) => r.file === f).map((r) => r.line); return ref(f, Math.min(...ls), Math.max(...ls)); }),
            topics: ['route', 'api', 'endpoint', 'rest', 'backend'],
          }
        : { id: 'routes', group: 'api', label: 'Routes', status: 'warn', detail: 'no Express, FastAPI or Flask routes found', refs: [], missing: true, topics: ['route', 'api', 'endpoint', 'rest', 'backend'] },
    );
    void lines;
    if (genaiOnly) {
      // Routes stay (they show how the app is called); CRUD and Auth are not part of a GenAI task.
    } else if (isApp) {
      checks.push(crudCheck(routes));
      checks.push(...authChecks(files, routes, input.domain === 'FSD'));
    } else if (!isScript) {
      checks.push(na('crud', 'api', 'CRUD', project.kind, ['crud', 'api', 'route', 'endpoint', 'rest', 'backend']));
      checks.push(na('auth', 'auth', 'Auth', project.kind, ['auth', 'login', 'password', 'protected', 'user']));
    }
    if (wantValidation) checks.push(validationCheck(files, isScript ? 'cli' : project.kind));
    if (wantErrors) checks.push(errorHandlingCheck(files, project.kind));
    if (wantReadme) checks.push(readmeCheck(files, input.hasReadme, input.knownPaths));
    // Secrets are always checked.
    checks.push(envCheck(input.envCommitted, input.hasEnvExample));
  }
  const prompts = genai ? extractPrompts(files) : [];
  if (genai) {
    domains.push('genai');
    checks.push(...genaiChecks(files, prompts));
  }
  if (ds && sklearnFiles.length) {
    domains.push('ds');
    const r = dsChecks(sklearnFiles.map((f) => ({ file: f.path, type: 'code', lines: f.lines })), null);
    checks.push(...r.checks);
  }
  if (!fsd && !(ds && sklearnFiles.length) && wantReadme) checks.push(readmeCheck(files, input.hasReadme, input.knownPaths));
  // Round 14 A2: the secrets check runs on every kind of code.
  if (!fsd && !checks.some((c) => c.id === 'env_committed')) checks.push(envCheck(input.envCommitted, input.hasEnvExample));
  return { ...summarise(input.kind, domains, checks, prompts, [], []), project: project.kind, project_reason: project.reason };
}

/** Notebooks (DS). */
export function checkNotebook(nb: {
  cells: { index: number; type: string; execution_count: number | null; source: string; outputs: unknown[]; blank_images?: { width: number; height: number }[] }[];
  not_run: number[];
  errors: { cell: number; ename: string; evalue: string }[];
  metrics: { cell: number; text: string }[];
}, task?: string): StaticReport {
  const cells: DsCell[] = nb.cells
    .filter((c) => c.type === 'code' || c.type === 'markdown')
    .map((c) => ({
      cell: c.index,
      type: c.type as 'code' | 'markdown',
      lines: c.type === 'code' ? unnumber(c.source) : c.source.split('\n'),
      execution_count: c.execution_count,
      has_outputs: c.outputs.length > 0,
    }));
  const r = dsChecks(cells, nb);
  // Round 13 #9a: modelling checks only for modelling work (the task asks for it, or the notebook trains a model).
  // Callers without the task (older tests) keep every check, as before.
  const modelling = task === undefined || modellingTask(task) || modellingCode(cells.filter((c) => c.type === 'code').flatMap((c) => c.lines));
  const checks = modelling ? r.checks : r.checks.filter((c) => !ML_CHECK_IDS.has(c.id)).map((c) => (c.id === 'eda' ? { ...c, status: 'info' as const, missing: false } : c));
  // Round 13 #9c: a saved chart of a few pixels is not a chart (code reads the image size; nothing is drawn).
  const blank = nb.cells.filter((c) => c.blank_images?.length);
  if (blank.length) {
    checks.push({
      id: 'blank_chart',
      group: 'ds',
      label: 'Chart images',
      status: 'warn',
      detail: `Chart image missing or blank: ${blank.map((c) => `cell ${c.index} saved a ${c.blank_images!.map((b) => `${b.width}×${b.height} px`).join(', ')} image`).join('; ')}`,
      refs: blank.map((c) => ({ cell: c.index })),
      missing: true,
      topics: ['chart', 'plot', 'visual', 'graph', 'figure'],
    });
  }
  return { ...summarise('notebook', ['ds'], checks, [], r.flags, nb.metrics), project: 'notebook', project_reason: 'a Jupyter notebook' };
}

/** Pipeline line (faculty only before release): "Routes ✓ 6 (server/src/routes/todos.js:8-36)…" */
export function staticEventLine(c: StaticCheck): string {
  const mark = c.status === 'pass' ? '✓' : c.status === 'warn' ? '⚠' : c.status === 'fail' ? '✗' : '·';
  return `${c.label}${c.status === 'info' || c.status === 'na' ? ':' : ` ${mark}`} ${c.detail}`.slice(0, 300);
}

/** The facts block for the evaluator. */
export function staticFacts(r: StaticReport): string {
  const mark = (s: StaticStatus) => (s === 'pass' ? '✓' : s === 'warn' ? '⚠' : s === 'fail' ? '✗' : '·');
  const lines = r.checks.map((c) => `- ${c.label}${c.status === 'info' || c.status === 'na' ? '' : ` ${mark(c.status)}`}: ${c.detail}`);
  const kind = r.project && r.project !== 'notebook' ? `Project type (detected): ${PROJECT_LABEL[r.project]}${r.project_reason ? ` (${r.project_reason})` : ''}. Checks marked "not applicable" do not apply to it; never deduct for them.\n` : '';
  let out =
    `Static checks (code READ the submission; nothing was run. These are heuristics and can be wrong: you may disagree, but say why in the reason):\n${kind}${lines.join('\n')}`;
  if (r.prompts.length) {
    out += `\n\nPrompts found in the code (prompt design is assessed; judge clarity, role, constraints, grounding and injection defense):\n${r.prompts
      .map((p, i) => `[Prompt ${i + 1}] ${p.path}:${p.line_start}-${p.line_end}\n${p.text}`)
      .join('\n\n')}`;
  }
  return out;
}
