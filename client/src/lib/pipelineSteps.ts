import type { SubmissionType } from './assignments'
import type { PipelineEvent } from './student'
import { formatIst, istClock } from './deadline'

/**
 * The live pipeline (CLAUDE.md §5 Student, design/Pipeline). Built only from real events and the
 * real status: a step is never shown as done before the server says so.
 */
export type StepState = 'done' | 'skipped' | 'running' | 'waiting' | 'stopped' | 'upcoming'

export interface Step {
  key: string
  label: string
  state: StepState
  /** When it finished (or started, for running) */
  at?: string
  /** One-line detail under the label */
  detail?: string
  /** Extra lines (ingest findings) */
  items?: string[]
  /** Round 7: the release is scheduled (a date, not work in progress) */
  scheduled?: boolean
}

export interface Pipeline {
  steps: Step[]
  /** 1-based index of the step in progress (or the last one when everything is done) */
  position: number
  /** review = the AI draft is with the faculty (nothing runs until they release it) */
  phase: 'running' | 'waiting' | 'review' | 'stopped' | 'done'
  startedAt?: string
  /** Last event time (elapsed stops here when nothing is running) */
  lastAt?: string
  /** Round 5 P1-3: reviewed; the result opens at this time */
  releaseAt?: string
}

export interface EventsResponse {
  status: string
  is_latest: boolean
  manual_review_reason: string | null
  events: PipelineEvent[]
  /** Round 5 P1-3: release scheduled by the faculty (not yet released) */
  release_at?: string | null
}

const AFTER_REVIEW = ['ai_draft_ready', 'under_review', 'reviewed', 'released']
const VERIFIED_TYPES: SubmissionType[] = ['sql', 'excel']
const STATIC_TYPES: SubmissionType[] = ['github', 'notebook', 'code']

