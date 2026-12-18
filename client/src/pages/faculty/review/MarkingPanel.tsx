import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, MoreHorizontal } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import StatusBadge from '@/components/StatusBadge'
import CheckBadge from '@/components/CheckBadge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { FLAG_LABEL, evidenceLabel, fmt, type Detail, type Evidence } from '../SubmissionPanel'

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
  evidence: Evidence[]
  confidence: 'high' | 'medium' | 'low'
  notes: string[]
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
    student_name: string
    cohort_name: string | null
    assignment_title: string
  }
  rubric: RubricRow[]
  max_total: number
  reviewable: boolean
  review: {
    evaluation_id: string | null
    version: number
    ai_result: {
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
    final_result: { criteria: { criterion_id: string; marks: number; faculty_note: string }[]; note_to_student: string } | null
    reviewed_at: string | null
    reviewed_by_name: string | null
    released_at: string | null
    released_by_name: string | null
    concerns_close_at: string | null
  }
  /** An AI draft or a saved review exists, so it can be released as it is */
  releasable: boolean
  draft: { draft: { criteria: { criterion_id: string; marks: number | null; note: string }[]; note_to_student: string }; base_version: number; updated_at: string } | null
}

/** What the faculty member is editing: marks as typed (string), a note per criterion, and the note to the student. */
export interface Marking {
  marks: Record<string, string>
  notes: Record<string, string>
  noteToStudent: string
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
const toText = (n: number | null | undefined) => (n === null || n === undefined || Number.isNaN(n) ? '' : String(n))

/** Start from: my unsaved draft (if it was made on the current version), else the saved review, else the AI draft, else empty (manual review). */
export function initialMarking(d: ReviewData): { marking: Marking; fromDraft: boolean } {
  const base: Marking = { marks: {}, notes: {}, noteToStudent: '' }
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
    return { marking: base, fromDraft: true }
  }
  return { marking: base, fromDraft: false }
}

/** Same rule as the server: steps of 0.5, between 0 and max. */
export const clampMarks = (v: number, max: number) => Math.min(Math.max(Math.round(v * 2) / 2, 0), max)
const parse = (s: string) => (s.trim() === '' ? null : Number(s))

