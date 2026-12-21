import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, CircleCheck } from 'lucide-react'
import { api } from '@/lib/api'
import type { AdminOverview as Data, FailedItem, FromState } from '@/lib/reports'
import { assignmentSummaryUrl, dateText } from '@/lib/reports'
import PageHeader from '@/components/PageHeader'
import EmptyState from '@/components/EmptyState'
import StatusBadge from '@/components/StatusBadge'
import { StatsSkeleton, StillLoading } from '@/components/LoadingSkeleton'
import { InfoTip, LINK, Tile, Tiles } from '@/components/ReportBits'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'

const FROM_OVERVIEW: FromState = { from: { to: '/admin', label: 'Overview' } }

/**
 * Round 10: the admin (academic head) home. Four numbers, then only what needs attention, each item linking to
 * the report that explains it. Details live in their own sections (Batches, Faculty), never repeated here.
 * Round 12 #7: tiles open the list behind them (where one exists); failed evaluations are an item of the list;
 * every item says where it goes ("View batch report"), not just "View".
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
            <Tile label="Batches" value={d!.tiles.batches} to="/admin/batches" />
            <Tile label="Students" value={d!.tiles.students} to="/admin/people?tab=students" />
            {/* No list of every assignment exists for the admin, so this number is not a link (a link would mislead). */}
            <Tile label="Assignments given" value={d!.tiles.assignments} hint={d!.tiles.open_assignments ? `${d!.tiles.open_assignments} open now` : undefined} />
            <Tile
              label="Waiting for review"
              value={d!.tiles.waiting}
              to="/admin/faculty?waiting=1"
              definition="AI drafts, flagged work and failed evaluations that a faculty member has not reviewed yet. Opens the faculty list, those with reviews waiting first."
            />
          </Tiles>
          <Attention d={d!} />
        </div>
      )}
    </>
  )
}

function ItemText({ title, chip, reason }: { title: string; chip: string; reason: string }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{title}</span>
        <StatusBadge status="neutral" label={chip} />
      </span>
      <span className="text-meta block">{reason}</span>
    </span>
  )
}

// On a phone the action goes under the text (beside it, the reason was squeezed into a narrow column).
const ROW = 'flex w-full flex-col items-start gap-1 px-5 py-3 text-left text-foreground no-underline hover:bg-muted/50 focus-visible:bg-muted/50 sm:flex-row sm:items-center sm:gap-3'

