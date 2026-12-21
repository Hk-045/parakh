import { CalendarClock, Check, Clock3, Loader2, Minus, TriangleAlert } from 'lucide-react'
import { clock, type Step } from '@/lib/pipeline'
import { cn } from '@/lib/utils'

/** Vertical step list for the live pipeline (design/Pipeline). "mini" is the student home card. */
export default function PipelineTimeline({ steps, mini = false }: { steps: Step[]; mini?: boolean }) {
  return (
    <ol className="flex flex-col" aria-label="Checking your work">
      {steps.map((s, i) => {
        const last = i === steps.length - 1
        const dim = s.state === 'upcoming' || s.state === 'skipped'
        return (
          <li key={s.key} className={cn('flex', mini ? 'gap-2.5' : 'gap-4')} aria-current={s.state === 'running' || s.state === 'waiting' ? 'step' : undefined}>
            <div className="flex flex-col items-center pt-0.5">
              {s.scheduled ? <ScheduledDot mini={mini} /> : <Dot state={s.state} mini={mini} />}
              {!last && <span className={cn('w-0.5 flex-1', mini ? 'min-h-3' : 'min-h-7', s.state === 'done' ? 'bg-verified' : 'bg-border')} />}
            </div>
            <div className={cn('min-w-0 flex-1', last ? '' : mini ? 'pb-2.5' : 'pb-4')}>
              <div className={cn('font-semibold', dim && 'text-[#475249]', s.state === 'stopped' && 'text-status-warning-fg')}>
                {s.label}
                {/* Round 12D #18: a real space, so the name and the state never read as one word ("AI evaluationIn progress"). */}
                {s.state === 'running' && !s.scheduled && !mini && (
                  <>
                    {' '}
                    <span className="ml-1.5 inline-flex rounded-full bg-status-neutral-bg px-2 py-px align-middle text-[12px] font-medium text-primary">In progress</span>
                  </>
                )}
                <span className="sr-only"> ({s.scheduled ? 'scheduled' : STATE_TEXT[s.state]})</span>
              </div>
              {(s.detail || s.at) && !(mini && dim) && (
                <div className={cn('text-[13px]', dim ? 'text-[#66726B]' : 'text-muted-foreground')}>
                  {s.at && s.state !== 'upcoming' && !s.scheduled && !mini && <span className="tabular-nums">{clock(s.at)}</span>}
                  {s.at && s.detail && s.state !== 'upcoming' && !s.scheduled && !mini && ' · '}
                  {s.detail}
                </div>
              )}
              {s.items && (
                <ul className={cn('mt-1.5 flex flex-wrap gap-1.5', mini && 'mt-1')}>
                  {s.items.map((t, k) => (
                    <li key={k} className="rounded-md bg-status-neutral-bg px-2 py-0.5 text-[12.5px] font-medium text-status-neutral-fg">
                      {t}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/** Round 7: a scheduled release is a date to wait for, not work in progress: a calendar, no spinner. */
function ScheduledDot({ mini }: { mini: boolean }) {
  return (
    <span className={cn(mini ? 'size-5' : 'size-6', 'flex shrink-0 items-center justify-center rounded-full border-2 border-primary bg-card text-primary')}>
      <CalendarClock className={mini ? 'size-3' : 'size-3.5'} aria-hidden />
    </span>
  )
}

const STATE_TEXT: Record<Step['state'], string> = { done: 'done', skipped: 'not run', running: 'in progress', waiting: 'waiting', stopped: 'stopped', upcoming: 'not started' }

function Dot({ state, mini }: { state: Step['state']; mini: boolean }) {
  const size = mini ? 'size-5' : 'size-6'
  if (state === 'done') {
    return (
      // Round 6 §5: done = green check; a short pop when it appears (none with reduced motion).
      <span className={cn(size, 'pk-pop flex shrink-0 items-center justify-center rounded-full bg-verified text-white')}>
        <Check className={mini ? 'size-3' : 'size-3.5'} strokeWidth={3} />
      </span>
    )
  }
  if (state === 'running') {
    return (
      <span className={cn(size, 'flex shrink-0 items-center justify-center rounded-full border-2 border-primary bg-card text-primary')}>
        <Loader2 className={cn(mini ? 'size-3' : 'size-3.5', 'motion-safe:animate-spin')} strokeWidth={2.5} />
      </span>
    )
  }
  if (state === 'waiting') {
    return (
      <span className={cn(size, 'flex shrink-0 items-center justify-center rounded-full border-2 border-primary bg-card text-primary')}>
        <Clock3 className={mini ? 'size-3' : 'size-3.5'} />
      </span>
    )
  }
  if (state === 'stopped') {
    return (
      <span className={cn(size, 'flex shrink-0 items-center justify-center rounded-full bg-status-warning-bg text-status-warning-fg')}>
        <TriangleAlert className={mini ? 'size-3' : 'size-3.5'} />
      </span>
    )
  }
  if (state === 'skipped') {
    return (
      <span className={cn(size, 'flex shrink-0 items-center justify-center rounded-full bg-status-neutral-bg text-status-neutral-fg')}>
        <Minus className={mini ? 'size-3' : 'size-3.5'} strokeWidth={3} />
      </span>
    )
  }
  return <span className={cn(size, 'shrink-0 rounded-full border-2 border-[#C9D3CB]')} />
}