export function totals(d: ReviewData, m: Marking) {
  let total = 0
  let missing = 0
  for (const r of d.rubric) {
    const v = parse(m.marks[r.id] ?? '')
    if (v === null || Number.isNaN(v)) missing++
    else total += clampMarks(v, r.max_marks)
  }
  total = Math.round(total * 100) / 100
  const pct = d.submission.is_late ? d.submission.late_penalty_pct : 0
  const penalty = Math.round(total * pct) / 100
  return { total, missing, pct, penalty, after: Math.round((total - penalty) * 100) / 100 }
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
}) {
  const ai = data.review.ai_result
  const aiBy = useMemo(() => new Map((ai?.criteria ?? []).map((c) => [c.criterion_id, c])), [ai])
  const t = totals(data, marking)
  const safety = detail?.safety_check
  const disagree = (ai?.flags ?? []).filter((f) => f.type === 'ai_code_disagree')
  const otherFlags = (ai?.flags ?? []).filter((f) => f.type !== 'ai_code_disagree' && f.type !== 'prompt_injection')
  const manual = !ai
  const locked = !data.reviewable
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

  return (
    <div className="flex min-h-full flex-col gap-4">
      {/* Sticky score: what the student would get now, and how it compares with the AI draft. */}
      <div className="sticky top-0 z-10 -mx-5 flex items-baseline justify-between gap-2 border-b bg-card px-5 py-3">
        <span className="text-[13px] font-semibold text-muted-foreground">{manual || editedAny ? 'Your marks' : 'AI draft'}</span>
        <span className="text-right tabular-nums">
          <span className="text-[26px] leading-none font-semibold">{fmt(t.after)}</span>
          <span className="text-base text-muted-foreground"> / {fmt(data.max_total)}</span>
          {ai && (
            <span className="text-[13px] text-muted-foreground">
              {' · '}
              {editedAny ? `AI ${fmt(aiAfter)}` : `${ai.confidence[0].toUpperCase()}${ai.confidence.slice(1)} confidence`}
            </span>
          )}
        </span>
      </div>
      {ai && (
        <div className="flex flex-wrap gap-1">
          <CheckBadge kind={ai.badge} crossChecked={!!ai.cross_check?.total} staticChecks={ai.static_checks?.total} />
          <StatusBadge status={`${ai.confidence}_confidence`} />
        </div>
      )}
      {t.pct > 0 && (
        <p className="rounded-lg bg-status-warning-bg px-3 py-2 text-[13px] text-status-warning-fg tabular-nums">
          Late: {fmt(t.total)} minus {fmt(t.penalty)} late penalty ({t.pct}%) = {fmt(t.after)}. Computed by code; the student sees it with the result.
        </p>
      )}

      {/* Banners: prompt injection, security findings, AI vs code, manual review */}
      {safety && safety.injection.length > 0 && (
        <div role="alert" className="flex flex-col gap-1 rounded-lg border border-status-warning-fg/30 bg-status-warning-bg px-3 py-2.5 text-[13px] text-status-warning-fg">
          <span className="font-semibold">
            Possible prompt injection: {safety.injection[0].at}
            {safety.injection.length > 1 && ` and ${safety.injection.length - 1} more`}
          </span>
          <span className="font-mono text-xs break-words">{safety.injection[0].snippet}</span>
          <span>The AI was told to ignore it. No marks were changed: check the work and decide.</span>
        </div>
      )}
      {safety && safety.secrets.length > 0 && (
        <div className="flex flex-col gap-1 rounded-lg border px-3 py-2.5 text-[13px]">
          <span className="font-semibold">Security findings ({safety.secrets.length})</span>
          {safety.secrets.slice(0, 4).map((s, i) => (
            <span key={i} className="break-words">
              {s.label} · {s.at} · <span className="font-mono text-xs">{s.masked}</span>
            </span>
          ))}
          <span className="text-meta">Values are masked. The advice reaches the student with the feedback.</span>
        </div>
      )}
      {disagree.length > 0 && (
        <div role="alert" className="flex flex-col gap-1 rounded-lg border border-status-warning-fg/30 bg-status-warning-bg px-3 py-2.5 text-[13px] text-status-warning-fg">
          <span className="font-semibold">AI and code check disagree</span>
          {disagree.map((f, i) => (
            <span key={i}>{f.detail}</span>
          ))}
        </div>
      )}
      {otherFlags.length > 0 && (
        <ul className="flex flex-col gap-1 rounded-lg bg-status-warning-bg px-3 py-2.5 text-[13px] text-status-warning-fg">
          {otherFlags.map((f, i) => (
            <li key={i}>
              <span className="font-semibold">{FLAG_LABEL[f.type] ?? f.type}:</span> {f.detail}
            </li>
          ))}
        </ul>
      )}
      {ai && ai.confidence !== 'high' && ai.confidence_reasons.length > 0 && <p className="text-meta">Confidence lowered: {ai.confidence_reasons.join('; ')}.</p>}
      {manual && (
        <p className="rounded-lg bg-status-warning-bg px-3 py-2.5 text-[13px] text-status-warning-fg">
          <span className="font-semibold">Needs manual review.</span> There is no AI draft{data.submission.manual_review_reason ? ` (${data.submission.manual_review_reason})` : ''}. Mark each criterion from the rubric.
        </p>
      )}
      {data.review.reviewed_at && (
        <p className="text-meta">
          Saved{data.review.reviewed_by_name ? ` by ${data.review.reviewed_by_name}` : ''} {new Date(data.review.reviewed_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.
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
          />
        ))}
      </ol>

      <label className="flex flex-col gap-1.5 border-t pt-3 text-[13px] font-semibold">
        Note to student
        <Textarea
          rows={2}
          value={marking.noteToStudent}
          disabled={locked}
          maxLength={2000}
          placeholder="Optional. Shown with the result after release."
          onChange={(e) => setMarking((m) => ({ ...m, noteToStudent: e.target.value }))}
          className="font-normal"
        />
      </label>

      {ai && (ai.strengths.length > 0 || ai.improvements.length > 0) && (
        <details className="text-[13px]">
          <summary className="cursor-pointer font-semibold text-muted-foreground">AI feedback for the student</summary>
          {ai.strengths.length > 0 && (
            <>
              <p className="mt-2 font-medium">Done well</p>
              <ul className="list-disc pl-5">{ai.strengths.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </>
          )}
          {ai.improvements.length > 0 && (
            <>
              <p className="mt-2 font-medium">Improve next</p>
              <ul className="list-disc pl-5">{ai.improvements.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </>
          )}
        </details>
      )}

      {locked ? (
        <p className="rounded-lg bg-muted px-3 py-2 text-[13px]">
          {data.submission.status === 'released' && data.review.released_at
            ? `Released${data.review.released_by_name ? ` by ${data.review.released_by_name}` : ''} on ${day(data.review.released_at)}. Marks now change only through a student concern${data.review.concerns_close_at ? ` (open until ${day(data.review.concerns_close_at)})` : ''}.`
            : data.submission.status === 'released'
              ? 'This result is released.'
              : !data.submission.is_latest
                ? 'The student submitted again; review the latest submission.'
                : 'This submission is still being read or evaluated.'}
        </p>
      ) : (
        <div className="sticky bottom-0 z-10 -mx-5 mt-auto flex flex-col gap-2 border-t bg-card px-5 pt-3 pb-4">
          {t.missing > 0 && <p className="text-meta">Give marks for {t.missing} more {t.missing === 1 ? 'criterion' : 'criteria'} to save or release.</p>}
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
            <span aria-live="polite">{saveState || 'Release shows the marks to the student and starts the concern window.'}</span>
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
}: {
  r: RubricRow
  ai: AiCriterion | undefined
  value: string
  note: string
  disabled: boolean
  onValue: (v: string) => void
  onNote: (v: string) => void
  onEvidence: (e: Evidence) => void
}) {
  const v = parse(value)
  const bad = value.trim() !== '' && (v === null || Number.isNaN(v) || v < 0 || v > r.max_marks)
  const shown = v !== null && !Number.isNaN(v) ? clampMarks(v, r.max_marks) : null
  const edited = !!ai && shown !== null && shown !== ai.marks
  const [noteOpen, setNoteOpen] = useState(!!note)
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
        {edited && <StatusBadge label={`Edited · AI ${fmt(ai!.marks)} → you ${fmt(shown!)}`} tone="neutral" className="h-5 text-[11px]" />}
        {ai && ai.confidence !== 'high' && <StatusBadge status={`${ai.confidence}_confidence`} className="h-5 text-[11px]" />}
      </div>
      {ai ? <p className="text-[13px] leading-relaxed text-[#34403A]">{ai.reason}</p> : <p className="text-meta">{r.description}</p>}
      {ai && ai.evidence.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {ai.evidence.map((e, i) => (
            <button
              key={i}
              type="button"
              title={e.quote ?? 'Open this in the work'}
              onClick={() => onEvidence(e)}
              className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              {evidenceLabel(e)}
            </button>
          ))}
        </div>
      )}
      {ai && ai.notes.length > 0 && <p className="text-meta">Checked by code: {ai.notes.join('; ')}</p>}
      {noteOpen ? (
        <Textarea
          rows={2}
          value={note}
          disabled={disabled}
          maxLength={1000}
          aria-label={`Why, for ${r.name}`}
          placeholder={edited ? 'Why did you change it? (optional, helps the AI learn)' : 'Note on this criterion (optional)'}
          onChange={(e) => onNote(e.target.value)}
          className="text-[13px]"
        />
      ) : (
        !disabled && (
          <button type="button" className="self-start text-[12px] text-primary hover:underline" onClick={() => setNoteOpen(true)}>
            Add a note
          </button>
        )
      )}
    </li>
  )
}
