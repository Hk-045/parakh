// Run: npm run test:pipeline -w client. Round 3 P1-8: the timeline is strictly in order.
import { buildPipeline } from './pipelineSteps'
import type { PipelineEvent } from './student'

declare const process: { exit(code: number): never }
let failures = 0
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  (${detail})`}`)
}
let n = 0
const ev = (stage: string, message = stage): PipelineEvent => ({ id: ++n, stage, message, level: 'info', created_at: new Date(Date.UTC(2026, 11, 19, 10, 0, n)).toISOString() })
const RANK: Record<string, number> = { done: 0, skipped: 0, running: 1, waiting: 1, stopped: 1, upcoming: 2 }
/** done/skipped, then at most one current step, then upcoming: never a current or grey step before a done one. */
const inOrder = (states: string[]) => states.every((s, i) => i === 0 || RANK[states[i - 1]] <= RANK[s]) && states.filter((s) => RANK[s] === 1).length <= 1

const base = [ev('submitted'), ev('validated'), ev('ingest_started'), ev('ingest_done'), ev('safety_started'), ev('safety_done')]

// The Excel check started but never finished (it failed), and the AI went on: the current step is Faculty review.
const p1 = buildPipeline('excel', 'ai_draft_ready', [...base, ev('verify_started'), ev('ai_started'), ev('ai_done')])
const s1 = p1.steps.map((s) => s.state)
check('a check that started and never finished is not the current step once later steps are done', p1.steps.find((s) => s.key === 'verified')?.state === 'skipped' && p1.steps.find((s) => s.key === 'review')?.state === 'running', s1.join(','))
check('…and the states read strictly in order', inOrder(s1), s1.join(','))
check('…the current step is the first one that is not done', p1.position === s1.findIndex((s) => s !== 'done' && s !== 'skipped') + 1, String(p1.position))

// A dashboard: code never verifies it; once the AI runs, "Verified with code" says why it was not run.
const p2 = buildPipeline('dashboard', 'evaluating', [...base, ev('ai_started')])
const s2 = p2.steps.map((s) => s.state)
check('dashboard: the not-run code check sits before the AI step as "not run", in order', inOrder(s2) && p2.steps.find((s) => s.key === 'verified')?.state === 'skipped' && /^Not run/.test(p2.steps.find((s) => s.key === 'verified')?.detail ?? ''), s2.join(','))

// Just submitted: the first step not done is the current one, nothing after it is done.
const p3 = buildPipeline('sql', 'submitted', [ev('submitted')])
const s3 = p3.steps.map((s) => s.state)
check('just submitted: done, then one current step, then upcoming', inOrder(s3) && s3[0] === 'done' && s3[1] === 'running' && p3.position === 2, s3.join(','))

// Released: everything done or not run, no current step.
const p4 = buildPipeline('notebook', 'released', [...base, ev('ai_started'), ev('ai_done'), ev('released')])
const s4 = p4.steps.map((s) => s.state)
check('released: every step done (or not run), none current', s4.every((s) => s === 'done' || s === 'skipped'), s4.join(','))

process.exit(failures ? 1 : 0)
