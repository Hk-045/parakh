/**
 * Round 12D #5: GenAI sample answers (RAG apps) that nobody could check against the source PDF. Without the PDF, no
 * screen may claim the samples were verified or that they show the app working: the examples were submitted, and
 * their accuracy is unknown. Marks, rubric, caps and the confidence policy are not changed here, only the words.
 *
 * Used when a new evaluation is written (postprocess) and when an older one is shown (faculty draft, student result),
 * so results stored before this round read the same way.
 */

/** What older results appended to the sample criterion's reason. */
const OLD_SENTENCE = /\s*The answers were not checked against the PDF \(PDF not submitted\)\.?/g;
/** The confidence reason / criterion note older results stored. */
const OLD_NOTE = /(?:the sample )?answers (?:were )?not checked against the PDF \(PDF not submitted\)/i;

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six'];

/** "Three examples were submitted with citations. Their accuracy could not be checked because the source PDF was not included." */
export function samplesUncheckedLine(count?: number, cited?: boolean): string {
  const n = count && count > 0 ? (WORDS[count] ?? String(count)) : '';
  const head = n ? `${n} ${count === 1 ? 'example was' : 'examples were'} submitted${cited ? ' with citations' : ''}.` : 'Examples were submitted.';
  return `${head} ${count === 1 ? 'Its' : 'Their'} accuracy could not be checked because the source PDF was not included.`;
}

export const SAMPLES_UNCHECKED_REASON = 'the source PDF was not included, so the sample answers could not be checked';

/** Sentences about the student's samples (the only ones that get softened). */
const ABOUT_SAMPLES = /\b(samples?|examples?|refus(?:al|es|ed)|answers?|citations?|cited|cites?|out-of-document|in-document|guardrails?|grounded|screenshots?|outputs?|pairs?)\b/i;
/** Round 13 #5: a plural subject before a base-form claim verb ("All three samples show …", "they prove …"). */
const PLURAL_CLAIM = /\b(samples|examples|answers|screenshots|outputs|pairs|citations|they|these|those|both|all three|all of them)\b([^.!?]*?)\b(?<!\bto\s)(?<!meant to\s)(show|prove|demonstrate|confirm|verify)\b/gi;

/**
 * Round 13 #5: Parakh never runs a student's app, so no sentence about the samples may say the app was seen working or
 * was verified at runtime, with or without the PDF (a match with the PDF shows the answers fit the source, not that the
 * app ran). "the app working correctly" → "the app working"; "verified working" → "reported working".
 */
export function hedgeRuntimeClaims(text: string): string {
  if (!text) return text;
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => {
      if (!ABOUT_SAMPLES.test(s)) return s;
      return s
        .replace(PLURAL_CLAIM, (_m, subj: string, mid: string) => `${subj}${mid}are meant to show`)
        .replace(/\b(?:verified|confirmed|proven)\s+(?:to\s+be\s+)?(working|to work|at runtime|end[- ]to[- ]end)\b/gi, (_m, what: string) => (/runtime/i.test(what) ? 'not run by Parakh' : 'reported working'))
        .replace(/\b(working|works|work|runs|run|running)\s+(correctly|properly|as intended|end[- ]to[- ]end|reliably)\b/gi, '$1');
    })
    .join(' ');
}

/**
 * Softens claims a sample cannot prove without its source: "which shows the guardrail working" → "which is meant to
 * show the guardrail working"; "a correct out-of-document refusal" → "an out-of-document refusal"; "grounded, cited
 * answers" → "cited answers". Only in sentences about the samples; everything else stays as written.
 */
export function hedgeSampleClaims(text: string): string {
  if (!text) return text;
  return hedgeRuntimeClaims(text)
    .split(/(?<=[.!?])\s+/)
    .map((s) => {
      if (!ABOUT_SAMPLES.test(s)) return s;
      return s
        .replace(/\b(?<!meant to\s)(shows|demonstrates|proves|confirms|verifies)\b/gi, (m) => `is meant to ${m.toLowerCase().replace(/s$/, '').replace(/ie$/, 'y')}`)
        .replace(/\bis meant to verify\b/g, 'is meant to show')
        .replace(/\bare meant to verify\b/g, 'are meant to show')
        .replace(/\b(working|works)\s+(correctly|properly|as intended)\b/gi, '$1')
        // "a correct out-of-document refusal" → "an out-of-document refusal" (the article follows the next word).
        .replace(/\b(a|an)\s+(?:grounded|accurate|correct|verified|faithful),?\s+(\w)/gi, (_m, art: string, next: string) => {
          const an = /[aeiou]/i.test(next)
          return `${art[0] === 'A' ? (an ? 'An' : 'A') : an ? 'an' : 'a'} ${next}`
        })
        .replace(/\b(?:grounded|accurate|correct|verified|faithful),?\s+(?=[a-z])/gi, '')
        .replace(/\s{2,}/g, ' ');
    })
    .join(' ');
}

/**
 * Round 13 #5: every text field of a result says the same thing about the samples (a fix to one label must not leave
 * the claim in another): reasons, headlines (lost_because), strengths, improvements and the relevance note. Marks,
 * levels, evidence and confidence are untouched. `unchecked`: no PDF → full softening; else only runtime claims.
 */
