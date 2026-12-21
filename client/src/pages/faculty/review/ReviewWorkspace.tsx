import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Keyboard, Laptop, Send } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { formatWhen } from '@/lib/student'
import { formatIst, formatIstDate } from '@/lib/deadline'
import { TYPE_LABEL, type SubmissionType } from '@/lib/assignments'
import PageHeader from '@/components/PageHeader'
import StatusBadge from '@/components/StatusBadge'
import EmptyState from '@/components/EmptyState'
import { StillLoading } from '@/components/LoadingSkeleton'
import { flushStableTextareas } from '@/components/StableTextarea'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import ConfirmDialog from '@/components/ConfirmDialog'
import { cn } from '@/lib/utils'
import { TimelineDetails, flagReason, fmt, needsReviewReason, type Detail, type Evidence } from '../SubmissionPanel'
import EvidenceViewer, { type Focus, type Viewer } from './EvidenceViewer'
import MarkingPanel, { initialMarking, type Marking, type ReviewData } from './MarkingPanel'

interface QueueItem {
  id: string
  status: string
  submitted_at: string
  is_late: boolean
  student_name: string
  cohort_name: string | null
  confidence: 'high' | 'medium' | 'low' | null
  flags: { type: string; detail: string }[]
  total_ai: number | null
  total_final: number | null
  reviewed_at: string | null
  has_ai: boolean
  injection: { at: string; snippet: string } | null
  /** "Release after the deadline": done for now, goes out at this time */
  release_at?: string | null
  rank: number
}
interface Queue {
  assignment: { id: string; title: string; submission_type: SubmissionType; total_marks: number; deadline: string; cohorts: { id: string; name: string }[] }
  left: number
  total: number
  items: QueueItem[]
}

/** Feedback points as saved: trimmed, empty ones dropped */
const cleanPoints = (xs: string[]) => xs.map((x) => x.trim()).filter(Boolean).slice(0, 8)

const TO_REVIEW = ['ai_draft_ready', 'under_review', 'needs_manual_review', 'manual_review']

/** The badge a queue row shows: what needs attention first. */
function rowBadge(r: QueueItem): { label: string; tone: 'success' | 'warning' | 'error' | 'neutral' } {
  if (r.status === 'released') return { label: 'Released', tone: 'success' }
  if (r.release_at) return { label: `Release scheduled · ${formatIstDate(r.release_at)}`, tone: 'success' }
  if (r.status === 'reviewed') return { label: 'Reviewed', tone: 'success' }
  if (r.status === 'needs_manual_review' || r.status === 'manual_review') return { label: 'Needs manual review', tone: 'error' }
  if (r.flags.some((f) => f.type === 'off_topic')) return { label: 'Off-topic · needs manual review', tone: 'warning' }
  if (r.injection || r.flags.some((f) => f.type === 'prompt_injection')) return { label: 'Flagged: hidden instruction', tone: 'warning' }
  // Every flag says why; the most telling one goes on the badge.
  const first = r.flags.find((f) => f.type === 'ai_code_disagree') ?? r.flags.find((f) => f.type !== 'partial_match')
  if (first) return { label: `Flagged: ${flagReason(first)}`, tone: 'warning' }
  // A partial match is a note (marked normally, confidence capped at medium), not an alarm.
  if (r.flags.some((f) => f.type === 'partial_match')) return { label: 'Partial match', tone: 'warning' }
  if (r.confidence === 'low') return { label: 'Low confidence', tone: 'warning' }
  if (r.confidence === 'medium') return { label: 'Medium confidence', tone: 'neutral' }
  return { label: 'AI draft ready', tone: 'success' }
}

type StatusFilter = 'to_review' | 'reviewed' | 'all'
type ConfFilter = 'all' | 'flagged' | 'low' | 'medium' | 'high'

const isField = (el: HTMLElement | null) => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
/** Round 2 P3: shortcuts never fire while focus is in a field, whatever element the key event names as its target. */
const isTyping = (t: EventTarget | null) => isField(t as HTMLElement | null) || isField(document.activeElement as HTMLElement | null)

