import { useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { assignmentSummaryUrl, daysText, pct, type FacultyReport as Data, type FromState } from '@/lib/reports'
import { formatIst } from '@/lib/deadline'
import PageHeader from '@/components/PageHeader'
import EmptyState from '@/components/EmptyState'
import DataTable, { type Column } from '@/components/DataTable'
import { PageSkeleton } from '@/components/LoadingSkeleton'
import { LINK, OverdueChip, SummaryLine, Tile, Tiles } from '@/components/ReportBits'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ofText, rateText } from '@/lib/rate'

type BatchRow = Data['batches'][number]
type AssignmentRow = Data['assignments'][number]

/** Round 10: one faculty member: what is going on, four numbers, their batches and assignments, review habits. */
export default function FacultyReport() {
  const { id } = useParams()
  const q = useQuery({ queryKey: ['admin', 'reports', 'faculty', id], queryFn: () => api<Data>(`/admin/reports/faculty/${id}`) })
  const d = q.data
  return (
    <>
      <PageHeader title={d?.faculty.name ?? 'Faculty report'} subtitle={d ? `Faculty${d.faculty.domains.length ? ` · ${d.faculty.domains.join(', ')}` : ''}` : undefined} />
      <p className="-mt-2 mb-4 text-sm">
        <Link to="/admin/faculty" className={LINK}>
          ← All faculty
        </Link>
      </p>
      {q.isPending ? (
        <PageSkeleton />
      ) : q.isError ? (
        <EmptyState title="Couldn't load this report" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />
      ) : (
        <Body d={d!} />
      )}
    </>
  )
}

