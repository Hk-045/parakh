import { useEffect, useMemo, useRef, useState } from 'react'
import { outputsMatchText, typedInLine } from '@/lib/typedIn'
import { CalendarClock, Eye, Info, Loader2, MoreHorizontal, Plus, Trash2, TriangleAlert } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import StatusBadge from '@/components/StatusBadge'
import { AI_READ_TIP, VERIFIED_TIP, EXCEL_CHECKED_TIP } from '@/components/CheckBadge'
import { reasonHeadline } from '@/lib/sentence'
import { Button } from '@/components/ui/button'
import StableTextarea from '@/components/StableTextarea'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import ManualReviewTools, { OriginalWorkLinks } from './ManualReviewTools'
import { FLAG_LABEL, evidenceLabel, flagReason, fmt, needsReviewReason, type Detail, type Evidence } from '../SubmissionPanel'
import { formatIst, istTime, sameIstDay } from '@/lib/deadline'
import { finalTotal } from '@/lib/score'
import type { StudentResult } from '@/lib/student'
import ResultView from '@/pages/student/ResultView'
import { AFTER_RELEASE, releaseMeans } from '@/lib/releasePolicy'

/** Round 6 §3: every flag banner (injection, secrets, off-topic, AI vs code, other flags, manual review) in one style. */
const ASKS_FOR_FORMULA = /\b(?:formula|function|sumifs?|countifs?|averageifs?|[vx]lookup|index|match|sumproduct|pivot)/i

const FLAG_BANNER =
  'flex flex-col gap-1 rounded-lg border border-l-4 border-status-warning-fg/25 border-l-warning-icon bg-status-warning-bg px-3 py-2.5 text-[13px] text-status-warning-fg'

export interface RubricRow {
  id: string
  name: string
  description: string
  max_marks: number
}
interface AiCriterion {
  criterion_id: string
  name: string
  marks: number
  max_marks: number
  reason: string
  /** Below full marks: what cost the marks, shown as the headline */
  lost_because?: string
  evidence: Evidence[]
  confidence: 'high' | 'medium' | 'low'
  notes: string[]
  /** Off-topic work: the AI's own marks and reason before code set them to 0 */
  ai_marks?: number
  ai_reason?: string
}
export interface ReviewData {
  submission: {
    id: string
    assignment_id: string
    type: string
    status: string
    is_latest: boolean
    is_late: boolean
    late_penalty_pct: number
    submitted_at: string
    manual_review_reason: string | null
    github_url?: string | null
    deployed_url?: string | null
    commit_sha?: string | null
    files?: { index: number; name: string; size: number; mime: string }[]
    resubmit_requested_at?: string | null
    resubmit_reason?: string | null
    student_name: string
    /** Round 14 B4: "Inactive student" / "No longer in this batch" (label only) */
    student_note?: string | null
    cohort_name: string | null
    assignment_title: string
    deadline: string
    concern_window_days?: number | null
  }
  rubric: RubricRow[]
  max_total: number
  reviewable: boolean
  review: {
    evaluation_id: string | null
    version: number
    ai_result: {
      relevance?: 'relevant' | 'partial' | 'off_topic'
      relevance_note?: string
      requirements?: { requirement: string; status: 'found' | 'missing' | 'partly'; evidence: Evidence[] }[]
      criteria: AiCriterion[]
      confidence: 'high' | 'medium' | 'low'
      confidence_reasons: string[]
      flags: { type: string; detail: string; source: 'ai' | 'code' }[]
      strengths: string[]
      improvements: string[]
      badge: 'verified' | 'ai_read'
      cross_check?: { total: number } | null
      static_checks?: { total: number }
    } | null
    final_result: { criteria: { criterion_id: string; marks: number; faculty_note: string }[]; note_to_student: string; strengths?: string[]; improvements?: string[]; feedback_edited?: boolean } | null
    reviewed_at: string | null
    reviewed_by_name: string | null
    released_at: string | null
    /** "Release after the deadline": goes out at this time */
    release_at?: string | null
    released_by_name: string | null
    /** Round 4: set by a re-release; released_at stays the original time (the concern window counts from it) */
    rereleased_at?: string | null
    rereleased_by_name?: string | null
    concerns_close_at: string | null
  }
  /** An AI draft or a saved review exists, so it can be released as it is */
  releasable: boolean
  draft: { draft: { criteria: { criterion_id: string; marks: number | null; note: string }[]; note_to_student: string; strengths?: string[]; improvements?: string[] }; base_version: number; updated_at: string } | null
  /** Round 12B #9: the student resubmitted after this review; it is shown for reference and never applied here. */
  earlier_review?: EarlierReview | null
}
export interface EarlierReview {
  submission_id: string
  submitted_at: string
  reviewed_at: string
  reviewed_by_name: string | null
  total: number | null
  max_total: number | null
  criteria: { criterion_id: string; marks: number | null; max_marks: number }[]
  note_to_student: string | null
}

/** What the faculty member is editing: marks as typed (string), a note per criterion, and the note to the student. */
export interface Marking {
  marks: Record<string, string>
  notes: Record<string, string>
  noteToStudent: string
  /** "Done well" and "Improve next" as the student will see them (start from the AI's, faculty can edit) */
  strengths: string[]
  improvements: string[]
}

const toText = (n: number | null | undefined) => (n === null || n === undefined || Number.isNaN(n) ? '' : String(n))