/** Faculty review workspace (design/Review): queue · the student's work · AI draft and marking. */
export default function ReviewWorkspace() {
  const { assignmentId = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('to_review')
  const [confFilter, setConfFilter] = useState<ConfFilter>('all')
  // Round 5 P2-12: true once the faculty changes a filter, false again when they pick a submission. Only a filter
  // change that matches nothing clears the panel; a submission that just left "To review" (saved) keeps it.
  const [filterChanged, setFilterChanged] = useState(false)
  const [help, setHelp] = useState(false)
  const queue = useQuery({ queryKey: ['review', 'queue', assignmentId], queryFn: () => api<Queue>(`/faculty/review/assignments/${assignmentId}/queue`) })

  const items = useMemo(() => {
    const all = queue.data?.items ?? []
    return all.filter((r) => {
      if (statusFilter === 'to_review' && (!TO_REVIEW.includes(r.status) || r.release_at)) return false
      if (statusFilter === 'reviewed' && TO_REVIEW.includes(r.status) && !r.release_at) return false
      if (confFilter === 'flagged') return r.flags.some((f) => f.type !== 'partial_match') || !!r.injection
      if (confFilter !== 'all') return r.confidence === confFilter && !r.flags.length
      return true
    })
  }, [queue.data, statusFilter, confFilter])

  // Round 7: a deep link (a concern, a list) to a submission the default "To review" filter hides — already
  // reviewed, scheduled or released — opens with a filter that shows it. Once, on load; filter changes after that are the faculty's.
  const deepLinkDone = useRef(false)
  useEffect(() => {
    if (deepLinkDone.current || !queue.data) return
    deepLinkDone.current = true
    const id = params.get('s')
    const it = id ? queue.data.items.find((r) => r.id === id) : undefined
    if (!it || statusFilter !== 'to_review' || (TO_REVIEW.includes(it.status) && !it.release_at)) return
    setStatusFilter(it.status === 'released' || it.status === 'reviewed' || it.release_at ? 'reviewed' : 'all')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue.data])

  const selected = params.get('s') ?? items[0]?.id ?? queue.data?.items[0]?.id ?? null
  const select = useCallback(
    (id: string | null) => {
      setFilterChanged(false)
      setParams(id ? { s: id } : {}, { replace: true })
    },
    [setParams],
  )
  const index = items.findIndex((r) => r.id === selected)
  const go = useCallback(
    (step: 1 | -1) => {
      const list = items.length ? items : (queue.data?.items ?? [])
      if (!list.length) return
      const i = list.findIndex((r) => r.id === selected)
      const next = list[Math.min(Math.max(i + step, 0), list.length - 1)]
      if (next) select(next.id)
    },
    [items, queue.data, selected, select],
  )
  /** After "Save and next": the next submission still waiting, after this one in the queue order. */
  const nextToReview = useCallback(
    (after: string) => {
      const all = queue.data?.items ?? []
      const i = all.findIndex((r) => r.id === after)
      return [...all.slice(i + 1), ...all.slice(0, Math.max(i, 0))].find((r) => r.id !== after && TO_REVIEW.includes(r.status) && !r.release_at)?.id ?? null
    },
    [queue.data],
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === '?') {
        e.preventDefault()
        setHelp(true)
      } else if (e.key === 'j' || e.key === 'J') go(1)
      else if (e.key === 'k' || e.key === 'K') go(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go])

  const a = queue.data?.assignment
  return (
    <>
      <PageHeader
        title={a ? `${a.title} · ${TYPE_LABEL[a.submission_type]}` : 'Review'}
        // Round 5 P2-15: an error replaces the loading line (never both at once).
        subtitle={queue.data ? `${a!.cohorts.map((c) => c.name).join(', ')} · ${queue.data.left} of ${queue.data.total} left` : queue.isError ? undefined : 'Loading the queue…'}
        actions={
          <div className="hidden items-center gap-2 md:flex">
            <BulkRelease assignmentId={assignmentId} deadline={queue.data?.assignment.deadline ?? null} />
            <Button variant="outline" size="sm" onClick={() => setHelp(true)}>
              <Keyboard className="size-4" /> Shortcuts
            </Button>
          </div>
        }
      />
      <ShortcutsDialog open={help} onOpenChange={setHelp} />

      {/* Phones: reviewing needs room for the work and the marks side by side. */}
      <div className="p-6 md:hidden">
        <EmptyState icon={Laptop} title="Open on a laptop or tablet to review." description="The review workspace shows the student's work next to the AI draft, which needs a wider screen." />
      </div>

      <div className="hidden md:block lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">
        {queue.isPending ? (
          <div className="grid gap-4 p-6 lg:grid-cols-[240px_1fr_380px]">
            <Skeleton className="h-96" />
            <Skeleton className="h-96" />
            <Skeleton className="h-96" />
            <StillLoading className="col-span-full" />
          </div>
        ) : queue.isError ? (
          <div className="p-6">
            <EmptyState
              title="Couldn't load the review queue"
              description={queue.error.message}
              action={
                <div className="flex gap-2">
                  <Button variant="outline" onClick={() => queue.refetch()}>
                    Try again
                  </Button>
                  <Button variant="ghost" asChild>
                    <Link to="/faculty">Back to Today</Link>
                  </Button>
                </div>
              }
            />
          </div>
        ) : !queue.data.items.length ? (
          <div className="p-6">
            <EmptyState title="Nothing to review yet" description="Submissions appear here once the AI draft is ready, or when one needs manual review." action={<Button variant="outline" asChild><Link to="/faculty">Back to Today</Link></Button>} />
          </div>
        ) : (
          <div className="flex flex-col lg:min-h-0 lg:flex-1 lg:flex-row">
            <QueuePanel
              items={items}
              selected={selected}
              onSelect={select}
              statusFilter={statusFilter}
              setStatusFilter={(f) => {
                setFilterChanged(true)
                setStatusFilter(f)
              }}
              confFilter={confFilter}
              setConfFilter={(f) => {
                setFilterChanged(true)
                setConfFilter(f)
              }}
              position={index}
            />
            {/* Round 5 P2-12: filters that match nothing clear the panel (no earlier student's review left on screen). */}
            {selected && !(filterChanged && items.length === 0) && (
              <SubmissionReview
                key={selected}
                id={selected}
                onPrev={() => go(-1)}
                onNext={() => go(1)}
                onSaved={(next) => {
                  if (next) {
                    const n = nextToReview(selected)
                    if (n) select(n)
                    else toast.success('All caught up. Nothing else is waiting in this assignment.')
                  }
                }}
              />
            )}
          </div>
        )}
      </div>
    </>
  )
}