export function hedgeResultText<T extends Record<string, any>>(r: T, unchecked: boolean, ai?: Record<string, any>): T {
  if (!r) return r;
  const hedge = unchecked ? hedgeSampleClaims : hedgeRuntimeClaims;
  // With `ai` (a faculty-approved result): only the AI's own words change; what the faculty wrote stays as written.
  const aiTexts = ai ? new Set<string>(collectStrings(ai)) : null;
  const h = (t: string) => (aiTexts && !aiTexts.has(t) ? t : hedge(t));
  const list = (x: unknown) => (Array.isArray(x) ? (x as string[]).map((t) => (typeof t === 'string' ? h(t) : t)) : x);
  return {
    ...r,
    ...(Array.isArray(r.criteria)
      ? {
          criteria: (r.criteria as any[]).map((c) => ({
            ...c,
            ...(typeof c.reason === 'string' ? { reason: h(c.reason) } : {}),
            ...(typeof c.lost_because === 'string' ? { lost_because: h(c.lost_because) } : {}),
            ...(typeof c.ai_reason === 'string' ? { ai_reason: h(c.ai_reason) } : {}),
          })),
        }
      : {}),
    ...(Array.isArray(r.strengths) ? { strengths: list(r.strengths) } : {}),
    ...(Array.isArray(r.improvements) ? { improvements: list(r.improvements) } : {}),
    ...(typeof r.relevance_note === 'string' ? { relevance_note: h(r.relevance_note) } : {}),
  };
}

function collectStrings(x: unknown, out: string[] = []): string[] {
  if (typeof x === 'string') out.push(x);
  else if (Array.isArray(x)) for (const v of x) collectStrings(v, out);
  else if (x && typeof x === 'object') for (const v of Object.values(x)) collectStrings(v, out);
  return out;
}

/** Round 13 #5: with the PDF attached, what was and was not checked (the AI read both; nobody ran the app). */
export const SAMPLES_WITH_PDF_LINE = 'The sample answers were compared with the supplied PDF by the AI. Parakh did not run the app.';

/** A reason / note from a result stored before this round, in today's words. */
export function upgradeUncheckedText(text: string, count?: number, cited?: boolean): string {
  if (!text || !OLD_SENTENCE.test(text)) return text;
  OLD_SENTENCE.lastIndex = 0;
  return `${hedgeSampleClaims(text.replace(OLD_SENTENCE, '').trim())} ${samplesUncheckedLine(count, cited)}`.trim();
}

/** True when this AI result says its samples were not checked against the PDF (new and older results). */
export function samplesWereUnchecked(ai: any): boolean {
  if (!ai) return false;
  if (ai.samples_unchecked) return true;
  return ((ai.criteria ?? []) as any[]).some((c) => OLD_SENTENCE.test(String(c.reason ?? '')) || ((c.notes ?? []) as string[]).some((n) => OLD_NOTE.test(n)))
    || ((ai.confidence_reasons ?? []) as string[]).some((r) => OLD_NOTE.test(r));
}

/** Sample count and whether any sample cites a page ("[page 2]"), for the line above. */
export function sampleFacts(samples: unknown): { count: number; cited: boolean } {
  const list = Array.isArray(samples) ? (samples as { output?: string }[]) : [];
  return { count: list.length, cited: list.some((p) => /\[\s*(?:page|p\.?)\s*\d+\s*\]|\bpage\s+\d+\b/i.test(p.output ?? '')) };
}

/**
 * The words of one result (AI draft or the released result) when its samples were not checked: the sample criterion's
 * reason leads with what is known, claims are softened, notes and confidence reasons use the same sentence.
 * Marks, levels and confidence are untouched.
 */
export function presentUncheckedSamples<T extends Record<string, any>>(r: T, samples: unknown, isSampleCriterion: (c: any) => boolean, ai?: Record<string, any>): T {
  if (!r) return r;
  const { count, cited } = sampleFacts(samples);
  const line = samplesUncheckedLine(count || undefined, cited);
  const criteria = ((r.criteria ?? []) as any[]).map((c) => {
    if (!isSampleCriterion(c) && !OLD_SENTENCE.test(String(c.reason ?? ''))) return c;
    OLD_SENTENCE.lastIndex = 0;
    const reason = String(c.reason ?? '').replace(OLD_SENTENCE, '').trim();
    const has = reason.includes(line);
    return {
      ...c,
      reason: has ? reason : `${hedgeSampleClaims(reason)} ${line}`.trim(),
      ...(c.ai_reason ? { ai_reason: hedgeSampleClaims(String(c.ai_reason).replace(OLD_SENTENCE, '').trim()) } : {}),
      ...(Array.isArray(c.notes) ? { notes: (c.notes as string[]).map((n) => (OLD_NOTE.test(n) ? SAMPLES_UNCHECKED_REASON : n)) } : {}),
    };
  });
  return hedgeResultText({
    ...r,
    criteria,
    ...(Array.isArray(r.strengths) ? { strengths: (r.strengths as string[]).map(hedgeSampleClaims) } : {}),
    ...(Array.isArray(r.confidence_reasons) ? { confidence_reasons: (r.confidence_reasons as string[]).map((x) => (OLD_NOTE.test(x) ? SAMPLES_UNCHECKED_REASON : x)) } : {}),
  }, true, ai);
}

/** Round 5 P1-6: the rubric criteria that rest on the student's sample question/answer pairs. */
export const SAMPLE_CRITERION = /evidence it works|sample (?:question|input|output|answer|chat)|question\/answer pairs?/i;
export const isSampleCriterion = (c: { name?: string; description?: string }) => SAMPLE_CRITERION.test(`${c.name ?? ''} ${c.description ?? ''}`);
