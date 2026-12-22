import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Keyboard, Laptop } from 'lucide-react'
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
import { TimelineDetails, fmt, needsReviewReason, type Detail, type Evidence } from '../SubmissionPanel'
import EvidenceViewer, { type Focus, type Viewer } from './EvidenceViewer'
import MarkingPanel, { ProtectedWarnings, initialMarking, useProtectedWarnings, type Marking, type ReviewData } from './MarkingPanel'
import BulkRelease from './BulkRelease'
import { closerLookReason } from './queueReason'
import { AFTER_RELEASE, releaseMeans } from '@/lib/releasePolicy'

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
  manual_review_reason?: string | null
  confidence_reasons?: string[]
  /** Round 12B #9: an earlier submission of this student was already reviewed; that review isn't applied to this one. */
  resubmitted_after_review?: boolean
  /** Round 14 B4: "Inactive student" / "No longer in this batch" (label only) */
  student_note?: string | null
  /** Round 12B #3, from the server's bulk-release rule: exactly what a bulk release would send, or waiting for a person */
  bucket: 'ready' | 'closer_look' | null
  rank: number
}
interface Queue {
  assignment: { id: string; title: string; submission_type: SubmissionType; total_marks: number; deadline: string; concern_window_days?: number; cohorts: { id: string; name: string }[] }
  left: number
  total: number
  buckets?: { ready: number; closer_look: number }
  items: QueueItem[]
}

/** Feedback points as saved: trimmed, empty ones dropped */
const cleanPoints = (xs: string[]) => xs.map((x) => x.trim()).filter(Boolean).slice(0, 8)

const TO_REVIEW = ['ai_draft_ready', 'under_review', 'needs_manual_review', 'manual_review']
const isDone = (r: QueueItem) => r.status === 'released' || !!r.release_at

/**
 * The badge a queue row shows. Round 12B #3: it follows the row's bucket, so the badge, the filter and the counts
 * always agree: "Ready to release" rows are exactly the bulk-release list; every other waiting row says why it
 * needs a closer look (the most telling reason first).
 */
export function rowBadge(r: Pick<QueueItem, 'status' | 'release_at' | 'bucket' | 'flags' | 'injection' | 'confidence'>): { label: string; tone: 'success' | 'warning' | 'error' | 'neutral' } {
  if (r.status === 'released') return { label: 'Released', tone: 'success' }
  if (r.release_at) return { label: `Release scheduled · ${formatIstDate(r.release_at)}`, tone: 'success' }
  if (r.bucket === 'ready') return { label: r.status === 'reviewed' ? 'Reviewed · ready to release' : 'Ready to release', tone: 'success' }
  if (r.bucket !== 'closer_look') return { label: 'Being evaluated', tone: 'neutral' }
  // Round 12C: one reason helper for the queue and the bulk-release breakdown.
  return closerLookReason(r)
}

/**
 * Round 12B #3: what the queue shows. "todo" (default) = everything still waiting for this faculty member
 * (needs a closer look + ready to release); "reviewed" = done for now (released or scheduled).
 */
type StatusFilter = 'todo' | 'closer_look' | 'ready' | 'reviewed' | 'all'
type ConfFilter = 'all' | 'low' | 'medium' | 'high'

export function matchesFilter(r: QueueItem, show: StatusFilter, conf: ConfFilter): boolean {
  if (show === 'todo' && isDone(r)) return false
  if (show === 'closer_look' && r.bucket !== 'closer_look') return false
  if (show === 'ready' && r.bucket !== 'ready') return false
  if (show === 'reviewed' && !isDone(r)) return false
  // Confidence is the AI draft's own level, whatever the flags (a flagged medium draft is medium).
  return conf === 'all' || r.confidence === conf
}

const isField = (el: HTMLElement | null) => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
/** Round 2 P3: shortcuts never fire while focus is in a field, whatever element the key event names as its target. */
const isTyping = (t: EventTarget | null) => isField(t as HTMLElement | null) || isField(document.activeElement as HTMLElement | null)