// ---- Left: the queue -------------------------------------------------------------------------------------

function QueuePanel({
  items,
  selected,
  onSelect,
  statusFilter,
  setStatusFilter,
  confFilter,
  setConfFilter,
  position,
}: {
  items: QueueItem[]
  selected: string | null
  onSelect: (id: string) => void
  statusFilter: StatusFilter
  setStatusFilter: (f: StatusFilter) => void
  confFilter: ConfFilter
  setConfFilter: (f: ConfFilter) => void
  position: number
}) {
  const activeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    // Braces matter: newer browsers return a Promise from scrollIntoView, and React would call it as a cleanup.
    activeRef.current?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  return (
    <aside aria-label="Queue" className="flex shrink-0 flex-col border-b bg-card lg:h-full lg:w-[240px] lg:border-r lg:border-b-0">
      <div className="flex flex-col gap-2 border-b px-4 py-3">
        <div className="flex items-center justify-between">
          <span className="text-[12px] font-semibold tracking-wide text-muted-foreground uppercase">Queue · flagged first</span>
          {position >= 0 && (
            <span className="text-[12px] text-muted-foreground tabular-nums">
              {position + 1} / {items.length}
            </span>
          )}
        </div>
        {/* Stacked, full width: side by side they were cut off in the 240px column ("Any confid…"). */}
        <div className="flex flex-col gap-1.5">
          <select aria-label="Status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as StatusFilter)} className="h-8 w-full rounded-md border bg-card px-1.5 text-[13px]">
            <option value="to_review">To review</option>
            <option value="reviewed">Reviewed</option>
            <option value="all">All</option>
          </select>
          <select aria-label="Confidence" value={confFilter} onChange={(e) => setConfFilter(e.target.value as ConfFilter)} className="h-8 w-full rounded-md border bg-card px-1.5 text-[13px]">
            <option value="all">Any confidence</option>
            <option value="flagged">Flagged</option>
            <option value="low">Low confidence</option>
            <option value="medium">Medium confidence</option>
            <option value="high">High confidence</option>
          </select>
        </div>
      </div>
      <ol className="flex max-h-56 flex-col overflow-y-auto lg:max-h-none lg:min-h-0 lg:flex-1">
        {items.length === 0 && <li className="px-4 py-6 text-meta">No submissions match these filters.</li>}
        {items.map((r) => {
          const b = rowBadge(r)
          // Round 11 #3: the chip's tooltip says why, from the row's own flags.
          const why = b.tone === 'warning' || b.label === 'Medium confidence' ? needsReviewReason({ flags: r.flags, injection: r.injection, confidence: r.confidence }) : null
          const total = r.total_final ?? r.total_ai
          const active = r.id === selected
          return (
            <li key={r.id}>
              <button
                ref={active ? activeRef : undefined}
                type="button"
                onClick={() => onSelect(r.id)}
                aria-current={active || undefined}
                className={cn(
                  'flex w-full flex-col gap-1.5 border-t border-l-[3px] border-l-transparent px-4 py-3 text-left first:border-t-0 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset',
                  // Round 6 §3: flagged work stands out in the list (amber rule) until it is the one open.
                  !active && /^(Flagged|Off-topic)/.test(b.label) && 'border-l-warning-icon/70',
                  active && 'border-l-primary bg-[#EEF5F0]',
                )}
              >
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-semibold">{r.student_name}</span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">{total === null ? '–' : fmt(total)}</span>
                </span>
                <span className="flex flex-wrap gap-1">
                  <StatusBadge
                    label={b.label}
                    tone={b.tone}
                    title={why ? `Needs your review: ${why}.` : undefined}
                  />
                  {r.is_late && <StatusBadge status="late" />}
                </span>
                {r.injection && (
                  <span className="line-clamp-2 text-[12px] text-muted-foreground">
                    {r.injection.at}: <span className="text-status-warning-fg">“{r.injection.snippet}”</span>
                  </span>
                )}
              </button>
            </li>
          )
        })}
      </ol>
    </aside>
  )
}

