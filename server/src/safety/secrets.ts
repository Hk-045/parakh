/**
 * Secrets (CLAUDE.md §8): find API keys, private keys and passwords in a submission and mask them
 * before anything is stored, logged, shown or sent to the AI. Only masked values ever leave this file.
 */

export interface SecretHit {
  kind: string;
  label: string;
  masked: string;
}

/** sk-ant-api03-…abcd → sk-ant-****abcd */
export function maskValue(raw: string, prefix = ''): string {
  const tail = raw.length - prefix.length >= 12 ? raw.slice(-4) : '';
  return `${prefix}****${tail}`;
}

const PLACEHOLDER_TAIL = /^(x+|\*+|\.+|0+|-+|_+|your[-_a-z]*|<[^>]*>)$/i;

interface Pattern {
  kind: string;
  label: string;
  re: RegExp;
  prefix: (m: string) => string;
}
const PATTERNS: Pattern[] = [
  { kind: 'anthropic', label: 'Anthropic API key', re: /\bsk-ant-[A-Za-z0-9_-]{16,}/g, prefix: () => 'sk-ant-' },
  { kind: 'openai', label: 'OpenAI API key', re: /\bsk-proj-[A-Za-z0-9_-]{16,}/g, prefix: () => 'sk-proj-' },
  { kind: 'stripe', label: 'Stripe live key', re: /\b[sr]k_live_[A-Za-z0-9]{16,}/g, prefix: (m) => m.slice(0, 8) },
  { kind: 'openai', label: 'OpenAI API key', re: /\bsk-(?!ant-|proj-)[A-Za-z0-9_-]{20,}/g, prefix: () => 'sk-' },
  { kind: 'aws', label: 'AWS access key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, prefix: (m) => m.slice(0, 4) },
  { kind: 'github', label: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}/g, prefix: (m) => m.slice(0, m.startsWith('github_pat_') ? 11 : 4) },
  { kind: 'google', label: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}/g, prefix: () => 'AIza' },
  { kind: 'slack', label: 'Slack token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, prefix: (m) => m.slice(0, 5) },
];

