import { ungroundedSqlClaims, type SqlAnswerFacts } from '../sql/facts.js';
import { typedInMatches, typedInFlag, TYPED_IN_PREFIX } from '../../lib/typedIn.js';
import type { AiEvaluation, Confidence, Evidence, FinalCriterion, Flag, StoredResult } from './schema.js';
import { labelOverlap } from '../vision/crosscheck.js';
import { categoryFor, type Category } from '../../lib/categories.js';
import { SAMPLE_CRITERION, SAMPLES_UNCHECKED_REASON, SAMPLES_WITH_PDF_LINE, hedgeResultText, hedgeSampleClaims, samplesUncheckedLine } from './samples.js';

/**
 * Code checks on the AI's answer (CLAUDE.md §9): the AI is never trusted with arithmetic, limits,
 * penalties or citations. Pure function, so it is unit-tested directly.
 */

/** What the evaluator was actually shown: only these things may be cited. */
export interface EvidenceIndex {
  /** file path (or "cell 3" for notebooks) -> last line number that was sent */
  files: Record<string, number>;
  questions: string[];
  /** sheet name -> true */
  sheets: Record<string, true>;
  pages: number;
  samples: number;
  /** Excel value-check labels that may be cited as { check } */
  checks?: string[];
  /** The numbered text sent for each file or notebook cell, to check that a quote is really on the cited lines */
  lines?: Record<string, string>;
}

export interface PostprocessInput {
  ai: AiEvaluation;
  rubric: { id: string; name: string; max_marks: number; description?: string; category?: string | null; levels?: { label: string; marks: number }[] | null }[];
  index: EvidenceIndex;
  latePenaltyPct: number;
  /** A code-check engine (SQL runner, Excel inspector, notebook checks...) produced verified facts */
  engineRan: boolean;
  fallbackUsed: boolean;
  /** Share of the evidence bundle that did not fit the evaluator's budget (0..1) */
  cutRatio: number;
  /** SQL: the code check per question label (match | mismatch | error | dialect_error | empty) */
  questionStatus?: Record<string, string>;
  /**
   * Other things code found wrong, by citation key -> what is wrong:
   * "check:Total revenue 2024", "cell:Calc!D12". Full marks while citing one = disagreement.
   */
  failedRefs?: Record<string, string>;
  /** SQL: what each answer contains, to catch a reason that claims a query uses something it does not (audit P0-4) */
  sqlFacts?: { answers: SqlAnswerFacts[]; tables: string[]; columns: string[] };
  /** false: a missing deployed URL is only a suggestion, never a flag */
  deploymentRequired?: boolean;
  /** Flags found by our own checks before the AI (e.g. dialect errors, missing required deployment) */
  codeFlags?: Flag[];
  /**
   * Dashboards read by AI vision: confidence is at most medium, unless KPI values were cross-checked with
   * the dataset and all of them match.
   */
  vision?: { crossChecked: number; allMatch: boolean; matched?: number };
  /**
   * Round 5 P1-6: the student's sample answers (GenAI repos) can't be checked against the source PDF (it was not
   * submitted). The criterion that rests on them is at most medium confidence, and its reason says why.
   */
  samplesUnchecked?: boolean;
  /** Round 12D #5: how many samples, and whether they cite pages (for the plain sentence) */
  sampleFacts?: { count: number; cited: boolean };
  /** Round 13 #9c: saved chart images that are blank or a few pixels (notebooks): the detail line, or undefined */
  blankCharts?: string;
  /** Round 13 #5: GenAI samples came with the PDF the student tested with (the AI compared them; nobody ran the app) */
  samplesWithPdf?: boolean;
  /** The work itself shows an error (a notebook traceback, a SQL query that failed): a claim that a name is invalid may be backed by it. */
  runtimeErrors?: boolean;
  /**
   * Static checks (repos, code, notebooks) that found something missing. Heuristics: full marks on a related
   * criterion lowers that criterion to medium confidence (no flag; the AI may be right).
   */
  staticMissing?: { id?: string; label: string; detail: string; topics: string[]; refs: { file?: string; line_start?: number; line_end?: number; cell?: number }[]; check?: string }[];
  /**
   * Facts code knows about the work itself that limit marks (audit P0-1, P1-10):
   * - notebookNotRun: most code cells never ran, so no output proves the results; criteria that rest on outputs get at most half.
   * - outOfOrder: cells ran out of order, so the saved outputs may not come from the code as written; confidence at most medium.
   * - noFormulas: the workbook has no formulas at all; a formulas criterion gets 0 and KPI/summary criteria at most half.
   * - tracebacks: cells that failed with an error; confidence at most medium (the AI judges what is missing).
   * - brokenResults: the last failing cell has no results printed at or after it, so the results it should
   *   have produced are not shown; criteria about results get at most half.
   * - staleResults: out-of-order runs left cells whose printed results came before the code they use was last
   *   run (so they may not match the code as written); criteria about results get at most 75%.
   */
  work?: WorkFacts;
}

export interface WorkFacts {
  notebookNotRun?: boolean;
  outOfOrder?: boolean;
  noFormulas?: boolean;
  tracebacks?: number;
  brokenResults?: { cell: number; error: string };
  staleResults?: { cell: number; uses: string; definedIn: number }[];
  /**
   * The AI flagged part of the work as unreadable (e.g. a blurred screenshot). "nothing": a dashboard where code
   * could confirm none of the expected values, so accuracy earns 0 (the same every run); "partly": a 50% cap.
   */
  unreadable?: 'partly' | 'nothing';
  /**
   * Round 2 P1: what could not be read, as the AI's flag names it (cells "Insights!A1", pages "page 3"). The cap then
   * applies only to criteria that rest on that part; a criterion whose values were read elsewhere keeps its marks.
   */
  unreadableRefs?: string[];
  unreadableDetail?: string;
  /** SQL: questions whose output is typed in (reads no table), out of how many questions. They earn nothing anywhere. */
  hardcoded?: { labels: string[]; total: number };
  /** Round 14 A5: SQL questions left blank, out of how many. Like typed-in output, they earn nothing anywhere. */
  blank?: { labels: string[]; total: number };
  /** Round 3 P1-7: the workbook uses another dataset ("213 rows vs 40"). Correctness criteria get 0; the rest stay. */
  differentDataset?: string;
  /** Round 4: what was built on it, for the student's reason (a dashboard gets the same policy as a workbook). */
  differentDatasetIn?: 'workbook' | 'dashboard';
}
const emptyWork = (): WorkFacts => ({});

/** Criteria about the model's results (not EDA): metrics, evaluation, conclusions read from them. */
export const RESULT_DEPENDENT = /metric|evaluat|result|score|performance|accura|conclusion|interpret|cross.?valid|validation/i;

/** Criteria whose marks rest on what the notebook printed or plotted (metrics, results, EDA, conclusions). */
export const OUTPUT_DEPENDENT = /metric|evaluat|result|score|\beda\b|explor|insight|conclusion|interpret|plot|compar|cross.?valid|validation|performance|accura/i;
/** Excel criteria that a typed-in number cannot satisfy. */
const FORMULA_CRITERION = /formula/i;
const KPI_DEPENDENT = /\bkpis?\b|summar|total|pivot|sumifs|calculat/i;
/** Round 5 P0-1: cleaning criteria are not about formulas (code verifies them from the row count and unique ids). */
const CLEANING_CRITERION = /clean|duplicat|dedup/i;
/** Round 5 P1-6: criteria that rest on the student's sample question/answer pairs. */
// Round 12D #5: one sentence for samples nobody could check against the source PDF (samples.ts).
const SAMPLES_UNCHECKED = SAMPLES_UNCHECKED_REASON;

