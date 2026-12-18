import { useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import StatusBadge from '@/components/StatusBadge'
import CheckBadge from '@/components/CheckBadge'
import { cn } from '@/lib/utils'
import { formatWhen, type Receipt, type ResultEvidence, type StudentResult } from '@/lib/student'
import { MiniTable, evidenceLabel, fmt } from '../faculty/SubmissionPanel'

const day = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
const initials = (name: string) =>
  name
    .replace(/^(Prof|Dr|Mr|Ms|Mrs)\.?\s+/i, '')
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()

/** Released result (design/Result): score, Done well / Improve next, marks by criterion, code checks, faculty note. */
export default function ResultView({ s, r }: { s: Receipt; r: StudentResult }) {
  const late = r.penalty_pct > 0
  const by = r.released_by_name
  return (
    <div className="flex flex-col gap-4 sm:gap-5">
      {/* Score */}
      <section className="flex flex-wrap items-center gap-4 rounded-xl border bg-card px-5 py-5 sm:gap-6 sm:px-6" aria-label="Your score">
        <div className="flex items-baseline gap-1">
          <span className="text-[44px] leading-none font-semibold tracking-tight tabular-nums sm:text-[48px]">{fmt(r.total_after_penalty)}</span>
          <span className="text-xl text-muted-foreground tabular-nums">/ {fmt(r.max_total)}</span>
        </div>
        <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status="released" />
            <CheckBadge
              kind={r.badge}
              label={r.badge_label}
              crossChecked={r.badge_label.includes('cross-checked')}
              staticChecks={r.badge_label.includes('static') ? 1 : undefined}
            />
            {late ? <StatusBadge status="late" label={`Late · −${r.penalty_pct}% penalty`} /> : <StatusBadge label="On time · no penalty" tone="neutral" />}
          </div>
          <span className="text-[13px] text-muted-foreground">
            {r.reviewed ? 'Reviewed and released' : 'Released'}
            {by ? ` by ${by}` : ''} on {day(r.released_at)}.
            {r.cohort_average !== null && ` Cohort average: ${fmt(r.cohort_average)}`}
          </span>
          {late && (
            <span className="text-[13px] text-muted-foreground tabular-nums">
              {fmt(r.total)} marks − {fmt(r.penalty_applied)} late penalty ({r.penalty_pct}%) = {fmt(r.total_after_penalty)}
            </span>
          )}
        </div>
      </section>

      {/* Done well first, then Improve next */}
      {(r.strengths.length > 0 || r.improvements.length > 0) && (
        <div className="grid gap-4 md:grid-cols-2">
          {r.strengths.length > 0 && <FeedbackCard title="Done well" tone="good" items={r.strengths} />}
          {r.improvements.length > 0 && <FeedbackCard title="Improve next" tone="next" items={r.improvements} />}
        </div>
      )}

      {/* Marks by criterion */}
      <section className="rounded-xl border bg-card" aria-label="Marks by criterion">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5 sm:px-6">
          <h2 className="text-[15px] font-semibold">Marks by criterion</h2>
          <span className="text-meta">Every mark has a reason and the evidence it is based on.</span>
        </div>
        <ol>
          {r.criteria.map((c) => (
            <li key={c.criterion_id} className="flex flex-col gap-1.5 border-t px-5 py-4 first:border-t-0 sm:px-6">
              <div className="flex items-start justify-between gap-3">
                <span className="flex flex-wrap items-center gap-2 font-semibold">
                  {c.name}
                  {c.adjusted && <StatusBadge label="Adjusted by your faculty" tone="neutral" className="h-5 text-[11px]" />}
                </span>
                <span className="shrink-0 font-semibold tabular-nums">
                  {fmt(c.marks)} / {fmt(c.max_marks)}
                </span>
              </div>
              {c.faculty_note && (
                <p className="rounded-lg bg-muted px-3 py-2 text-[13px] leading-relaxed">
                  <span className="font-semibold">Your faculty:</span> {c.faculty_note}
                </p>
              )}
              {c.reason && (
                <p className="leading-relaxed text-[#34403A]">
                  {c.adjusted && <span className="text-[13px] font-medium text-muted-foreground">First reading: </span>}
                  {c.reason}
                </p>
              )}
              {c.evidence.length > 0 && <EvidenceLine evidence={c.evidence} />}
            </li>
          ))}
        </ol>
      </section>

      {r.sql && <SqlResults sql={r.sql} answers={s.sql_answers ?? []} deadline={s.deadline} />}

      {r.checks && r.checks.length > 0 && <ChecksList title={r.checks_title ?? 'Checked with code'} checks={r.checks} deadline={s.deadline} kpi={r.checks_title === 'KPI cross-check'} />}

      {r.security.length > 0 && (
        <section className="flex flex-col gap-2 rounded-xl border bg-card px-5 py-4 sm:px-6" aria-label="Security findings">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold">
            <ShieldAlert className="size-4 text-status-warning-fg" /> Security findings
          </h2>
          <ul className="flex flex-col gap-2">
            {r.security.map((x, i) => (
              <li key={i} className="flex flex-col gap-0.5 text-sm">
                <span>{x.advice}</span>
                <span className="text-meta">
                  {x.at} · <span className="font-mono text-xs">{x.masked}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="text-meta">We hid the values before anything was stored or read by the AI. Treat the keys as exposed anyway.</p>
        </section>
      )}

      {r.note_to_student && (
        <section className="flex items-start gap-3 rounded-xl border bg-card px-5 py-4 sm:px-6" aria-label="Note from your faculty">
          {by && (
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-status-neutral-bg text-xs font-semibold text-status-neutral-fg" aria-hidden>
              {initials(by)}
            </span>
          )}
          <div className="min-w-0">
            <div className="text-[13px] font-semibold">Note from {by ?? 'your faculty'}</div>
            <p className="leading-relaxed whitespace-pre-line text-[#34403A]">{r.note_to_student}</p>
          </div>
        </section>
      )}
    </div>
  )
}

function FeedbackCard({ title, tone, items }: { title: string; tone: 'good' | 'next'; items: string[] }) {
  return (
    <section className="flex flex-col gap-2 rounded-xl border bg-card px-5 py-4">
      <h2 className={cn('text-[15px] font-semibold', tone === 'good' ? 'text-status-success-fg' : 'text-status-warning-fg')}>{title}</h2>
      <ul className="flex list-disc flex-col gap-1.5 pl-5 leading-relaxed text-[#34403A]">
        {items.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </section>
  )
}

function EvidenceLine({ evidence }: { evidence: ResultEvidence[] }) {
  return (
    <div className="flex flex-wrap items-center gap-1 text-[13px]">
      <span className="text-muted-foreground">Evidence:</span>
      {evidence.slice(0, 6).map((e, i) => (
        <span key={i} title={e.quote} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11.5px] text-primary">
          {evidenceLabel(e)}
        </span>
      ))}
    </div>
  )
}

function SqlResults({ sql, answers, deadline }: { sql: NonNullable<StudentResult['sql']>; answers: { label: string; query: string }[]; deadline: string }) {
  const firstWrong = sql.results.find((q) => q.status !== 'match')
  const [open, setOpen] = useState<string | null>(firstWrong?.label ?? sql.results[0]?.label ?? null)
  const sel = sql.results.find((q) => q.label === open)
  const query = answers.find((a) => a.label === open)?.query
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card px-5 py-4 sm:px-6" aria-label="Your queries, run by code">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold">Your queries, run by code</h2>
        <span className="text-meta tabular-nums">
          {sql.matched} of {sql.total} match the expected output
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Questions">
        {sql.results.map((q) => (
          <button
            key={q.label}
            type="button"
            role="tab"
            aria-selected={open === q.label}
            onClick={() => setOpen(q.label)}
            className={cn('rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', open === q.label && 'ring-2 ring-primary/40')}
          >
            <StatusBadge
              label={`${q.label} ${q.status === 'match' ? '✓' : q.status === 'empty' ? '–' : '✗'}`}
              tone={q.status === 'match' ? 'success' : q.status === 'empty' ? 'neutral' : 'warning'}
              className="cursor-pointer"
            />
          </button>
        ))}
      </div>
      {sel && (
        <div className="flex flex-col gap-2.5">
          <p className="text-sm">
            <span className="font-semibold">{sel.label}:</span> {sel.summary}
          </p>
          {query && <pre className="overflow-x-auto rounded-lg border bg-background px-3 py-2 font-mono text-[12.5px] whitespace-pre-wrap">{query}</pre>}
          <div className="grid gap-3 md:grid-cols-2">
            {sel.got_preview ? (
              <MiniTable title={`Your output (${sel.got_rows} ${sel.got_rows === 1 ? 'row' : 'rows'})`} data={sel.got_preview} />
            ) : (
              <div className="text-meta rounded border border-dashed p-2">No output{sel.error ? `: ${sel.error}` : '.'}</div>
            )}
            {sel.expected_preview ? (
              <MiniTable title={`Expected (${sel.expected_rows} ${sel.expected_rows === 1 ? 'row' : 'rows'})`} data={sel.expected_preview} />
            ) : (
              sel.status !== 'match' && (
                <div className="text-meta rounded border border-dashed p-2">The expected rows open after the deadline ({formatWhen(deadline)}), so classmates who haven't submitted can't see the answer.</div>
              )
            )}
          </div>
        </div>
      )}
    </section>
  )
}

const MARK: Record<string, { mark: string; tone: 'success' | 'warning' | 'neutral'; label: string }> = {
  pass: { mark: '✓', tone: 'success', label: 'Passed' },
  warn: { mark: '⚠', tone: 'warning', label: 'Check' },
  fail: { mark: '✗', tone: 'warning', label: 'Failed' },
}

function ChecksList({ title, checks, deadline, kpi }: { title: string; checks: { label: string; status: string; detail: string }[]; deadline: string; kpi: boolean }) {
  return (
    <section className="flex flex-col gap-2 rounded-xl border bg-card px-5 py-4 sm:px-6" aria-label={title}>
      <h2 className="text-[15px] font-semibold">{title}</h2>
      <ul className="flex flex-col">
        {checks.map((c, i) => {
          const m = MARK[c.status] ?? { mark: '–', tone: 'neutral' as const, label: c.status }
          return (
            <li key={i} className="flex items-start gap-3 border-t py-2 text-sm first:border-t-0">
              <StatusBadge label={`${m.mark} ${m.label}`} tone={m.tone} className="mt-0.5 shrink-0" />
              <span className="min-w-0">
                <span className="font-medium">{c.label}</span> <span className="break-words text-muted-foreground">{c.detail}</span>
              </span>
            </li>
          )
        })}
      </ul>
      {kpi && Date.now() < new Date(deadline).getTime() && <p className="text-meta">The expected values open after the deadline ({formatWhen(deadline)}).</p>}
    </section>
  )
}