const PRIVATE_KEY = /-----BEGIN ([A-Z0-9 ]*?)PRIVATE KEY-----[\s\S]*?-----END \1PRIVATE KEY-----/g;
const PRIVATE_KEY_START = /-----BEGIN ([A-Z0-9 ]*?)PRIVATE KEY-----/;
const CONN = /\b((?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|mariadb|redis|rediss|amqps?|mssql|sqlserver):\/\/)([^:\s/@'"`]+):([^@\s'"`]+)@/gi;
const CONN_PLACEHOLDER = /^(<[^>]*>|\$\{[^}]*\}|\$\w+|\*+|x+|password|pass|pwd|your[-_]?password|changeme|secret)$/i;
/** const API_KEY = "…", password: '…', "client_secret": "…" (quoted values in code and JSON) */
const ASSIGNED = /\b([A-Za-z0-9_]*(?:key|secret|token|password|passwd|pwd)[A-Za-z0-9_]*)["']?\s*[:=]\s*(["'`])([^"'`\s]{16,})\2/gi;

/** Shannon entropy in bits per character. */
const entropy = (v: string) => {
  const n = new Map<string, number>();
  for (const ch of v) n.set(ch, (n.get(ch) ?? 0) + 1);
  return [...n.values()].reduce((h, k) => h - (k / v.length) * Math.log2(k / v.length), 0);
};

/**
 * A value that looks like a real secret, not a placeholder or a reference to the environment. Round 5 P0-2: a
 * secret-sounding name is not enough ("cacheKey": "agents:list:limit=10&page=1"): the value itself must be 20+
 * characters, high-entropy, with no spaces or colons. Known prefixes (sk-, ghp_, AKIA …) are matched separately.
 */
export function looksSecret(v: string): boolean {
  if (v.length < 20 || /[\s:]/.test(v) || entropy(v) < 3.5) return false;
  if (/your|example|change|placeholder|dummy|sample|xxxx|<|\$\{|process\.env|os\.environ|getenv|import\.meta|^https?:|\/\//i.test(v)) return false;
  if (!/[A-Za-z]/.test(v) || !/\d/.test(v)) return false;
  return new Set(v).size >= 8;
}

/**
 * Secrets on one line (private keys: the BEGIN line). knownOnly (README / markdown): only known-prefix keys,
 * private keys and connection strings with a password, never a value found by its variable name.
 */
export function findSecrets(line: string, opts: { knownOnly?: boolean } = {}): SecretHit[] {
  const out: SecretHit[] = [];
  const seen = new Set<string>();
  const add = (kind: string, label: string, masked: string, raw: string) => {
    if (seen.has(raw)) return;
    seen.add(raw);
    out.push({ kind, label, masked });
  };
  for (const p of PATTERNS) {
    for (const m of line.matchAll(p.re)) {
      const raw = m[0];
      const pre = p.prefix(raw);
      if (PLACEHOLDER_TAIL.test(raw.slice(pre.length)) || [...seen].some((s) => s.includes(raw))) continue;
      add(p.kind, p.label, maskValue(raw, pre), raw);
    }
  }
  const pk = line.match(PRIVATE_KEY_START);
  if (pk) add('private_key', 'Private key', `-----BEGIN ${pk[1]}PRIVATE KEY-----****`, pk[0]);
  for (const m of line.matchAll(CONN)) {
    if (CONN_PLACEHOLDER.test(m[3])) continue;
    add('connection_string', 'Database password in a connection string', `${m[1]}${m[2]}:****@`, m[0]);
  }
  for (const m of opts.knownOnly ? [] : line.matchAll(ASSIGNED)) {
    const v = m[3];
    if (!looksSecret(v) || [...seen].some((s) => s.includes(v) || v.includes(s))) continue;
    add('assigned', `Secret in ${m[1]}`, maskValue(v), v);
  }
  return out;
}

/** Masks every secret in a text, keeping its lines (numbered digests stay numbered). */
export function maskText(text: string): string {
  if (!text) return text;
  let t = text.replace(PRIVATE_KEY, (block) => block.replace(/[A-Za-z0-9+/=]{16,}/g, '****'));
  for (const p of PATTERNS) {
    t = t.replace(p.re, (raw) => {
      const pre = p.prefix(raw);
      return PLACEHOLDER_TAIL.test(raw.slice(pre.length)) ? raw : maskValue(raw, pre);
    });
  }
  t = t.replace(CONN, (all, scheme, user, pass) => (CONN_PLACEHOLDER.test(pass) ? all : `${scheme}${user}:****@`));
  t = t.replace(ASSIGNED, (all, _name, q, v) => (looksSecret(v) && !v.includes('****') ? all.replace(`${q}${v}${q}`, `${q}${maskValue(v)}${q}`) : all));
  return t;
}

const ENV_SECRET_NAME = /key|secret|token|password|passwd|pwd|pass|auth|credential|private|dsn|database_url|db_url|mongo|uri/i;

/**
 * A committed .env file: the values it holds, masked. The file itself is never sent to the AI.
 * Returns one finding per secret-looking value (KEY name + masked value + line).
 */
export function scanEnvFile(text: string): { line: number; key: string; masked: string; label: string }[] {
  const out: { line: number; key: string; masked: string; label: string }[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const m = raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) return;
    const key = m[1];
    const v = m[2].trim().replace(/^(["'])(.*)\1$/, '$2');
    if (!v || /^(your|change|example|xxx|<)/i.test(v)) return;
    const named = findSecrets(v)[0];
    if (named) out.push({ line: i + 1, key, masked: named.masked, label: named.label });
    else if (ENV_SECRET_NAME.test(key) && v.length >= 8) out.push({ line: i + 1, key, masked: maskValue(v), label: `Value of ${key}` });
  });
  return out;
}