export function buildPipeline(type: SubmissionType, status: string, events: PipelineEvent[], releaseAt?: string | null): Pipeline {
  const first = (stage: string) => events.find((e) => e.stage === stage)
  const all = (stage: string) => events.filter((e) => e.stage === stage)
  const released = status === 'released'
  const draftReady = AFTER_REVIEW.includes(status)
  const scheduled = !!releaseAt && !released && draftReady

  type Def = {
    key: string
    label: string
    done: boolean
    started: boolean
    failed?: boolean
    at?: string
    detail?: string
    items?: string[]
    hint: string
    runningText?: string
    /** A step that may not run for this submission: never counted as done unless its own event says so */
    optional?: boolean
  }
  const submitted = first('submitted')
  const validated = first('validated')
  const ingestStart = first('ingest_started')
  const ingestDone = first('ingest_done')
  const ingestFailed = first('ingest_failed')
  const verifyDone = first('verify_done')
  const aiStart = first('ai_started')
  const aiDone = first('ai_done')

  const defs: Def[] = [
    { key: 'submitted', label: 'Submitted', done: !!submitted, started: true, at: submitted?.created_at, detail: submitted?.message, hint: '' },
    { key: 'validated', label: 'Validated', done: !!validated, started: !!submitted, at: validated?.created_at, detail: validated?.message, hint: 'Files and answers are checked' },
    {
      key: 'reading',
      label: 'Reading your work',
      done: !!ingestDone,
      started: !!validated,
      failed: !!ingestFailed,
      at: ingestDone?.created_at ?? ingestFailed?.created_at ?? ingestStart?.created_at,
      items: all('ingest_detail').map((e) => e.message),
      hint: 'Code reads your files, cells, formulas or queries',
      runningText: ingestStart ? 'Reading your files…' : 'In the queue, starting in a moment…',
    },
  ]
  const aiFinished = !!aiDone || draftReady
  // Safety checks (prompt injection + secrets): ticked only from its own events. Students see only that
  // their faculty will take a closer look; what was found stays with faculty until release.
  const safetyDone = first('safety_done')
  const safetyFlag = first('safety_flag')
  defs.push({
    key: 'safety',
    label: 'Safety checks',
    done: !!safetyDone,
    started: !!first('safety_started'),
    optional: true,
    at: safetyDone?.created_at,
    detail: safetyFlag ? safetyFlag.message : safetyDone ? 'Done' : undefined,
    items: all('safety_detail').map((e) => e.message),
    hint: aiFinished ? 'Not run for this submission' : 'Up next: a check for hidden instructions and committed keys',
    runningText: 'Checking for hidden instructions and committed keys',
  })
  if (VERIFIED_TYPES.includes(type)) {
    // Ticked only when the code check really ran (its own events). Until then it stays grey: never a false tick.
    defs.push({
      key: 'verified',
      label: 'Verified with code',
      done: !!verifyDone,
      started: !!first('verify_started'),
      optional: true,
      at: verifyDone?.created_at,
      detail: verifyDone?.message.replace(/^Verified with code · /, ''),
      // Per-question results (Q1 ✓ / Q4 ×) reach students only after release: the API holds them back.
      items: all('verify_detail').map((e) => e.message),
      hint: aiFinished ? 'Not run for this type yet' : 'Up next: your answers are compared with the expected results',
      runningText: type === 'sql' ? 'Running each query and comparing it with the expected result' : 'Checking formulas, typed numbers and charts',
    })
  }
  if (STATIC_TYPES.includes(type)) {
    // Static checks: code reads the work, never runs it. Ticked only from its own events, and labelled honestly.
    const staticDone = first('static_done')
    const readLine = type === 'notebook' ? "We read your notebook; we don't run it." : "We read your code; we don't run it."
    defs.push({
      key: 'verified',
      label: 'Checked with code',
      done: !!staticDone,
      started: !!first('static_started'),
      optional: true,
      at: staticDone?.created_at,
      detail: staticDone ? `${plainWords(staticDone.message.replace(/^(Checked|Read) with code · /, '').replace(/ \(nothing was run\)$/, ''))} · ${readLine}` : undefined,
      // Each check's result reaches students only after release: the API holds static_detail back.
      items: all('static_detail').map((e) => e.message),
      hint: aiFinished ? 'Not run for this submission' : `Up next: code reads your files for common problems. ${readLine}`,
      runningText: `Code is reading your files for common problems. ${readLine}`,
    })
  }
  if (type === 'dashboard') {
    // Code can't read a dashboard export: the step stays grey, never a false tick.
    defs.push({ key: 'verified', label: 'Verified with code', done: false, started: false, optional: true, hint: 'Not run for this type. Read by AI vision.' })
  }
  defs.push(
    {
      key: 'ai',
      label: 'AI evaluation',
      done: aiFinished,
      started: !!aiStart || status === 'evaluating',
      at: aiDone?.created_at,
      detail: aiDone?.message,
      hint: 'Each rubric skill gets marks with a reason and evidence',
      runningText: 'Scoring each rubric skill, with a reason and evidence',
    },
    { key: 'draft', label: 'Waiting for faculty review', done: draftReady, started: draftReady, hint: 'Your faculty gets the draft with all the evidence' },
    // Round 5 P1-3: release scheduled → the review is finished; the result opens at that time.
    scheduled
      ? { key: 'review', label: 'Faculty review', done: true, started: true, detail: `Reviewed · results open on ${formatIst(releaseAt!)}`, hint: '' }
      : { key: 'review', label: 'Faculty review', done: released, started: status === 'under_review' || status === 'ai_draft_ready' || status === 'reviewed', hint: 'Your faculty checks it and may adjust marks', runningText: 'Your faculty is reviewing it' },
    { key: 'released', label: 'Released to you', done: released, started: released, hint: scheduled ? `Results open on ${formatIst(releaseAt!)}` : 'Marks, feedback and next steps appear here', ...(scheduled ? { runningText: `Scheduled · opens ${formatIst(releaseAt!)}` } : {}) },
  )

  // Everything before a done step is done too (e.g. after release), except optional steps that never ran.
  for (let i = defs.length - 1, later = false; i >= 0; i--) {
    if (later && !defs[i].optional) defs[i].done = true
    if (defs[i].done) later = true
  }

  // Round 3 P1-8: strictly in order. The step in progress is the first one after the last done step (an optional
  // step that has not started is passed over); an optional step left behind it never ran, so it reads "Not run".
  let lastDone = -1
  defs.forEach((d, i) => d.done && (lastDone = i))
  const idx = defs.findIndex((d, i) => i > lastDone && !d.done && !(d.optional && !d.started))
  const stopped = status === 'needs_manual_review' || status === 'manual_review'
  const waiting = status === 'ready_for_evaluation'
  const steps: Step[] = defs.map((d, i) => {
    if (d.done) return { key: d.key, label: d.label, state: 'done', at: d.at, detail: d.detail, items: d.items?.length ? d.items : undefined }
    // Still waiting for evaluation: a code check that hasn't started may yet run, so it stays upcoming.
    if ((i < idx || idx === -1) && !(waiting && d.optional && !d.started)) return { key: d.key, label: d.label, state: 'skipped', detail: /^Not run/.test(d.hint) ? d.hint : 'Not run for this submission' }
    if (i !== idx) return { key: d.key, label: d.label, state: 'upcoming', detail: d.hint }
    if (stopped)
      return {
        key: d.key,
        label: d.label,
        state: 'stopped',
        at: d.at,
        detail: ingestDone ? "The AI couldn't evaluate this. Your faculty will mark it by hand." : "We couldn't read your work. Your faculty will review it.",
        items: d.items?.length ? d.items : undefined,
      }
    if (waiting) return { key: d.key, label: d.label, state: 'waiting', detail: 'Waiting for AI evaluation' }
    return { key: d.key, label: d.label, state: 'running', at: d.at, detail: d.runningText ?? d.hint, items: d.items?.length ? d.items : undefined, ...(scheduled && d.key === 'released' ? { scheduled: true } : {}) }
  })
  return {
    steps,
    position: idx === -1 ? steps.length : idx + 1,
    phase: idx === -1 ? 'done' : stopped ? 'stopped' : waiting ? 'waiting' : draftReady ? 'review' : 'running',
    startedAt: events[0]?.created_at,
    lastAt: events[events.length - 1]?.created_at,
    ...(scheduled ? { releaseAt: releaseAt! } : {}),
  }
}

