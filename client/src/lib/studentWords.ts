import { formatIstDate } from './deadline'

/**
 * Round 11 #2: plain words for students, applied only where a student reads the text. Stored text (DB rows,
 * event messages, evidence, the student's own content) is never changed, and faculty keep the technical words.
 */
const RULES: [RegExp, string][] = [
  [/^hardcoded output\b/i, 'Answer entered manually'],
  [/\bhardcoded output\b/gi, 'answer entered manually'],
  [/\bOff-topic submission\b/gi, "This work doesn't match the assignment"],
  [/\bExecution order inconsistent\b/gi, 'Cells were run in the wrong order'],
  [/\bAI draft ready\b/gi, 'Waiting for faculty review'],
  [/\bEvaluation pipeline\b/gi, 'Checking your work'],
  [/\bRubric breakdown\b/gi, 'Marks by skill'],
  // Review requests (stored as "concerns").
  [/\bYou raised a concern on\b/g, 'You asked for a review of'],
  [/\bYour faculty replied to your concern\b/g, 'Your faculty answered your review request'],
  [/\bConcern answered:/g, 'Review answered:'],
  [/\bmarks kept\b/g, 'marks unchanged'],
  [/\bmarks changed\b/g, 'marks updated'],
]

export function forStudent(text: string): string {
  let t = text
  for (const [re, to] of RULES) t = t.replace(re, to)
  return t
}

/** A code-check row as a student reads it: the notebook "Execution order" warning says what happened. */
export function studentCheckLabel(label: string, status: string): string {
  if (/^execution order$/i.test(label)) return status === 'warn' || status === 'fail' ? 'Cells were run in the wrong order' : 'Cell run order'
  return forStudent(label)
}

/**
 * Round 12C: the review window, one rule on every student page (assignment, result, receipt). Open until the stored
 * close time (no close time yet: the result page decides, from the server's own `concerns_open`). After it closes,
 * no "Ask for review" anywhere, only this sentence.
 */
export const reviewWindowOpen = (closeAt: string | null | undefined, now = Date.now()) => !closeAt || now <= Date.parse(closeAt)
export const reviewClosedText = (closeAt: string) => `Your result has been released and the review window closed on ${formatIstDate(closeAt)}.`
