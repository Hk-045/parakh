import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertCircle, ChevronDown, ChevronRight, CircleCheck } from 'lucide-react'
import { api } from '@/lib/api'
import type { AdminOverview as Data, FailedItem } from '@/lib/reports'
import { dateText } from '@/lib/reports'
import PageHeader from '@/components/PageHeader'
import EmptyState from '@/components/EmptyState'
import StatusBadge from '@/components/StatusBadge'
import { StatsSkeleton, StillLoading } from '@/components/LoadingSkeleton'
import { SectionTitle, Tile, Tiles } from '@/components/ReportBits'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'

/**
 * Round 10: the admin (academic head) home. Four numbers, then only what needs attention, each item linking to
 * the report that explains it. Details live in their own sections (Batches, Faculty), never repeated here.
 */
export default function AdminOverview() {
  const q = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => api<Data>('/admin/overview') })
  const d = q.data
  return (
    <>
      <PageHeader title="Overview" subtitle="What needs your attention across all batches" />
      {q.isPending ? (
        <div className="flex flex-col gap-5">
          <StatsSkeleton />
          <Skeleton className="h-40" />
          <StillLoading />
        </div>
      ) : q.isError ? (
        <EmptyState title="Couldn't load the overview" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />
      ) : (
        <div className="flex flex-col gap-5">
          <Tiles>
            <Tile label="Batches" value={d!.tiles.batches} />
            <Tile label="Students" value={d!.tiles.students} />
            <Tile label="Assignments given" value={d!.tiles.assignments} hint={d!.tiles.open_assignments ? `${d!.tiles.open_assignments} open now` : undefined} />
            <Tile label="Waiting for review" value={d!.tiles.waiting} definition="AI drafts, flagged work and failed evaluations that a faculty member has not reviewed yet." />
          </Tiles>
          {d!.failed > 0 && <FailedLine count={d!.failed} />}
          <Attention d={d!} />
        </div>
      )}
    </>
  )
}

function FailedLine({ count }: { count: number }) {
  const [open, setOpen] = useState(false)
  const list = useQuery({ queryKey: ['admin', 'failed'], queryFn: () => api<{ items: FailedItem[] }>('/admin/failed'), enabled: open })
  return (
    <>
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <AlertCircle className="size-4 text-status-error-fg" aria-hidden />
        <span>
          {count} {count === 1 ? 'evaluation' : 'evaluations'} failed — faculty mark {count === 1 ? 'it' : 'them'} by hand.
        </span>
        <button type="button" className="font-medium text-link underline-offset-2 hover:underline" onClick={() => setOpen(true)}>
          View
        </button>
      </p>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Evaluations that failed</DialogTitle>
            <DialogDescription>We couldn't read or evaluate these. They wait in the faculty review queue with an "Evaluation failed" chip.</DialogDescription>
          </DialogHeader>
          {list.isPending ? (
            <Skeleton className="h-24" />
          ) : list.isError ? (
            <p className="text-sm text-status-error-fg">Couldn't load the list. Try again.</p>
          ) : (
            <ul className="divide-y text-sm">
              {list.data.items.map((f) => (
                <li key={f.submission_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="min-w-0">
                    <span className="font-medium">{f.student}</span>
                    <span className="text-meta block truncate">
                      {f.assignment} · {f.batch}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <span className="text-meta">{dateText(f.submitted_at)}</span>
                    <StatusBadge status="eval_failed" />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}

function Attention({ d }: { d: Data }) {
  const [helpOpen, setHelpOpen] = useState(false)
  const help = d.students_needing_help
  const nothing = !d.attention.length && !help.count
  return (
    <section aria-labelledby="attention" className="rounded-xl border bg-card">
      <h2 id="attention" className="px-5 pt-4 pb-2 text-base font-semibold">
        Needs your attention
      </h2>
      {nothing ? (
        <p className="flex items-center gap-2 px-5 pb-5 text-sm">
          <CircleCheck className="size-4 text-verified" aria-hidden /> All batches are on track.
        </p>
      ) : (
        <ul className="divide-y border-t">
          {d.attention.map((a) => (
            <li key={`${a.kind}-${a.id}`}>
              <Link to={a.to} className="flex items-center gap-3 px-5 py-3 text-foreground no-underline hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none">
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{a.title}</span>
                    <StatusBadge status="neutral" label={a.kind === 'batch' ? 'Batch' : 'Faculty'} />
                  </span>
                  <span className="text-meta block">{a.reason}</span>
                </span>
                <span className="shrink-0 text-sm font-medium text-link">View</span>
              </Link>
            </li>
          ))}
          {d.attention_more > 0 && (
            <li className="px-5 py-2.5 text-meta">
              And {d.attention_more} more — see <Link to="/admin/batches" className="text-link">Batches</Link> and <Link to="/admin/faculty" className="text-link">Faculty</Link>.
            </li>
          )}
          {help.count > 0 && (
            <li>
              <button
                type="button"
                aria-expanded={helpOpen}
                onClick={() => setHelpOpen((o) => !o)}
                className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">
                      {help.count} {help.count === 1 ? 'student needs' : 'students need'} help
                    </span>
                    <SectionTitle rule={help.rule}>{null}</SectionTitle>
                  </span>
                  <span className="text-meta block">Missed work or low recent results</span>
                </span>
                <span className="flex shrink-0 items-center gap-1 text-sm font-medium text-link">
                  View {helpOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                </span>
              </button>
              {helpOpen && (
                <ul className="border-t bg-muted/30">
                  {help.items.map((s) => (
                    <li key={`${s.id}-${s.batch_id}`} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2 pl-8 text-sm">
                      <span className="min-w-0">
                        <Link to={`/admin/students/${s.id}`} className="font-medium hover:underline">
                          {s.name}
                        </Link>
                        <span className="text-meta"> · {s.reasons.join('; ')}</span>
                      </span>
                      <Link to={`/admin/batches/${s.batch_id}`} className="text-meta hover:text-foreground">
                        {s.batch}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )}
        </ul>
      )}
    </section>
  )
}