/** Start from: my unsaved draft (if it was made on the current version), else the saved review, else the AI draft, else empty (manual review). */
export function initialMarking(d: ReviewData): { marking: Marking; fromDraft: boolean } {
  const base: Marking = {
    marks: {},
    notes: {},
    noteToStudent: '',
    strengths: d.review.final_result?.strengths ?? d.review.ai_result?.strengths ?? [],
    improvements: d.review.final_result?.improvements ?? d.review.ai_result?.improvements ?? [],
  }
  const ai = new Map((d.review.ai_result?.criteria ?? []).map((c) => [c.criterion_id, c]))
  const saved = new Map((d.review.final_result?.criteria ?? []).map((c) => [c.criterion_id, c]))
  for (const r of d.rubric) {
    const s = saved.get(r.id)
    base.marks[r.id] = s ? toText(s.marks) : toText(ai.get(r.id)?.marks)
    base.notes[r.id] = s?.faculty_note ?? ''
  }
  base.noteToStudent = d.review.final_result?.note_to_student ?? ''
  if (d.draft && d.draft.base_version === d.review.version) {
    for (const c of d.draft.draft.criteria) {
      if (!(c.criterion_id in base.marks)) continue
      base.marks[c.criterion_id] = toText(c.marks)
      base.notes[c.criterion_id] = c.note ?? ''
    }
    base.noteToStudent = d.draft.draft.note_to_student ?? ''
    if (d.draft.draft.strengths) base.strengths = d.draft.draft.strengths
    if (d.draft.draft.improvements) base.improvements = d.draft.draft.improvements
    return { marking: base, fromDraft: true }
  }
  return { marking: base, fromDraft: false }
}

/** Same rule as the server: steps of 0.5, between 0 and max. */
export const clampMarks = (v: number, max: number) => Math.min(Math.max(Math.round(v * 2) / 2, 0), max)
const parse = (s: string) => (s.trim() === '' ? null : Number(s))

export function totals(d: ReviewData, m: Marking) {
  const given: number[] = []
  let missing = 0
  for (const r of d.rubric) {
    const v = parse(m.marks[r.id] ?? '')
    if (v === null || Number.isNaN(v)) missing++
    else given.push(clampMarks(v, r.max_marks))
  }
  return { ...finalTotal(given, d.submission.is_late ? d.submission.late_penalty_pct : 0), missing }
}

