import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { api } from '@/lib/api'
import { TYPE_LABEL } from '@/lib/assignments'
import type { ResultListItem } from '@/lib/student'
import PageHeader from '@/components/PageHeader'
import EmptyState from '@/components/EmptyState'
import StatusBadge from '@/components/StatusBadge'
import { PageSkeleton } from '@/components/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { fmt } from '../faculty/SubmissionPanel'
import { formatIstDate } from '@/lib/deadline'

const day = (iso: string) => formatIstDate(iso, true)

/** Released results, newest first. /student/results */
export default function StudentResultsPage() {
  const q = useQuery({ queryKey: ['student', 'results'], queryFn: () => api<{ results: ResultListItem[] }>('/student/results') })
  if (q.isPending) return <PageSkeleton />
  return (
    <>
      <PageHeader title="Results" subtitle="Released marks and feedback, newest first" />
      {q.isError ? (
        <EmptyState title="Couldn't load your results" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />
      ) : q.data.results.length === 0 ? (
        <EmptyState
          title="No results yet"
          description="Your marks appear here once your faculty releases them. You'll get a notification."
          action={
            <Button variant="outline" asChild>
              <Link to="/student">My assignments</Link>
            </Button>
          }
        />
      ) : (
        <ul className="max-w-[900px] overflow-hidden rounded-xl border bg-card">
          {q.data.results.map((r) => (
            <li key={r.submission_id} className="border-t first:border-t-0">
              <Link
                to={`/student/submissions/${r.submission_id}`}
                className="flex items-center gap-3 px-4 py-3.5 text-foreground no-underline hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset sm:px-5"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="line-clamp-2 break-words font-semibold" title={r.title}>{r.title}</span>
                  <span className="flex flex-wrap items-center gap-1.5 text-meta">
                    {r.cohort_name && <StatusBadge label={r.cohort_name} tone="neutral" />}
                    <span>{TYPE_LABEL[r.submission_type]}</span>
                    <span>· released {day(r.released_at)}</span>
                    {r.penalty_applied > 0 && <span>· late penalty applied</span>}
                  </span>
                </span>
                <span className="shrink-0 text-lg font-semibold tabular-nums">
                  {fmt(r.total)}
                  <span className="text-sm font-normal text-muted-foreground"> / {fmt(r.max_total)}</span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