/** No more changes expected without a person acting: stop polling. */
export function isSettled(status: string | undefined, isLatest = true) {
  if (!status) return false
  return !isLatest || ['released', 'needs_manual_review', 'manual_review', 'ai_draft_ready', 'under_review', 'reviewed'].includes(status)
}

/** Timeline times, in IST (the receipt and every list use the same zone). */
export const clock = (iso: string) => istClock(iso)

/** m:ss (or h:mm:ss) */
export function elapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

/** Older events (and the seeded demo) say "static checks"; students see plain words. */
export function plainWords(message: string): string {
  return message.replace(/\bstatic (checks?)\b/gi, '$1')
}

/** Pipeline order of event stages. Events in the same second are shown in this order (Reading before Safety). */
const STAGE_ORDER = [
  'submitted', 'validated',
  'ingest_started', 'ingest_detail', 'ingest_done', 'ingest_failed',
  'safety_started', 'safety_detail', 'safety_flag', 'safety_done',
  'verify_started', 'verify_detail', 'verify_done',
  'static_started', 'static_detail', 'static_done',
  'crosscheck_detail', 'relevance_warning',
  'eval_paused', 'ai_started', 'ai_done',
  'retry', 'resubmission_requested', 'release_scheduled', 'released',
  'concern_raised', 'concern_resolved', 'rereleased',
]
const rank = (stage: string) => {
  const i = STAGE_ORDER.indexOf(stage)
  return i === -1 ? STAGE_ORDER.length : i
}