export default function MarkingPanel({
  data,
  detail,
  marking,
  setMarking,
  onEvidence,
  saving,
  saveState,
  onSave,
  onRelease,
  onDiscard,
  hasDraft,
  onCancelSchedule,
  edit,
}: {
  data: ReviewData
  detail: Detail | undefined
  marking: Marking
  setMarking: (fn: (m: Marking) => Marking) => void
  onEvidence: (e: Evidence) => void
  saving: boolean
  saveState: string
  onSave: (next: boolean) => void
  /** Saves unsaved edits first, then releases to the student */
  onRelease: (next: boolean) => void
  onDiscard: () => void
  hasDraft: boolean
  onCancelSchedule: () => void
  /** Round 3 P1-4: a released result opens read-only; "Edit marks" unlocks it, Save keeps a draft, Re-release sends it. */
  edit?: { on: boolean; saved: boolean; onStart: () => void; onCancel: () => void; onSave: () => void; onRerelease: () => void }
}) {
  const ai = data.review.ai_result
  const aiBy = useMemo(() => new Map((ai?.criteria ?? []).map((c) => [c.criterion_id, c])), [ai])
  const t = totals(data, marking)
  const safety = detail?.safety_check
  const reviewReason = ai
    ? needsReviewReason({
        flags: ai.flags,
        injection: safety?.injection[0] ?? null,
        secrets: safety?.secrets ?? null,
        confidence: ai.confidence,
        reasons: ai.confidence_reasons,
        lessSure: (ai.criteria ?? []).filter((c) => c.confidence !== 'high').map((c) => c.name),
      })
    : null
  const disagree = (ai?.flags ?? []).filter((f) => f.type === 'ai_code_disagree' && !(reviewReason && sameText(f.detail, reviewReason)))
  const offTopic = ai?.relevance === 'off_topic'
  // Round 7: a requirement asking for a formula or function is "Partly" when code found no formulas in the workbook
  // (the server sets this for new results; this keeps results stored before the rule consistent).
  const reqStatus = (q: { requirement: string; status: 'found' | 'missing' | 'partly' }) =>
    q.status === 'found' && detail?.excel_check?.formula_count === 0 && ASKS_FOR_FORMULA.test(q.requirement) ? 'partly' : q.status
  // Round 12B #19: a flag whose whole detail is the "Needs your review" line is not said again in a banner.
  const saidAbove = (f: { detail: string }) => !!reviewReason && sameText(f.detail, reviewReason)
  const otherFlags = (ai?.flags ?? []).filter((f) => !['ai_code_disagree', 'prompt_injection', 'off_topic'].includes(f.type) && !saidAbove(f))
  const manual = !ai
  const editingReleased = !!edit?.on && data.submission.status === 'released'
  const locked = !data.reviewable && !editingReleased
  // Did the faculty member move any mark away from the AI's? Then the header reads "Your marks … · AI x".
  const editedAny =
    !!ai &&
    data.rubric.some((r) => {
      const a = aiBy.get(r.id)
      const v = parse(marking.marks[r.id] ?? '')
      return !!a && v !== null && !Number.isNaN(v) && clampMarks(v, r.max_marks) !== a.marks
    })
  const aiRaw = Math.round((ai?.criteria ?? []).reduce((n, c) => n + c.marks, 0) * 100) / 100
  const aiAfter = Math.round((aiRaw - Math.round(aiRaw * t.pct) / 100) * 100) / 100
  // Round 12B #5: a released result leads with the released marks; the AI draft is the second line, only when there was one.
  const released = data.submission.status === 'released' && !!data.review.released_at && !editingReleased
  const hasAiMarks = !!ai && (ai.criteria ?? []).length > 0
  // Round 12B #7: who and what the actions below apply to, always in view.
  const footerWho = (
    <p className="flex items-baseline justify-between gap-2 text-[13px]" data-testid="footer-student">
      <span className="min-w-0 truncate font-semibold">{data.submission.student_name}</span>
      <span className="shrink-0 text-muted-foreground tabular-nums">
        {t.missing > 0 ? 'not all marked' : `${fmt(t.after)}/${fmt(data.max_total)}${t.pct > 0 ? ' final' : ''}`}
      </span>
    </p>
  )

  return (
    <div className="flex min-h-full flex-col gap-4">
      {/* Sticky score: what the student would get now, and how it compares with the AI draft. */}
      {released ? (
        <div className="sticky top-0 z-10 -mx-5 flex flex-col gap-0.5 border-b bg-card px-5 py-3" data-testid="released-score">
          <span className="flex items-baseline justify-between gap-2">
            <span className="text-[13px] font-semibold text-muted-foreground">Released result</span>
            <span className="text-right tabular-nums">
              <span className="text-[26px] leading-none font-semibold">{fmt(t.after)}</span>
              <span className="text-base text-muted-foreground"> / {fmt(data.max_total)}</span>
            </span>
          </span>
          {t.pct > 0 && (
            <span className="text-meta text-right tabular-nums">
              {fmt(t.total)} minus {fmt(t.penalty)} late penalty ({t.pct}%)
            </span>
          )}
          {hasAiMarks && (
            <span className="text-meta text-right tabular-nums" data-testid="ai-suggested">
              AI suggested {fmt(aiAfter)} / {fmt(data.max_total)}
              {editedAny ? ' · faculty adjusted' : ' · kept as suggested'}
            </span>
          )}
        </div>
      ) : (
        <div className="sticky top-0 z-10 -mx-5 flex items-baseline justify-between gap-2 border-b bg-card px-5 py-3">
          <span className="text-[13px] font-semibold text-muted-foreground">{manual || editedAny ? 'Your marks' : 'AI draft'}</span>
          <span className="text-right tabular-nums">
            <span className="text-[26px] leading-none font-semibold">{fmt(t.after)}</span>
            <span className="text-base text-muted-foreground"> / {fmt(data.max_total)}</span>
            {ai && editedAny && <span className="text-[13px] text-muted-foreground"> · AI {fmt(aiAfter)}</span>}
          </span>
        </div>
      )}
      {ai && (
        // Round 12B #19: one chip per warning, each once: the confidence, then every distinct flag. How it was checked
        // is plain text with an ⓘ.
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1" data-testid="warning-chips">
          <ConfidenceBadge confidence={ai.confidence} reasons={ai.confidence_reasons} />
          {flagChips(ai.flags).map((label) => (
            <StatusBadge key={label} label={label} tone="warning" />
          ))}
          <MethodNote verified={ai.badge === 'verified'} excel={data.submission.type === 'excel'} />
        </div>
      )}
      {ai && reviewReason && (
        // Round 11 #3: the reason in one line, from the draft's own flags and checks.
        <p className="-mt-2 flex items-start gap-1.5 text-[13px] font-medium text-foreground">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning-icon" aria-hidden />
          <span>
            Needs your review: {reviewReason}.
            {reasonPlace(reviewReason) && (
              <>
                {' '}
                <button type="button" className="font-semibold whitespace-nowrap text-link underline-offset-2 hover:underline" onClick={() => onEvidence(reasonPlace(reviewReason)!.evidence)}>
                  View {reasonPlace(reviewReason)!.label} →
                </button>
              </>
            )}
          </span>
        </p>
      )}
      {/* What code checked, as a fact of its own: "4 of 5 answers correct" is not the AI's confidence. */}
      {codeFact(detail) && <p className="text-meta tabular-nums">{codeFact(detail)}</p>}
      {data.earlier_review && <EarlierReviewNote r={data.earlier_review} rubric={data.rubric} />}
      {t.pct > 0 && !released && (
        <p className="rounded-lg bg-status-warning-bg px-3 py-2 text-[13px] text-status-warning-fg tabular-nums">
          Late: {fmt(t.total)} minus {fmt(t.penalty)} late penalty ({t.pct}%) = {fmt(t.after)}. Computed by code; the student sees it with the result.
        </p>
      )}

      {/* Banners: prompt injection, security findings, AI vs code, manual review */}
      {safety && safety.injection.length > 0 && (
        <div role="alert" className={FLAG_BANNER}>
          <span className="flex items-center gap-1.5 font-semibold">
            <TriangleAlert className="size-4 shrink-0 text-warning-icon" aria-hidden />
            {/* Round 12B #19: the reason line above already names the place; here, what it says. */}
            {reviewReason?.startsWith('Possible hidden instruction') ? 'What the hidden instruction says' : `Possible prompt injection: ${safety.injection[0].at}`}
            {safety.injection.length > 1 && ` (and ${safety.injection.length - 1} more)`}
          </span>
          <span className="font-mono text-xs break-words">{safety.injection[0].snippet}</span>
          <span>The AI was told to ignore it. No marks were changed: check the work and decide.</span>
        </div>
      )}
      {safety && safety.secrets.length > 0 && (
        <div className={FLAG_BANNER}>
          <span className="flex items-center gap-1.5 font-semibold">
            <TriangleAlert className="size-4 shrink-0 text-warning-icon" aria-hidden />
            Security findings ({safety.secrets.length})
          </span>
          {safety.secrets.slice(0, 4).map((s, i) => (
            <span key={i} className="break-words">
              {s.label} · {s.at} · <span className="font-mono text-xs">{s.masked}</span>
            </span>
          ))}
          <span>Values are masked. The advice reaches the student with the feedback.</span>
        </div>
      )}
      {offTopic && ai && (
        <div role="alert" className={FLAG_BANNER}>
          <span className="flex items-center gap-1.5 font-semibold">
            <TriangleAlert className="size-4 shrink-0 text-warning-icon" aria-hidden />
            Off-topic submission · needs manual review
          </span>
          <span>{ai.relevance_note || "The work doesn't match the assignment."} Code set every skill to 0. It is never released in bulk.</span>
          {!locked && (
            <button
              type="button"
              className="self-start font-medium underline underline-offset-2 hover:no-underline"
              onClick={() =>
                setMarking((m) => ({
                  ...m,
                  marks: Object.fromEntries(data.rubric.map((r) => [r.id, toText(aiBy.get(r.id)?.ai_marks ?? aiBy.get(r.id)?.marks)])),
                }))
              }
            >
              Show AI's marks anyway ({fmt(Math.round((ai.criteria ?? []).reduce((n, c) => n + (c.ai_marks ?? c.marks), 0) * 100) / 100)} / {fmt(data.max_total)})
            </button>
          )}
        </div>
      )}
      {disagree.length > 0 && (
        <div role="alert" className={FLAG_BANNER}>
          <span className="flex items-center gap-1.5 font-semibold">
            <TriangleAlert className="size-4 shrink-0 text-warning-icon" aria-hidden />
            AI and code check disagree
          </span>
          {disagree.map((f, i) => (
            <span key={i}>{f.detail}</span>
          ))}
        </div>
      )}
      {otherFlags.length > 0 && (
        <ul className={FLAG_BANNER}>
          {otherFlags.map((f, i) => (
            <li key={i} className="flex gap-1.5">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning-icon" aria-hidden />
              <span className="min-w-0">
              {/* The detail often starts with the label already: show it once. */}
              {f.detail.toLowerCase().startsWith((FLAG_LABEL[f.type] ?? f.type).toLowerCase()) ? (
                <>
                  <span className="font-semibold">{f.detail.slice(0, (FLAG_LABEL[f.type] ?? f.type).length)}</span>
                  {f.detail.slice((FLAG_LABEL[f.type] ?? f.type).length)}
                </>
              ) : (
                <>
                  <span className="font-semibold">{FLAG_LABEL[f.type] ?? f.type}:</span> {f.detail}
                </>
              )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {manual && (
        <p className={FLAG_BANNER}>
          <span className="font-semibold">Needs manual review.</span> There is no AI draft{data.submission.manual_review_reason ? ` (${data.submission.manual_review_reason})` : ''}. Mark each skill from the rubric, read it again, or ask the student to submit again.
        </p>
      )}
      {manual && data.submission.is_latest && !data.review.released_at && (
        <ManualReviewTools sub={data.submission} canRetry={['needs_manual_review', 'manual_review'].includes(data.submission.status) && !data.review.final_result} />
      )}
      {!manual && <OriginalWorkLinks sub={data.submission} />}
      {data.review.reviewed_at && (
        <p className="text-meta">
          Saved{data.review.reviewed_by_name ? ` by ${data.review.reviewed_by_name}` : ''} {formatIst(data.review.reviewed_at)}.
          {!data.review.released_at && ' Release it when you are ready.'}
        </p>
      )}

      <ol className="flex flex-col">
        {data.rubric.map((r) => (
          <CriterionRow
            key={r.id}
            r={r}
            ai={aiBy.get(r.id)}
            value={marking.marks[r.id] ?? ''}
            note={marking.notes[r.id] ?? ''}
            disabled={locked}
            onValue={(v) => setMarking((m) => ({ ...m, marks: { ...m.marks, [r.id]: v } }))}
            onNote={(v) => setMarking((m) => ({ ...m, notes: { ...m.notes, [r.id]: v } }))}
            onEvidence={onEvidence}
            draftConfidence={ai?.confidence}
          />
        ))}
      </ol>

      {ai?.requirements && ai.requirements.length > 0 && (
        // SQL: the Q chips already answer this, so the list starts closed.
        <details open={!detail?.sql_check} className="group flex flex-col gap-1.5 border-t pt-3 text-[13px]" aria-label="Requirements">
          <summary className="cursor-pointer font-semibold marker:text-muted-foreground">
            {detail?.sql_check ? <span className="group-open:hidden">Show requirements</span> : null}
            <span className={detail?.sql_check ? 'hidden group-open:inline' : ''}>Requirements from the task</span>{' '}
            <span className="font-normal text-muted-foreground">
              · {ai.requirements.filter((q) => reqStatus(q) === 'found').length} of {ai.requirements.length} answered (read by AI)
            </span>
          </summary>
          <ul className="mt-1.5 flex flex-col gap-1">
            {ai.requirements.map((q, i) => (
              <li key={i} className="flex flex-wrap items-center gap-1.5">
                <StatusBadge
                  label={reqStatus(q) === 'found' ? 'Answered' : reqStatus(q) === 'partly' ? 'Partly' : 'Missing'}
                  tone={reqStatus(q) === 'found' ? 'success' : 'warning'}
                  className="h-5 text-[11px]"
                />
                <span>{q.requirement}</span>
                {q.evidence.map((e, j) => (
                  <button
                    key={j}
                    type="button"
                    onClick={() => onEvidence(e)}
                    className="max-w-full rounded bg-muted px-1.5 py-0.5 text-left font-mono text-[11px] break-all text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    {evidenceLabel(e)}
                  </button>
                ))}
              </li>
            ))}
          </ul>
        </details>
      )}

      <label className="flex flex-col gap-1.5 border-t pt-3 text-[13px] font-semibold">
        Note to student
        <DraftTextarea
          rows={2}
          value={marking.noteToStudent}
          disabled={locked}
          maxLength={2000}
          placeholder="Optional. Shown with the result after release."
          onValue={(v) => setMarking((m) => ({ ...m, noteToStudent: v }))}
          className="font-normal"
        />
      </label>

      <FeedbackEditor
        label="Done well"
        items={marking.strengths}
        aiItems={ai?.strengths ?? []}
        disabled={locked}
        onChange={(fn) => setMarking((m) => ({ ...m, strengths: fn(m.strengths) }))}
      />
      <FeedbackEditor
        label="Improve next"
        items={marking.improvements}
        aiItems={ai?.improvements ?? []}
        disabled={locked}
        onChange={(fn) => setMarking((m) => ({ ...m, improvements: fn(m.improvements) }))}
      />
      <StudentPreview data={data} marking={marking} />

      {editingReleased ? (
        <div className="sticky bottom-0 z-10 -mx-5 mt-auto flex flex-col gap-2 border-t bg-card px-5 pt-3 pb-4">
          {footerWho}
          {t.missing > 0 && <p className="text-meta">Give marks for {t.missing} more {t.missing === 1 ? 'skill' : 'skills'} to save.</p>}
          <div className="flex gap-2">
            <Button className="flex-1" disabled={saving || t.missing > 0 || !edit!.saved || hasDraft} onClick={edit!.onRerelease} title="Send the saved changes to the student">
              {saving && <Loader2 className="size-4 animate-spin" />} Re-release
            </Button>
            <Button variant="outline" disabled={saving || t.missing > 0 || !hasDraft} onClick={edit!.onSave}>
              Save changes
            </Button>
            <Button variant="ghost" disabled={saving} onClick={edit!.onCancel}>
              Cancel
            </Button>
          </div>
          <p className="text-meta" aria-live="polite">
            {hasDraft
              ? 'Editing a released result. Save your changes, then Re-release to show them to the student.'
              : edit!.saved
                ? "Changes saved. Re-release to update the student's result."
                : 'Editing a released result. Change marks or feedback, then Save changes.'}
          </p>
        </div>
      ) : locked ? (
        // Round 6 §3: a released result reads differently from the action footer (green top rule, tinted).
        <p className="sticky bottom-0 z-10 -mx-5 mt-auto flex flex-wrap items-center gap-x-1.5 border-t-2 border-t-verified bg-[#F2F8F4] px-5 pt-3 pb-4 text-[13px]">
          {data.submission.status === 'released' && data.review.released_at ? (
            <>
              <span>
                Released {formatIst(data.review.released_at)}
                {data.review.released_by_name ? ` by ${data.review.released_by_name}` : ''}
                {data.review.rereleased_at
                  ? ` · Updated ${sameIstDay(data.review.rereleased_at, data.review.released_at) ? `${istTime(Date.parse(data.review.rereleased_at))} IST` : formatIst(data.review.rereleased_at)}${
                      data.review.rereleased_by_name && data.review.rereleased_by_name !== data.review.released_by_name ? ` by ${data.review.rereleased_by_name}` : ''
                    }`
                  : ''}
              </span>
              {data.submission.is_latest && edit && (
                <>
                  <span aria-hidden>·</span>
                  <button type="button" className="font-medium text-primary hover:underline" onClick={edit.onStart}>
                    Edit marks
                  </button>
                </>
              )}
              {data.review.concerns_close_at && (
                <span className="w-full text-meta">
                  {Date.now() < Date.parse(data.review.concerns_close_at)
                    ? `The student can ask for a review until ${formatIst(data.review.concerns_close_at)}. ${AFTER_RELEASE}`
                    : `The review window closed ${formatIst(data.review.concerns_close_at)}. ${AFTER_RELEASE}`}
                </span>
              )}
            </>
          ) : data.submission.status === 'released'
              ? 'This result is released.'
              : !data.submission.is_latest
                ? 'The student submitted again; review the latest submission.'
                : 'This submission is still being read or evaluated.'}
        </p>
      ) : (
        <div className="sticky bottom-0 z-10 -mx-5 mt-auto flex flex-col gap-2 border-t bg-card px-5 pt-3 pb-4">
          {data.review.release_at && (
            <p className="flex items-center justify-between gap-2 rounded-lg border border-l-4 border-status-success-fg/20 border-l-verified bg-status-success-bg px-3 py-2 text-[13px] text-status-success-fg">
              <span className="flex items-center gap-1.5">
                <CalendarClock className="size-4 shrink-0" aria-hidden />
                Release scheduled for {formatIst(data.review.release_at)}. Saved changes go out with it.</span>
              <button type="button" className="shrink-0 font-medium hover:underline" onClick={onCancelSchedule}>
                Cancel
              </button>
            </p>
          )}
          {footerWho}
          {t.missing > 0 && <p className="text-meta">Give marks for {t.missing} more {t.missing === 1 ? 'skill' : 'skills'} to save or release.</p>}
          <div className="flex gap-2">
            <Button className="flex-1" disabled={saving || t.missing > 0} onClick={() => onRelease(true)} title="Release and open the next one (R)">
              {saving && <Loader2 className="size-4 animate-spin" />} Release and next
            </Button>
            <Button variant="outline" disabled={saving || t.missing > 0} onClick={() => onSave(true)} title="Save without releasing, open the next one (Shift+S)">
              Save and next
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" aria-label="More actions" disabled={saving || t.missing > 0}>
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem onSelect={() => onRelease(false)}>Release (stay here)</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onSave(false)}>
                  Save review <span className="ml-auto text-xs text-muted-foreground">S</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div className="flex items-center justify-between gap-2 text-meta">
            <span aria-live="polite">{saveState || releaseMeans(data.submission.concern_window_days)}</span>
            {hasDraft && (
              <button type="button" className="shrink-0 text-primary hover:underline" onClick={onDiscard}>
                Discard changes
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function CriterionRow({
  r,
  ai,
  value,
  note,
  disabled,
  onValue,
  onNote,
  onEvidence,
  draftConfidence,
}: {
  r: RubricRow
  ai: AiCriterion | undefined
  value: string
  note: string
  disabled: boolean
  onValue: (v: string) => void
  onNote: (v: string) => void
  onEvidence: (e: Evidence) => void
  draftConfidence?: 'high' | 'medium' | 'low'
}) {
  const v = parse(value)
  const bad = value.trim() !== '' && (v === null || Number.isNaN(v) || v < 0 || v > r.max_marks)
  const shown = v !== null && !Number.isNaN(v) ? clampMarks(v, r.max_marks) : null
  const edited = !!ai && shown !== null && shown !== ai.marks
  const [noteOpen, setNoteOpen] = useState(!!note)
  // Round 2 P3: a click on "Add a note" puts the cursor in the box; a note that is already there does not take focus on load.
  const openedByClick = useRef(false)
  const wasEdited = useRef(edited)
  useEffect(() => {
    // The "why" box opens the first time the marks move away from the AI's.
    if (edited && !wasEdited.current) setNoteOpen(true)
    wasEdited.current = edited
  }, [edited])
  const id = `marks-${r.id}`
  return (
    <li className="flex flex-col gap-1.5 border-t py-3 first:border-t-0 first:pt-0">
      <div className="flex items-start justify-between gap-3">
        <label htmlFor={id} className="font-semibold" title={r.description}>
          {r.name}
        </label>
        <span className="flex shrink-0 items-center gap-1 text-[13px] text-muted-foreground">
          <input
            id={id}
            aria-label={`${r.name}: marks out of ${fmt(r.max_marks)}`}
            type="number"
            inputMode="decimal"
            min={0}
            max={r.max_marks}
            step={0.5}
            value={value}
            disabled={disabled}
            aria-invalid={bad || undefined}
            onChange={(e) => onValue(e.target.value)}
            onBlur={() => shown !== null && String(shown) !== value && onValue(String(shown))}
            className={cn(
              'w-16 rounded-md border border-[#C9D3CB] px-1.5 py-1.5 text-center text-sm font-semibold text-foreground tabular-nums focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:bg-muted',
              bad && 'border-status-error-fg',
            )}
          />
          <span className="tabular-nums">/ {fmt(r.max_marks)}</span>
        </span>
      </div>
      {bad && <span className="text-[12px] text-status-error-fg">Use a number from 0 to {fmt(r.max_marks)} (steps of 0.5).</span>}
      <div className="flex flex-wrap items-center gap-1.5">
        {edited && <StatusBadge label={`Edited · AI ${fmt(ai!.marks)} → you ${fmt(shown!)}`} tone="ai" className="h-5 text-[11px] tabular-nums" />}
        {/* Round 12B #19: only when this skill is less sure than the draft as a whole (the chip at the top says the rest). */}
        {ai && ai.confidence !== 'high' && ai.confidence !== draftConfidence && <StatusBadge status={`${ai.confidence}_confidence`} className="h-5 text-[11px]" />}
      </div>
      {ai ? <ReasonBlock ai={ai} max={r.max_marks} /> : <p className="text-meta">{r.description}</p>}
      {ai && ai.evidence.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {ai.evidence.map((e, i) => (
            <button
              key={i}
              type="button"
              title={e.quote ?? 'Open this in the work'}
              onClick={() => onEvidence(e)}
              className="max-w-full rounded bg-muted px-1.5 py-0.5 text-left font-mono text-[11px] break-all text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              {evidenceLabel(e)}
            </button>
          ))}
        </div>
      )}
      {noteOpen ? (
        <DraftTextarea
          rows={2}
          value={note}
          disabled={disabled}
          maxLength={1000}
          aria-label={`Why, for ${r.name}`}
          autoFocus={openedByClick.current}
          placeholder={edited ? 'Why did you change it? (optional, helps the AI learn)' : 'Note on this skill (optional)'}
          onValue={onNote}
          className="text-[13px]"
        />
      ) : (
        !disabled && (
          <button type="button" className="self-start text-[12px] text-primary hover:underline" onClick={() => { openedByClick.current = true; setNoteOpen(true) }}>
            Add a note
          </button>
        )
      )}
    </li>
  )
}

/** Round 2 P0: the shared uncontrolled box; React never writes it while the faculty types. */
const DraftTextarea = StableTextarea

/** One list of feedback points for the student: edit, delete or add. The AI's original stays stored beside it. */
function FeedbackEditor({ label, items, aiItems, disabled, onChange }: { label: string; items: string[]; aiItems: string[]; disabled: boolean; onChange: (fn: (v: string[]) => string[]) => void }) {
  const edited = items.length !== aiItems.length || items.some((x, i) => x !== aiItems[i])
  // Round 3 P2-13: "Add a point" puts the cursor in the new box (only that click, never on load).
  const [focusAt, setFocusAt] = useState<number | null>(null)
  return (
    <section className="flex flex-col gap-1.5 text-[13px]">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">{label}</span>
        {edited && !disabled && aiItems.length > 0 && (
          <button type="button" className="text-meta hover:underline" onClick={() => onChange(() => aiItems)}>
            Undo my edits
          </button>
        )}
      </div>
      {items.length === 0 && <p className="text-meta">No points. {disabled ? '' : 'Add one if it helps the student.'}</p>}
      <ul className="flex flex-col gap-1.5">
        {items.map((x, i) => (
          <li key={i} className="flex items-start gap-1.5">
            <DraftTextarea
              rows={2}
              value={x}
              disabled={disabled}
              maxLength={400}
              aria-label={`${label} point ${i + 1}`}
              autoFocus={i === focusAt}
              onValue={(v) => onChange((cur) => cur.map((y, j) => (j === i ? v : y)))}
              className="min-h-0 font-normal"
            />
            {!disabled && (
              <button type="button" aria-label={`Delete ${label} point ${i + 1}`} onClick={() => onChange((cur) => cur.filter((_, j) => j !== i))} className="mt-1.5 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                <Trash2 className="size-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {!disabled && items.length < 8 && (
        <button
          type="button"
          onClick={() => {
            setFocusAt(items.length)
            onChange((cur) => [...cur, ''])
          }}
          className="inline-flex w-fit items-center gap-1 text-[13px] font-medium text-link hover:underline"
        >
          <Plus className="size-3.5" /> Add a point
        </button>
      )}
    </section>
  )
}

/**
 * Round 12B #4: "Preview as student" is the student's own result page (ResultView), built by the server with the
 * student route's own builder from the marks and text on this page: "Where you lost marks", the biggest gap,
 * evidence and code checks included, through the same answer guard. Nothing is saved; "Ask for review" is shown
 * disabled.
 */
interface PreviewResponse {
  receipt: { id: string; deadline: string; sql_answers: { label: string; query: string }[] | null }
  result: StudentResult
  unmarked: string[]
  /** Round 12D #4: before the deadline, the faculty's own words that name a protected value (shown as written) */
  protected_warnings?: { where: string; values: string[] }[]
}

/** The preview request: the marks and text on this page (nothing is saved). */
export function previewBody(data: ReviewData, marking: Marking) {
  return {
    version: data.review.version,
    submission_id: data.submission.id,
    criteria: data.rubric.map((r) => {
      const v = marking.marks[r.id]?.trim()
      return { criterion_id: r.id, marks: v && !Number.isNaN(Number(v)) ? Number(v) : null, note: marking.notes[r.id] ?? '' }
    }),
    note_to_student: marking.noteToStudent,
    strengths: marking.strengths.map((x) => x.trim()).filter(Boolean),
    improvements: marking.improvements.map((x) => x.trim()).filter(Boolean),
  }
}

/**
 * Round 12D #4: before the deadline, the student's page hides expected values in the AI's words, but the faculty's own
 * words go out as written. When they name one, the faculty is told where (preview and the early-release dialog).
 */
export function ProtectedWarnings({ items }: { items?: { where: string; values: string[] }[] }) {
  if (!items?.length) return null
  return (
    <div className="rounded-lg bg-status-warning-bg px-3 py-2 text-[13px] text-status-warning-fg" role="alert" data-testid="protected-warning">
      <p className="font-semibold">Your own words name an expected answer. Students see your text exactly as written:</p>
      <ul className="mt-1 list-disc pl-5">
        {items.map((w, i) => (
          <li key={i}>
            {w.where}: {w.values.join(', ')}
          </li>
        ))}
      </ul>
      <p className="mt-1">Edit it, or release after the deadline.</p>
    </div>
  )
}

/** Round 12D #4: the warnings for the early-release dialog (the same request as the preview). */
export function useProtectedWarnings(data: ReviewData | undefined, marking: Marking | null | undefined, enabled: boolean) {
  const body = data && marking ? previewBody(data, marking) : null
  return useQuery({
    queryKey: ['review', 'preview', data?.submission.id, JSON.stringify(body)],
    queryFn: () => api<PreviewResponse>(`/faculty/review/${data!.submission.id}/preview`, { method: 'POST', body: JSON.stringify(body) }),
    enabled: enabled && !!body,
    staleTime: 60_000,
  })
}

function StudentPreview({ data, marking }: { data: ReviewData; marking: Marking }) {
  const [open, setOpen] = useState(false)
  const body = previewBody(data, marking)
  const view = useQuery({
    queryKey: ['review', 'preview', data.submission.id, JSON.stringify(body)],
    queryFn: () => api<PreviewResponse>(`/faculty/review/${data.submission.id}/preview`, { method: 'POST', body: JSON.stringify(body) }),
    enabled: open,
    staleTime: 60_000,
  })
  const v = view.data
  return (
    <>
      <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => setOpen(true)}>
        <Eye /> Preview as student
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className="flex max-h-[min(90vh,calc(100dvh-2rem))] w-[calc(100vw-2rem)] flex-col gap-0 p-0 sm:max-w-3xl"
          // Focus the dialog itself, not its first button: a badge's tooltip would open on focus and take the first Escape.
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            ;(e.currentTarget as HTMLElement | null)?.focus()
          }}
        >
          <DialogHeader className="border-b px-6 pt-5 pb-3">
            <DialogTitle>Preview as student · {data.submission.assignment_title}</DialogTitle>
            <DialogDescription>
              What {data.submission.student_name} will see after release, from the marks on this page. Nothing is saved, and the student's buttons are off.
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 overflow-x-hidden overflow-y-auto bg-background px-4 py-4 [overflow-wrap:anywhere] sm:px-6" data-testid="student-preview">
            {view.isError ? (
              <p className="text-meta">Couldn't build the preview. {view.error.message}</p>
            ) : !v ? (
              <p className="text-meta">Loading the preview…</p>
            ) : (
              <div className="flex flex-col gap-3">
                <ProtectedWarnings items={v.protected_warnings} />
                {v.unmarked.length > 0 && (
                  <p className="rounded-lg bg-status-warning-bg px-3 py-2 text-[13px] text-status-warning-fg">
                    No marks yet for {v.unmarked.join(', ')}: shown as 0 here.
                  </p>
                )}
                <ResultView s={v.receipt} r={v.result} preview />
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Round 12B #9: the earlier review, for reference only (the marks above are this submission's own). */
function EarlierReviewNote({ r, rubric }: { r: EarlierReview; rubric: RubricRow[] }) {
  const name = (id: string) => rubric.find((c) => c.id === id)?.name ?? 'Skill'
  return (
    <details className="rounded-lg border bg-background px-3 py-2 text-[13px]" data-testid="earlier-review">
      <summary className="cursor-pointer font-medium">
        <StatusBadge label="Resubmitted after your review" tone="neutral" className="mr-1.5 align-middle" />
        Earlier review{r.total !== null && r.max_total ? <span className="tabular-nums">: {fmt(r.total)} / {fmt(r.max_total)}</span> : null}
      </summary>
      <div className="mt-2 flex flex-col gap-1.5">
        <p className="text-muted-foreground">
          {r.reviewed_by_name ? `${r.reviewed_by_name} reviewed` : 'Reviewed'} the submission from {formatIst(r.submitted_at)} on {formatIst(r.reviewed_at)}. The student
          has submitted again since, so that review isn't applied here. Mark this submission on its own.
        </p>
        {r.criteria.length > 0 && (
          <ul className="flex flex-col gap-0.5">
            {r.criteria.map((c) => (
              <li key={c.criterion_id} className="flex justify-between gap-3">
                <span className="min-w-0">{name(c.criterion_id)}</span>
                <span className="shrink-0 tabular-nums">{c.marks === null ? '–' : `${fmt(c.marks)} / ${fmt(c.max_marks)}`}</span>
              </li>
            ))}
          </ul>
        )}
        {r.note_to_student && <p className="text-muted-foreground">Note to student: {r.note_to_student}</p>}
      </div>
    </details>
  )
}

/** The code check's own result, kept apart from confidence. */
function codeFact(d: Detail | undefined): string | null {
  if (!d) return null
  if (d.sql_check) {
    // Round 14.2 #1: outputs match (a fact of code); answers the AI found typed in are said next to it.
    const typed = d.sql_check.typed_in ?? []
    return `${outputsMatchText(d.sql_check.matched, d.sql_check.total)} (checked by running them).${typed.length ? ` ${typedInLine(typed)}` : ''}`
  }
  const cross = d.evaluation?.ai_result?.cross_check
  if (cross?.total) return `${cross.matched} of ${cross.total} dashboard numbers match the data (checked by code).`
  if (d.excel_check?.total) return `${d.excel_check.passed} of ${d.excel_check.total} workbook checks passed (checked by code).`
  return null
}

const CONFIDENCE_RULE =
  "How sure the AI draft is. It takes the least sure skill, drops to low when anything is flagged (a hidden instruction, " +
  'off-topic work, the AI and the code check disagreeing, missing evidence), and is at most medium for dashboards ' +
  'and partial matches. It says nothing about whether the marks are high or low.'

/** Confidence badge with the roll-up rule and this draft's reasons in a tooltip. */
function ConfidenceBadge({ confidence, reasons }: { confidence: 'high' | 'medium' | 'low'; reasons: string[] }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" aria-label={`${confidence} confidence: what it means`}>
          <StatusBadge status={`${confidence}_confidence`} />
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-72 text-[12px] leading-snug">
        <p>{CONFIDENCE_RULE}</p>
        {reasons.length > 0 && <p className="mt-1.5 font-medium">Why it is {confidence} here: {reasons.join('; ')}.</p>}
      </TooltipContent>
    </Tooltip>
  )
}

/** Same words, ignoring case, spaces and the final full stop. */
const sameText = (a: string, b: string) => {
  const n = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim()
  return n(a) === n(b)
}

/** One chip per distinct flag, most important first ("Hidden instruction", "Partial match", "AI and code disagree"). */
function flagChips(flags: { type: string; detail: string }[]): string[] {
  const sorted = [...flags].sort((a, b) => rankOf(a.type) - rankOf(b.type))
  const labels = sorted.map((f) => flagReason(f)).map((l) => (l === 'AI and code disagree' ? l : l.charAt(0).toUpperCase() + l.slice(1)))
  return [...new Set(labels)]
}
const rankOf = (t: string) => {
  const i = FLAG_ORDER.indexOf(t)
  return i === -1 ? FLAG_ORDER.length : i
}

/** "View Q4 →" / "View README.md, line 3 →": the place a review reason names, when it names one. */
function reasonPlace(reason: string): { label: string; evidence: Evidence } | null {
  const file = reason.match(/\bin ([\w./-]+\.\w+), line (\d+)/)
  if (file) return { label: `${file[1]}, line ${file[2]}`, evidence: { file: file[1], line_start: Number(file[2]) } }
  const q = reason.match(/\b(Q\d+)\b/)
  if (q) return { label: q[1], evidence: { question: q[1] } }
  return null
}

/** Flag order for the chips: hidden instruction first, then off-topic, disagreement, then any other. */
const FLAG_ORDER = ['prompt_injection', 'off_topic', 'different_dataset', 'ai_code_disagree', 'ungrounded_claim', 'hardcoded_output', 'unreadable', 'external_links', 'dialect']

/** "Checked by running" (SQL) / "Checked by code" (Excel) / "Read by AI" as plain text with an ⓘ, not another badge. */
function MethodNote({ verified, excel }: { verified: boolean; excel?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="inline-flex items-center gap-1 rounded text-meta hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
          {verified ? (excel ? 'Checked by code' : 'Checked by running') : 'Read by AI'}
          <Info className="size-3.5" aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-64 text-[12px] leading-snug">{verified ? (excel ? EXCEL_CHECKED_TIP : VERIFIED_TIP) : AI_READ_TIP}</TooltipContent>
    </Tooltip>
  )
}

/** First sentence of the AI reason as a bold headline; the rest behind "Show more". */
function ReasonBlock({ ai, max }: { ai: AiCriterion; max: number }) {
  const [open, setOpen] = useState(false)
  const { head, rest } = reasonHeadline(ai.reason, ai.marks >= max, ai.lost_because)
  const more = !!rest || !!ai.ai_reason || ai.notes.length > 0
  return (
    <div className="text-[13px] leading-relaxed text-[#34403A]">
      <p>
        <span className="font-semibold text-foreground">{head}</span>
        {more && !open && (
          <button type="button" onClick={() => setOpen(true)} className="ml-1.5 text-[12px] text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
            Show more
          </button>
        )}
      </p>
      {open && (
        <div className="mt-1 flex flex-col gap-1">
          {rest && <p>{rest}</p>}
          {ai.ai_reason && <p className="text-meta">AI's own reading ({fmt(ai.ai_marks ?? 0)} / {fmt(max)}): {ai.ai_reason}</p>}
          {/* Round 6 P0: "N evidence items removed" is internal (older results still carry it); not shown. */}
          {ai.notes.filter((n) => !/^\d+ evidence items? removed/.test(n)).length > 0 && (
            <p className="text-meta">Checked by code: {ai.notes.filter((n) => !/^\d+ evidence items? removed/.test(n)).join('; ')}</p>
          )}
          <button type="button" onClick={() => setOpen(false)} className="self-start text-[12px] text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
            Show less
          </button>
        </div>
      )}
    </div>
  )
}
