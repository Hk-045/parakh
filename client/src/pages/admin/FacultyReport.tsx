import { Link, useNavigate, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { assignmentSummaryUrl, daysText, pct, type FacultyReport as Data, type FromState } from '@/lib/reports'
import { formatIst } from '@/lib/deadline'
import PageHeader from '@/components/PageHeader'
import EmptyState from '@/components/EmptyState'
import DataTable, { type Column } from '@/components/DataTable'
import { PageSkeleton } from '@/components/LoadingSkeleton'
import { LINK, SummaryLine, Tile, Tiles } from '@/components/ReportBits'
import { Button } from '@/components/ui/button'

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
  const batchCols: Column<BatchRow>[] = [
    { key: 'name', header: 'Batch', sortValue: (r) => r.name, cell: (r) => <span className="font-medium">{r.name}</span> },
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
        <span className="flex min-w-0 flex-col">
          <span className="font-medium">{r.title}</span>
          <span className="text-meta">{r.batches.join(', ')}</span>
        </span>
      ),
    },
    { key: 'deadline', header: 'Deadline', hideOnMobile: true, sortValue: (r) => r.deadline, cell: (r) => <span className="text-sm">{r.deadline ? formatIst(r.deadline) : 'No deadline'}{r.closed ? '' : ' · open'}</span> },
    { key: 'submitted', header: 'Submitted', align: 'right', sortValue: (r) => r.submitted, cell: (r) => <span className="tabular-nums">{r.submitted} of {r.eligible}</span> },
    { key: 'reviewed', header: 'Reviewed', align: 'right', hideOnMobile: true, sortValue: (r) => r.reviewed, cell: (r) => <span className="tabular-nums">{r.reviewed}</span> },
    { key: 'released', header: 'Released', align: 'right', sortValue: (r) => r.released, cell: (r) => <span className="tabular-nums">{r.released}</span> },
  ]
  const h = d.habits
  return (
    <div className="flex flex-col gap-5">
      <SummaryLine line={d.line} />
      <Tiles>
        <Tile label="Assignments given" value={t.assignments || null} hint={t.open_assignments ? `${t.open_assignments} open now` : undefined} />
        <Tile label="Submission rate" value={pct(t.submission_rate)} hint={t.expected ? `on their assignments · ${t.expected} expected` : undefined} definition="Students who submitted this faculty member's closed assignments, out of those who were in the batch at the deadline." />
        <Tile label="Result time" value={daysText(t.result_days)} hint={t.released ? `median, ${t.released} results` : undefined} definition="Median time from a student's submission to the first release of the result." />
        <Tile label="Waiting for review" value={t.waiting} hint={t.oldest_waiting_days !== null && t.waiting ? `oldest ${daysText(t.oldest_waiting_days)?.toLowerCase()}` : undefined} />
      </Tiles>

      <DataTable
        title="Batches"
        columns={batchCols}
        rows={d.batches}
        rowKey={(r) => r.id}
        initialSort={{ key: 'name', dir: 'asc' }}
        onRowClick={(r) => navigate(`/admin/batches/${r.id}`)}
        empty={<EmptyState title="No batches yet" description="Assign this faculty member to a batch in People." />}
      />
      <DataTable
        title="Assignments"
        columns={assignmentCols}
        rows={d.assignments}
        rowKey={(r) => r.id}
        initialSort={{ key: 'deadline', dir: 'desc' }}
        empty={<EmptyState title="No assignments yet" description="Assignments this faculty member publishes appear here." />}
      />

      <section className="rounded-xl border bg-card px-5 py-4">
        <h2 className="text-base font-semibold">Review habits</h2>
        <ul className="mt-2 flex flex-col gap-1.5 text-sm">
          <li>
            {h.changed_ai_pct === null ? (
              <span className="text-muted-foreground">Changed AI marks: not enough data yet</span>
            ) : (
              <>
                Changed AI marks on <span className="font-medium tabular-nums">{Math.round(h.changed_ai_pct)}%</span> of results{' '}
                <span className="text-meta">
                  ({h.changed_ai} of {h.changed_ai_base} released)
                </span>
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
                  state={{ from: { to: `/admin/faculty/${d.faculty.id}`, label: `${d.faculty.name}'s report` } } satisfies FromState}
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
