/**
 * Round 12D #6: a code check's name must agree with its result. Stored names such as ".env committed" read as a
 * finding even when the check passed ("no .env file committed"), so a chip said the opposite of its evidence. Names
 * are shown from the check's state: "No .env file committed" / ".env file committed" / "Environment file check".
 * Absence of evidence is never "passed": a check that found nothing to look at reads "Could not verify".
 * Display only: stored results, marks and the facts the AI read are unchanged. One place for faculty and students.
 */

export interface CheckLike {
  id?: string;
  label: string;
  status: string;
  detail?: string;
}

/** Names that state a problem: on a pass they need "No …" (or a neutral name otherwise). */
const POLARITY: Record<string, { pass: string; problem: string; neutral: string }> = {
  '.env committed': { pass: 'No .env file committed', problem: '.env file committed', neutral: 'Environment file check' },
  // Round 14 A2: a pattern check that found nothing has not proved there is no leakage.
  'data leakage': { pass: 'No leakage pattern found by this check', problem: 'Possible data leakage', neutral: 'Data leakage check' },
  // Round 14 A2: run order only; never read as "the outputs are right".
  'execution order': { pass: 'Run order: top to bottom', problem: 'Cells ran out of order', neutral: 'Execution order check' },
  'errors in outputs': { pass: 'No errors in outputs', problem: 'Errors in outputs', neutral: 'Errors in outputs check' },
  'typed numbers': { pass: 'No typed numbers in formula columns', problem: 'Typed numbers in formula columns', neutral: 'Typed numbers check' },
  'error cells': { pass: 'No error cells', problem: 'Error cells', neutral: 'Error cells check' },
  'hardcoded numbers': { pass: 'No hardcoded numbers in formulas', problem: 'Hardcoded numbers in formulas', neutral: 'Hardcoded numbers check' },
  'external links': { pass: 'No links to other workbooks', problem: 'Links to other workbooks', neutral: 'External links check' },
  'prompt injection': { pass: 'No hidden instructions found', problem: 'Possible hidden instructions', neutral: 'Hidden instructions check' },
  'secrets': { pass: 'No secrets found', problem: 'Possible secret found — value hidden', neutral: 'Secrets check' },
  'hardcoded output': { pass: 'Answers read from the tables', problem: 'Answer entered manually', neutral: 'Hardcoded output check' },
  'missing files': { pass: 'No files missing', problem: 'Files missing', neutral: 'Required files check' },
  // Round 13 #9c
  'chart images': { pass: 'Chart images saved', problem: 'Chart image missing or blank', neutral: 'Chart image check' },
};

/** A "pass" whose detail only says nothing was found to look at: not a pass. */
const NOTHING_TO_CHECK = /^(?:no fit before the split found|nothing to check|no (?:formulas|outputs|cells) to check)\b/i;

const PASS = ['pass', 'ok', 'passed'];
const PROBLEM = ['fail', 'warn', 'failed', 'warning'];

/** The state a check is shown with: pass / fail / warn / unverified (could not verify) / skipped (not checked) / na. */
export function presentStatus(c: CheckLike): string {
  if (PASS.includes(c.status) && c.detail && NOTHING_TO_CHECK.test(c.detail.trim())) return 'unverified';
  return c.status;
}

/** The name a check is shown with, agreeing with its state. Unknown names come back as stored. */
export function presentLabel(c: CheckLike): string {
  const p = POLARITY[c.label.trim().toLowerCase()];
  if (!p) return c.label;
  const st = presentStatus(c);
  if (PASS.includes(st)) return p.pass;
  if (PROBLEM.includes(st)) return p.problem;
  return p.neutral;
}

export function presentCheck<T extends CheckLike>(c: T): T {
  return { ...c, label: presentLabel(c), status: presentStatus(c) };
}

/**
 * Evidence that cites a check by name ({ check: ".env committed" }) shows the same name as the check itself. Checks
 * are looked up by their stored label; a check no list knows keeps its name unless the name alone is ambiguous
 * (then the neutral name).
 */