/** Time (to the second) first, then pipeline stage, then id. Ids still drive the polling cursor. */
export function sortEvents<T extends { id: number; stage: string; created_at: string }>(events: T[]): T[] {
  const raw = (e: T) => Math.floor(new Date(e.created_at).getTime() / 1000)
  // "Your work was read" is written when the reading job ends, after its safety checks: show it before them
  // (final audit P3: Reading your work → Safety checks → Checked with code).
  const safety = events.filter((e) => e.stage === 'safety_started').map(raw)
  const firstSafety = safety.length ? Math.min(...safety) : Infinity
  const sec = (e: T) => (e.stage === 'ingest_done' ? Math.min(raw(e), firstSafety) : raw(e))
  return [...events].sort((a, b) => sec(a) - sec(b) || rank(a.stage) - rank(b.stage) || a.id - b.id)
}

/**
 * Round 11 #4: the student's simple progress, mapped from the real status only (no percentage, no time estimate):
 * Submission received → Checking your work → Waiting for faculty review → (Results scheduled) → Result available.
 * "Your faculty will mark it by hand" appears only when the server set needs_manual_review.
 */
export interface SimpleStep {
  key: 'received' | 'checking' | 'review' | 'scheduled' | 'result'
  label: string
  state: 'done' | 'current' | 'upcoming' | 'stopped'
  detail?: string
}
export interface SimpleProgress {
  steps: SimpleStep[]
  /** One line: where the work is and what happens next */
  line: string
  manual: boolean
  paused: boolean
}

const CHECKING = ['submitted', 'processing', 'ready_for_evaluation', 'evaluating']

export function simpleProgress(status: string, events: Pick<PipelineEvent, 'stage' | 'message'>[], releaseAt?: string | null): SimpleProgress {
  const released = status === 'released'
  const manual = status === 'needs_manual_review' || status === 'manual_review'
  const withFaculty = AFTER_REVIEW.includes(status) && !released
  const scheduled = !!releaseAt && withFaculty
  const checking = CHECKING.includes(status)
  const paused = checking && status === 'ready_for_evaluation' && events.some((e) => e.stage === 'eval_paused')
  const st = (done: boolean, current: boolean): SimpleStep['state'] => (done ? 'done' : current ? 'current' : 'upcoming')

  const steps: SimpleStep[] = [
    { key: 'received', label: 'Submission received', state: 'done' },
    manual
      ? { key: 'checking', label: 'Checking your work', state: 'stopped', detail: "We couldn't finish checking your work automatically." }
      : {
          key: 'checking',
          label: 'Checking your work',
          state: st(!checking, checking),
          ...(paused ? { detail: 'Paused: the daily checking limit was reached. It resumes automatically.' } : {}),
        },
    {
      key: 'review',
      label: 'Waiting for faculty review',
      state: manual ? 'current' : st(released || scheduled, withFaculty),
      ...(manual ? { detail: 'Your faculty will mark it by hand.' } : {}),
    },
  ]
  if (scheduled) steps.push({ key: 'scheduled', label: `Results scheduled · opens ${formatIst(releaseAt!)}`, state: 'current' })
  steps.push({ key: 'result', label: 'Result available', state: st(released, false) })

  const line = released
    ? 'Your result is available.'
    : manual
      ? "We couldn't finish checking your work. Your faculty will mark it by hand."
      : scheduled
        ? `Reviewed · results open on ${formatIst(releaseAt!)}. You'll get a notification then.`
        : withFaculty
          ? 'Your work has been checked. Your faculty will review it before publishing your marks.'
          : paused
            ? 'Checking is paused for now and resumes automatically. Nothing is lost.'
            : "We're checking your work."
  return { steps, line, manual, paused }
}