function Attention({ d }: { d: Data }) {
  const [helpOpen, setHelpOpen] = useState(false)
  const [failedOpen, setFailedOpen] = useState(false)
  const help = d.students_needing_help
  const nothing = !d.attention.length && !help.count && !d.failed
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
          {d.failed > 0 && (
            <li>
              <button type="button" className={ROW} onClick={() => setFailedOpen(true)} aria-haspopup="dialog">
                <ItemText
                  title={`${d.failed} ${d.failed === 1 ? 'evaluation' : 'evaluations'} failed`}
                  chip="Evaluation"
                  reason={`We couldn't read or evaluate ${d.failed === 1 ? 'it' : 'them'}. Faculty mark ${d.failed === 1 ? 'it' : 'them'} by hand.`}
                />
                <span className="shrink-0 text-sm font-medium text-link">View failed evaluations</span>
              </button>
            </li>
          )}
          {d.attention.map((a) => (
            <li key={`${a.kind}-${a.id}`}>
              <Link to={a.to} className={ROW}>
                <ItemText title={a.title} chip={a.kind === 'batch' ? 'Batch' : 'Faculty'} reason={a.reason} />
                <span className="shrink-0 text-sm font-medium text-link">{a.kind === 'batch' ? 'View batch report' : 'View faculty report'}</span>
              </Link>
            </li>
          ))}
          {d.attention_more > 0 && (
            <li className="px-5 py-2.5 text-meta">
              And {d.attention_more} more — see{' '}
              <Link to="/admin/batches" className={LINK}>
                Batches
              </Link>{' '}
              and{' '}
              <Link to="/admin/faculty" className={LINK}>
                Faculty
              </Link>
              .
            </li>
          )}
          {help.count > 0 && (
            <li>
              {/* Round 12 #8: the info button sits beside the toggle, never inside it, so it opens the rule and leaves the list alone. */}
              <div className="flex items-center gap-1 pr-2">
                <button type="button" aria-expanded={helpOpen} aria-controls="help-list" onClick={() => setHelpOpen((o) => !o)} className={`${ROW} flex-1 pr-2`}>
                  <ItemText title={`${help.count} ${help.count === 1 ? 'student needs' : 'students need'} help`} chip="Students" reason="Missed work or low recent results" />
                  <span className="flex shrink-0 items-center gap-1 text-sm font-medium text-link">
                    {helpOpen ? 'Hide students' : 'View students'} {helpOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                  </span>
                </button>
                <InfoTip text={help.rule} label="Who needs help: how this is decided" />
              </div>
              {helpOpen && (
                <ul id="help-list" className="border-t bg-muted/30">
                  {help.items.map((s) => (
                    <li key={`${s.id}-${s.batch_id}`} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-5 py-2 pl-8 text-sm">
                      <span className="min-w-0">
                        <Link to={`/admin/students/${s.id}`} state={FROM_OVERVIEW} className="font-medium hover:underline">
                          {s.name}
                        </Link>
                        <span className="text-meta"> · {s.reasons.join('; ')}</span>
                      </span>
                      {/* Round 12 #9: the batch the issue is in (for a student in several batches). */}
                      <Link to={`/admin/batches/${s.batch_id}`} state={FROM_OVERVIEW} className="text-meta min-w-0 [overflow-wrap:anywhere] hover:text-foreground hover:underline">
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
      {d.failed > 0 && <FailedDialog open={failedOpen} onOpenChange={setFailedOpen} />}
    </section>
  )
}

/**
 * Round 12 #3: ~520px, long names wrap (min-width 0, wrap anywhere), nothing leaves the dialog at 375px. Each item
 * has read-only links: the assignment's summary (this student highlighted) and, when known, the faculty report.
 */
function FailedDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const list = useQuery({ queryKey: ['admin', 'failed'], queryFn: () => api<{ items: FailedItem[] }>('/admin/failed'), enabled: open })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>Evaluations that failed</DialogTitle>
          <DialogDescription>We couldn't read or evaluate these. They wait in the faculty review queue with an "Evaluation failed" chip.</DialogDescription>
        </DialogHeader>
        {list.isPending ? (
          <Skeleton className="h-24" />
        ) : list.isError ? (
          <p className="text-sm text-status-error-fg">
            Couldn't load the list.{' '}
            <button type="button" className={LINK} onClick={() => list.refetch()}>
              Try again
            </button>
          </p>
        ) : (
          <ul className="min-w-0 divide-y text-sm" data-testid="failed-list">
            {list.data.items.map((f) => (
              <li key={f.submission_id} className="flex min-w-0 flex-col gap-1 py-2.5">
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{f.student}</span>
                  <StatusBadge status="eval_failed" />
                </span>
                <span className="text-meta min-w-0 [overflow-wrap:anywhere]">
                  {f.assignment} · {f.batch} · submitted {dateText(f.submitted_at)}
                </span>
                <span className="flex flex-wrap gap-x-4 gap-y-1">
                  <Link to={assignmentSummaryUrl(f.batch_id, f.assignment_id, f.student_id)} state={FROM_OVERVIEW} className={LINK} onClick={() => onOpenChange(false)}>
                    View assignment summary
                  </Link>
                  {f.faculty && (
                    <Link to={`/admin/faculty/${f.faculty.id}`} state={FROM_OVERVIEW} className={LINK} onClick={() => onOpenChange(false)}>
                      View faculty report
                    </Link>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )
}
