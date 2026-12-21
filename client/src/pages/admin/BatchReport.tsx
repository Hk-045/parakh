import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, Settings2 } from 'lucide-react'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { dateText, pct, type BatchReport as Data, type FromState } from '@/lib/reports'
import { rateText } from '@/lib/rate'
import { formatIst } from '@/lib/deadline'
import PageHeader from '@/components/PageHeader'
import EmptyState from '@/components/EmptyState'
import StatusBadge from '@/components/StatusBadge'
import DataTable, { type Column } from '@/components/DataTable'
import { PageSkeleton } from '@/components/LoadingSkeleton'
import { LINK, OverdueChip, SectionTitle, SummaryLine, Tile, Tiles } from '@/components/ReportBits'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'

type AssignmentRow = Data['assignments'][number]
type StudentRow = Data['students'][number]

const TYPE_LABEL: Record<string, string> = { sql: 'SQL', excel: 'Excel', notebook: 'Notebook', github: 'GitHub', dashboard: 'Dashboard', code: 'Code' }

/** Where a student's work stands, as a chip (one wording everywhere: lib/status.ts on the server). */
export function WorkChip({ s }: { s: AssignmentRow['students'][number] }) {
  if (s.failed) return <StatusBadge status="eval_failed" />
  if (s.state === 'released') return <StatusBadge status="released" label={s.score === null ? 'Released' : `Released · ${Math.round(s.score)}%`} />
  if (s.state === 'waiting') return <StatusBadge status="waiting" />
  if (s.state === 'reviewed') return <StatusBadge status="reviewed" />
  if (s.state === 'scheduled') return <StatusBadge status="scheduled" />
  if (s.state === 'processing') return <StatusBadge status="evaluating" />
  if (s.state === 'missed') return <StatusBadge status="missed" />
  return <StatusBadge status="not_submitted" />
}

/** Round 10: one batch, top to bottom: what is going on, four numbers, assignments, weak skills, students, faculty. */
export default function BatchReport() {
  const { id } = useParams()
  const from = (useLocation().state as FromState | null)?.from
  const q = useQuery({ queryKey: ['admin', 'reports', 'batch', id], queryFn: () => api<Data>(`/admin/reports/batches/${id}`) })
  const d = q.data
  return (
    <>
      <PageHeader
        title={d?.batch.name ?? 'Batch report'}
        subtitle={d ? `${d.batch.domain} · ${d.batch.program === 'ioi' ? 'IOI' : 'Skills'}${d.batch.start_date ? ` · started ${dateText(d.batch.start_date)}` : ''}` : undefined}
        actions={
          d && (
            <Button variant="outline" asChild>
              <Link to={`/admin/people/batches/${d.batch.id}`}>
                <Settings2 className="size-4" /> Manage batch
              </Link>
            </Button>
          )
        }
      />
      <p className="-mt-2 mb-4 flex flex-wrap gap-x-4 text-sm">
        {from && (
          <Link to={from.to} className={LINK}>
            ← Back to {from.label}
          </Link>
        )}
        <Link to="/admin/batches" className={LINK}>
          ← All batches
        </Link>
      </p>
      {q.isPending ? (
        <PageSkeleton />
      ) : q.isError ? (
        <EmptyState title="Couldn't load this batch" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />
      ) : (
        <Body d={d!} />
      )}
    </>
  )
}

