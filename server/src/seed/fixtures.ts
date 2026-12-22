import { readFile, readdir } from 'node:fs/promises';

/**
 * Recorded pipeline runs (see scripts/record-fixtures.ts). Same folder from src/seed (tsx) and dist/seed (node):
 * server/seed/fixtures/. Ids inside are placeholders: {{SUBMISSION}}, {{ASSIGNMENT}}, {{STUDENT}}, {{COHORT}},
 * {{CRITERION:n}}, {{QUESTION:n}}, {{RECEIPT}} and {{FILES}} (the storage folder of the fixture's files).
 */
export const FIXTURES_DIR = new URL('../../seed/fixtures/', import.meta.url);

export interface FixtureEvent {
  stage: string;
  message: string;
  level: string;
  offset_ms: number;
}

export interface Fixture {
  key: string;
  template: string;
  label: string;
  recorded_at: string;
  submission: {
    type: string;
    github_url: string | null;
    deployed_url: string | null;
    commit_sha: string | null;
    file_paths: { path: string; name: string; [k: string]: unknown }[] | null;
    text_answer: string | null;
    sql_answers: string[] | null;
    insights_text: string | null;
    sample_outputs: unknown;
    checks: unknown;
    status: string;
    manual_review_reason: string | null;
  };
  bundle: { type: string; bundle: Record<string, unknown>; size_bytes: number; ms: number; checks: unknown } | null;
  evaluation: {
    ai_result: AiResult;
    total_ai: number;
    confidence: string;
    badge: string;
    flags: unknown[];
    ingestion_report: unknown;
    model: string;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_write_tokens: number;
    cost_usd: number;
    seconds: number;
    fallback_used: boolean;
    offset_ms: number;
  } | null;
  events: FixtureEvent[];
  /** File names in fixtures/files/<key>/ (submitted files; page pictures sit in "<name>.pages/") */
  files: string[];
}

export interface AiCriterion {
  criterion_id: string;
  name: string;
  marks: number;
  max_marks: number;
  reason: string;
  evidence: unknown[];
  confidence?: string;
  [k: string]: unknown;
}

export interface AiResult {
  criteria: AiCriterion[];
  total: number;
  max_total: number;
  strengths: string[];
  improvements: string[];
  confidence: string;
  flags: unknown[];
  [k: string]: unknown;
}

let cache: Map<string, Fixture> | undefined;

/** All recorded fixtures by variant key (read once per process). */
export async function loadFixtures(): Promise<Map<string, Fixture>> {
  if (cache) return cache;
  const names = (await readdir(FIXTURES_DIR)).filter((n) => n.endsWith('.json'));
  const list = await Promise.all(names.map(async (n) => JSON.parse(await readFile(new URL(n, FIXTURES_DIR), 'utf8')) as Fixture));
  cache = new Map(list.map((f) => [f.key, f]));
  return cache;
}

/** Every file of a fixture relative to its folder: submitted files and page pictures. */
export function fixtureFiles(f: Fixture): string[] {
  const out = [...f.files];
  for (const p of (f.bundle?.bundle?.page_images ?? []) as { path: string }[]) out.push(p.path.replace(`{{FILES}}/${f.key}/`, ''));
  return out;
}

/**
 * Round 14.1: seed submissions are never compared for "Same file" (many seed students reuse one recorded notebook or
 * repo on purpose). Their evidence bundles are written without the work hash, so neither a Reset nor a re-recorded
 * fixture can put the flag on the demo queue. Marked by the seed path itself, not by names.
 */
export function seedChecks<T>(checks: T): T {
  if (!checks || typeof checks !== 'object' || !('hash' in (checks as object))) return checks;
  const { hash: _hash, ...rest } = checks as Record<string, unknown>;
  return rest as T;
}