/** A one-line reason as a sentence (the panel header says it the same way). */
const sentence = (t: string) => (/[.!?]$/.test(t) ? t : `${t}.`)

/** Faculty review workspace (design/Review): queue · the student's work · AI draft and marking. */
export default function ReviewWorkspace() {
  const { assignmentId = '' } = useParams()
  const [params, setParams] = useSearchParams()
  // Round 12B #12: Today links straight to a bucket (?f=ready / ?f=closer_look); read once, on load.
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(() => {
    const f = params.get('f')
    return f === 'ready' || f === 'closer_look' ? f : 'todo'
  })
  const [confFilter, setConfFilter] = useState<ConfFilter>('all')
  const [help, setHelp] = useState(false)
  const queue = useQuery({ queryKey: ['review', 'queue', assignmentId], queryFn: () => api<Queue>(`/faculty/review/assignments/${assignmentId}/queue`) })

  // The submission just saved, released or scheduled stays on screen (with its new state) until the faculty moves
  // on or changes the filter, even if the filter would now hide it.
  const [held, setHeld] = useState<string | null>(null)
  const items = useMemo(
    () => (queue.data?.items ?? []).filter((r) => r.id === held || matchesFilter(r, statusFilter, confFilter)),
    [queue.data, statusFilter, confFilter, held],
  )
  const itemsRef = useRef(items)
  itemsRef.current = items

  // Round 7: a deep link (a concern, a list) to a submission the default filter hides — released or scheduled —
  // opens with a filter that shows it. Once, on load; filter changes after that are the faculty's.
  const deepLinkDone = useRef(false)
  const requested = params.get('s')
  // Round 12B #16: a concern's evidence link (?ev=…) opens that place in the work, once, for the submission it names.
  const [deepEvidence] = useState<{ id: string; e: Evidence } | null>(() => {
    const s = params.get('s')
    const raw = params.get('ev')
    if (!s || !raw) return null
    try {
      const e = JSON.parse(raw)
      return e && typeof e === 'object' ? { id: s, e: e as Evidence } : null
    } catch {
      return null
    }
  })
  /**
   * Round 12B #1 (P0): the submission on screen is always one the filtered queue shows. The one asked for (URL ?s=)
   * if it is visible, else the first visible one; none when the filters match nothing. Header, work, marks, the
   * active queue row, the URL and the buttons all follow this one id.
   */
  const selected = useMemo(() => {
    if (!queue.data) return null
    if (requested && items.some((r) => r.id === requested)) return requested
    return items[0]?.id ?? null
  }, [queue.data, items, requested])
  useEffect(() => {
    if (!queue.data) return
    if (!deepLinkDone.current) {
      deepLinkDone.current = true
      const it = requested ? queue.data.items.find((r) => r.id === requested) : undefined
      // Round 12B #18: a link (a notification, an old tab) to a submission this queue no longer has.
      if (requested && !it) toast.info("That submission isn't in this queue any more (the student may have submitted again). Showing what's waiting instead.")
      if (it && !matchesFilter(it, statusFilter, confFilter)) {
        setStatusFilter(isDone(it) ? 'reviewed' : 'all')
        return // the URL is synced on the next render, with the filter that shows it
      }
    }
    if (selected !== requested) setParams(selected ? { s: selected } : {}, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue.data, selected, requested])
  /** Only the panel whose id is the URL's is live: anything else is on its way out and can't save or release. */
  const currentRef = useRef(selected)
  currentRef.current = selected !== null && selected === requested ? selected : null
  const isCurrent = useCallback((id: string) => currentRef.current === id, [])

  // Unsaved edits in the open panel (reported by it): a filter change that would close it asks first.
  const dirtyRef = useRef(false)
  const reportDirty = useCallback((d: boolean) => {
    dirtyRef.current = d
  }, [])
  const [pendingFilter, setPendingFilter] = useState<{ status: StatusFilter; conf: ConfFilter } | null>(null)
  const applyFilter = useCallback(
    (next: { status: StatusFilter; conf: ConfFilter }) => {
      const stays = !!selected && (queue.data?.items ?? []).some((r) => r.id === selected && matchesFilter(r, next.status, next.conf))
      if (dirtyRef.current && selected && !stays) {
        setPendingFilter(next)
        return
      }
      setHeld(null)
      setStatusFilter(next.status)
      setConfFilter(next.conf)
    },
    [selected, queue.data],
  )

  const select = useCallback(
    (id: string | null) => {
      setHeld((h) => (h === id ? h : null))
      setParams(id ? { s: id } : {}, { replace: true })
    },
    [setParams],
  )
  const index = items.findIndex((r) => r.id === selected)
  const go = useCallback(
    (step: 1 | -1) => {
      if (!items.length) return
      const i = items.findIndex((r) => r.id === selected)
      const next = items[Math.min(Math.max(i + step, 0), items.length - 1)]
      if (next) select(next.id)
    },
    [items, selected, select],
  )
  /** After "Save and next": the next submission still waiting, after this one, among the ones the filters show. */
  const nextToReview = useCallback((after: string) => {
    const list = itemsRef.current
    const i = list.findIndex((r) => r.id === after)
    const waiting = (r: QueueItem) => r.id !== after && TO_REVIEW.includes(r.status) && !r.release_at
    return (i < 0 ? list : [...list.slice(i + 1), ...list.slice(0, i)]).find(waiting)?.id ?? null
  }, [])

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
  const otherWaiting = useOtherWaiting(assignmentId)
  return (
    <>
      <PageHeader
        title={a ? `${a.title} · ${TYPE_LABEL[a.submission_type]}` : 'Review'}
        // Round 5 P2-15: an error replaces the loading line (never both at once).
        subtitle={
          queue.data
            ? `${a!.cohorts.map((c) => c.name).join(', ')} · ${queue.data.left} of ${queue.data.total} left${otherWaiting ? ` · ${otherWaiting}` : ''}`
            : queue.isError
              ? undefined
              : 'Loading the queue…'
        }
        actions={
          <div className="hidden items-center gap-2 md:flex">
            <BulkRelease assignmentId={assignmentId} deadline={queue.data?.assignment.deadline ?? null} concernDays={queue.data?.assignment.concern_window_days} />
            <Button variant="outline" size="sm" onClick={() => setHelp(true)}>
              <Keyboard className="size-4" /> Shortcuts
            </Button>
          </div>
        }
      />
      <ShortcutsDialog open={help} onOpenChange={setHelp} />
      <ConfirmDialog
        open={!!pendingFilter}
        onOpenChange={(o) => !o && setPendingFilter(null)}
        title="Your changes aren't saved as a review"
        description="This filter hides the submission you are marking. Your edits stay as an unsaved draft for it, and come back when you open it again."
        confirmLabel="Change filter"
        cancelLabel="Keep editing"
        onConfirm={async () => {
          if (!pendingFilter) return
          setHeld(null)
          setStatusFilter(pendingFilter.status)
          setConfFilter(pendingFilter.conf)
          setPendingFilter(null)
        }}
      />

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
            <EmptyState title="No submissions yet." description="Submissions appear here once the AI draft is ready, or when one needs manual review." action={<Button variant="outline" asChild><Link to="/faculty">Back to Today</Link></Button>} />
          </div>
        ) : (
          <div className="flex flex-col lg:min-h-0 lg:flex-1 lg:flex-row">
            <QueuePanel
              all={queue.data.items}
              items={items}
              selected={selected}
              onSelect={select}
              statusFilter={statusFilter}
              setStatusFilter={(f) => applyFilter({ status: f, conf: confFilter })}
              confFilter={confFilter}
              setConfFilter={(f) => applyFilter({ status: statusFilter, conf: f })}
              position={index}
            />
            {/* Round 12B #1: nothing selected (the filters match nothing) → no student's review on screen at all. */}
            {selected ? (
              <SubmissionReview
                key={selected}
                id={selected}
                initialEvidence={deepEvidence?.id === selected ? deepEvidence.e : undefined}
                isCurrent={isCurrent}
                onDirty={reportDirty}
                onPrev={() => go(-1)}
                onNext={() => go(1)}
                onSaved={(next) => {
                  setHeld(selected)
                  if (next) {
                    const n = nextToReview(selected)
                    if (n) select(n)
                    else toast.success(otherWaiting ? `Nothing else waiting here. ${otherWaiting}.` : 'All caught up. Nothing else is waiting in this assignment.')
                  }
                }}
              />
            ) : (
              <div className="flex flex-1 items-start justify-center p-10">
                {/* Round 13 #12: one message for why nothing is on screen, and only buttons that change it. */}
                {queue.data.items.every(isDone) ? (
                  <EmptyState
                    title="You're all caught up."
                    description="Every submission in this assignment is released or scheduled."
                    action={
                      <div className="flex flex-wrap justify-center gap-2">
                        {statusFilter !== 'reviewed' && (
                          <Button variant="outline" onClick={() => applyFilter({ status: 'reviewed', conf: 'all' })}>
                            View released and scheduled
                          </Button>
                        )}
                        <Button variant="ghost" asChild>
                          <Link to="/faculty">Back to Today</Link>
                        </Button>
                      </div>
                    }
                  />
                ) : (
                  <EmptyState
                    title="No submissions match your filters."
                    description="Clear the filters to see what is waiting."
                    action={
                      <Button variant="outline" onClick={() => applyFilter({ status: 'todo', conf: 'all' })}>
                        Clear filters
                      </Button>
                    }
                  />
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  )
}

/** Round 12B #12: "3 more in other assignments" (Today's count, minus this assignment). */
function useOtherWaiting(assignmentId: string): string | null {
  const list = useQuery({ queryKey: ['faculty', 'assignments'], queryFn: () => api<{ id: string; status: string; waiting?: number }[]>('/faculty/assignments') })
  const others = (list.data ?? []).filter((x) => x.id !== assignmentId && x.status === 'published' && (x.waiting ?? 0) > 0)
  const n = others.reduce((s, x) => s + (x.waiting ?? 0), 0)
  if (!n) return null
  return `${n} more in ${others.length === 1 ? 'another assignment' : `${others.length} other assignments`}`
}

// ---- Left: the queue -------------------------------------------------------------------------------------

function QueuePanel({
  all,
  items,
  selected,
  onSelect,
  statusFilter,
  setStatusFilter,
  confFilter,
  setConfFilter,
  position,
}: {
  all: QueueItem[]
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
  // The counts in the options are the rows each one shows (same filter function, with the confidence filter).
  const n = (f: StatusFilter) => all.filter((r) => matchesFilter(r, f, confFilter)).length
  return (
    <aside aria-label="Queue" className="flex shrink-0 flex-col border-b bg-card lg:h-full lg:w-[260px] lg:border-r lg:border-b-0">
      <div className="flex flex-col gap-2 border-b px-4 py-3">
        <div className="flex items-center justify-between">
          <span className="text-[12px] font-semibold tracking-wide text-muted-foreground uppercase">Queue</span>
          {position >= 0 && (
            <span className="text-[12px] text-muted-foreground tabular-nums">
              {position + 1} / {items.length}
            </span>
          )}
        </div>
        {/* Stacked, full width: side by side they were cut off in the narrow column. */}
        <div className="flex flex-col gap-1.5">
          <select aria-label="Status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as StatusFilter)} className="h-8 w-full rounded-md border bg-card px-1.5 text-[13px]">
            <option value="todo">To do ({n('todo')})</option>
            <option value="closer_look">Needs a closer look ({n('closer_look')})</option>
            <option value="ready">Ready to release ({n('ready')})</option>
            <option value="reviewed">Released or scheduled ({n('reviewed')})</option>
            <option value="all">All ({n('all')})</option>
          </select>
          <select aria-label="Confidence" value={confFilter} onChange={(e) => setConfFilter(e.target.value as ConfFilter)} className="h-8 w-full rounded-md border bg-card px-1.5 text-[13px]">
            <option value="all">Any AI confidence</option>
            <option value="low">Low confidence</option>
            <option value="medium">Medium confidence</option>
            <option value="high">High confidence</option>
          </select>
        </div>
      </div>
      <ol className="flex max-h-56 flex-col overflow-y-auto lg:max-h-none lg:min-h-0 lg:flex-1">
        {items.map((r) => {
          const b = rowBadge(r)
          // Round 11 #3 / 12B #3: a closer-look row says why, in one line, from its own flags.
          const why =
            r.bucket === 'closer_look'
              ? r.status === 'needs_manual_review' || r.status === 'manual_review'
                ? (r.manual_review_reason ?? 'There is no AI draft: mark it yourself')
                : (needsReviewReason({ flags: r.flags, injection: r.injection, confidence: r.confidence, reasons: r.confidence_reasons }) ??
                  (r.confidence === 'medium' ? 'Medium confidence: check it, then release it on its own' : 'Check it, then release it on its own'))
              : null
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
                  !active && r.bucket === 'closer_look' && 'border-l-warning-icon/70',
                  active && 'border-l-primary bg-status-success-bg shadow-[inset_0_0_0_1px_rgba(22,61,48,0.15)]',
                )}
              >
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-semibold">{r.student_name}</span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">{total === null ? '–' : fmt(total)}</span>
                </span>
                <span className="flex flex-wrap gap-1">
                  <StatusBadge label={b.label} tone={b.tone} />
                  {r.is_late && <StatusBadge status="late" />}
                  {r.resubmitted_after_review && <StatusBadge label="Resubmitted after your review" tone="neutral" />}
                  {r.student_note && <StatusBadge label={r.student_note} tone="neutral" />}
                </span>
                {r.injection ? (
                  <span className="line-clamp-2 text-[12px] text-muted-foreground" title={why ? `Needs your review: ${sentence(why)}` : undefined}>
                    {r.injection.at}: <span className="text-status-warning-fg">“{r.injection.snippet}”</span>
                  </span>
                ) : (
                  why && <span className="line-clamp-2 text-[12px] text-muted-foreground" data-testid="queue-reason" title={`Needs your review: ${sentence(why)}`}>{why}</span>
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

function SubmissionReview({
  id,
  initialEvidence,
  isCurrent,
  onDirty,
  onPrev,
  onNext,
  onSaved,
}: {
  id: string
  /** Round 12B #16: open this place in the work once the submission has loaded (a concern's evidence link) */
  initialEvidence?: Evidence
  /** Round 12B #1: false once the queue has moved on to another submission (this panel is on its way out) */
  isCurrent: (id: string) => boolean
  /** Unsaved edits on this panel, for the filter guard */
  onDirty: (dirty: boolean) => void
  onPrev: () => void
  onNext: () => void
  onSaved: (next: boolean) => void
}) {
  const qc = useQueryClient()
  // Round 12B #1: always read fresh when a submission opens (a cached copy could miss a draft or someone else's save);
  // nothing is editable until that answer is in.
  const review = useQuery({ queryKey: ['review', 'submission', id], queryFn: () => api<ReviewResponse>(`/faculty/review/${id}`), refetchOnWindowFocus: false, refetchOnMount: 'always' })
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
  /** The autosave body waiting for its 800 ms timer: sent at once if the panel closes first (nothing typed is lost). */
  const pendingDraft = useRef<string | null>(null)
  useEffect(() => {
    onDirty(dirty)
  }, [dirty, onDirty])
  useEffect(
    () => () => {
      onDirty(false)
      const body = pendingDraft.current
      if (body) void api(`/faculty/review/${id}/draft`, { method: 'PUT', body }).catch(() => undefined)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id],
  )
  useEffect(() => {
    if (!data) return
    const key = `${id}:${data.review.version}`
    if (key === initKey.current && dirtyRef.current) return
    initKey.current = key
    const init = initialMarking(data)
    setMarkingState(init.marking)
    setHasDraft(init.fromDraft)
    setDirty(false)
    // Round 13 #3: the autosaved draft is on the server; it was saved, just not as a review. Never call it unsaved.
    setSaveState(init.fromDraft && data.draft ? `Draft restored (saved ${formatWhen(data.draft.updated_at)}). Review not completed yet.` : '')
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
    const body = JSON.stringify({
      base_version: data.review.version,
      submission_id: data.submission.id,
      criteria: data.rubric.map((r) => ({ criterion_id: r.id, marks: marking.marks[r.id]?.trim() ? Number(marking.marks[r.id]) : null, note: marking.notes[r.id] ?? '' })),
      note_to_student: marking.noteToStudent,
      strengths: cleanPoints(marking.strengths),
      improvements: cleanPoints(marking.improvements),
    })
    pendingDraft.current = body
    const t = setTimeout(async () => {
      pendingDraft.current = null
      setSaveState('Saving draft…')
      try {
        const put = api(`/faculty/review/${id}/draft`, { method: 'PUT', body })
        draftPut.current = put.catch(() => undefined)
        await put
        if (!dirtyRef.current) return
        setHasDraft(true)
        setSaveState('Draft saved. Review not completed yet: use Save and next to save it.')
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

  /**
   * Round 12B #1: every save, release and schedule first checks that this panel is the one on screen and that its
   * data is this submission's. A mismatch blocks the write (the server checks the id again).
   */
  const shownHere = useCallback(() => {
    if (!data || data.submission.id !== id || !isCurrent(id)) {
      toast.error('The selected submission changed. Check the student shown, then try again.')
      return false
    }
    return true
  }, [data, id, isCurrent])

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
        submission_id: data.submission.id,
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
      void qc.invalidateQueries({ queryKey: ['faculty'], refetchType: 'all' })
    },
    [qc, review],
  )

  const save = useCallback(
    async (next: boolean) => {
      if (!data || !marking || saving || !data.reviewable || !shownHere()) return
      setSaving(true)
      try {
        await settle()
        if (!shownHere()) return
        if ((await putReview()) === null) return
        pendingDraft.current = null
        setDirty(false)
        setHasDraft(false)
        toast.success('Review saved')
        await Promise.all([
          qc.invalidateQueries({ queryKey: ['review', 'queue'] }),
          qc.invalidateQueries({ queryKey: ['faculty'], refetchType: 'all' }),
          next ? Promise.resolve() : review.refetch(),
        ])
        onSaved(next)
      } catch (e) {
        failed(e, "Couldn't save the review. Try again.")
      } finally {
        setSaving(false)
      }
    },
    [data, marking, saving, qc, review, onSaved, putReview, settle, failed, shownHere],
  )

  // Before the deadline, a release asks first: feedback may hint at answers for students who haven't submitted (audit P0-3b).
  const [early, setEarly] = useState<{ next: boolean } | null>(null)
  const beforeDeadline = !!data && Date.now() < Date.parse(data.submission.deadline)
  const earlyWarnings = useProtectedWarnings(data, marking, !!early)

  /** Release: unsaved edits (or a manual review never saved) are saved first, then the result goes to the student. */
  const release = useCallback(
    async (next: boolean, when?: 'now' | 'after_deadline') => {
      if (!data || !marking || saving || !data.reviewable || !shownHere()) return
      if (!when && Date.now() < Date.parse(data.submission.deadline)) {
        setEarly({ next })
        return
      }
      setSaving(true)
      let savedFirst = false
      try {
        await settle()
        if (!shownHere()) return
        let version = data.review.version
        // Unsaved edits, or a draft restored from autosave (not dirty on this page, but not saved as a review either).
        if (dirtyRef.current || hasDraftRef.current || !data.releasable) {
          const v = await putReview()
          if (v === null) return
          version = v
          savedFirst = true
          pendingDraft.current = null
          setDirty(false)
          setHasDraft(false)
        }
        const out = await api<{ status: string; release_at?: string }>(`/faculty/review/${id}/release`, { method: 'POST', body: JSON.stringify({ version, when: when ?? 'now', submission_id: data.submission.id }) })
        toast.success(
          out.status === 'scheduled' && out.release_at
            ? `Release scheduled for ${formatIst(out.release_at)}`
            : `Result released to ${data.submission.student_name}`,
        )
        await Promise.all([
          qc.invalidateQueries({ queryKey: ['review', 'queue'] }),
          qc.invalidateQueries({ queryKey: ['faculty'], refetchType: 'all' }),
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
    [data, marking, saving, putReview, id, qc, review, onSaved, settle, failed, shownHere],
  )

  const bodyOf = useCallback(() => {
    const m = markingRef.current!
    return {
      submission_id: data!.submission.id,
      criteria: data!.rubric.map((c) => ({ criterion_id: c.id, marks: Number(m.marks[c.id]), note: m.notes[c.id] ?? '' })),
      note_to_student: m.noteToStudent,
      strengths: cleanPoints(m.strengths),
      improvements: cleanPoints(m.improvements),
    }
  }, [data])

  /** Edit marks on a released result: Save keeps a draft (the student still sees the released result). */
  const saveEdit = useCallback(async () => {
    if (!data || saving || !shownHere()) return
    setSaving(true)
    try {
      await settle()
      await api(`/faculty/review/${id}/draft`, { method: 'PUT', body: JSON.stringify({ base_version: data.review.version, ...bodyOf() }) })
      setDirty(false)
      setHasDraft(false)
      setEditSaved(true)
      // Round 13 #13: the panel keeps the full explanation; the toast only confirms.
      toast.success('Changes saved')
    } catch (e) {
      failed(e, "Couldn't save your changes. Try again.")
    } finally {
      setSaving(false)
    }
  }, [data, saving, settle, id, bodyOf, failed, shownHere])

  const rerelease = useCallback(async () => {
    if (!data || saving || !shownHere()) return
    setSaving(true)
    try {
      await settle()
      await api(`/faculty/review/${id}/rerelease`, { method: 'POST', body: JSON.stringify({ version: data.review.version, ...bodyOf() }) })
      setDirty(false)
      setHasDraft(false)
      setEditing(false)
      setEditSaved(false)
      toast.success(`Updated result released to ${data.submission.student_name}`)
      await Promise.all([review.refetch(), qc.invalidateQueries({ queryKey: ['review', 'queue'] }), qc.invalidateQueries({ queryKey: ['faculty'], refetchType: 'all' })])
    } catch (e) {
      failed(e, "Couldn't re-release the result. Try again.")
    } finally {
      setSaving(false)
    }
  }, [data, saving, settle, id, bodyOf, review, qc, failed, shownHere])

  const discard = useCallback(async () => {
    pendingDraft.current = null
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
  const deepDone = useRef(false)
  const loaded = !!marking && review.isFetchedAfterMount
  useEffect(() => {
    if (!loaded || !initialEvidence || deepDone.current) return
    deepDone.current = true
    setFocus({ ...initialEvidence, n: ++nonce.current })
  }, [loaded, initialEvidence])

  if (review.isPending || !marking || !review.isFetchedAfterMount) {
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
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-base font-semibold">{s.student_name}</span>
              {s.student_note && <StatusBadge label={s.student_note} tone="neutral" />}
            </div>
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
      <aside aria-label="AI draft and marks" className="w-full shrink-0 border-t bg-card px-5 lg:h-full lg:w-[380px] lg:overflow-y-auto lg:border-t-0 lg:border-l xl:w-[400px] 2xl:w-[440px]">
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
              await Promise.all([review.refetch(), qc.invalidateQueries({ queryKey: ['review', 'queue'] }), qc.invalidateQueries({ queryKey: ['faculty'], refetchType: 'all' })])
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
          <span className="flex flex-col gap-2">
            <span>
              The deadline is {beforeDeadline && data ? formatIst(data.submission.deadline) : 'still ahead'}. Feedback may hint at answers for students who
              haven't submitted. Release after the deadline to keep it fair, or release now.
            </span>
            <span>
              {releaseMeans(data?.submission.concern_window_days)} {AFTER_RELEASE}
            </span>
            {/* Round 12B #9: a released result closes resubmission. */}
            <span className="font-medium text-foreground">{data?.submission.student_name ?? 'The student'} can no longer resubmit after this.</span>
            <ProtectedWarnings items={earlyWarnings.data?.protected_warnings} />
          </span>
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