function Body({ d }: { d: Data }) {
  const t = d.tiles
  // Round 12 #6: the open summary lives in the URL (?assignment=…&student=…), so a link can open it with a student
  // highlighted, a refresh keeps it, and browser Back closes it.
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const open = d.assignments.find((a) => a.assignment_id === params.get('assignment')) ?? null
  const highlight = params.get('student')
  const state = location.state as (FromState & { inPage?: boolean }) | null
  const openRow = (a: AssignmentRow) => setParams({ assignment: a.assignment_id }, { state: { ...state, inPage: true } })
  const close = () => {
    if (state?.inPage) navigate(-1)
    else {
      const next = new URLSearchParams(params)
      next.delete('assignment')
      next.delete('student')
      setParams(next, { replace: true, state })
    }
  }
  const closed = d.assignments.filter((a) => a.closed)
  const onTimeHint = t.expected ? `of ${t.expected} expected` : undefined
  return (
    <div className="flex flex-col gap-5">
      <SummaryLine line={d.line} />
      <Tiles>
        <Tile label="Students" value={t.students} />
        <Tile label="Submission rate" value={rateText(t.submitted, t.expected)} hint={t.expected ? `${t.submitted} of ${t.expected} submitted` : undefined} definition="Students who submitted closed assignments (late included), out of those who were in the batch at the deadline." />
        <Tile label="On-time rate" value={rateText(t.on_time, t.expected)} hint={onTimeHint} definition="Submitted before the deadline, out of the same students." />
        <Tile label="Average score" value={pct(t.average)} hint={t.released ? `${t.released} released results` : undefined} definition="Released results only." />
      </Tiles>

      <AssignmentsTable rows={d.assignments} onOpen={openRow} closedCount={closed.length} />
      <WeakSkills d={d} />
      <Students d={d} />

      <section className="rounded-xl border bg-card px-5 py-4">
        <h2 className="text-base font-semibold">Faculty</h2>
        {d.batch.faculty.length ? (
          <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm">
            {d.batch.faculty.map((f) => (
              <li key={f.id}>
                <Link to={`/admin/faculty/${f.id}`} className={LINK}>
                  {f.name}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-meta mt-1">No faculty assigned yet. Use Manage batch to add one.</p>
        )}
      </section>

      <AssignmentDialog a={open} batch={d.batch.name} highlight={highlight} back={state?.from} onClose={close} />
    </div>
  )
}

function AssignmentsTable({ rows, onOpen, closedCount }: { rows: AssignmentRow[]; onOpen: (a: AssignmentRow) => void; closedCount: number }) {
  const columns: Column<AssignmentRow>[] = [
    {
      key: 'title',
      header: 'Assignment',
      sortValue: (r) => r.title,
      cell: (r) => (
        <span className="flex min-w-0 flex-col">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{r.title}</span>
            <OverdueChip days={r.overdue_days} />
          </span>
          <span className="text-meta">{r.type ? TYPE_LABEL[r.type] ?? r.type : ''}{r.closed ? '' : ' · open now'}</span>
        </span>
      ),
    },
    { key: 'deadline', header: 'Deadline', hideOnMobile: true, sortValue: (r) => r.deadline, cell: (r) => <span className="text-sm">{r.deadline ? formatIst(r.deadline) : 'No deadline'}</span> },
    {
      key: 'submitted',
      header: 'Submitted',
      align: 'right',
      sortValue: (r) => (r.eligible ? r.submitted / r.eligible : null),
      cell: (r) => (
        <span className="tabular-nums">
          {r.submitted} of {r.eligible}
        </span>
      ),
    },
    { key: 'average', header: 'Average', align: 'right', hideOnMobile: true, sortValue: (r) => r.average, cell: (r) => <span className="tabular-nums">{r.average === null ? '–' : `${Math.round(r.average)}%`}</span> },
    { key: 'waiting', header: 'Waiting for review', align: 'right', hideOnMobile: true, sortValue: (r) => r.waiting, cell: (r) => <span className="tabular-nums">{r.waiting}</span> },
  ]
  return (
    <DataTable
      title={`Assignments · ${closedCount} closed${rows.length > closedCount ? `, ${rows.length - closedCount} open` : ''}`}
      columns={columns}
      rows={rows}
      rowKey={(r) => r.assignment_id}
      initialSort={{ key: 'deadline', dir: 'desc' }}
      onRowClick={onOpen}
      empty={<EmptyState title="No assignments yet" description="Assignments appear here once a faculty member publishes one to this batch." />}
    />
  )
}

function AssignmentDialog({ a, batch, highlight, back, onClose }: { a: AssignmentRow | null; batch: string; highlight: string | null; back?: { to: string; label: string }; onClose: () => void }) {
  const marked = useRef<HTMLLIElement>(null)
  const location = useLocation()
  useEffect(() => {
    if (a && highlight) requestAnimationFrame(() => marked.current?.scrollIntoView({ block: 'center' }))
  }, [a, highlight])
  return (
    <Dialog open={!!a} onOpenChange={(o) => !o && onClose()}>
      {/* Round 12 #18: ~600px; the heading stays on top and the close button stays visible while the list scrolls. */}
      <DialogContent className="flex max-h-[min(85vh,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[600px]">
        {a && (
          <>
            <DialogHeader className="border-b px-5 pt-4 pb-3 pr-12">
              <DialogTitle className="[overflow-wrap:anywhere]">{a.title}</DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">
                {batch} · {a.submitted} of {a.eligible} submitted{a.waiting ? ` · ${a.waiting} waiting for review` : ''}. Read-only.
              </DialogDescription>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-2" data-testid="summary-body">
            {a.students.length ? (
              <ul className="divide-y text-sm">
                {a.students.map((s) => (
                  <li
                    key={s.id}
                    ref={s.id === highlight ? marked : undefined}
                    aria-current={s.id === highlight ? 'true' : undefined}
                    data-highlight={s.id === highlight ? 'true' : undefined}
                    className={cn('flex flex-wrap items-center justify-between gap-2 py-2', s.id === highlight && '-mx-2 rounded-lg bg-status-warning-bg px-2')}
                  >
                    <span className="min-w-0">
                      <Link to={`/admin/students/${s.id}`} state={{ from: { to: `${location.pathname}${location.search}`, label: 'the assignment summary' } } satisfies FromState} className="font-medium hover:underline">
                        {s.name}
                      </Link>
                      {s.submitted_at && (
                        <span className="text-meta block">
                          {dateText(s.submitted_at)}
                          {s.late ? ' · late' : ''}
                        </span>
                      )}
                      {/* Round 12C: why the evaluation failed, as stored ("We couldn't read this submission after 3 tries…"). */}
                      {s.failed_reason && <span className="text-meta block">{s.failed_reason}</span>}
                    </span>
                    <WorkChip s={s} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-meta">No students were in the batch for this assignment.</p>
            )}
            {back && (
              <p className="py-2 text-sm">
                <Link to={back.to} className={LINK}>
                  ← Back to {back.label}
                </Link>
              </p>
            )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Round 12 #14: aligned rows; "Weak skills" only when every one shown averages below 60%, else "Lowest-scoring skills". */
const WEAK_BELOW = 60
function WeakSkills({ d }: { d: Data }) {
  const allWeak = d.weak_skills.length > 0 && d.weak_skills.every((w) => w.average < WEAK_BELOW)
  return (
    <section className="rounded-xl border bg-card px-5 py-4">
      <h2 className="text-base font-semibold">{allWeak ? 'Weak skills' : 'Lowest-scoring skills'}</h2>
      {d.weak_skills.length ? (
        <table className="mt-2 w-full max-w-xl text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th scope="col" className="py-1.5 pr-4 font-medium">
                Skill
              </th>
              <th scope="col" className="py-1.5 pr-4 text-right font-medium">
                Average
              </th>
              <th scope="col" className="py-1.5 text-right font-medium">
                Students below {WEAK_BELOW}%
              </th>
            </tr>
          </thead>
          <tbody>
            {d.weak_skills.map((w) => (
              <tr key={w.category} className="border-t">
                <td className="py-2 pr-4 font-medium">{w.label}</td>
                <td className="py-2 pr-4 text-right tabular-nums">{Math.round(w.average)}%</td>
                <td className="py-2 text-right tabular-nums">{w.students_low}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-meta mt-1">Not enough data yet — weak skills appear once results are released.</p>
      )}
    </section>
  )
}

function Students({ d }: { d: Data }) {
  const [all, setAll] = useState(false)
  const help = d.students.filter((s) => s.needs_help)
  const columns: Column<StudentRow>[] = [
    { key: 'name', header: 'Student', sortValue: (r) => r.name, cell: (r) => <StudentName s={r} /> },
    {
      key: 'submitted',
      header: 'Submitted',
      align: 'right',
      sortValue: (r) => (r.eligible ? r.submitted / r.eligible : null),
      cell: (r) => <span className="tabular-nums">{r.eligible ? `${r.submitted} of ${r.eligible}` : '–'}</span>,
    },
    { key: 'average', header: 'Average', align: 'right', sortValue: (r) => r.average, cell: (r) => <span className="tabular-nums">{r.average === null ? '–' : `${Math.round(r.average)}%`}</span> },
  ]
  return (
    <section className="flex flex-col gap-3">
      <div className="rounded-xl border bg-card">
        <h2 className="px-5 pt-4 pb-2 text-base font-semibold">
          <SectionTitle rule={d.student_rule}>Students who need help</SectionTitle>
        </h2>
        {help.length ? (
          <ul className="divide-y border-t text-sm">
            {help.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5">
                <span className="min-w-0">
                  <StudentName s={s} />
                  <span className="text-meta block">{s.reasons.join('; ')}</span>
                </span>
                <span className="text-meta">Last submission: {s.last_submitted_at ? dateText(s.last_submitted_at) : 'none'}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-meta px-5 pb-4">Nobody right now.</p>
        )}
      </div>
      <button
        type="button"
        aria-expanded={all}
        onClick={() => setAll((v) => !v)}
        className="inline-flex items-center gap-1 self-start text-sm font-medium text-link"
      >
        {all ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />} All students ({d.students.length})
      </button>
      {all && (
        <DataTable
          columns={columns}
          rows={d.students}
          rowKey={(r) => r.id}
          searchText={(r) => r.name}
          searchPlaceholder="Search students"
          initialSort={{ key: 'name', dir: 'asc' }}
          empty={<EmptyState title="No students yet" description="Add students to this batch in People." />}
        />
      )}
    </section>
  )
}

function StudentName({ s }: { s: StudentRow }) {
  const location = useLocation()
  const from: FromState = { from: { to: location.pathname, label: 'the batch report' } }
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Link to={`/admin/students/${s.id}`} state={from} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>
        {s.name}
      </Link>
      {!s.active && <StatusBadge status="inactive" />}
    </span>
  )
}
