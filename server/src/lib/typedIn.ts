/**
 * Round 14.2 #1: SQL questions whose output matches the expected one, but whose answer the AI did not credit because
 * it looks typed in (e.g. the expected customer names written into WHERE). Code only sees "output matches"; the AI's
 * reason says why there was no credit. This reads both and names those questions, so no surface says "correct"
 * with a green tick while the marks say otherwise. Pure: used by postprocess (flag), the queue (read time, for
 * results stored before this) and the faculty and student views. Marks are never changed here.
 */
const TYPED = /\btyped[- ]?in\b|\bhard[- ]?cod(?:e|es|ed|ing)\b|\bliteral (?:values?|names?|ids?|strings?|lists?)\b|\b(?:types?|typed|typing|writes?|wrote|lists?|listed|listing) (?:out )?(?:the )?(?:expected |answer )?(?:answers?|values?|names?|ids?|customers?|results?)\b(?:[^.;]{0,40}\b(?:into|in) (?:the )?(?:WHERE|IN|filter|query))?/i;

type Crit = { marks?: number; max_marks?: number; reason?: string; lost_because?: string };
type Q = { label: string; status: string; hardcoded?: boolean };

const order = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

export function typedInMatches(criteria: Crit[] | null | undefined, results: Q[] | null | undefined): string[] {
  if (!criteria?.length || !results?.length) return [];
  const matched = new Set(results.filter((r) => r.status === 'match' && !r.hardcoded).map((r) => r.label));
  if (!matched.size) return [];
  const out = new Set<string>();
  for (const c of criteria) {
    if (Number(c.marks) >= Number(c.max_marks)) continue;
    const text = `${c.lost_because ?? ''} ${c.reason ?? ''}`;
    if (!TYPED.test(text)) continue;
    for (const sentence of text.split(/(?<=[.;!?])\s+/)) {
      // "No values are hard-coded in Q2" is praise, not a finding.
      if (!TYPED.test(sentence) || /\b(?:no|not|never|without|nothing|none)\b[^.;]{0,30}\b(?:typed|hard[- ]?cod|literal)/i.test(sentence)) continue;
      for (const q of sentence.match(/\bQ\d+\b/g) ?? []) if (matched.has(q)) out.add(q);
    }
  }
  return [...out].sort(order);
}

const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** "Q2 and Q5 match, but the answers look typed in, so they earned no credit." */
export function typedInLine(qs: string[]): string {
  return `${list(qs)} ${qs.length === 1 ? 'matches' : 'match'}, but the ${qs.length === 1 ? 'answer looks' : 'answers look'} typed in, so ${qs.length === 1 ? 'it' : 'they'} earned no credit.`;
}

/** The flag detail; its first clause is the queue reason ("Outputs match, but Q2 and Q5 look typed in"). */
export const TYPED_IN_PREFIX = 'Outputs match, but';
export function typedInFlag(qs: string[]) {
  return {
    type: 'hardcoded_output' as const,
    detail: `${TYPED_IN_PREFIX} ${list(qs)} ${qs.length === 1 ? 'looks' : 'look'} typed in, so ${qs.length === 1 ? 'it' : 'they'} earned no credit. Check before releasing.`,
    source: 'code' as const,
  };
}

/** Flags with the typed-in flag added once (read time for stored results; postprocess for new ones). */
export function withTypedInFlag<F extends { type: string; detail: string }>(flags: F[] | null | undefined, criteria: Crit[] | null | undefined, results: Q[] | null | undefined): F[] {
  const all = flags ?? [];
  if (all.some((f) => f.type === 'hardcoded_output' && f.detail.startsWith(TYPED_IN_PREFIX))) return all;
  const qs = typedInMatches(criteria, results);
  return qs.length ? [...all, typedInFlag(qs) as unknown as F] : all;
}
