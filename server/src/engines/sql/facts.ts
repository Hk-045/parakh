import { maskSql } from './guard.js';

/**
 * Audit P0-4: what each SQL answer actually contains, read by code from the query text (no parser, plain
 * patterns on the query with comments and strings masked). Given to the AI as verified facts, and used after
 * the AI answers to catch a reason that claims a query uses a table or column it does not.
 */
export interface SqlAnswerFacts {
  label: string;
  /** Assignment tables the query reads */
  tables: string[];
  /** "JOIN customers c ON c.customer_id = o.customer_id" */
  joins: string[];
  /** The WHERE condition, shortened */
  where: string | null;
  /** The GROUP BY list */
  group_by: string | null;
  /** Every identifier in the query (lower case), for the claim check */
  words: Set<string>;
}

const CLAUSE_END = /\b(?:where|group\s+by|order\s+by|having|limit|union|join|left|right|inner|full|cross|window)\b|\)|;|$/i;
const short = (s: string, n = 120) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/**
 * The text after `start` up to the next clause keyword (at any depth; good enough for answers this size).
 * Found on the masked query (offsets match the original), shown from the original so literals like
 * '2024-01-01' stay visible; comments are dropped.
 */
function clause(masked: string, original: string, start: RegExp): string | null {
  const m = start.exec(masked);
  if (!m) return null;
  const from = m.index + m[0].length;
  const rest = masked.slice(from);
  const end = rest.search(CLAUSE_END);
  const text = original.slice(from, end === -1 ? undefined : from + end).replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ');
  return short(text) || null;
}

/** Comments removed and string contents blanked, so 'regions' in a string is not a read. */
const plain = (sql: string) => maskSql(sql).replace(/'[^']*'/g, "''");

export function sqlAnswerFacts(label: string, query: string, schemaTables: string[]): SqlAnswerFacts {
  const masked = maskSql(query);
  const q = plain(query);
  const words = new Set((q.toLowerCase().match(/\b[a-z_]\w*\b/g) ?? []));
  const tables = schemaTables.filter((t) => new RegExp(`\\b(?:from|join)\\s+["\`[]?${t}\\b|,\\s*${t}\\b`, 'i').test(q));
  const joins = [...q.matchAll(/\b((?:left|right|inner|full|cross)?\s*(?:outer\s+)?join\s+\w+(?:\s+(?:as\s+)?(?!on\b)\w+)?(?:\s+on\s+[^]*?)?)(?=\b(?:left|right|inner|full|cross|join|where|group|order|having|limit|union)\b|\)|;|$)/gi)].map((m) =>
    short(m[1], 100),
  );
  return {
    label,
    tables,
    joins,
    where: clause(masked, query, /\bwhere\b/i),
    group_by: clause(masked, query, /\bgroup\s+by\b/i),
    words,
  };
}

/** The "What each answer contains" block of the AI's verified facts. */
export function sqlFactsBlock(facts: SqlAnswerFacts[]): string {
  if (!facts.length) return '';
  const lines = facts.map((f) => {
    if (!f.words.size) return `- ${f.label}: no answer`;
    const parts = [`reads ${f.tables.length ? f.tables.join(', ') : 'none of the assignment tables'}`];
    parts.push(f.joins.length ? `joins: ${f.joins.join('; ')}` : 'no JOIN');
    parts.push(f.where ? `WHERE ${f.where}` : 'no WHERE');
    parts.push(f.group_by ? `GROUP BY ${f.group_by}` : 'no GROUP BY');
    return `- ${f.label}: ${parts.join(' · ')}`;
  });
  return `What each answer contains (read by code from the query text; describe a query only with what is listed here):\n${lines.join('\n')}`;
}

/** Words that make a sentence about what a query should do or lacks, not about what it does. */
const NOT_A_CLAIM = /\b(should|shouldn't|need(?:s|ed)?|missing|misses|lacks?|without|instead|forg[eo]t|add(?:ing)?|no(?:t)?\b|n't|never|would|could|must|try|consider|expected|requires?)\b/i;
/** Words that make a sentence claim what the query does. */
const CLAIM = /\b(join(?:s|ed|ing)?|uses?|used|reads?|selects?|quer(?:y|ies)|filters?(?:ed)?|group(?:s|ed)?|aggregates?|sums?|counts?|references?|pulls?|brings? in)\b/i;

/**
 * Clauses of a reason that say a query uses a table or column it does not contain. Only positive claims about
 * one question ("Q2 joins the regions table") are checked: "Q2 should join regions" is advice, not a claim.
 * Columns are checked only when they look like identifiers (region_id, o.order_date), so plain words never trip it.
 */
export function ungroundedSqlClaims(reason: string, facts: SqlAnswerFacts[], schemaTables: string[], schemaColumns: string[]): string[] {
  const out: string[] = [];
  const byLabel = new Map(facts.map((f) => [f.label.toLowerCase(), f]));
  // Clauses, not whole sentences: in "All joins use customer_id, and Q3's filter is right" the columns belong to
  // "All joins", not to Q3, so only the clause that names the question is checked.
  const clauses = reason.split(/(?<=[.!?;])\s+/).flatMap((x) => x.split(/,\s*(?:and|but|while|whereas)\s+|;\s*|\s+(?:and|but)\s+(?=Q\d+\b)/i));
  for (const sentence of clauses) {
    const labels = [...new Set((sentence.match(/\bQ\d+\b/gi) ?? []).map((l) => l.toLowerCase()))];
    if (labels.length !== 1) continue;
    const f = byLabel.get(labels[0]);
    if (!f || !f.words.size) continue;
    if (!CLAIM.test(sentence) || NOT_A_CLAIM.test(sentence)) continue;
    const low = sentence.toLowerCase();
    const missingTables = schemaTables.filter((t) => new RegExp(`\\b${t}\\b`).test(low) && !f.words.has(t));
    const missingCols = schemaColumns
      .filter((c) => c.includes('_'))
      .filter((c) => new RegExp(`\\b${c}\\b`).test(low) && !f.words.has(c));
    for (const name of [...missingTables, ...missingCols]) out.push(`${f.label} does not use "${name}" (it reads ${f.tables.join(', ') || 'no assignment table'})`);
  }
  return [...new Set(out)];
}

/** Column names from CREATE TABLE statements (lower case). */
export function schemaColumns(schema: string): string[] {
  const cols = new Set<string>();
  for (const m of maskSql(schema).matchAll(/\bcreate\s+table\b[^(]*\(([^;]*)\)/gi)) {
    for (const line of m[1].split(',')) {
      const name = line.trim().match(/^["`[]?(\w+)/)?.[1]?.toLowerCase();
      if (name && !/^(primary|foreign|unique|check|constraint)$/.test(name)) cols.add(name);
    }
  }
  return [...cols];
}