function Body({ d }: { d: Data }) {
  const navigate = useNavigate()
  const t = d.tiles
  // Round 12 #15: "View pending reviews" shows the assignments with reviews waiting (read-only; never the grading workspace).
  const [waitingOnly, setWaitingOnly] = useState(false)
  const table = useRef<HTMLDivElement>(null)
  const showPending = () => {
    setWaitingOnly(true)
    requestAnimationFrame(() => table.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }
  const fromHere: FromState = { from: { to: `/admin/faculty/${d.faculty.id}`, label: `${d.faculty.name}'s report` } }
  const batchCols: Column<BatchRow>[] = [
    { key: 'name', header: 'Batch', sortValue: (r) => r.name, cell: (r) => <span className="block min-w-[170px] font-medium">{r.name}</span> },
    { key: 'students', header: 'Students', align: 'right', sortValue: (r) => r.students, cell: (r) => <span className="tabular-nums">{r.students}</span> },
    { key: 'assignments', header: 'Assignments given', align: 'right', hideOnMobile: true, sortValue: (r) => r.assignments, cell: (r) => <span className="tabular-nums">{r.assignments}</span> },
    { key: 'rate', header: 'Submitted', align: 'right', sortValue: (r) => r.submission_rate, cell: (r) => <span className="tabular-nums">{pct(r.submission_rate) ?? '–'}</span> },
    { key: 'average', header: 'Average', align: 'right', sortValue: (r) => r.average, cell: (r) => <span className="tabular-nums">{pct(r.average) ?? '–'}</span> },
  ]
  const assignmentCols: Column<AssignmentRow>[] = [
    {
      key: 'title',
      header: 'Assignment',
      sortValue: (r) => r.title,
      cell: (r) => (
        <span className="flex min-w-[200px] flex-col">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{r.title}</span>
            <OverdueChip days={r.overdue_days} />
          </span>
          <span className="text-meta">{r.batches.join(', ')}</span>
        </span>
      ),
    },
    { key: 'deadline', header: 'Deadline', hideOnMobile: true, sortValue: (r) => r.deadline, cell: (r) => <span className="text-sm">{r.deadline ? formatIst(r.deadline) : 'No deadline'}{r.closed ? '' : ' · open'}</span> },
    { key: 'submitted', header: 'Submitted', align: 'right', sortValue: (r) => r.submitted, cell: (r) => <span className="tabular-nums">{r.submitted} of {r.eligible}</span> },
    { key: 'waiting', header: 'Waiting', align: 'right', sortValue: (r) => r.waiting, cell: (r) => <span className="tabular-nums" title="Waiting for review">{r.waiting}</span> },
    { key: 'reviewed', header: 'Reviewed', align: 'right', hideOnMobile: true, sortValue: (r) => r.reviewed, cell: (r) => <span className="tabular-nums">{r.reviewed}</span> },
    { key: 'released', header: 'Released', align: 'right', sortValue: (r) => r.released, cell: (r) => <span className="tabular-nums">{r.released}</span> },
  ]
  const h = d.habits
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-stretch">
        <div className="min-w-0 flex-1">
          <SummaryLine line={d.line} />
        </div>
        {t.waiting > 0 && d.status === 'needs_attention' && (
          <Button variant="outline" className="h-auto self-start sm:self-center" onClick={showPending}>
            View pending reviews
          </Button>
        )}
      </div>
      <Tiles>
        <Tile label="Assignments given" value={t.assignments || null} hint={t.open_assignments ? `${t.open_assignments} open now` : undefined} />
        <Tile label="Submission rate" value={rateText(t.submitted, t.expected)} hint={t.expected ? ofText(t.submitted, t.expected) : undefined} definition="Students who submitted this faculty member's closed assignments, out of those who were in the batch at the deadline." />
        <Tile
          label="Typical result time"
          value={daysText(t.result_days)}
          hint={t.released ? `from submission to result · ${t.released} results` : undefined}
          definition="The median (middle) time from a student's submission to the first release of the result: half the results took less, half took more."
        />
        <Tile label="Waiting for review" value={t.waiting} hint={t.oldest_waiting_days !== null && t.waiting ? `oldest ${daysText(t.oldest_waiting_days)?.toLowerCase()}` : undefined} />
      </Tiles>

      <DataTable
        title="Batches"
        columns={batchCols}
        rows={d.batches}
        rowKey={(r) => r.id}
        initialSort={{ key: 'name', dir: 'asc' }}
        onRowClick={(r) => navigate(`/admin/batches/${r.id}`, { state: fromHere })}
        empty={<EmptyState title="No batches yet" description="Assign this faculty member to a batch in People." />}
      />
      <div ref={table} className="scroll-mt-4">
        <DataTable
          key={waitingOnly ? 'waiting' : 'all'}
          title="Assignments"
          columns={assignmentCols}
          rows={waitingOnly ? d.assignments.filter((a) => a.waiting > 0) : d.assignments}
          rowKey={(r) => r.id}
          initialSort={waitingOnly ? { key: 'waiting', dir: 'desc' } : { key: 'deadline', dir: 'desc' }}
          toolbar={
            <label className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-lg border bg-card px-3 text-sm">
              <Checkbox className="border-muted-foreground/60" checked={waitingOnly} onCheckedChange={(c) => setWaitingOnly(!!c)} />
              Reviews waiting only
            </label>
          }
          onRowClick={(r) => r.batch_ids[0] && navigate(assignmentSummaryUrl(r.batch_ids[0], r.id), { state: fromHere })}
          empty={<EmptyState title="No assignments yet" description="Assignments this faculty member publishes appear here." />}
        />
      </div>

      <section className="rounded-xl border bg-card px-5 py-4">
        <h2 className="text-base font-semibold">Review habits</h2>
        <ul className="mt-2 flex flex-col gap-1.5 text-sm">
          <li>
            {/* Round 12 #15: what the faculty did (adjusted marks), not an AI error rate. */}
            {h.changed_ai_base === 0 ? (
              <span className="text-muted-foreground">Adjusted marks: not enough data yet</span>
            ) : (
              <>
                Faculty adjusted marks in <span className="tabular-nums">{h.changed_ai}</span> of <span className="tabular-nums">{h.changed_ai_base}</span> released results{' '}
                <span className="text-meta tabular-nums">({rateText(h.changed_ai, h.changed_ai_base)})</span>
              </>
            )}
          </li>
          <li>
            Concerns: <span className="tabular-nums">{h.concerns.raised}</span> raised, <span className="tabular-nums">{h.concerns.resolved}</span> resolved,{' '}
            <span className="tabular-nums">{h.concerns.open}</span> open
          </li>
          <li>
            {h.oldest_waiting ? (
              <>
                Oldest waiting review: {h.oldest_waiting.student} ·{' '}
                {/* Round 12 #6: the assignment's read-only summary with this student highlighted (never the grading workspace). */}
                <Link
                  to={assignmentSummaryUrl(h.oldest_waiting.batch_id, h.oldest_waiting.assignment_id, h.oldest_waiting.student_id)}
                  state={fromHere}
                  className={LINK}
                >
                  {h.oldest_waiting.title}
                </Link>{' '}
                · waiting {daysText(h.oldest_waiting.days)?.toLowerCase()}
              </>
            ) : (
              <span className="text-muted-foreground">No reviews waiting</span>
            )}
          </li>
        </ul>
      </section>
    </div>
  )
}
