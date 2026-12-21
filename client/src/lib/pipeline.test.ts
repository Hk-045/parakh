// Run: npm run test:pipeline -w client. Round 3 P1-8: the timeline is strictly in order.
import { buildPipeline, simpleProgress } from './pipelineSteps'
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

// Round 11 #4: simple progress steps from the real status (no fake percentage); manual text only on manual review.
{
  const cur = (p: ReturnType<typeof simpleProgress>) => p.steps.filter((x) => x.state === 'current' || x.state === 'stopped').map((x) => x.key).join()
  const a = simpleProgress('evaluating', [])
  check('simple: evaluating → Checking your work is current', cur(a) === 'checking' && a.steps[0].state === 'done' && !a.manual, cur(a))
  const b = simpleProgress('ai_draft_ready', [])
  check('simple: AI draft ready → Waiting for faculty review, no "AI draft" wording', cur(b) === 'review' && /checked\. Your faculty will review it before publishing/.test(b.line) && !/AI draft/.test(JSON.stringify(b)), b.line)
  const c = simpleProgress('reviewed', [], '2026-12-24T12:30:00Z')
  // Round 12D #1: Received ✓ → Checking ✓ → Faculty review ✓ → Result scheduled (current) → Result available.
  check('simple: scheduled → Result scheduled step with the IST date', cur(c) === 'scheduled' && c.steps.find((x) => x.key === 'scheduled')!.label === 'Result scheduled' && /Opens 24 Dec, 18:00 IST/.test(c.steps.find((x) => x.key === 'scheduled')!.detail ?? '') && c.steps.find((x) => x.key === 'review')!.state === 'done' && c.line === 'Your work has been reviewed. Your result will be available on 24 Dec, 18:00 IST.', JSON.stringify(c))
  const d = simpleProgress('released', [])
  check('simple: released → every step done, no scheduled step', d.steps.every((x) => x.state === 'done') && !d.steps.some((x) => x.key === 'scheduled'))
  const e = simpleProgress('needs_manual_review', [])
  check('simple: manual review (server) → "mark it by hand"', e.manual && /by hand/.test(e.line) && cur(e) === 'checking,review', cur(e))
  const f = simpleProgress('ready_for_evaluation', [{ stage: 'eval_paused', message: 'Evaluation paused: daily AI budget reached' }])
  check('simple: paused (retryable) → actual status, never "by hand"', f.paused && !/by hand/.test(JSON.stringify(f)) && /resumes automatically/.test(f.line), f.line)
  const g = simpleProgress('processing', [])
  check('simple: still checking → no manual-marking text', !/by hand/.test(JSON.stringify(g)))
}

{
  // Round 13 #14: a scheduled result's processing details use student words, never "AI draft ready".
  const AT = new Date(Date.UTC(2026, 11, 30, 4, 30)).toISOString()
  const p = buildPipeline('notebook', 'reviewed', [...base, ev('static_started'), ev('static_done', 'Checked with code · 6 checks'), ev('ai_started'), ev('ai_done', 'AI draft ready'), ev('release_scheduled')], AT)
  const text = JSON.stringify(p.steps)
  const label = (k: string) => p.steps.find((x) => x.key === k)
  check('scheduled details: no "AI draft ready" anywhere', !/AI draft ready/i.test(text), text)
  check('scheduled details: Checks completed · Ready for faculty review · Faculty review completed · Result scheduled',
    label('ai')?.detail === 'Checks completed' && label('draft')?.label === 'Ready for faculty review' && label('review')?.label === 'Faculty review completed' && label('released')?.label === 'Result scheduled', text)
  check('scheduled details: the real event time stays on the AI step', label('ai')?.at === p.steps.find((x) => x.key === 'ai')?.at && !!label('ai')?.at)
  const q = buildPipeline('notebook', 'ai_draft_ready', [...base, ev('ai_started'), ev('ai_done', 'AI draft ready')])
  check('waiting for review: no "AI draft ready" either', !/AI draft ready/i.test(JSON.stringify(q.steps)))
}

process.exit(failures ? 1 : 0)
