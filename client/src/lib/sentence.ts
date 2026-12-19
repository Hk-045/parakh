/** Splits a reason into its first sentence (shown bold) and the rest. UI only. */
export function splitFirstSentence(text: string): [string, string] {
  const t = text.trim()
  // A sentence ends at . ! or ? followed by a space and a capital letter, digit or quote.
  // Decimals ("6.5") and "e.g. x" don't match because no space-then-capital follows.
  const m = /[.!?](?=\s+["'(]?[A-Z0-9])/.exec(t)
  if (!m || m.index > 240) return [t, '']
  return [t.slice(0, m.index + 1), t.slice(m.index + 1).trim()]
}
