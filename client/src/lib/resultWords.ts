// Round 12D: the words around a released result (checks line, rubric level), as plain functions so they can be tested.
import type { StudentResult } from './student'

const fmt = (n: number) => String(Math.round(n * 100) / 100)

/**
 * Round 12D #11: one line for the checks: how many, how they were checked (from the data: queries run, a file read,
 * numbers compared with the dataset, code read without running it), then passed / need attention / not checked.
 * "Verified · 11 checks" next to "3 need attention" read as if all 11 passed.
 */
export function checksSummary(r: Pick<StudentResult, 'sql' | 'checks' | 'checks_title'>): { what: string; parts: { text: string; tone: 'ok' | 'warn' | 'muted' }[] } | null {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`
  if (r.sql) {
    const wrong = r.sql.results.filter((q) => q.status !== 'match' && q.status !== 'empty').length
    const empty = r.sql.results.filter((q) => q.status === 'empty').length
    return {
      // Round 14 A5: with blank questions, "5 questions · 2 answered · 2 matched · 3 not answered".
      what: empty ? `${n(r.sql.total, 'question', 'questions')} · ${r.sql.total - empty} answered` : `${n(r.sql.total, 'query', 'queries')} run by code`,
      parts: [
        { text: `${r.sql.matched} matched`, tone: 'ok' as const },
        // Round 14.2 #1: matched, but no credit (the answers look typed in)
        ...(r.sql.typed_in?.length ? [{ text: `${r.sql.typed_in.length} ${r.sql.typed_in.length === 1 ? 'looks' : 'look'} typed in`, tone: 'warn' as const }] : []),
        ...(wrong ? [{ text: `${wrong} ${wrong === 1 ? 'needs' : 'need'} attention`, tone: 'warn' as const }] : []),
        ...(empty ? [{ text: `${empty} not answered`, tone: 'muted' as const }] : []),
      ],
    }
  }
  const list = r.checks ?? []
  if (!list.length) return null
  const passed = list.filter((c) => c.status === 'pass').length
  // Round 14 A2: patterns the code found are "found", not "passed" (only compared values pass).
  const found = list.filter((c) => c.status === 'pass' && c.verified === false).length
  const attention = list.filter((c) => c.status === 'warn' || c.status === 'fail').length
  const notChecked = list.length - passed - attention
  const how =
    r.checks_title === 'Dashboard numbers checked'
      ? `${n(list.length, 'number', 'numbers')} checked against the dataset`
      : r.checks_title === 'Checks on your notebook'
        ? `${n(list.length, 'check', 'checks')} on your notebook (it was not rerun)`
        : r.checks_title === 'Checks based on your submitted code' || r.checks_title === 'Code checks (nothing was run)'
          ? `${n(list.length, 'check', 'checks')} read from your code (nothing was run)`
          : `${n(list.length, 'check', 'checks')} read from your file`
  return {
    what: how,
    parts: [
      ...(passed - found || !found ? [{ text: `${passed - found} passed`, tone: 'ok' as const }] : []),
      ...(found ? [{ text: `${found} found`, tone: 'ok' as const }] : []),
      ...(attention ? [{ text: `${attention} ${attention === 1 ? 'needs' : 'need'} attention`, tone: 'warn' as const }] : []),
      ...(notChecked ? [{ text: `${notChecked} could not be checked`, tone: 'muted' as const }] : []),
    ],
  }
}

/**
 * Round 12D #15: "3 of 5 answers matched. This falls in the Partial level, worth 2 of 4 marks." from the rubric's
 * own levels and the code's own count; nothing is recalculated or invented. No level matches the mark exactly →
 * no level sentence. "How this was scored" lists the rubric's levels as written.
 */
export function levelText(c: { marks: number; max_marks: number; levels?: { label: string; marks: number }[]; basis?: { matched: number; total: number; noun: string } | null }): string {
  const parts: string[] = []
  if (c.basis && c.basis.total > 0) parts.push(`${c.basis.matched} of ${c.basis.total} ${c.basis.noun} matched.`)
  const hits = (c.levels ?? []).filter((l) => l.marks === c.marks)
  if (hits.length === 1) parts.push(`This falls in the ${hits[0].label} level, worth ${fmt(hits[0].marks)} of ${fmt(c.max_marks)} ${c.max_marks === 1 ? 'mark' : 'marks'}.`)
  return parts.join(' ')
}

