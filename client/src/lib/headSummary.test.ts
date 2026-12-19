// Run: node client/src/lib/headSummary.test.ts (Node strips the types). Rules behind the head summary card.
import { summaryLines } from './headSummary.ts'
import type { Overview } from './head.ts'

declare const process: { exit(code: number): never }

let failures = 0
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  (${detail})`}`)
}

const cohort = (id: string, domain: string, rate: number | null) => ({
  id, name: `Cohort ${id}`, domain, faculty: null, students: 10, assignments: 2, submission_rate: rate, pending: 0, late: 0, missing: 0,
  average: 70, concerns_total: 0, concerns_changed: 0, at_risk_students: 0, status: 'on_track' as const,
})
const base = (over: Partial<Overview>): Overview => ({
  scope: { kind: 'org', domain: null, domains: ['DA', 'FSD'], is_demo: true, data: 'demo' },
  days: 30, from: '', trends: {}, status_rule: '',
  kpis: { assignments: 4, submissions: 40, submission_rate: 85, expected_due: 50, pending_review: 0, reviewed_not_released: 0, late: 0, missing: 0, late_or_missing: 0, released: 30, average: 75, concerns_open: 0, concerns_total: 0, concerns_changed: 0 },
  cohorts: [],
  heatmap: { categories: [{ key: 'correctness', label: 'Correctness' }, { key: 'documentation', label: 'Documentation' }], cells: [] },
  distribution: { total: 0, buckets: [] },
  at_risk: { total: 0, rule: '', top: [] },
  accuracy: { enough: false, criteria: 0, min_criteria: 20, kept_pct: null, avg_change: null, within_1_pct: null, most_changed: null },
  ...over,
})
const cell = (cohort_id: string, category: 'correctness' | 'documentation', pct: number, criteria: number) => ({ cohort_id, category, pct, criteria, assignments: [] })

const a = summaryLines(base({
  cohorts: [cohort('1', 'DA', 90), cohort('2', 'FSD', 70), cohort('3', 'FSD', 74)],
  heatmap: { categories: base({}).heatmap.categories, cells: [cell('1', 'correctness', 80, 10), cell('2', 'documentation', 30, 4), cell('3', 'documentation', 36, 4)] },
  at_risk: { total: 2, rule: '', top: [] },
  kpis: { ...base({}).kpis, pending_review: 5 },
}))
check('several domains: the lowest domain by mean cohort rate', a[0]?.text === 'FSD submissions are low (72%).', a[0]?.text)
check('weakest area weighted by criteria', a[1]?.text === 'Documentation is the weakest area (33%).' && a[1].tone === 'warning', a[1]?.text)
check('at risk count', a[2]?.text === '2 students need attention.' && a[2].target === 'at-risk', a[2]?.text)
check('pending review line', a[3]?.text === '5 submissions wait for faculty review.', a[3]?.text)

const b = summaryLines(base({ cohorts: [cohort('1', 'DA', 92), cohort('2', 'DA', 88)], kpis: { ...base({}).kpis, submission_rate: 90 } }))
check('all above 80%: on track with the overall rate', b[0]?.text === 'Submissions are on track (90% of expected).' && b[0].tone === 'neutral', b[0]?.text)
check('no heatmap data: no weakest-area line', !b.some((l) => l.target === 'weak-areas'))
check('nobody at risk: says so plainly', b.some((l) => l.text === 'No student is at risk right now.'))
check('nothing pending: no pending line', !b.some((l) => l.target === 'pending'))

const c = summaryLines(base({ cohorts: [cohort('1', 'DA', 60), cohort('2', 'DA', 75)] }))
check('one domain: names the lowest cohort', c[0]?.text === 'Cohort 1 submissions are low (60%).', c[0]?.text)
const e = summaryLines(base({ cohorts: [cohort('1', 'DA', null)] }))
check('no deadline passed yet: no submissions line', !e.some((l) => l.target === 'cohorts'))
const one = summaryLines(base({ at_risk: { total: 1, rule: '', top: [] }, kpis: { ...base({}).kpis, pending_review: 1 } }))
check('singular wording', one.some((l) => l.text === '1 student needs attention.') && one.some((l) => l.text === '1 submission waits for faculty review.'))

if (failures) {
  console.log(`${failures} check(s) failed`)
  process.exit(1)
}
console.log('All head summary checks passed')
