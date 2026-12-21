import { useEffect, useState } from 'react'
import { plural } from '@/lib/plural'
import { Link, useParams, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Info } from 'lucide-react'
import { api } from '@/lib/api'
import { pctText, scoreTone, type Progress, weakText } from '@/lib/analytics'
import PageHeader from '@/components/PageHeader'
import StatusBadge from '@/components/StatusBadge'
import EmptyState from '@/components/EmptyState'
import { TableSkeleton } from '@/components/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { formatIstDate } from '@/lib/deadline'

const fmt = (n: number) => String(Math.round(n * 100) / 100)
const day = (iso: string) => formatIstDate(iso)

/** Students × assignments for one batch (faculty, for the batches they teach). */
export default function CohortProgressPage() {
  const { id = '' } = useParams()
  const [riskOnly, setRiskOnly] = useState(false)
  const q = useQuery({ queryKey: ['cohort', id, 'progress'], queryFn: () => api<Progress>(`/cohorts/${id}/progress`) })
  const p = q.data
  const students = (p?.students ?? []).filter((s) => !riskOnly || s.at_risk.length)
  // ?student=<id> (from the at-risk list): scroll to that student's row and mark it.
  const focus = useSearchParams()[0].get('student')
  useEffect(() => {
    if (focus && p) document.getElementById(`student-${focus}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [focus, p])

  return (
    <>
      <PageHeader
        title={p ? `${p.cohort.name} · progress` : 'Batch progress'}
        subtitle={
          p ? (
            <span>
              {p.cohort.domain}
              {p.cohort.faculty ? ` · ${p.cohort.faculty}` : ''} · {plural(p.students.length, 'student')}
            </span>
          ) : (
            'Loading…'
          )
        }
        actions={
          <Button variant="outline" asChild>
            <Link to="/faculty">← Today</Link>
          </Button>
        }
      />
      {q.isPending ? (
        <TableSkeleton rows={8} cols={6} />
      ) : q.isError ? (
        <EmptyState title="Couldn't load this batch" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />
      ) : (
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Fact label="Batch average" value={pctText(p!.average)} hint={p!.released ? `${p!.released} released results` : 'No released results yet'} />
            <Fact label="At risk" value={String(p!.at_risk_count)} hint="Missing work or low scores" info={p!.at_risk_rule} />
            <Fact label="Assignments" value={String(p!.assignments.length)} hint="Published to this batch" />
            <Fact
              label="Weakest areas"
              value={p!.weakest.length ? p!.weakest.map((w) => w.label).join(', ') : '–'}
              hint={p!.weakest.length ? p!.weakest.map(weakText).join(' · ') : 'Appears once results are released'}
              small
            />
          </div>

          <section className="rounded-xl border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
              <h2 className="font-semibold">Students × assignments</h2>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={riskOnly} onCheckedChange={(v) => setRiskOnly(v === true)} /> At risk only
              </label>
            </div>
            {!p!.assignments.length ? (
              <div className="p-4">
                <EmptyState title="No assignments yet" description="Columns appear when an assignment is published to this batch." />
              </div>
            ) : !students.length ? (
              <p className="p-4 text-meta">{riskOnly ? 'No student is at risk in this batch.' : 'No students are enrolled yet.'}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-meta">
                      <th className="sticky left-0 z-[1] border-r bg-card px-4 py-2 font-medium">Student</th>
                      <th className="px-3 py-2 text-right font-medium">Average</th>
                      {p!.assignments.map((a) => (
                        <th key={a.id} className="w-[160px] min-w-[140px] px-3 py-2 align-bottom font-medium">
                          {/* Audit P2-19: wraps to 3 lines (similar titles stay apart); the full name and deadline on hover. */}
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span tabIndex={0} className="line-clamp-3 break-words leading-snug">{a.title}</span>
                            </TooltipTrigger>
                            <TooltipContent>
                              {a.title} · due {day(a.deadline)}
                            </TooltipContent>
                          </Tooltip>
                          <span className="block text-[12px] font-normal">due {day(a.deadline)}</span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {students.map((s) => (
                      <tr key={s.id} id={`student-${s.id}`} className={cn('border-b last:border-b-0', s.id === focus && 'bg-status-warning-bg/40')}>
                        <th scope="row" className={cn('sticky left-0 z-[1] border-r px-4', s.id === focus ? 'bg-status-warning-bg' : 'bg-card', 'py-2 text-left font-medium whitespace-nowrap')}>
                          <span className="flex items-center gap-2">
                            {s.name}
                            {s.at_risk.length > 0 && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span>
                                    <StatusBadge status="at_risk" />
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent>{s.at_risk.join(' · ')}</TooltipContent>
                              </Tooltip>
                            )}
                          </span>
                        </th>
                        <td className="px-3 py-2 text-right tabular-nums">{pctText(s.average)}</td>
                        {p!.assignments.map((a) => (
                          <td key={a.id} className="px-3 py-2">
                            <Cell c={s.cells[a.id]} max={a.total_marks} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <p className="inline-flex items-center gap-1.5 text-meta">
            <Info className="size-3.5 shrink-0" /> Scores show after release. Missing: the deadline passed with no submission. Not submitted yet: still open. Not
            assigned: wasn't in this batch for that assignment. Scheduled: reviewed, released at a set time. Late is shown next to the status.
          </p>
        </div>
      )}
    </>
  )
}

/** Round 12B #17: every empty-looking cell says what it is (no bare "–" with two meanings). */
const NOT_ASSIGNED_TIP = "Wasn't in this batch for this assignment (for example, joined after the deadline). Not counted as missing."
function Cell({ c, max }: { c: Progress['students'][number]['cells'][string] | undefined; max: number }) {
  if (!c)
    return (
      <span className="text-[12px] text-muted-foreground" title={NOT_ASSIGNED_TIP}>
        Not assigned
      </span>
    )
  if (c.state === 'open') return <span className="text-[12px] text-muted-foreground">Not submitted yet</span>
  if (c.state === 'released' && c.score !== null)
    return (
      <span className="flex flex-wrap items-center gap-1">
        <span className={cn('rounded-md px-1.5 py-0.5 font-medium tabular-nums', scoreTone((c.score / max) * 100))}>
          {fmt(c.score)} / {fmt(max)}
        </span>
        {c.late && <StatusBadge status="late" className="h-5 text-[11px]" />}
      </span>
    )
  const label = { released: 'Released', scheduled: 'Scheduled', in_review: 'In review', submitted: 'Submitted', missing: 'Missing' }[c.state]
  return (
    <span className="flex flex-wrap gap-1">
      <StatusBadge status={c.state} label={label} className="h-5 text-[11px]" />
      {c.late && <StatusBadge status="late" className="h-5 text-[11px]" />}
    </span>
  )
}

function Fact({ label, value, hint, small, info }: { label: string; value: string; hint: string; small?: boolean; info?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border bg-card px-[18px] py-4">
      <span className="text-meta flex items-center gap-1">
        {label}
        {info && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" aria-label={`How "${label}" is worked out`} className="rounded-full text-muted-foreground hover:text-foreground">
                <Info className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent className="max-w-72">{info}</TooltipContent>
          </Tooltip>
        )}
      </span>
      <span className={cn('font-semibold tabular-nums', small ? 'text-base leading-8' : 'text-[26px] leading-8')}>{value}</span>
      <span className="text-meta">{hint}</span>
    </div>
  )
}
