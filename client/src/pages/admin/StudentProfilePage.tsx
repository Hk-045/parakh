import { Link, useLocation, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import type { StudentProfile } from '@/lib/people'
import { dateText, pct, type FromState } from '@/lib/reports'
import PageHeader from '@/components/PageHeader'
import DataTable, { type Column } from '@/components/DataTable'
import EmptyState from '@/components/EmptyState'
import StatusBadge from '@/components/StatusBadge'
import { PageSkeleton } from '@/components/LoadingSkeleton'
import { LINK, SectionTitle, SummaryLine, Tile, Tiles } from '@/components/ReportBits'
import { Button } from '@/components/ui/button'

type HistoryRow = StudentProfile['history'][number]

function HistoryChip({ h }: { h: HistoryRow }) {
  if (h.failed) return <StatusBadge status="eval_failed" />
  if (h.state === 'released') return <StatusBadge status="released" />
  if (h.state === 'waiting') return <StatusBadge status="waiting" />
  if (h.state === 'reviewed') return <StatusBadge status="reviewed" />
  if (h.state === 'scheduled') return <StatusBadge status="scheduled" />
  if (h.state === 'processing') return <StatusBadge status="evaluating" />
  if (h.state === 'missed') return <StatusBadge status="missed" />
  if (h.state === 'not_submitted') return <StatusBadge status="not_submitted" />
  return <StatusBadge status="submitted" />
}

const CONCERN_STATUS = { open: 'open', in_review: 'in_review', resolved: 'resolved' } as const

const columns: Column<HistoryRow>[] = [
  {
    key: 'title',
    header: 'Assignment',
    sortValue: (h) => h.title,
    cell: (h) => (
      <span className="flex flex-col">
        <span className="font-medium">{h.title}</span>
        <span className="text-meta">{h.batch}</span>
      </span>
    ),
  },
  {
    key: 'status',
    header: 'Status',
    cell: (h) => (
      <span className="flex flex-col gap-1">
        <span className="flex flex-wrap gap-1">
          <HistoryChip h={h} />
          {h.late && <StatusBadge status="late" />}
        </span>
        {/* Round 12C: the stored reason, not a generic line. */}
        {h.failed_reason && <span className="text-meta max-w-[260px]">{h.failed_reason}</span>}
      </span>
    ),
  },
  {
    key: 'marks',
    header: 'Marks',
    align: 'right',
    sortValue: (h) => h.marks?.pct ?? null,
    cell: (h) =>
      h.marks ? (
        <span className="tabular-nums">
          {h.marks.total}/{h.marks.max} <span className="text-meta">({Math.round(h.marks.pct)}%)</span>
        </span>
      ) : (
        <span className="text-meta">–</span>
      ),
  },
  { key: 'date', header: 'Date', sortValue: (h) => h.date, hideOnMobile: true, cell: (h) => <span className="tabular-nums">{dateText(h.date) ?? '–'}</span> },
]

/** Round 10: one student, read-only, no AI: batches, what they handed in, released average, skills, concerns. */
export default function StudentProfilePage() {
  const { id } = useParams()
  // Round 12 #16: Back goes to the report this profile was opened from (router state; People · Students otherwise).
  const back = (useLocation().state as FromState | null)?.from ?? { to: '/admin/people?tab=students', label: 'People · Students' }
  const q = useQuery({ queryKey: ['admin', 'student', id], queryFn: () => api<StudentProfile>(`/admin/students/${id}`) })

  if (q.isPending) return <PageSkeleton />
  if (q.isError)
    return (
      <EmptyState
        title="Couldn't load this student"
        description={q.error.message}
        action={
          <Button variant="outline" asChild>
            <Link to="/admin/people">Back to People</Link>
          </Button>
        }
      />
    )

  const d = q.data
  const current = d.batches.filter((b) => !b.removed_at)
  const line = d.needs_help
    ? { tone: 'warning' as const, text: `Needs help: ${d.reasons.join('; ')}.` }
    : d.counts.eligible === 0 && d.counts.released === 0
      ? { tone: 'neutral' as const, text: 'Not enough data yet — this appears after their first closed assignment.' }
      : {
          tone: 'neutral' as const,
          text: `Submitted ${d.counts.submitted} of ${d.counts.eligible} closed assignments${d.average !== null ? `, ${pct(d.average)} average on released results` : ''}.${d.weakest ? ` Weakest skill: ${d.weakest.label}.` : ''}`,
        }
  const openConcerns = d.concerns.filter((c) => c.status !== 'resolved').length

  return (
    <>
      <p className="mb-2 text-sm">
        <Link to={back.to} className={LINK}>
          ← Back to {back.label}
        </Link>
      </p>
      <PageHeader title={d.student.name} subtitle={`${d.student.email}${current.length ? '' : ' · No batch'}${d.student.active ? '' : ' · Inactive'}`} />
      <div className="space-y-6">
        <SummaryLine line={line} />

        {/* Round 12 #16: which batches the numbers come from (more than one: each with its join date and report). */}
        {current.length > 0 && (
          <section aria-label="Batches" className="text-sm">
            <span className="text-meta">{current.length > 1 ? `In ${current.length} batches: ` : 'Batch: '}</span>
            {current.map((b, i) => (
              <span key={b.id}>
                {i > 0 && <span className="text-meta"> · </span>}
                <Link to={`/admin/batches/${b.id}`} className={LINK}>
                  {b.name}
                </Link>
                <span className="text-meta"> (joined {dateText(b.enrolled_at)})</span>
              </span>
            ))}
          </section>
        )}

        <Tiles>
          <Tile
            label="Eligible assignments"
            value={d.counts.eligible || null}
            hint={d.counts.eligible ? 'closed while enrolled' : undefined}
            definition="Assignments whose deadline passed while they were in the batch. Work set before they joined does not count."
          />
          <Tile label="Submitted" value={d.counts.eligible ? d.counts.submitted : null} />
          <Tile label="Missed" value={d.counts.eligible ? d.counts.missed : null} />
          <Tile label="Average score" value={pct(d.average)} hint={d.counts.released ? `${d.counts.released} released` : undefined} />
        </Tiles>

        {(d.strongest || d.weakest) && (
          <section className="rounded-xl border bg-card px-4 py-3 text-sm">
            <h2 className="mb-1 font-semibold">
              <SectionTitle rule="From released results only. Each skill groups similar rubric rows across assignments.">Skills</SectionTitle>
            </h2>
            <ul className="space-y-1">
              {d.strongest && (
                <li>
                  Strongest: <span className="font-medium">{d.strongest.label}</span> <span className="text-meta tabular-nums">({pct(d.strongest.average)})</span>
                </li>
              )}
              {d.weakest && (
                <li>
                  Weakest: <span className="font-medium">{d.weakest.label}</span> <span className="text-meta tabular-nums">({pct(d.weakest.average)})</span>
                </li>
              )}
            </ul>
          </section>
        )}

        <DataTable
          title="Assignments"
          columns={columns}
          rows={d.history}
          rowKey={(h) => h.assignment_id}
          empty={<EmptyState title="No assignments yet" description="Assignments appear here once a batch they are in gets one." />}
        />

        <section>
          <h2 className="mb-2 font-semibold">
            Concerns <span className="text-meta tabular-nums">({d.concerns.length}{openConcerns ? `, ${openConcerns} open` : ''})</span>
          </h2>
          {d.concerns.length === 0 ? (
            <p className="text-meta">No concerns raised.</p>
          ) : (
            <ul className="divide-y rounded-xl border bg-card text-sm">
              {d.concerns.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                  <span className="min-w-0">
                    <span className="font-medium">{c.assignment}</span>
                    <span className="text-meta"> · {c.skill ?? 'Overall'} · {dateText(c.created_at)}</span>
                  </span>
                  <span className="flex gap-1">
                    <StatusBadge status={CONCERN_STATUS[c.status]} />
                    {c.status === 'resolved' && c.marks_changed && <StatusBadge tone="neutral" label="Marks changed" />}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {d.batches.some((b) => b.removed_at) && (
          <p className="text-meta">
            Earlier batches:{' '}
            {d.batches
              .filter((b) => b.removed_at)
              .map((b) => `${b.name} (left ${dateText(b.removed_at)})`)
              .join(', ')}
          </p>
        )}
      </div>
    </>
  )
}
