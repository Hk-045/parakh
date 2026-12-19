/**
 * Reasons in the UI: the first sentence is the bold headline, the rest sits behind "Show more".
 * UI only; the AI output is never changed. No imports: tested on its own (sentence.test.ts).
 */
export function splitFirstSentence(text: string): [string, string] {
  const t = text.trim()
  // A sentence ends at . ! or ? followed by a space and a capital letter, digit or quote.
  // Decimals ("6.5") and "e.g. x" don't match because no space-then-capital follows.
  const m = /[.!?](?=\s+["'(]?[A-Z0-9])/.exec(t)
  if (!m || m.index > 240) return [t, '']
  return [t.slice(0, m.index + 1), t.slice(m.index + 1).trim()]
}

const CUT = /\b(but|however|except)\b,?\s+/i
const LEVEL = /^([A-Z][A-Za-z ]{1,24}):\s+/

/**
 * Headline that says why marks were cut. Below full marks, if the first sentence doesn't name the
 * deduction but a later part does ("…, but Q4 sums all years."), that part becomes the headline,
 * keeping the level name ("Partial: Q4 sums all years."). Show more then has the full reason.
 * When the evaluator gave a lost_because sentence, that is the headline (older results fall back to the rule above).
 */
/** Round 3 P2-10: after redaction the detail can repeat the headline word for word; then there is no detail. */
export function reasonHeadline(text: string, full: boolean, lostBecause?: string | null): { head: string; rest: string } {
  const out = headline(text, full, lostBecause)
  const norm = (t: string) => t.replace(LEVEL, '').replace(/^[:\s]+/, '').replace(/\s+/g, ' ').replace(/[.!?\s]+$/, '').trim().toLowerCase()
  return out.rest && norm(out.rest) === norm(out.head) ? { head: out.head, rest: '' } : out
}

function headline(text: string, full: boolean, lostBecause?: string | null): { head: string; rest: string } {
  const [first, rest] = splitFirstSentence(text)
  if (full) return { head: first, rest }
  const level = LEVEL.exec(text)?.[1]
  // The evaluator's own "lost because" sentence names the cut: it is the headline, the full reason follows.
  const lost = lostBecause?.trim()
  if (lost) {
    const sentence = lost.charAt(0).toUpperCase() + lost.slice(1)
    return { head: `${level ? `${level}: ` : ''}${/[.!?]$/.test(sentence) ? sentence : `${sentence}.`}`, rest: text.replace(LEVEL, '').trim() }
  }
  const firstBody = first.replace(LEVEL, '')
  // The first sentence already leads with the cut ("Partial: Q4 is missing …, but …") → keep it.
  const cutInFirst = CUT.exec(firstBody)
  const leadsWithCut = !cutInFirst && /\b(missing|not|no|wrong|fails?|lacks?|instead|without|only)\b/i.test(firstBody)
  if (leadsWithCut) return { head: first, rest }
  const at = CUT.exec(text.replace(LEVEL, ''))
  if (!at) return { head: first, rest }
  const body = text.replace(LEVEL, '')
  const after = body.slice(at.index + at[0].length)
  const [clause] = splitFirstSentence(after)
  if (clause.length < 12) return { head: first, rest }
  const sentence = clause.charAt(0).toUpperCase() + clause.slice(1)
  return { head: `${level ? `${level}: ` : ''}${/[.!?]$/.test(sentence) ? sentence : `${sentence}.`}`, rest: text.trim() }
}