// ---- One submission: middle + right ----------------------------------------------------------------------

type ReviewResponse = ReviewData & { viewer: Viewer }

function SubmissionReview({ id, onPrev, onNext, onSaved }: { id: string; onPrev: () => void; onNext: () => void; onSaved: (next: boolean) => void }) {
  const qc = useQueryClient()
  const review = useQuery({ queryKey: ['review', 'submission', id], queryFn: () => api<ReviewResponse>(`/faculty/review/${id}`), refetchOnWindowFocus: false })
  const detail = useQuery({ queryKey: ['faculty', 'submission', id], queryFn: () => api<Detail>(`/faculty/submissions/${id}`) })
  const [focus, setFocus] = useState<Focus>(null)
  const [timeline, setTimeline] = useState(false)
  const [marking, setMarkingState] = useState<Marking | null>(null)
  const [hasDraft, setHasDraft] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveState, setSaveState] = useState('')
  const [conflict, setConflict] = useState<string | null>(null)
  // Round 3 P1-4: editing a released result (read-only until "Edit marks").
  const [editing, setEditing] = useState(false)
  const [editSaved, setEditSaved] = useState(false)
  const nonce = useRef(0)

  // Load the starting marks for this submission and version. While there are unsaved edits, data coming back
  // from the server (a refetch, an autosave answer) never replaces what the faculty is typing (audit P0-2).
  const data = review.data
  const initKey = useRef('')
  const dirtyRef = useRef(false)
  dirtyRef.current = dirty
  // The latest marks and flags, read after a flush (round 3 P1-3a): a click right after typing must send what was typed.
  const markingRef = useRef(marking)
  markingRef.current = marking
  const hasDraftRef = useRef(hasDraft)
  hasDraftRef.current = hasDraft
  /** The autosave PUT in flight, if any: save and release wait for it so it can't land after them. */
  const draftPut = useRef<Promise<unknown> | null>(null)
  useEffect(() => {
    if (!data) return
    const key = `${id}:${data.review.version}`
    if (key === initKey.current && dirtyRef.current) return
    initKey.current = key
    const init = initialMarking(data)
    setMarkingState(init.marking)
    setHasDraft(init.fromDraft)
    setDirty(false)
    setSaveState(init.fromDraft && data.draft ? `Unsaved changes restored from ${formatWhen(data.draft.updated_at)}` : '')
    // A released result with saved edits waiting for Re-release opens in edit mode.
    const releasedDraft = data.submission.status === 'released' && init.fromDraft
    setEditing(releasedDraft)
    setEditSaved(releasedDraft)
    if (releasedDraft) setHasDraft(false)
  }, [data, id])

  const setMarking = useCallback((fn: (m: Marking) => Marking) => {
    setMarkingState((m) => (m ? fn(m) : m))
    setDirty(true)
  }, [])

  // Autosave the unsaved edits (per faculty member), 800 ms after the last change. The answer is ignored:
  // the page keeps what was typed.
  useEffect(() => {
    if (!dirty || !marking || !data?.reviewable) return
    setSaveState('Unsaved changes')
    const t = setTimeout(async () => {
      try {
        const put = api(`/faculty/review/${id}/draft`, {
          method: 'PUT',
          body: JSON.stringify({
            base_version: data.review.version,
            criteria: data.rubric.map((r) => ({ criterion_id: r.id, marks: marking.marks[r.id]?.trim() ? Number(marking.marks[r.id]) : null, note: marking.notes[r.id] ?? '' })),
            note_to_student: marking.noteToStudent,
            strengths: cleanPoints(marking.strengths),
            improvements: cleanPoints(marking.improvements),
          }),
        })
        draftPut.current = put.catch(() => undefined)
        await put
        if (!dirtyRef.current) return
        setHasDraft(true)
        setSaveState('Draft saved, not reviewed yet. Use Save and next to save the review.')
      } catch {
        setSaveState("Couldn't autosave your changes. They are still on this page.")
      }
    }, 800)
    return () => clearTimeout(t)
  }, [dirty, marking, data, id])

  // Warn before leaving the page with edits that were not saved as a review.
  useEffect(() => {
    if (!dirty) return
    const h = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [dirty])

  /** Validates the marks and saves the review. Returns the new version, or null when marks are missing. */
  const putReview = useCallback(async () => {
    const marking = markingRef.current
    if (!data || !marking) return null
    const missing = data.rubric.filter((r) => !marking.marks[r.id]?.trim() || Number.isNaN(Number(marking.marks[r.id])))
    if (missing.length) {
      toast.error(`Give marks for ${missing.map((r) => r.name).join(', ')}.`)
      return null
    }
    const r = await api<{ version: number }>(`/faculty/review/${id}`, {
      method: 'PUT',
      body: JSON.stringify({
        version: data.review.version,
        criteria: data.rubric.map((c) => ({ criterion_id: c.id, marks: Number(marking.marks[c.id]), note: marking.notes[c.id] ?? '' })),
        note_to_student: marking.noteToStudent,
        strengths: cleanPoints(marking.strengths),
        improvements: cleanPoints(marking.improvements),
      }),
    })
    return r.version
  }, [data, id])

  /** Collects the last keystrokes and waits for any autosave still on its way (round 3 P1-3a). */
  const settle = useCallback(async () => {
    await flushStableTextareas()
    if (draftPut.current) await draftPut.current
    draftPut.current = null
  }, [])

  /** A failed save or release says why (the server's reason) and reloads the queue (round 3 P1-3b). */
  const failed = useCallback(
    (e: unknown, fallback: string, savedFirst = false) => {
      const msg = e instanceof Error && e.message ? e.message : fallback
      toast.error(msg)
      // Edits already saved (a release that failed after its save): reload, nothing on screen is lost.
      if (e instanceof ApiError && e.status === 409 && !savedFirst) setConflict(msg)
      else void review.refetch()
      void qc.invalidateQueries({ queryKey: ['review', 'queue'] })
      void qc.invalidateQueries({ queryKey: ['faculty', 'assignments'] })
    },
    [qc, review],
  )

  const save = useCallback(
    async (next: boolean) => {
      if (!data || !marking || saving || !data.reviewable) return
      setSaving(true)
      try {
        await settle()
        if ((await putReview()) === null) return
        setDirty(false)
        setHasDraft(false)
        toast.success('Review saved')
        await Promise.all([
          qc.invalidateQueries({ queryKey: ['review', 'queue'] }),
          qc.invalidateQueries({ queryKey: ['faculty', 'assignments'] }),
          next ? Promise.resolve() : review.refetch(),
        ])
        onSaved(next)
      } catch (e) {
        failed(e, "Couldn't save the review. Try again.")
      } finally {
        setSaving(false)
      }
    },
    [data, marking, saving, qc, review, onSaved, putReview, settle, failed],
  )

  // Before the deadline, a release asks first: feedback may hint at answers for students who haven't submitted (audit P0-3b).
  const [early, setEarly] = useState<{ next: boolean } | null>(null)
  const beforeDeadline = !!data && Date.now() < Date.parse(data.submission.deadline)

  /** Release: unsaved edits (or a manual review never saved) are saved first, then the result goes to the student. */
  const release = useCallback(
    async (next: boolean, when?: 'now' | 'after_deadline') => {
      if (!data || !marking || saving || !data.reviewable) return
      if (!when && Date.now() < Date.parse(data.submission.deadline)) {
        setEarly({ next })
        return
      }
      setSaving(true)
      let savedFirst = false
      try {
        await settle()
        let version = data.review.version
        // Unsaved edits, or a draft restored from autosave (not dirty on this page, but not saved as a review either).
        if (dirtyRef.current || hasDraftRef.current || !data.releasable) {
          const v = await putReview()
          if (v === null) return
          version = v
          savedFirst = true
          setDirty(false)
          setHasDraft(false)
        }
        const out = await api<{ status: string; release_at?: string }>(`/faculty/review/${id}/release`, { method: 'POST', body: JSON.stringify({ version, when: when ?? 'now' }) })
        toast.success(
          out.status === 'scheduled' && out.release_at
            ? `Release scheduled for ${formatIst(out.release_at)}`
            : `Result released to ${data.submission.student_name}`,
        )
        await Promise.all([
          qc.invalidateQueries({ queryKey: ['review', 'queue'] }),
          qc.invalidateQueries({ queryKey: ['faculty', 'assignments'] }),
          // Round 6 P3: a scheduled release refreshes this panel too, so "Release scheduled for …" shows at once.
          next && out.status !== 'scheduled' ? Promise.resolve() : review.refetch(),
        ])
        onSaved(next)
      } catch (e) {
        failed(e, "Couldn't release the result. Try again.", savedFirst)
      } finally {
        setSaving(false)
      }
    },
    [data, marking, saving, putReview, id, qc, review, onSaved, settle, failed],
  )

  const bodyOf = useCallback(() => {
    const m = markingRef.current!
    return {
      criteria: data!.rubric.map((c) => ({ criterion_id: c.id, marks: Number(m.marks[c.id]), note: m.notes[c.id] ?? '' })),
      note_to_student: m.noteToStudent,
      strengths: cleanPoints(m.strengths),
      improvements: cleanPoints(m.improvements),
    }
  }, [data])

  /** Edit marks on a released result: Save keeps a draft (the student still sees the released result). */
  const saveEdit = useCallback(async () => {
    if (!data || saving) return
    setSaving(true)
    try {
      await settle()
      await api(`/faculty/review/${id}/draft`, { method: 'PUT', body: JSON.stringify({ base_version: data.review.version, ...bodyOf() }) })
      setDirty(false)
      setHasDraft(false)
      setEditSaved(true)
      toast.success('Changes saved. Re-release to show them to the student.')
    } catch (e) {
      failed(e, "Couldn't save your changes. Try again.")
    } finally {
      setSaving(false)
    }
  }, [data, saving, settle, id, bodyOf, failed])

  const rerelease = useCallback(async () => {
    if (!data || saving) return
    setSaving(true)
    try {
      await settle()
      await api(`/faculty/review/${id}/rerelease`, { method: 'POST', body: JSON.stringify({ version: data.review.version, ...bodyOf() }) })
      setDirty(false)
      setHasDraft(false)
      setEditing(false)
      setEditSaved(false)
      toast.success(`Updated result released to ${data.submission.student_name}`)
      await Promise.all([review.refetch(), qc.invalidateQueries({ queryKey: ['review', 'queue'] }), qc.invalidateQueries({ queryKey: ['faculty', 'assignments'] })])
    } catch (e) {
      failed(e, "Couldn't re-release the result. Try again.")
    } finally {
      setSaving(false)
    }
  }, [data, saving, settle, id, bodyOf, review, qc, failed])

  const discard = useCallback(async () => {
    await api(`/faculty/review/${id}/draft`, { method: 'DELETE' }).catch(() => undefined)
    setHasDraft(false)
    setDirty(false)
    const fresh = await review.refetch()
    if (fresh.data) setMarkingState(initialMarking(fresh.data).marking)
    setSaveState('Changes discarded')
  }, [id, review])

  // S save, Shift+S save and next (J/K/? live on the page). Never while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 's' || e.key === 'S') {
        e.preventDefault()
        void save(e.shiftKey)
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault()
        void release(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [save, release])

  const openEvidence = (e: Evidence) => setFocus({ ...e, n: ++nonce.current })

  if (review.isPending || !marking) {
    if (review.isError)
      return (
        <div className="flex-1 p-6">
          <EmptyState title="Couldn't load this submission" description={review.error.message} action={<Button variant="outline" onClick={() => review.refetch()}>Try again</Button>} />
        </div>
      )
    return (
      <div className="flex flex-1 gap-4 p-6">
        <Skeleton className="h-96 flex-1" />
        <Skeleton className="h-96 w-[360px]" />
      </div>
    )
  }
  const s = data!.submission
  return (
    <>
      <Dialog open={!!conflict} onOpenChange={(o) => !o && setConflict(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>This submission changed</DialogTitle>
            <DialogDescription>{conflict}</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConflict(null)}>
              Keep my edits on screen
            </Button>
            <Button
              onClick={async () => {
                setConflict(null)
                await discard()
              }}
            >
              Reload their review
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <section aria-label="Student work" className="flex min-w-0 flex-1 flex-col gap-4 px-6 py-5 lg:h-full lg:overflow-y-auto">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-base font-semibold">{s.student_name}</div>
            <div className="text-[13px] text-muted-foreground">
              Submitted {formatWhen(s.submitted_at)} · {s.is_late ? `late (−${s.late_penalty_pct}%)` : 'on time'}
              {s.cohort_name ? ` · ${s.cohort_name}` : ''}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button variant={timeline ? 'secondary' : 'ghost'} size="sm" aria-pressed={timeline} onClick={() => setTimeline((t) => !t)}>
              Timeline
            </Button>
            <Button variant="ghost" size="sm" onClick={onPrev} title="Previous (K)">
              ← Prev
            </Button>
            <Button variant="ghost" size="sm" onClick={onNext} title="Next (J)">
              Next →
            </Button>
          </div>
        </div>
        {timeline && <TimelineDetails id={id} detail={detail.data} />}
        <EvidenceViewer viewer={data!.viewer} detail={detail.data} focus={focus} />
      </section>
      <aside aria-label="AI draft and marks" className="w-full shrink-0 border-t bg-card px-5 lg:h-full lg:w-[380px] lg:overflow-y-auto lg:border-t-0 lg:border-l">
        <MarkingPanel
          data={data!}
          detail={detail.data}
          marking={marking}
          setMarking={setMarking}
          onEvidence={openEvidence}
          saving={saving}
          saveState={saveState}
          onSave={(next) => void save(next)}
          onRelease={(next) => void release(next)}
          onDiscard={() => void discard()}
          hasDraft={hasDraft || dirty}
          edit={{
            on: editing,
            saved: editSaved,
            onStart: () => setEditing(true),
            onCancel: () => {
              setEditing(false)
              setEditSaved(false)
              void discard()
            },
            onSave: () => void saveEdit(),
            onRerelease: () => void rerelease(),
          }}
          onCancelSchedule={async () => {
            try {
              await api(`/faculty/review/${id}/scheduled-release`, { method: 'DELETE' })
              toast.success('Scheduled release cancelled')
              await Promise.all([review.refetch(), qc.invalidateQueries({ queryKey: ['review', 'queue'] })])
            } catch (e) {
              toast.error(e instanceof Error ? e.message : "Couldn't cancel. Try again.")
            }
          }}
        />
      </aside>
      <ConfirmDialog
        open={!!early}
        onOpenChange={(o) => !o && setEarly(null)}
        title="Releasing before the deadline"
        description={
          <>
            The deadline is {beforeDeadline && data ? formatIst(data.submission.deadline) : 'still ahead'}. Feedback may hint at answers for students who
            haven't submitted. Release after the deadline to keep it fair, or release now.
          </>
        }
        confirmLabel="Release now"
        onConfirm={() => release(early?.next ?? false, 'now')}
        secondary={{ label: 'Release after the deadline', onConfirm: () => release(early?.next ?? false, 'after_deadline') }}
      />
    </>
  )
}

function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const rows: [string, string][] = [
    ['J', 'Next submission'],
    ['K', 'Previous submission'],
    ['R', 'Release and open the next one waiting'],
    ['S', 'Save review (without releasing)'],
    ['Shift + S', 'Save and open the next one waiting'],
    ['?', 'Show these shortcuts'],
  ]
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>They pause while you type in a box.</DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[110px_1fr] gap-y-2 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt>
                <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">{k}</kbd>
              </dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  )
}

