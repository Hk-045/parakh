// Pure (no API client), so it can be unit tested: lib/people.test.ts.
type Counts = { new: number; add_to_batch: number; already_enrolled: number; error: number }

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * Round 12 #20: "1 ready to import · 3 rows will be skipped", each side with its non-zero kinds in brackets, so new
 * students, existing students joining a batch, already enrolled and errors stay apart.
 */
export function previewSummary(c: Counts): string {
  const ready = c.new + c.add_to_batch
  const skipped = c.already_enrolled + c.error
  const kinds = (parts: [number, string][]) => {
    const shown = parts.filter(([n]) => n > 0).map(([n, t]) => `${n} ${t}`)
    return shown.length > 1 || (shown.length === 1 && parts.length > 1) ? ` (${shown.join(', ')})` : ''
  }
  const left = ready
    ? `${ready} ready to import${kinds([[c.new, c.new === 1 ? 'new student' : 'new students'], [c.add_to_batch, c.add_to_batch === 1 ? 'existing student joining a batch' : 'existing students joining a batch']])}`
    : 'Nothing to import'
  const right = skipped
    ? `${plural(skipped, 'row')} will be skipped${kinds([[c.already_enrolled, 'already enrolled'], [c.error, c.error === 1 ? 'with an error' : 'with errors']])}`
    : ''
  return right ? `${left} · ${right}` : left
}
