// Run: npm run test:result-words -w client. Round 12D #11 #15 #19: the checks line, the rubric level, plurals.
import { checksSummary, levelText } from './resultWords'
import { humanize, plural } from './plural'

declare const process: { exit(code: number): never }
let failures = 0
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  (${detail})`}`)
}
const line = (x: ReturnType<typeof checksSummary>) => (x ? [x.what, ...x.parts.map((p) => p.text)].join(' · ') : null)

// #11: "11 checks · 8 passed · 3 need attention", never "Verified · 11 checks" alone.
const excel = { sql: null, checks_title: 'Checked with code', checks: [...Array(8).fill({ status: 'pass' }), { status: 'warn' }, { status: 'fail' }, { status: 'fail' }].map((c, i) => ({ label: `c${i}`, detail: '', ...c })) }
check('excel: count, how, passed, attention', line(checksSummary(excel as never)) === '11 checks read from your file · 8 passed · 3 need attention', String(line(checksSummary(excel as never))))
const withUnknown = { ...excel, checks: [...excel.checks, { label: 'x', detail: '', status: 'unverified' }, { label: 'y', detail: '', status: 'skipped' }] }
check('could-not-verify and not-checked are not "passed"', line(checksSummary(withUnknown as never)) === '13 checks read from your file · 8 passed · 3 need attention · 2 could not be checked', String(line(checksSummary(withUnknown as never))))
const sql = { checks: null, checks_title: null, sql: { total: 5, matched: 3, results: [{ status: 'match' }, { status: 'match' }, { status: 'match' }, { status: 'mismatch' }, { status: 'empty' }] } }
check('sql: run by code, matched, attention, not answered', line(checksSummary(sql as never)) === '5 queries run by code · 3 matched · 1 needs attention · 1 not answered', String(line(checksSummary(sql as never))))
const kpi = { sql: null, checks_title: 'Dashboard numbers checked', checks: [{ label: 'a', detail: '', status: 'pass' }] }
check('dashboard: checked against the dataset (singular)', line(checksSummary(kpi as never)) === '1 number checked against the dataset · 1 passed', String(line(checksSummary(kpi as never))))
const stat = { sql: null, checks_title: 'Checks based on your submitted code', checks: [{ label: 'a', detail: '', status: 'pass' }, { label: 'b', detail: '', status: 'warn' }] }
check('code checks: read, nothing run', line(checksSummary(stat as never)) === '2 checks read from your code (nothing was run) · 1 passed · 1 needs attention', String(line(checksSummary(stat as never))))
check('no checks → no line', checksSummary({ sql: null, checks: [], checks_title: null } as never) === null)

// #15: the rubric's levels, the code's count; nothing invented.
const levels = [
  { label: 'Full', marks: 4, description: 'All 5 outputs match.' },
  { label: 'Partial', marks: 2, description: '3 or 4 outputs match.' },
  { label: 'Missing', marks: 0, description: 'Not attempted.' },
]
check('level + basis', levelText({ marks: 2, max_marks: 4, levels, basis: { matched: 3, total: 5, noun: 'answers' } }) === '3 of 5 answers matched. This falls in the Partial level, worth 2 of 4 marks.', levelText({ marks: 2, max_marks: 4, levels, basis: { matched: 3, total: 5, noun: 'answers' } }))
check('no level equals the mark (3 of 4) → no level sentence (no band invented)', levelText({ marks: 3, max_marks: 4, levels }) === '')
check('no basis → level only', levelText({ marks: 4, max_marks: 4, levels }) === 'This falls in the Full level, worth 4 of 4 marks.')
check('fractions: 1.5 of 2', levelText({ marks: 1.5, max_marks: 2, levels: [{ label: 'Partial', marks: 1.5 }] }) === 'This falls in the Partial level, worth 1.5 of 2 marks.')
check('no levels (older result) → nothing', levelText({ marks: 2, max_marks: 4 }) === '')
check('two levels with the same marks → no guess', levelText({ marks: 2, max_marks: 4, levels: [{ label: 'A', marks: 2 }, { label: 'B', marks: 2 }] }) === '')

// #19
check('plural 1', plural(1, 'student') === '1 student')
check('plural 0 / 2', plural(0, 'student') === '0 students' && plural(2, 'batch', 'batches') === '2 batches')
check('humanize enum', humanize('ready_for_evaluation') === 'Ready for evaluation' && humanize('') === '')

console.log(failures ? `\n${failures} failed` : '\nAll result-words checks passed')
process.exit(failures ? 1 : 0)