// ---- Bulk release ----------------------------------------------------------------------------------------

type BulkMode = 'high_confidence' | 'reviewed'
interface BulkPreview {
  mode: BulkMode
  count: number
  ids: string[]
  skipped: Record<'off_topic' | 'flagged' | 'low' | 'medium' | 'not_reviewed' | 'manual' | 'not_ready', number>
}
const SKIP_TEXT: Record<keyof BulkPreview['skipped'], (n: number) => string> = {
  off_topic: (n) => `${n} off-topic`,
  flagged: (n) => `${n} flagged`,
  low: (n) => `${n} low confidence`,
  medium: (n) => `${n} medium confidence`,
  manual: (n) => `${n} needing manual review`,
  not_reviewed: (n) => `${n} not reviewed yet`,
  not_ready: (n) => `${n} still being evaluated`,
}

/** "Release all high-confidence (N)" and "Release all reviewed (N)", each behind a confirm dialog with what is skipped. */
function BulkRelease({ assignmentId, deadline }: { assignmentId: string; deadline: string | null }) {
  const early = !!deadline && Date.now() < Date.parse(deadline)
  const qc = useQueryClient()
  const [open, setOpen] = useState<BulkMode | null>(null)
  const preview = (mode: BulkMode) => ({
    queryKey: ['review', 'queue', assignmentId, 'bulk', mode],
    queryFn: () => api<BulkPreview>(`/faculty/review/assignments/${assignmentId}/release?mode=${mode}`),
  })
  const high = useQuery(preview('high_confidence'))
  const reviewed = useQuery(preview('reviewed'))
  // Round 5 P2-13: the preview is frozen when the dialog opens: a refetch after the release (or meanwhile) must not
  // turn "Release 1 now" into "Release 0 now" while it is on screen. The ids sent are the ones shown.
  const [frozen, setFrozen] = useState<BulkPreview | undefined>(undefined)
  const openFor = (mode: BulkMode) => {
    setFrozen(mode === 'high_confidence' ? high.data : reviewed.data)
    setOpen(mode)
  }
  const sel = frozen
  const skipped = sel ? (Object.keys(SKIP_TEXT) as (keyof BulkPreview['skipped'])[]).filter((k) => sel.skipped[k] > 0).map((k) => SKIP_TEXT[k](sel.skipped[k])) : []
  const skippedCount = sel ? Object.values(sel.skipped).reduce((n, x) => n + (Number(x) || 0), 0) : 0

  async function run(when: 'now' | 'after_deadline' = 'now') {
    if (!sel) return
    try {
      const r = await api<{ released: number; failed: number; changed_since_preview: number }>(`/faculty/review/assignments/${assignmentId}/release`, {
        method: 'POST',
        body: JSON.stringify({ mode: sel.mode, ids: sel.ids, when }),
      })
      const extra = r.failed + r.changed_since_preview
      const done = when === 'after_deadline' && deadline ? `scheduled for ${formatIst(deadline)}` : 'released'
      toast.success(`${r.released} ${r.released === 1 ? 'result' : 'results'} ${done}${extra ? `. ${extra} changed in the meantime and stayed in the queue.` : ''}`)
      await Promise.all([qc.invalidateQueries({ queryKey: ['review'] }), qc.invalidateQueries({ queryKey: ['faculty', 'assignments'] })])
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't release the results. Try again.")
      throw e
    }
  }

  return (
    <>
      {!!high.data?.count && (
        <Button size="sm" variant="outline" onClick={() => openFor('high_confidence')}>
          <Send className="size-4" /> Release all high-confidence ({high.data.count})
        </Button>
      )}
      {!!reviewed.data?.count && (
        <Button size="sm" variant="outline" onClick={() => openFor('reviewed')}>
          Release all reviewed ({reviewed.data.count})
        </Button>
      )}
      <ConfirmDialog
        open={!!open && !!sel}
        onOpenChange={(o) => !o && setOpen(null)}
        title={sel ? `Release ${sel.count} ${sel.count === 1 ? 'result' : 'results'}?` : 'Release'}
        description={
          sel && (
            <span className="flex flex-col gap-2">
              {/* Exceptions first: what stays behind matters more than the count going out. */}
              {skipped.length > 0 && (
                <span className="rounded-lg border border-[#FDE68A] bg-[#FEF3C7] px-3 py-2 text-[#92400E]">
                  Not included: {skipped.join(', ')}. {skippedCount === 1 ? 'Review it on its own.' : 'Review those one by one.'}
                </span>
              )}
              <span>
                {open === 'high_confidence'
                  ? 'Only AI drafts with high confidence and no flags. Each student gets their marks and feedback now, with a notification, and the concern window starts.'
                  : 'Every result a faculty member saved a review for (off-topic work excepted). Each student gets their marks and feedback now, with a notification, and the concern window starts.'}
              </span>
              <span>After release, marks change only through a student concern.</span>
              {early && deadline && (
                <span className="rounded-lg border border-[#FDE68A] bg-[#FEF3C7] px-3 py-2 text-[#92400E]">
                  Releasing before the deadline ({formatIst(deadline)}). Feedback may hint at answers for students who haven't submitted.
                </span>
              )}
            </span>
          )
        }
        confirmLabel={sel ? (early ? `Release ${sel.count} now` : `Release ${sel.count}`) : 'Release'}
        onConfirm={() => run('now')}
        secondary={early ? { label: 'Release after the deadline', onConfirm: () => run('after_deadline') } : undefined}
      />
    </>
  )
}