/** Applies the work caps to one criterion; returns the capped marks. Pure, unit-tested. */
/** Criteria that credit values as correct (capped when the AI could not read the work). */
const ACCURACY_CRITERION = /accura|correct/i;

/** Cell ("Insights!A1", "A1") and page ("page 3") references in a text, lower-cased; sheet names on their own too. */
export function partRefs(text: string): string[] {
  const out = new Set<string>();
  // An unquoted sheet name has no spaces ('My sheet'!A1 is quoted), so "the note in Insights!A1" reads "Insights".
  for (const m of text.matchAll(/(?:'([^']+)'|\b([A-Za-z][\w.]{0,40}))!\$?([A-Z]{1,3})\$?(\d+)/g)) {
    const sheet = (m[1] ?? m[2]).trim().toLowerCase();
    out.add(`${sheet}!${m[3]}${m[4]}`.toLowerCase());
    out.add(`sheet:${sheet}`);
  }
  for (const m of text.matchAll(/\b(?:sheet|tab)\s+["“']?([A-Za-z][\w ]{0,40}?)["”']?(?=[\s,.;:)]|$)/gi)) out.add(`sheet:${m[1].trim().toLowerCase()}`);
  for (const m of text.matchAll(/\bpages?\s+(\d+)/gi)) out.add(`page:${m[1]}`);
  return [...out];
}

/** The references one criterion's own evidence points at, in the same form as partRefs. */
function evidenceRefs(evidence: Evidence[]): string[] {
  const out: string[] = [];
  for (const e of evidence) {
    if (e.sheet) {
      out.push(`sheet:${e.sheet.toLowerCase()}`);
      if (e.cell) out.push(`${e.sheet}!${e.cell}`.toLowerCase().replace(/\$/g, ''));
    } else if (e.cell) out.push(...partRefs(e.cell));
    if (e.page !== undefined) out.push(`page:${e.page}`);
  }
  return out;
}

const SAYS_UNREADABLE = /could ?n[o']t (?:be )?read|cannot (?:be )?read|cut off|truncated|unreadable|illegible|blurr/i;

/**
 * Round 2 P1: does this criterion rest on the part the AI could not read? Yes when its own reason says so, or its
 * evidence points at the same sheet/cell/page. When the flag names no place at all (a blurred screenshot), the old
 * rule stands: every accuracy criterion.
 */
export function dependsOnUnreadable(r: { name: string }, got: { reason?: string; lost_because?: string; evidence?: Evidence[] } | undefined, work: WorkFacts): boolean {
  if (!work.unreadable) return false;
  if (got && SAYS_UNREADABLE.test(`${got.reason ?? ''} ${got.lost_because ?? ''}`)) return true;
  const refs = work.unreadableRefs ?? [];
  if (!refs.length) return ACCURACY_CRITERION.test(r.name);
  const mine = evidenceRefs(got?.evidence ?? []);
  return mine.some((x) => refs.includes(x));
}

/** Other rubric criteria a reason hands a mistake to: "… is marked under Formulas", "deducted under 'Formulas'". */
export function markedUnder(reason: string, rubric: { name: string }[]): string[] {
  const out: string[] = [];
  for (const m of reason.matchAll(/\b(?:marked|counted|deducted|penali[sz]ed|covered|assessed|handled|taken)\s+(?:under|in|by)\s+(?:the\s+)?["“'‘]?([^"”'’.,;:()]{2,60})/gi)) {
    const said = m[1].trim().toLowerCase();
    const hit = rubric.find((r) => said.startsWith(r.name.toLowerCase()));
    if (hit) out.push(hit.name);
  }
  return out;
}

const listWords = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
/** Round 14.1: "Q2, Q3 and Q5 were not answered, so they earn no marks here" */
export function blankCapWhy(labels: string[]): string {
  return `${listWords(labels)} ${labels.length === 1 ? 'was' : 'were'} not answered, so ${labels.length === 1 ? 'it earns' : 'they earn'} no marks here`;
}
const BLANK_CAP_WHY = /^Q?[\w.]+(?:, Q?[\w.]+)*(?: and Q?[\w.]+)? (?:was|were) not answered, so (?:it earns|they earn) no marks here$/;

export function capForWork(r: { name: string; description?: string; max_marks: number }, marks: number, work: PostprocessInput['work'], notes: string[], readsUnreadable?: boolean): number {
  if (!work) return marks;
  const text = `${r.name} ${r.description ?? ''}`;
  let cap = r.max_marks;
  let why = '';
  let blankOnly = false;
  if (work.notebookNotRun && OUTPUT_DEPENDENT.test(text)) {
    cap = r.max_marks / 2;
    why = 'the notebook was not run, so no output shows these results (typed numbers get no credit)';
  }
  if (work.noFormulas) {
    if (FORMULA_CRITERION.test(r.name)) {
      cap = 0;
      why = 'the workbook has no formulas at all';
    } else if (KPI_DEPENDENT.test(text) && !CLEANING_CRITERION.test(r.name)) {
      cap = Math.min(cap, r.max_marks / 2);
      why = 'the workbook has no formulas, so nothing shows how these numbers were worked out';
    }
  }
  if (work.brokenResults && RESULT_DEPENDENT.test(text) && r.max_marks / 2 < cap) {
    cap = r.max_marks / 2;
    why = `cell ${work.brokenResults.cell} failed (${work.brokenResults.error}) and no later cell prints results, so these results are not shown`;
  }
  // Stale is weaker evidence than broken (re-running may reproduce the same numbers), so a milder cap.
  // The AI said part of the work could not be read: values it could not read are never credited as correct.
  // Round 2 P1: only criteria that rest on the unreadable part (readsUnreadable; without it, the old accuracy rule).
  const hit = readsUnreadable ?? ACCURACY_CRITERION.test(r.name);
  const part = work.unreadableRefs?.filter((x) => !x.startsWith('sheet:')).map((x) => x.replace(/^page:/, 'page ')).join(', ') || work.unreadableRefs?.map((x) => x.replace(/^sheet:/, 'sheet ')).join(', ');
  if (work.unreadable === 'nothing' && hit) {
    cap = 0;
    why = 'the work could not be read clearly and none of the expected values could be confirmed, so none is credited (check the original)';
  } else if (work.unreadable && hit && r.max_marks / 2 < cap) {
    cap = r.max_marks / 2;
    why = part
      ? `${part} could not be read clearly and this criterion rests on it, so its values cannot be credited as correct`
      : 'part of the work could not be read clearly, so its values cannot be credited as correct';
  }
  // Typed-in SQL output earns no credit in ANY criterion: only the real queries count (their share of max).
  // Round 14 A5: the same rule for blank questions, over the whole question set (2 right answers out of 5 never
  // earn full Joins, Aggregation or Readability marks).
  const typedIn = work.hardcoded?.labels ?? [];
  const blankQs = (work.blank?.labels ?? []).filter((l) => !typedIn.includes(l));
  const setSize = work.hardcoded?.total || work.blank?.total || 0;
  if ((typedIn.length || blankQs.length) && setSize > 0) {
    const real = setSize - typedIn.length - blankQs.length;
    const share = (r.max_marks * Math.max(0, real)) / setSize;
    if (share < cap) {
      cap = share;
      if (!typedIn.length) {
        // Round 14.1: blanks only. Rounded to the nearest half mark below (0.8 → 1), and said plainly.
        blankOnly = true;
        why = blankCapWhy(blankQs);
      } else {
        const parts: string[] = [];
        parts.push(`${typedIn.join(' and ')} ${typedIn.length === 1 ? 'returns' : 'return'} typed-in values instead of reading the tables`);
        if (blankQs.length) parts.push(`${blankQs.join(', ')} ${blankQs.length === 1 ? 'was' : 'were'} not answered`);
        why = `${parts.join('; ')}, so ${typedIn.length + blankQs.length === 1 ? 'it earns' : 'they earn'} nothing here; only the other ${Math.max(0, real)} of ${setSize} queries count`;
      }
    }
  }
  if (work.staleResults?.length && RESULT_DEPENDENT.test(text) && r.max_marks * 0.75 < cap) {
    blankOnly = false;
    cap = r.max_marks * 0.75;
    // Round 3 P2-11: one shared execution-order warning (the "Execution order" check says which cells); criteria point at it.
    why = 'cells ran out of order, so the printed results may be stale (see the execution-order check)';
  }
  // Whole or half marks: down for every cap, except the blank-questions cap, which goes to the nearest half (0.8 → 1).
  cap = blankOnly ? Math.min(r.max_marks, Math.round(cap * 2) / 2) : Math.floor(cap * 2) / 2;
  if (marks > cap) {
    notes.push(`capped by code from ${marks} to ${cap}: ${why}`);
    return cap;
  }
  return marks;
}

/**
 * Which rubric criteria a static check is about. A check matches a criterion when the criterion's category is one
 * the check can concern AND the criterion is about that topic: its NAME decides when it names any check topic
 * ("No committed secrets" is about secrets, never about auth); only a name that names none falls back to the
 * description. Shared citations (same lines or cell) also tie them.
 */
const ALL_CATS: Category[] = ['correctness', 'code_quality', 'documentation', 'edge_cases', 'visuals', 'insights', 'other'];
export const CHECK_FAMILIES: Record<string, { words: RegExp; categories: Category[] }> = {
  structure: { words: /structur|organi[sz]|architect|folder|layout of the (code|project)/i, categories: ['code_quality', 'other'] },
  routes: { words: /\broutes?\b|\brest\b|endpoint|\bapi design|\bcrud\b/i, categories: ['correctness', 'code_quality', 'other'] },
  crud: { words: /\bcrud\b|create.{0,20}(read|update|delete)|\brest\b|endpoint/i, categories: ['correctness', 'code_quality', 'other'] },
  auth: { words: /\bauth|log ?in|sign ?in|\bjwt\b|session|protected route/i, categories: ['correctness', 'edge_cases', 'other'] },
  password_hashing: { words: /password|hash|\bauth/i, categories: ['correctness', 'edge_cases', 'code_quality', 'other'] },
  validation: { words: /validat|\binputs?\b/i, categories: ['edge_cases', 'correctness', 'code_quality', 'other'] },
  error_handling: { words: /\berrors?\b|exception|robust|failure|reliab/i, categories: ['edge_cases', 'code_quality', 'other'] },
  readme: { words: /readme|document|run steps|setup|instructions/i, categories: ['documentation', 'other'] },
  env_committed: { words: /secret|\.env\b|env(ironment)? var|api keys?|credential|configuration/i, categories: ['code_quality', 'edge_cases', 'other'] },
  prompts: { words: /prompt/i, categories: ALL_CATS },
  llm_handling: { words: /\bllm|retr(y|ies)|timeout|token limit|max_tokens|rate limit|reliab|api errors?/i, categories: ['edge_cases', 'code_quality', 'correctness', 'other'] },
  rag: { words: /\brag\b|retriev|chunk|embedding|vector/i, categories: ['correctness', 'code_quality', 'other'] },
  guardrails: { words: /guardrail|safety|injection|moderation|refus/i, categories: ['edge_cases', 'correctness', 'other'] },
  not_run: { words: /\brun\b|execut|output|reproduc/i, categories: ['correctness', 'code_quality', 'other'] },
  order: { words: /execut|order|reproduc/i, categories: ['correctness', 'code_quality', 'other'] },
  tracebacks: { words: /\berrors?\b|traceback|runs? (cleanly|without)|output/i, categories: ['correctness', 'code_quality', 'edge_cases', 'other'] },
  split: { words: /split|validation|leak|evaluat|model/i, categories: ['correctness', 'other'] },
  leakage: { words: /leak|split before|preprocess|feature prep|pipeline|scal|encod/i, categories: ['correctness', 'code_quality', 'other'] },
  cv: { words: /cross.?validation|\bcv\b|validation|model/i, categories: ['correctness', 'other'] },
  random_state: { words: /reproduc|random/i, categories: ['correctness', 'code_quality', 'other'] },
  eda: { words: /\beda\b|explor|visuali[sz]/i, categories: ['insights', 'visuals', 'correctness', 'other'] },
  metrics: { words: /metric|evaluat|score/i, categories: ['correctness', 'insights', 'other'] },
  interpretation: { words: /interpret|insight|conclusion|explain|communicat/i, categories: ['insights', 'documentation', 'other'] },
};

/** The check ids a criterion is about (name first, description only when the name names no check topic). */
/**
 * The deduction headline. A wrong number is "Incorrect number", never "Vague" (final audit P3): when the reason says
 * a stated number does not match (54.5% stated, 60% in the data), a "vague" headline is replaced.
 */
export function headlineFor(lost: string, reason: string): string {
  const h = lost.trim();
  const wrongNumber = /\d[\d.,]*\s*%?[^.]{0,80}\b(?:but|while|whereas|instead of|not|actual(?:ly)?|the data (?:says|shows|gives)|should be|is really)\b[^.]{0,60}\d/i.test(reason) &&
    /\b(wrong|incorrect|does(?:n't| not) match|mismatch|contradict|off|not supported|actual)\b/i.test(reason);
  if (wrongNumber && (/^vague\b/i.test(h) || !h)) {
    const why = reason.split(/(?<=[.!?])\s+/).find((x) => /\d/.test(x) && /\b(wrong|incorrect|does(?:n't| not) match|mismatch|contradict|actual)\b/i.test(x)) ?? '';
    return `Incorrect number: ${why.replace(/^(?:Partial|Missing|Full)\s*:\s*/i, '').trim() || 'the number stated does not match the data.'}`;
  }
  return h;
}

/** The AI's note without the label it sometimes repeats ("Partially matches the task: Partially matches ..."). */
export const unprefixed = (note: string, label: string) => {
  let n = (note ?? '').trim();
  const re = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[:.\\-–]\\s*`, 'i');
  while (re.test(n)) n = n.replace(re, '');
  return n;
};

/** A criterion that judges results (correctness / accuracy: SQL results, Excel totals, dashboard KPI accuracy).
 *  Only these can disagree with a code check. Chart choice, readability, layout, insights, code structure and
 *  README may rightly get full marks on work whose numbers are wrong (final audit P1; Round 4: one rule on every engine). */
export function judgesResults(r: { name: string; description?: string; category?: string | null }): boolean {
  if (/readab|structure|document|comment|naming|style|README/i.test(r.name)) return false;
  return categoryFor(r.name, r.description ?? '', r.category) === 'correctness';
}

/**
 * Round 12D #7: a skill whose own description says it judges the method only, with a wrong output judged under
 * another skill ("Method only: … A wrong output is judged under Query correctness."). Full marks there with a wrong
 * output is the rubric working as written, not the AI disagreeing with code.
 */
export const METHOD_ONLY = /\bmethod only\b|\bwrong output is (?:judged|marked|scored) (?:under|in|elsewhere)\b|\boutput (?:is )?(?:judged|marked|scored) (?:under|in) (?:another|a separate|the)\b/i;
export const methodOnly = (r: { name: string; description?: string }) => METHOD_ONLY.test(`${r.description ?? ''}`);

export function criterionFamilies(r: { name: string; description?: string; category?: string | null }): string[] {
  const cat = categoryFor(r.name, r.description ?? '', r.category);
  const fits = (text: string) =>
    Object.entries(CHECK_FAMILIES)
      .filter(([, f]) => f.categories.includes(cat) && f.words.test(text))
      .map(([id]) => id);
  const byName = Object.entries(CHECK_FAMILIES).filter(([, f]) => f.words.test(r.name)).map(([id]) => id);
  return byName.length ? fits(r.name) : fits(r.description ?? '');
}

/** Notebook cell citations: {cell: "7"} (no sheet) → {file: "cell 7"}, so every check reads one shape. */
export function normalizeEvidence(e: Evidence): Evidence {
  // A SQL answer cited like a file ({file: "Q4", line_start: 3}) or as "question 4": it is question Q4 (audit P0-4).
  const asQuestion = (v: unknown) => String(v ?? '').match(/^\s*(?:q|question)\s*(\d+)\s*$/i)?.[1];
  if (e.question !== undefined) {
    const n = asQuestion(e.question);
    const { file: _f, ...rest } = e;
    const base = e.file !== undefined && asQuestion(e.file) ? rest : e;
    if (n) return { ...base, question: `Q${n}` };
    return base;
  }
  if (e.file !== undefined && asQuestion(e.file)) {
    const { file, ...rest } = e;
    return { ...rest, question: `Q${asQuestion(file)}` };
  }
  if (e.sheet === undefined && e.cell !== undefined) {
    const m = String(e.cell).match(/^\s*(?:cell\s*)?(\d+)\s*$/i);
    if (m) {
      const { cell: _cell, ...rest } = e;
      return { ...rest, file: `cell ${m[1]}` };
    }
  }
  return e;
}

/** Does a missing static check concern this criterion? Its check family (CHECK_FAMILIES), or a shared citation. */
function relatedMissing(r: { name: string; description?: string; category?: string | null }, evidence: Evidence[], missing: NonNullable<PostprocessInput['staticMissing']>) {
  const families = criterionFamilies(r);
  const text = `${r.name} ${r.description ?? ''}`.toLowerCase();
  return missing.filter(
    (m) =>
      (m.id && CHECK_FAMILIES[m.id] ? families.includes(m.id) : m.topics.some((t) => text.includes(t))) ||
      evidence.some((e) =>
        m.refs.some((x) => {
          if (x.cell !== undefined) return e.file === `cell ${x.cell}`;
          if (!x.file || x.file !== e.file) return false;
          if (x.line_start === undefined || e.line_start === undefined) return true;
          // Overlapping lines only: a citation elsewhere in the same file is about something else.
          return e.line_start <= (x.line_end ?? x.line_start) && (e.line_end ?? e.line_start) >= x.line_start;
        }),
      ) || (m.check !== undefined && evidence.some((e) => e.check !== undefined && normCheck(e.check) === m.check!.toLowerCase())),
  );
}

/** An AI flag that is only about a missing / unreachable deployed URL. */
export const isDeploymentFlag = (f: { detail: string }) => /\b(deploy(ed|ment)?|live (url|link|app|site|demo)|hosted|hosting)\b/i.test(f.detail);

const round2 = (n: number) => Math.round(n * 100) / 100;
const RANK: Record<Confidence, number> = { high: 2, medium: 1, low: 0 };
const lower = (a: Confidence, b: Confidence): Confidence => (RANK[a] <= RANK[b] ? a : b);
/** Any cut above this caps confidence at medium. */
const LIGHT_CUT = 0.05;
export const HEAVY_CUT = 0.3;

/** Why a citation is not valid, or null if it points at something the evaluator saw. */
export function evidenceProblem(e: Evidence, index: EvidenceIndex): string | null {
  const used = [e.file !== undefined, e.question !== undefined, e.sheet !== undefined || e.cell !== undefined, e.page !== undefined || e.visual !== undefined, e.sample !== undefined, e.check !== undefined].filter(Boolean).length;
  if (used === 0) return 'points at nothing';
  if (e.question !== undefined) return index.questions.includes(e.question) ? null : `question ${e.question} does not exist`;
  if (e.file !== undefined) {
    const last = index.files[e.file];
    if (last === undefined) return `file "${e.file}" is not in the submission`;
    const a = e.line_start ?? 1;
    const b = e.line_end ?? a;
    if (a < 1 || b < a || b > last) return `lines ${a}-${b} are outside ${e.file} (1-${last})`;
    return null;
  }
  if (e.sheet !== undefined || e.cell !== undefined) {
    if (!e.sheet || !index.sheets[e.sheet]) return `sheet "${e.sheet ?? ''}" does not exist`;
    if (e.cell !== undefined && !/^\$?[A-Z]{1,3}\$?\d{1,7}(:\$?[A-Z]{1,3}\$?\d{1,7})?$/.test(e.cell)) return `cell "${e.cell}" is not a cell address`;
    return null;
  }
  if (e.page !== undefined) return e.page >= 1 && e.page <= index.pages ? null : `page ${e.page} does not exist`;
  if (e.visual !== undefined) return 'a visual needs its page';
  if (e.sample !== undefined) return e.sample >= 1 && e.sample <= index.samples ? null : `sample ${e.sample} does not exist`;
  if (e.check !== undefined) return (index.checks ?? []).some((c) => c.toLowerCase() === normCheck(e.check!)) ? null : `check "${e.check}" does not exist`;
  return null;
}

/**
 * Round 9: one normalisation for every quote check. Small characters an AI copies differently do not count:
 * case, whitespace, quote marks, arrow forms (→ ⇒ -> =>), markdown marks (* _ # `) and the ellipsis.
 */
export function squashQuote(t: string): string {
  return t
    .toLowerCase()
    .replace(/->|=>|[→⇒➔➜⟶]/g, '>')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/[\s"'`“”‘’*_#]+/g, '');
}

/** The quote's pieces worth checking (split at "..." / "…"; pieces under 6 characters are ignored). */
const quotePieces = (quote: string) => quote.split(/\.{3}|…/).map(squashQuote).filter((p) => p.length >= 6);

/** "12| text" lines of a file or cell, as [line number, text]. */
function numberedLines(text: string): [number, string][] {
  return text
    .split('\n')
    .map((l) => [Number(l.match(/^\s*(\d+)\|/)?.[1]), l.replace(/^\s*\d+\|\s?/, '')] as [number, string])
    .filter(([n]) => Number.isFinite(n) && n > 0);
}

/** A quote that is not on the cited lines (±2) of a file or cell the evaluator saw. Short or "…"-only quotes pass. */
export function quoteMissing(e: Evidence, index: EvidenceIndex): boolean {
  if (!e.quote || e.file === undefined) return false;
  const text = index.lines?.[e.file];
  if (!text) return false;
  const a = Math.max(1, (e.line_start ?? 1) - 2);
  const b = (e.line_end ?? e.line_start ?? 1) + 2;
  const hay = squashQuote(numberedLines(text).filter(([n]) => n >= a && n <= b).map(([, t]) => t).join(' '));
  const pieces = quotePieces(e.quote);
  if (!pieces.length) return false;
  return !pieces.some((p) => hay.includes(p));
}

/** The smallest run of lines (up to 12) in this text that holds the piece, or null: the first line it ends on,
 * then the latest line it can start on. */
function findPiece(text: string, piece: string): { start: number; end: number } | null {
  const lines = numberedLines(text).map(([n, t]) => [n, squashQuote(t)] as [number, string]);
  for (let j = 0; j < lines.length; j++) {
    for (let i = j; i >= Math.max(0, j - 11); i--) {
      const joined = lines.slice(i, j + 1).map(([, t]) => t).join('');
      if (joined.includes(piece)) return { start: lines[i][0], end: lines[j][0] };
    }
  }
  return null;
}

/**
 * Round 9: the quote is right but the location is not (the AI cited cell 17:1, the text is on cell 17:5).
 * Look in the cited file or cell first, then in every other one; return the citation moved to where the quote
 * really is, or null when it is nowhere in the submission (then it stays an "AI claim not in the submission").
 */
export function relocateQuote(e: Evidence, index: EvidenceIndex): Evidence | null {
  if (!e.quote || e.file === undefined || !index.lines) return null;
  const pieces = quotePieces(e.quote);
  if (!pieces.length) return null;
  // The longest piece pins the place; every piece must be in that same file or cell.
  const key = [...pieces].sort((x, y) => y.length - x.length)[0];
  const order = [e.file, ...Object.keys(index.lines).filter((f) => f !== e.file)];
  for (const file of order) {
    const text = index.lines[file];
    if (!text) continue;
    const at = findPiece(text, key);
    if (!at) continue;
    const all = squashQuote(numberedLines(text).map(([, t]) => t).join(' '));
    if (!pieces.every((p) => all.includes(p))) continue;
    const { line_start: _a, line_end: _b, ...rest } = e;
    return { ...rest, file, line_start: at.start, ...(at.end !== at.start ? { line_end: at.end } : {}) };
  }
  return null;
}

const normCell = (c: string) => c.replace(/\$/g, '').toUpperCase();
const colNum = (ref: string) => ref.replace(/\d+$/, '').split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const rowNum = (ref: string) => Number(ref.replace(/^[A-Z]+/, ''));
/** Does "D2:D13" (or "D12") cover "D12"? */
function covers(range: string, cell: string) {
  const [a, b = a] = normCell(range).split(':');
  const c = normCell(cell);
  if (!/^[A-Z]+\d+$/.test(a) || !/^[A-Z]+\d+$/.test(b) || !/^[A-Z]+\d+$/.test(c)) return false;
  return colNum(c) >= Math.min(colNum(a), colNum(b)) && colNum(c) <= Math.max(colNum(a), colNum(b)) && rowNum(c) >= Math.min(rowNum(a), rowNum(b)) && rowNum(c) <= Math.max(rowNum(a), rowNum(b));
}

/** A cited check label, as the facts list shows it: "Total revenue 2024 (expected 11585000) ✗" → "total revenue 2024". */
function normCheck(label: string): string {
  return label.replace(/\s*\(expected[^)]*\)/i, '').replace(/[\s✓✗⚠:.]+$/u, '').trim().toLowerCase();
}

/** What the code check found wrong in this citation, if anything. */
function failedFor(e: Evidence, qs: Record<string, string>, refs: Record<string, string>): { ref: string; why: string }[] {
  const out: { ref: string; why: string }[] = [];
  if (e.question !== undefined && qs[e.question] && qs[e.question] !== 'match') out.push({ ref: e.question, why: 'does not match the expected output' });
  if (e.check !== undefined) {
    const k = Object.keys(refs).find((r) => r.toLowerCase() === `check:${normCheck(e.check!)}`);
    if (k) out.push({ ref: e.check, why: refs[k] });
  }
  if (e.visual) {
    // Dashboards: "kpi:Total revenue 2024" → the cited visual is that KPI (its label words appear in the visual's name)
    for (const [k, why] of Object.entries(refs)) {
      if (k.startsWith('kpi:') && labelOverlap(k.slice(4), e.visual) >= 0.6) out.push({ ref: `${k.slice(4)} (page ${e.page})`, why });
    }
  }
  if (e.sheet && e.cell) {
    for (const [k, why] of Object.entries(refs)) {
      if (!k.startsWith('cell:')) continue;
      const [sheet, cell] = k.slice(5).replace(/^'(.*)'!/, '$1!').split(/!(?=[^!]*$)/);
      if (sheet.toLowerCase() === e.sheet.toLowerCase() && covers(e.cell, cell)) out.push({ ref: `${sheet}!${cell}`, why });
    }
  }
  return out;
}

/**
 * The AI calling a model ID, API, library, function or version invalid / non-existent. Its knowledge has a cutoff,
 * so such a claim is only trusted when the work itself shows an error.
 */
const NAME_TERMS = '(model(?: id| name)?|api|library|package|module|function|method|version|endpoint|sdk)';
const DOUBT_TERMS = "(invalid|not valid|non-?existent|does not exist|doesn't exist|may not exist|might not exist|not (?:a )?(?:real|valid|known)|no such|unrecogni[sz]ed|isn't (?:a )?(?:real|valid)|made[- ]up|fictional)";
export const UNKNOWN_NAME_CLAIM = new RegExp(`\\b${DOUBT_TERMS}\\b[^.;]{0,50}\\b${NAME_TERMS}\\b|\\b${NAME_TERMS}\\b[^.;]{0,50}\\b${DOUBT_TERMS}|\\bunknown ${NAME_TERMS}\\b`, 'i');
const ERROR_SHOWN = /\b(traceback|exception|error (?:message|output|was raised)|raised|threw|stack trace|failed with|returned an error|the output shows)\b/i;

/**
 * The rubric level the final marks fall in (code decides, so the label always matches the number):
 * 0 → the lowest level; otherwise the highest level whose marks are at or below the given marks,
 * never a 0-mark level for marks above 0 (0.5 of 2 is "Partial", not "Missing").
 */
export function levelFor(marks: number, levels?: { label: string; marks: number }[] | null): string | undefined {
  if (!levels?.length) return undefined;
  const desc = [...levels].sort((a, b) => b.marks - a.marks);
  if (marks <= 0) return desc[desc.length - 1].label;
  const nonZero = desc.filter((l) => l.marks > 0);
  return (nonZero.find((l) => marks >= l.marks) ?? nonZero[nonZero.length - 1] ?? desc[0]).label;
}

/** Starts the reason with its level ("Partial: …"), replacing a different level name the AI may have used. */
export function withLevel(reason: string, level: string | undefined, levels?: { label: string }[] | null): string {
  if (!level) return reason;
  const labels = (levels ?? []).map((l) => l.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const lead = labels.length ? new RegExp(`^\\s*(?:${labels.join('|')})\\s*(?:level)?\\s*[:\\-–·]\\s*`, 'i') : null;
  const rest = lead ? reason.replace(lead, '') : reason;
  return `${level}: ${rest}`;
}

/** Round 13 #9c: rubric rows about charts / plots / visuals. */
const CHART_CRITERION = /\b(charts?|plots?|graphs?|figures?|visuali[sz]\w*|bar chart|histogram)\b/i;

export function postprocess(input: PostprocessInput): StoredResult {
  const { rubric, index } = input;
  // Round 14 A5: SQL questions left blank are "Not answered": no credit anywhere (capForWork), never off-topic or
  // suspicious on their own. When an answered query ran on the assignment's tables, the work is on topic.
  const blank = input.work?.blank;
  const ranOnTables = !!blank?.labels.length && Object.entries(input.questionStatus ?? {}).some(([q, st]) => !blank.labels.includes(q) && (st === 'match' || st === 'mismatch'));
  // Round 14.1: every written query has a code result (it ran and was compared), so blanks are the only gap.
  const answeredChecked = !!blank?.labels.length && Object.entries(input.questionStatus ?? {}).filter(([q]) => !blank.labels.includes(q)).length > 0
    && Object.entries(input.questionStatus ?? {}).every(([q, st]) => blank.labels.includes(q) || st === 'match' || st === 'mismatch');
  const ai: AiEvaluation = ranOnTables
    ? {
        ...input.ai,
        relevance: input.ai.relevance === 'off_topic' || input.ai.relevance === 'partial' ? 'relevant' : input.ai.relevance,
        flags: input.ai.flags.filter((f) => !(f.type === 'suspicious' && /blank|unanswered|not answered|no answer|left empty|empty answer|missing (?:answer|quer)/i.test(f.detail))),
      }
    : input.ai;
  // Deployment optional: the AI may suggest it in improvements, but it is never a flag.
  // Relevance is decided by the relevance field (code adds its own flag), so the AI's not_relevant flag would be a duplicate.
  // Missing parts are not a flag either: they lose marks, show as "missing" in the requirements, and a largely
  // missing task is relevance "partial". (A required deployment that is missing is flagged by code.)
  const aiFlags = (input.deploymentRequired ? ai.flags : ai.flags.filter((f) => !isDeploymentFlag(f)))
    .filter((f) => f.type !== 'not_relevant' && f.type !== 'incomplete')
    // Round 4: code already flags another dataset ("Different dataset"); the AI's own "suspicious: figures from a
    // different dataset" would be a second, differently worded flag for the same thing.
    .filter((f) => !(input.work?.differentDataset && f.type === 'suspicious' && /dataset|figures|data (?:set|source)|\d+\s*[–-]?\s*\d*\s*[×x]\b|times/i.test(f.detail)));
  const flags: Flag[] = [...aiFlags.map((f) => ({ type: f.type, detail: f.detail, source: 'ai' as const })), ...(input.codeFlags ?? [])];
  const confidenceReasons: string[] = [];
  const qs = input.questionStatus ?? {};
  const staticDoubts: string[] = [];
  const unknownNameDoubts: string[] = [];
  const cappedNames: string[] = [];
  const unreadableCapped: string[] = [];
  const samplesCapped: string[] = [];
  const blankChartRows: string[] = [];

  const unreadable = ai.flags.some((f) => f.type === 'unreadable');
  // Nothing confirmed: a dashboard with value checks where the cross-check matched none of them.
  const nothingRead = !!input.vision && input.vision.crossChecked > 0 && (input.vision.matched ?? 0) === 0;
  const unreadableDetail = ai.flags.filter((f) => f.type === 'unreadable').map((f) => f.detail).join(' ');
  const work: WorkFacts | undefined = unreadable
    ? { ...(input.work ?? emptyWork()), unreadable: nothingRead ? 'nothing' : 'partly', unreadableRefs: partRefs(unreadableDetail), unreadableDetail }
    : input.work;
  const criteria: FinalCriterion[] = rubric.map((r) => {
    const got = ai.criteria.find((c) => c.criterion_id === r.id);
    if (!got) {
      flags.push({ type: 'missing_criterion', detail: `The AI did not mark "${r.name}".`, source: 'code' });
      return { criterion_id: r.id, name: r.name, marks: 0, max_marks: r.max_marks, reason: 'Not marked by the AI. Faculty must mark this criterion.', evidence: [], confidence: 'low', notes: ['missing from the AI answer'] };
    }
    const notes: string[] = [];
    let marks = Number.isFinite(got.marks) ? got.marks : 0;
    const clamped = Math.min(Math.max(marks, 0), r.max_marks);
    if (clamped !== marks) notes.push(`marks clamped from ${marks} to ${clamped}`);
    marks = round2(clamped);
    const beforeCap = marks;
    // Round 5 P0-1: the AI says this mistake is "marked under <Formulas>": the no-formulas cap belongs to that criterion,
    // so it is not taken here a second time.
    const ownedElsewhere = work?.noFormulas && !FORMULA_CRITERION.test(r.name) && markedUnder(`${got.reason} ${got.lost_because ?? ''}`, rubric).some((n) => FORMULA_CRITERION.test(n));
    marks = capForWork(r, marks, ownedElsewhere ? { ...work, noFormulas: false } : work, notes, work?.unreadable ? dependsOnUnreadable(r, got, work) : undefined);
    const capped = marks < beforeCap;
    const kept: Evidence[] = [];
    const removed: string[] = [];
    const misquoted: string[] = [];
    for (const raw of got.evidence) {
      const e = normalizeEvidence(raw);
      const problem = evidenceProblem(e, index);
      if (problem) removed.push(problem);
      else if (quoteMissing(e, index)) {
        // Round 9: the right text at the wrong line (or in another cell/file) is moved there quietly, no flag.
        const moved = relocateQuote(e, index);
        if (moved) {
          console.info(`[postprocess] "${r.name}": quote moved from ${e.file}:${e.line_start ?? 1} to ${moved.file}:${moved.line_start}`);
          kept.push(moved);
          continue;
        }
        // The quoted text is nowhere in the submission: keep the citation, drop the made-up quote, flag it.
        misquoted.push(`${e.file}:${e.line_start ?? 1}`);
        const { quote: _q, ...rest } = e;
        kept.push(rest);
      } else kept.push(e);
    }
    let confidence = got.confidence;
    // Grounding (audit P0-4): claims about the work must be in the work.
    const ungrounded = [
      ...misquoted.map((at) => `the quote cited at ${at} is not on those lines`),
      ...(input.sqlFacts ? ungroundedSqlClaims(got.reason, input.sqlFacts.answers, input.sqlFacts.tables, input.sqlFacts.columns) : []),
    ];
    if (ungrounded.length) {
      notes.push(`AI claim not in the submission: ${ungrounded.join('; ')}`.slice(0, 400));
      confidence = 'low';
      flags.push({ type: 'ungrounded_claim', detail: `AI claim not in the submission: "${r.name}": ${ungrounded.join('; ')}.`.slice(0, 500), source: 'code' });
    }
    if (removed.length) {
      // Round 6 P0: internal bookkeeping, for the server log only (faculty saw "check … does not exist").
      console.info(`[postprocess] "${r.name}": ${removed.length} evidence ${removed.length === 1 ? 'item' : 'items'} removed (${removed.join('; ')})`);
      confidence = 'low';
    }
    if (kept.length === 0 && confidence !== 'low') {
      notes.push('no valid evidence');
      confidence = 'low';
    }
    // Full marks while citing a question the code check found wrong: the AI and the code disagree. Only for criteria that
    // judge results (final audit P1): readability, structure or documentation may rightly get full marks for a wrong query.
    // Round 12D #7: a method-only skill is not compared with output checks (its rubric sends a wrong output elsewhere).
    // Round 14 A1: outside SQL, a value wrong only because of a root cause another skill already lost marks for
    // ("same root cause as <skill>") is not a disagreement (one root cause, one deduction).
    const rootElsewhere = !input.questionStatus && /same root cause as/i.test(`${got.reason} ${got.lost_because ?? ''}`) && ai.criteria.some((o) => o.criterion_id !== r.id && o.marks < o.max_marks);
    const wrong = judgesResults(r) && !methodOnly(r) && !rootElsewhere ? kept.flatMap((e) => failedFor(e, qs, input.failedRefs ?? {})) : [];
    if (marks === r.max_marks && wrong.length) {
      const list = [...new Set(wrong.map((w) => w.ref))].join(', ');
      notes.push(`full marks, but the code check found ${list} wrong`);
      confidence = 'low';
      const why = [...new Set(wrong.map((w) => w.why))].join('; ');
      flags.push({ type: 'ai_code_disagree', detail: `AI and code check disagree: "${r.name}" got full marks, but ${list}: ${why}.`, source: 'code' });
    }
    // Full marks where a static check says something is missing: heuristic, so only medium confidence (no flag).
    if (marks === r.max_marks && input.staticMissing?.length) {
      const rel = relatedMissing(r, kept, input.staticMissing);
      if (rel.length) {
        notes.push(`full marks, but code checks found: ${rel.map((m) => `${m.label} (${m.detail})`).join('; ')}`.slice(0, 400));
        confidence = lower(confidence, 'medium');
        staticDoubts.push(r.name);
      }
    }
    // "The model id looks invalid": the AI may simply not know a newer name. Trust it only if the work shows an error.
    if (marks < r.max_marks && UNKNOWN_NAME_CLAIM.test(got.reason) && !input.runtimeErrors && !ERROR_SHOWN.test(got.reason)) {
      notes.push("the AI called a name invalid or unknown, but nothing in the work shows an error (the AI's knowledge has a cutoff): check this mark");
      confidence = 'low';
      unknownNameDoubts.push(r.name);
    }
    // Round 14.1: blanks alone never send the work to a closer look when every written query was run and checked.
    const capNote = capped ? notes.find((n) => n.startsWith('capped by code'))?.split(': ').slice(1).join(': ') ?? '' : '';
    const blankCapOnly = capped && BLANK_CAP_WHY.test(capNote) && answeredChecked;
    if (capped && !blankCapOnly) {
      confidence = lower(confidence, 'medium');
      cappedNames.push(r.name);
      if (notes.some((n) => /could not be read/.test(n))) unreadableCapped.push(r.name);
    }
    // The student reads why the marks are lower than the AI's words suggest.
    const capWhy = capped ? notes.find((n) => n.startsWith('capped by code'))?.split(': ').slice(1).join(': ') : '';
    const body0 = capped ? `${got.reason} Marks capped at ${marks} of ${r.max_marks}: ${capWhy}.` : got.reason;
    // Round 12D #5: without the PDF, no claim that the samples were checked or show the app working.
    const sampleRow = SAMPLE_CRITERION.test(`${r.name} ${r.description ?? ''}`);
    const body = input.samplesUnchecked && sampleRow && !/could not be checked because the source PDF/i.test(body0)
      ? `${hedgeSampleClaims(body0)} ${samplesUncheckedLine(input.sampleFacts?.count, input.sampleFacts?.cited)}`
      : // Round 13 #5: with the PDF, say what the comparison was (AI-read) and that the app itself was not run.
        input.samplesWithPdf && sampleRow && !body0.includes(SAMPLES_WITH_PDF_LINE)
        ? `${body0} ${SAMPLES_WITH_PDF_LINE}`
        : body0;
    const level = levelFor(marks, r.levels);
    const reason = withLevel(body, level, r.levels);
    // The headline of a deduction (audit P1-9): the AI's own "lost because", or the code cap that took the marks.
    // Round 5 P1-6: sample answers nobody could check against the PDF are never "high".
    if (input.samplesUnchecked && SAMPLE_CRITERION.test(`${r.name} ${r.description ?? ''}`)) {
      confidence = lower(confidence, 'medium');
      notes.push(SAMPLES_UNCHECKED);
      samplesCapped.push(r.name);
    }
    // Round 13 #9c: a chart skill whose saved image is blank is never high confidence (a closer look); marks unchanged.
    if (input.blankCharts && CHART_CRITERION.test(`${r.name} ${r.description ?? ''}`)) {
      confidence = lower(confidence, 'medium');
      notes.push(`a saved chart image is missing or blank (${input.blankCharts}): check this skill`.slice(0, 300));
      blankChartRows.push(r.name);
    }
    const lostBecause = marks >= r.max_marks ? '' : capped && capWhy ? (BLANK_CAP_WHY.test(capWhy) ? `${capWhy}.` : `Marks capped by code: ${capWhy}.`) : headlineFor(got.lost_because ?? '', got.reason);
    return { criterion_id: r.id, name: r.name, marks, max_marks: r.max_marks, reason, lost_because: lostBecause, evidence: kept, confidence, notes, ...(level ? { level } : {}), ...(capped ? { ai_marks: beforeCap } : {}) };
  });
  // One mistake, one deduction (audit P1-11): two criteria losing marks for the same wrong SQL question, and the
  // second one does not say "same root cause as …" → a possible double deduction for the faculty to check.
  for (const d of doubleDeductions(criteria, qs)) {
    const c = criteria.find((x) => x.criterion_id === d.criterion_id)!;
    c.notes.push(`possible double deduction: ${d.question} also lost marks under "${d.owner}", and this reason does not say "same root cause as ${d.owner}"`);
    c.confidence = lower(c.confidence, 'medium');
    if (!confidenceReasons.includes('a possible double deduction')) confidenceReasons.push('a possible double deduction');
  }
  if (unknownNameDoubts.length) confidenceReasons.push(`the AI doubted a name it may not know in ${unknownNameDoubts.map((n) => `"${n}"`).join(', ')}`);
  for (const c of ai.criteria) {
    if (!rubric.some((r) => r.id === c.criterion_id)) flags.push({ type: 'other', detail: `The AI marked an unknown criterion (${c.criterion_id}); ignored.`, source: 'code' });
  }

  // Off-topic work earns nothing from generic criteria (README, structure, secrets). The AI's own marks stay with
  // each criterion, so faculty can bring them back ("Show AI's marks anyway").
  const offTopic = ai.relevance === 'off_topic';
  const note = ai.relevance_note.trim();
  if (offTopic) {
    for (const c of criteria) {
      const levels = rubric.find((r) => r.id === c.criterion_id)?.levels;
      c.ai_marks = c.marks;
      c.ai_reason = c.reason;
      c.marks = 0;
      c.level = levelFor(0, levels);
      c.reason = withLevel(`This submission doesn't match the assignment.${note ? ` ${note}` : ''}`, c.level, levels);
      c.lost_because = c.max_marks > 0 ? "This submission doesn't match the assignment." : '';
      c.confidence = 'low';
      c.notes.push(`set to 0 by code: off-topic submission (the AI gave ${c.ai_marks})`);
    }
  }
  // Round 3 P1-7: another dataset. Nothing it computes can be checked against the assignment, so correctness
  // criteria get 0 (the AI's marks kept for faculty); every other criterion is marked as usual.
  const otherData = !offTopic ? input.work?.differentDataset : undefined;
  if (otherData) {
    for (const c of criteria) {
      const r = rubric.find((x) => x.id === c.criterion_id);
      if (!r || categoryFor(r.name, r.description ?? '', r.category) !== 'correctness') continue;
      c.ai_marks = c.marks;
      c.ai_reason = c.reason;
      c.marks = 0;
      c.level = levelFor(0, r.levels);
      const what = input.work?.differentDatasetIn === 'dashboard' ? 'dashboard' : 'workbook';
      c.reason = withLevel(`The ${what} uses a different dataset (${otherData}), so its results can't be checked against the assignment.`, c.level, r.levels);
      c.lost_because = c.max_marks > 0 ? `The ${what} uses a different dataset (${otherData}).` : '';
      c.confidence = 'low';
      c.notes.push(`set to 0 by code: different dataset (the AI gave ${c.ai_marks})`);
    }
  }
  // Required features: keep only citations to things the evaluator saw.
  // Round 7: a requirement that asks for a formula or function (SUMIFS, COUNTIFS, a pivot…) is at most "partly" met
  // when code found no formulas in the workbook: typed values may look like an answer, but not the method asked for.
  const asksForFormula = /\b(?:formula|function|sumifs?|countifs?|averageifs?|[vx]lookup|index|match|sumproduct|pivot)/i
  const requirements = (ai.requirements ?? []).map((q) => ({
    requirement: q.requirement,
    status: (q.status === 'found' && input.work?.noFormulas && asksForFormula.test(q.requirement) ? 'partly' : q.status) as 'found' | 'missing' | 'partly',
    evidence: q.evidence.map(normalizeEvidence).filter((e) => !evidenceProblem(e, index)),
  }));

  const total = round2(criteria.reduce((n, c) => n + c.marks, 0));
  const maxTotal = round2(rubric.reduce((n, r) => n + r.max_marks, 0));
  const pct = Math.min(100, Math.max(0, input.latePenaltyPct));
  const penalty = round2((total * pct) / 100);

  let confidence: Confidence = ai.confidence;
  if (offTopic) {
    confidence = 'low';
    confidenceReasons.push("the work doesn't match the assignment");
    flags.push({ type: 'off_topic', detail: `Off-topic submission: ${unprefixed(note, 'Off-topic submission') || "the work doesn't match the assignment"}`, source: 'code' });
  } else if (ai.relevance === 'partial') {
    flags.push({ type: 'partial_match', detail: `Partially matches the task: ${unprefixed(note, 'Partially matches the task') || 'parts of the work belong to a different task'}`, source: 'code' });
  }
  // Round 14.2 #1: outputs that match, but whose answers the AI found typed in (no credit): a closer look, not "correct".
  if (input.questionStatus) {
    const typedQs = typedInMatches(criteria, Object.entries(input.questionStatus).map(([label, status]) => ({ label, status })));
    if (typedQs.length && !flags.some((f) => f.type === 'hardcoded_output' && f.detail.startsWith(TYPED_IN_PREFIX))) flags.push(typedInFlag(typedQs));
  }
  if (input.fallbackUsed) {
    confidence = 'low';
    confidenceReasons.push('a fallback model answered');
    flags.push({ type: 'ai_fallback', detail: 'The main AI model declined, and a fallback model produced this draft.', source: 'code' });
  }
  if (input.cutRatio > HEAVY_CUT) {
    confidence = 'low';
    confidenceReasons.push(`${Math.round(input.cutRatio * 100)}% of the submission did not fit the evaluator's budget`);
  } else if (input.cutRatio > LIGHT_CUT && confidence === 'high') {
    // Some of the work was not read: the AI may have missed something, so never "high".
    confidence = 'medium';
    confidenceReasons.push(`${Math.round(input.cutRatio * 100)}% of the submission did not fit the evaluator's budget`);
  }
  // A partial match is marked normally, so it caps confidence at medium instead of making it low.
  if (flags.some((f) => f.type !== 'partial_match') && confidence !== 'low') {
    confidence = 'low';
    confidenceReasons.push('flagged for faculty');
  }
  if (ai.relevance === 'partial' && confidence === 'high') {
    confidence = 'medium';
    confidenceReasons.push('the work only partly matches the task');
  }
  if (input.vision && confidence === 'high') {
    const { crossChecked, allMatch } = input.vision;
    if (!crossChecked || !allMatch) {
      confidence = 'medium';
      confidenceReasons.push(
        !crossChecked ? 'read by AI vision; no code check confirms the numbers' : 'read by AI vision; not every KPI matches the values computed from the dataset',
      );
    }
  }
  // Round 2 P1: the unreadable flag says what could not be read and which criteria the cap touched.
  if (work?.unreadable) {
    const tail = unreadableCapped.length
      ? ` Capped: ${unreadableCapped.map((n) => `"${n}"`).join(', ')} (they rest on this part).`
      : ' No marks capped: no criterion rests on this part.';
    for (const f of flags) if (f.type === 'unreadable' && !f.detail.includes(tail.trim())) f.detail = `${f.detail}${tail}`;
  }
  if (cappedNames.length && confidence === 'high') {
    confidence = 'medium';
    confidenceReasons.push(`code capped ${cappedNames.map((n) => `"${n}"`).join(', ')}`);
  }
  if (input.work?.notebookNotRun && confidence === 'high') {
    confidence = 'medium';
    confidenceReasons.push('the notebook was not run');
  }
  if (input.work?.tracebacks && confidence === 'high') {
    confidence = 'medium';
    confidenceReasons.push(`${input.work.tracebacks} ${input.work.tracebacks === 1 ? 'cell' : 'cells'} failed with an error`);
  }
  if (input.work?.outOfOrder && confidence === 'high') {
    confidence = 'medium';
    confidenceReasons.push('cells ran out of order, so the saved outputs may not come from the code as written');
  }
  if (blankChartRows.length && confidence === 'high') {
    confidence = 'medium';
    confidenceReasons.push(`a saved chart image is missing or blank, so ${blankChartRows.map((n) => `"${n}"`).join(', ')} needs a closer look`);
  }
  if (samplesCapped.length && confidence === 'high') {
    confidence = 'medium';
    confidenceReasons.push(SAMPLES_UNCHECKED_REASON);
  }
  if (staticDoubts.length && confidence === 'high') {
    confidence = 'medium';
    confidenceReasons.push(`full marks on ${staticDoubts.map((n) => `"${n}"`).join(', ')} although a code check found something missing`);
  }
  const lowCriteria = criteria.filter((c) => c.confidence === 'low').length;
  if (lowCriteria) {
    confidence = lower(confidence, 'medium');
    confidenceReasons.push(`${lowCriteria} ${lowCriteria === 1 ? 'criterion has' : 'criteria have'} low confidence`);
  }

  const out: StoredResult = {
    relevant: !offTopic,
    relevance: ai.relevance,
    relevance_note: ai.relevance_note,
    requirements,
    criteria,
    total,
    max_total: maxTotal,
    penalty_pct: pct,
    penalty_applied: penalty,
    total_after_penalty: round2(total - penalty),
    // Round 12D #5: unchecked samples: the praise may not claim they were verified ("a correct refusal").
    strengths: input.samplesUnchecked ? ai.strengths.map(hedgeSampleClaims) : ai.strengths,
    improvements: ai.improvements,
    ...(input.samplesUnchecked ? { samples_unchecked: true } : {}),
    confidence,
    ai_confidence: ai.confidence,
    confidence_reasons: confidenceReasons,
    flags,
    badge: input.engineRan ? 'verified' : 'ai_read',
    auto_release_ok: confidence === 'high' && flags.length === 0,
    ai_total_reported: ai.total,
  };
  // Round 13 #5: GenAI samples: every field says the same (no PDF → nothing claims they were checked or show the app
  // working; with the PDF → still no claim that the app was run). Words only: marks and confidence stay as above.
  if (input.samplesUnchecked || input.samplesWithPdf) return hedgeResultText(out, !!input.samplesUnchecked);
  return out;
}

/**
 * Criteria that lose marks citing the same wrong SQL question: the first (rubric order) owns the mistake; a later one
 * must say "same root cause as <owner>". Returns the later ones that don't. Pure, unit-tested.
 */
export function doubleDeductions(criteria: { criterion_id: string; name: string; marks: number; max_marks: number; reason: string; evidence: Evidence[] }[], qs: Record<string, string>) {
  const out: { criterion_id: string; question: string; owner: string }[] = [];
  const owners = new Map<string, string>();
  for (const c of criteria) {
    if (c.marks >= c.max_marks) continue;
    const wrong = [...new Set(c.evidence.map((e) => e.question).filter((q): q is string => !!q && !!qs[q] && qs[q] !== 'match'))];
    for (const q of wrong) {
      const owner = owners.get(q);
      if (!owner) owners.set(q, c.name);
      else if (!/same root cause/i.test(c.reason)) out.push({ criterion_id: c.criterion_id, question: q, owner });
    }
  }
  return out;
}
