// Run: npm run test:student-status -w client. Round 12D #1, #2, #3: one student status resolver, and percentages.
import { studentStatus, scorePct, REPLACED_LINE } from './studentStatus'
import { buildPipeline, simpleProgress, NOT_CONTINUED } from './pipelineSteps'
import { rowState, type StudentListItem } from './student'
import type { PipelineEvent } from './student'

declare const process: { exit(code: number): never }
let failures = 0
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  (${detail})`}`)
}
const AT = '2026-12-27T18:29:00Z' // 27 Dec, 23:59 IST

// ---- #1 scheduled: the same words everywhere, no marks
for (const status of ['ai_draft_ready', 'under_review', 'reviewed']) {
  const st = studentStatus({ status, is_latest: true, release_at: AT })
  check(`scheduled (${status}) → key scheduled`, st.key === 'scheduled', st.key)
  check(`scheduled (${status}) → the required sentence`, st.line === 'Your work has been reviewed. Your result will be available on 27 Dec, 23:59 IST.', st.line)
  check(`scheduled (${status}) → steps Received ✓ Checking ✓ Faculty review ✓ Result scheduled (current) Result available`,
    st.steps.map((x) => `${x.label}:${x.state}`).join('|') === 'Received:done|Checking:done|Faculty review:done|Result scheduled:current|Result available:upcoming',
    st.steps.map((x) => `${x.label}:${x.state}`).join('|'))
  check(`scheduled (${status}) → never "Waiting for faculty review" / "will review it"`, !/Waiting for faculty review|will review it/.test(JSON.stringify(st)), JSON.stringify(st))
}
check('a release time while still checking is not "scheduled"', studentStatus({ status: 'evaluating', is_latest: true, release_at: AT }).key === 'checking')
check('no release time → with faculty', studentStatus({ status: 'ai_draft_ready', is_latest: true }).key === 'with_faculty')
{
  const home = rowState(
    { latest: { id: 'x', status: 'reviewed', submitted_at: AT, is_late: false, receipt_code: 'PK-1', late_penalty_pct: 0, release_at: AT }, result: null, closed: false, deadline: AT } as unknown as StudentListItem,
    Date.parse(AT) - 1000,
  )
  check('home row reads the resolver: "Reviewed · results open on 27 Dec, 23:59 IST"', home.label === 'Reviewed · results open on 27 Dec, 23:59 IST' && home.action === 'View submission', home.label)
  const sp = simpleProgress('reviewed', [], AT)
  const st = studentStatus({ status: 'reviewed', is_latest: true, release_at: AT })
  check('receipt progress == resolver (one source)', sp.line === st.line && JSON.stringify(sp.steps) === JSON.stringify(st.steps))
  const p = buildPipeline('sql', 'reviewed', [], AT)
  check('processing details: Faculty review done, "Result scheduled" is the date step (no spinner)', p.steps.find((x) => x.key === 'review')!.state === 'done' && p.steps.find((x) => x.key === 'released')!.label === 'Result scheduled' && !!p.steps.find((x) => x.key === 'released')!.scheduled, JSON.stringify(p.steps.slice(-3)))
}

// ---- #2 replaced: historical everywhere
{
  const st = studentStatus({ status: 'ai_draft_ready', is_latest: false })
  check('replaced → key replaced, the required line, no steps, not active', st.key === 'replaced' && st.line === REPLACED_LINE && st.steps.length === 0 && !st.active && !st.notifies, JSON.stringify(st))
  check('replaced line text', REPLACED_LINE === 'You submitted a newer version. Only your latest submission is used for marking.')
  const sp = simpleProgress('ai_draft_ready', [], null, false)
  check('replaced progress: never "reviewing"', !/review it|reviewing/.test(sp.line), sp.line)
  let n = 0
  const ev = (stage: string): PipelineEvent => ({ id: ++n, stage, message: stage, level: 'info', created_at: new Date(Date.UTC(2026, 11, 19, 10, 0, n)).toISOString() })
  for (const status of ['evaluating', 'ai_draft_ready', 'reviewed', 'submitted']) {
    const p = buildPipeline('sql', status, [ev('submitted'), ev('validated'), ev('ingest_started')], null, false)
    check(`replaced pipeline (${status}): no running/waiting step, phase replaced`, p.phase === 'replaced' && !p.steps.some((x) => x.state === 'running' || x.state === 'waiting'), p.steps.map((x) => x.state).join(','))
    check(`replaced pipeline (${status}): unfinished steps say "Not continued"`, p.steps.filter((x) => x.state === 'skipped').every((x) => x.detail === NOT_CONTINUED))
    check(`replaced pipeline (${status}): what it finished stays done`, p.steps[0].state === 'done', p.steps[0].state)
  }
  const rel = studentStatus({ status: 'released', is_latest: false })
  check('a released result is never "replaced"', rel.key === 'released')
}

// ---- other states
check('manual → by hand', /by hand/.test(studentStatus({ status: 'needs_manual_review', is_latest: true }).line))
check('paused → resumes', studentStatus({ status: 'ready_for_evaluation', is_latest: true, paused: true }).key === 'paused')
check('late with faculty → label keeps "· Late"', studentStatus({ status: 'ai_draft_ready', is_latest: true, is_late: true }).label === 'Waiting for faculty review · Late')

// ---- #3 percentage: raw marks, at most one decimal, no trailing zero
const pct: [number, number, string | null][] = [
  [15, 20, '75%'],
  [11.5, 20, '57.5%'],
  [14.5, 20, '72.5%'],
  [24.5, 30, '81.7%'],
  [20, 20, '100%'],
  [0, 20, '0%'],
  [1, 3, '33.3%'],
  [2, 3, '66.7%'],
  [19.99, 20, '100%'],
  [5, 0, null],
  [5, -1, null],
]
for (const [m, x, want] of pct) check(`scorePct(${m}, ${x}) = ${want}`, scorePct(m, x) === want, String(scorePct(m, x)))
check('scorePct missing marks → null', scorePct(null, 20) === null && scorePct(undefined, 20) === null)
check('scorePct missing max → null', scorePct(10, null) === null && scorePct(10, undefined) === null)
check('scorePct boundary 57.45 → 57.5 (half up on the tenth)', scorePct(11.49, 20) === '57.5%', String(scorePct(11.49, 20)))
check('scorePct never shows a trailing zero', !/\.0%$/.test(scorePct(16, 20)!), String(scorePct(16, 20)))

process.exit(failures ? 1 : 0)