export function presentEvidenceChecks<T extends { check?: string }>(evidence: T[] | undefined, checks: CheckLike[], opts: { lostMarks?: boolean } = {}): T[] {
  if (!Array.isArray(evidence)) return evidence as unknown as T[];
  const byLabel = new Map(checks.map((c) => [c.label.trim().toLowerCase(), c]));
  return evidence.map((e) => {
    if (!e || typeof e.check !== 'string') return e;
    const key = e.check.trim().toLowerCase();
    const c = byLabel.get(key);
    // Round 14 A2: a skill that lost marks never shows a passing check's name (e.g. "No leakage pattern found" under
    // a leakage deduction): the chip names the check neutrally.
    if (c && opts.lostMarks && PASS.includes(presentStatus(c))) return { ...e, check: POLARITY[key]?.neutral ?? `${c.label} check` };
    if (c) return { ...e, check: presentLabel(c) };
    const p = POLARITY[key];
    return p ? { ...e, check: p.neutral } : e;
  });
}

/**
 * Round 13.3: every chip in a result that cites a check, named from the check's result: the skills' evidence AND the
 * requirements' evidence (those went out with the stored, failing-sounding name: ".env committed" on a clean repo).
 * Display only, at read time, for old stored results too; nothing is regraded.
 */
export function presentResultChecks<T>(result: T, checks: unknown): T {
  const r = result as { criteria?: { evidence?: { check?: string }[]; marks?: number; max_marks?: number }[]; requirements?: { evidence?: { check?: string }[]; status?: string }[] } | null;
  if (!r || typeof r !== 'object') return result;
  const list = allChecks(checks);
  const lost = (x: { marks?: number; max_marks?: number; status?: string }) => (typeof x.marks === 'number' && typeof x.max_marks === 'number' && x.marks < x.max_marks) || x.status === 'missing';
  const fix = <X extends { evidence?: { check?: string }[]; marks?: number; max_marks?: number; status?: string }>(xs: X[] | undefined) =>
    Array.isArray(xs) ? xs.map((x) => (x && Array.isArray(x.evidence) ? { ...x, evidence: uniqueEvidence(presentEvidenceChecks(x.evidence, list, { lostMarks: lost(x) })) } : x)) : xs;
  return { ...r, ...(r.criteria ? { criteria: fix(r.criteria) } : {}), ...(r.requirements ? { requirements: fix(r.requirements) } : {}) } as T;
}

/**
 * Round 14 B6: one chip per place. Evidence that points at the same place (file and lines, question, sheet and cell,
 * page and visual, sample, check) is shown once; the first quote is kept (or the later one when the first has none).
 * Different places are never merged. Display only.
 */
export function uniqueEvidence<T>(evidence: T[]): T[] {
  if (!Array.isArray(evidence)) return evidence;
  const norm = (v: unknown) => (v === undefined || v === null ? '' : String(v).trim().toLowerCase());
  const keyOf = (e: any) =>
    ['file', 'line', 'line_start', 'line_end', 'cell', 'question', 'sheet', 'page', 'visual', 'sample', 'check'].map((k) => norm(e?.[k])).join('|');
  const out: T[] = [];
  const at = new Map<string, number>();
  for (const e of evidence) {
    if (!e || typeof e !== 'object') {
      out.push(e);
      continue;
    }
    const k = keyOf(e);
    const i = at.get(k);
    if (i === undefined) {
      at.set(k, out.length);
      out.push(e);
    } else if (!(out[i] as any).quote && (e as any).quote) out[i] = { ...(out[i] as any), quote: (e as any).quote };
  }
  return out;
}

/** Every check a result can cite (Excel, static, safety), from the evidence bundle's checks. */
export function allChecks(checks: any): CheckLike[] {
  return [
    ...((checks?.excel?.checks ?? []) as CheckLike[]),
    ...((checks?.static?.checks ?? []) as CheckLike[]),
  ].filter((c) => c && typeof c.label === 'string');
}
