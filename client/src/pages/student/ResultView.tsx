import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { outputsMatchText, typedInLine } from '@/lib/typedIn'
import { reasonHeadline } from '@/lib/sentence'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Loader2, Paperclip } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import StableTextarea from '@/components/StableTextarea'
import { ShieldAlert, TriangleAlert } from 'lucide-react'
import StatusBadge from '@/components/StatusBadge'
import CheckBadge, { VerifyChip, type VerifyKind } from '@/components/CheckBadge'
import { cn } from '@/lib/utils'
import { formatWhen, type Receipt, type ResultEvidence, type StudentConcern, type StudentResult } from '@/lib/student'
import { MiniTable, evidenceLabel, fmt } from '../faculty/SubmissionPanel'
import { formatIst, formatIstDate } from '@/lib/deadline'
import { feedbackPoints, lostMarks, matchImprovements } from '@/lib/lostMarks'
import { forStudent, reviewClosedText, studentCheckLabel } from '@/lib/studentWords'
import { detailRepeatsLabel } from '@/lib/checkText'
import { scorePct } from '@/lib/studentStatus'
import { checksSummary, levelText } from '@/lib/resultWords'

const day = (iso: string) => formatIstDate(iso)
const initials = (name: string) =>
  name
    .replace(/^(Prof|Dr|Mr|Ms|Mrs)\.?\s+/i, '')
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()

/** Round 12B #4: true inside the faculty's "Preview as student": student-only actions show, disabled. */
const PreviewMode = createContext(false)

/** Released result (design/Result): score, Done well / Improve next, marks by criterion, code checks, faculty note. */
export default function ResultView({ s, r, preview = false }: { s: Pick<Receipt, 'id' | 'deadline' | 'sql_answers'>; r: StudentResult; preview?: boolean }) {
  return (
    <PreviewMode.Provider value={preview}>
      <ResultBody s={s} r={r} preview={preview} />
    </PreviewMode.Provider>
  )
}

function ResultBody({ s, r, preview }: { s: Pick<Receipt, 'id' | 'deadline' | 'sql_answers'>; r: StudentResult; preview: boolean }) {
  const late = r.penalty_pct > 0
  const by = r.released_by_name
  const [form, setForm] = useState<string | null>(null) // criterion id, or 'overall'
  const latest = (cid: string | null) => [...r.concerns].reverse().find((c) => c.criterion_id === cid)
  const canRaise = (cid: string | null) => preview || (r.concerns_open && !r.concerns.some((c) => c.criterion_id === cid && c.status !== 'resolved'))
  const hiddenUntil = r.answers_hidden_until && Date.now() < Date.parse(r.answers_hidden_until) ? r.answers_hidden_until : null
  const crossKpi = r.checks_title === 'Dashboard numbers checked'
  // Round 6 §4: the top answers three questions from data already here: the score, the biggest gap (the
  // existing headline of the criterion with the lowest share of its marks) and how the code checks went.
  // Round 12D #3: from the raw marks shown beside it, one decimal at most (11.5/20 → 57.5%, never 58%).
  const pct = scorePct(r.total_after_penalty, r.max_total)
  const gap = r.off_topic
    ? undefined
    : [...r.criteria].filter((c) => c.max_marks > 0 && c.marks < c.max_marks && c.reason).sort((a, b) => a.marks / a.max_marks - b.marks / b.max_marks)[0]
  const gapHead = gap
    ? (({ head, rest }) => wholeHeadline(head, rest).head)(reasonHeadline(noDeadlineLine(gap.reason!), false, gap.lost_because && noDeadlineLine(gap.lost_because)))
    : null
  // Round 11 #1: "Where you lost marks" from the final awarded skill marks; shown only when it adds up to the score.
  const lm = r.off_topic ? null : lostMarks(r)
  const lostItems = lm?.ok ? lm.items : []
  const showLost = lostItems.length > 0
  const lostById = new Map(lostItems.map((x) => [x.criterion_id, x.lost]))
  const matched = showLost ? matchImprovements(r.improvements, r.criteria.filter((c) => lostById.has(c.criterion_id))) : null
  // Round 12D #12: an improvement tied to a deduction is shown there only; the general ones here, all of them.
  const improveNext = feedbackPoints(matched ? matched.rest : r.improvements)
  const strengths = feedbackPoints(r.strengths)
  const checkLine = checksSummary(r)
  // Round 12D #14: evidence chips go to the place they name (the SQL tab, a check row), with a way back.
  const [sqlOpen, setSqlOpen] = useState<string | null>(() => (r.sql ? (r.sql.results.find((q) => q.status !== 'match') ?? r.sql.results[0])?.label ?? null : null))
  const [back, setBack] = useState<Back | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  useEffect(() => {
    if (!flash) return
    const t = setTimeout(() => setFlash(null), 2000)
    return () => clearTimeout(t)
  }, [flash])
  const nav = useMemo<Nav>(() => {
    const checkIndex = (e: ResultEvidence) => (e.check ? (r.checks ?? []).findIndex((c) => c.label === e.check || studentCheckLabel(c.label, c.status) === e.check) : -1)
    const target = (e: ResultEvidence) =>
      e.question && r.sql?.results.some((q) => q.label === e.question) ? 'sql-results' : checkIndex(e) >= 0 ? `check-${checkIndex(e)}` : null
    return {
      flash,
      canGo: (e) => !!target(e),
      go: (e, from) => {
        const id = target(e)
        if (!id) return
        if (id === 'sql-results') setSqlOpen(e.question!)
        setBack(from ?? null)
        setFlash(id)
        requestAnimationFrame(() => {
          const el = document.getElementById(id)
          el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
          el?.focus({ preventScroll: true })
        })
      },
    }
  }, [r.sql, r.checks, flash])
  const goBack = useCallback(() => {
    if (!back) return
    const el = document.getElementById(back.id)
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el?.focus({ preventScroll: true })
    setFlash(back.id)
    setBack(null)
  }, [back])
  return (
    <EvidenceNav.Provider value={nav}>
    <div className="flex flex-col gap-4 sm:gap-5">
      {/* Round 5 P2-16: off-topic work says so first, before any score or praise. */}
      {r.off_topic && (
        <section className="flex gap-3 rounded-xl bg-status-warning-bg px-5 py-4 text-status-warning-fg sm:px-6" role="status">
          <TriangleAlert className="mt-0.5 size-5 shrink-0" />
          <div className="flex flex-col gap-1 text-sm">
            <span className="text-[15px] font-semibold">This work doesn't match the assignment</span>
            {r.off_topic_note && <span>{forStudent(r.off_topic_note)}</span>}
          </div>
        </section>
      )}
      {/* Round 5 P2-17: one line for every value held back until the deadline (not repeated in each criterion). */}
      {hiddenUntil && (
        <p className="rounded-lg border bg-card px-4 py-2.5 text-[13px] text-muted-foreground">Expected values open after {formatIst(hiddenUntil)}.</p>
      )}
      {/* Score */}
      <section className="flex flex-wrap items-center gap-4 rounded-xl border bg-card px-5 py-5 sm:gap-6 sm:px-6" aria-label="Your score">
        <div className="flex flex-col gap-1">
          <div className="flex items-baseline gap-1">
            <span className="text-[44px] leading-none font-semibold tracking-tight tabular-nums sm:text-[48px]">{fmt(r.total_after_penalty)}</span>
            <span className="text-xl text-muted-foreground tabular-nums">/ {fmt(r.max_total)}</span>
          </div>
          {pct !== null && <span className="text-[13px] font-medium text-muted-foreground tabular-nums" data-testid="score-pct">{pct}</span>}
        </div>
        <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {/* Round 12D #11: "Released" is said once (the line below); the badge names only how it was checked. */}
            <CheckBadge
              kind={r.badge}
              label={r.badge === 'verified' ? (r.badge_label.startsWith('Checked by code') ? 'Checked by code' : 'Verified') : 'Read by AI'}
              excel={r.badge_label.startsWith('Checked by code')}
              crossChecked={r.badge_label.includes('numbers checked')}
              staticChecks={r.badge_label.includes('code checks') ? 1 : undefined}
            />
            {late ? <StatusBadge status="late" label={`Late · −${r.penalty_pct}% penalty`} /> : <StatusBadge label="On time · no penalty" tone="neutral" />}
          </div>
          <span className="text-[13px] text-muted-foreground">
            {r.reviewed && by ? `Reviewed by ${by} · Released ${day(r.released_at)}` : `Released${by ? ` by ${by}` : ''} ${day(r.released_at)}`}
            {r.rereleased_at && ` · Updated by your faculty on ${formatIst(r.rereleased_at)}`}
            {r.cohort_average !== null && <span className="tabular-nums"> · Batch average {fmt(r.cohort_average)}</span>}
          </span>
          {((gapHead && !showLost) || checkLine || showLost) && (
            <div className="mt-1 flex flex-col gap-1.5">
              {gapHead && gap && !showLost && (
                <p className="text-sm">
                  <span className="font-semibold">Biggest gap:</span> {gap.name} — {gapHead}
                </p>
              )}
              {checkLine && (
                <p className="text-[13px] tabular-nums" data-testid="checks-summary">
                  <span className="font-medium">{checkLine.what}</span>
                  {checkLine.parts.map((x) => (
                    <span key={x.text} className={cn(x.tone === 'warn' && 'font-medium text-status-warning-fg', x.tone === 'muted' && 'text-muted-foreground')}>
                      {' · '}
                      {x.text}
                    </span>
                  ))}
                </p>
              )}
              {showLost && (
                <a href="#lost-marks" className="w-fit text-[13px] font-medium text-link hover:underline" data-testid="see-lost">
                  See where you lost marks
                </a>
              )}
            </div>
          )}
          {late && (
            <span className="text-[13px] text-muted-foreground tabular-nums">
              {fmt(r.total)} marks − {fmt(r.penalty_applied)} late penalty ({r.penalty_pct}%) = {fmt(r.total_after_penalty)}
            </span>
          )}
        </div>
      </section>

      {/* Done well first, then Improve next */}
      {(strengths.length > 0 || improveNext.length > 0) && (
        <div className="grid gap-4 md:grid-cols-2">
          {strengths.length > 0 && <FeedbackCard title="What you did well" tone="good" items={strengths} />}
          {improveNext.length > 0 && <FeedbackCard title="What to improve" tone="next" items={improveNext} />}
        </div>
      )}

      {/* Marks by criterion */}
      <section className="rounded-xl border bg-card" aria-label="Marks by skill">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5 sm:px-6">
          <h2 className="text-[15px] font-semibold">Marks by skill</h2>
          <span className="text-meta">
            {r.concerns_close_at
              ? r.concerns_open
                ? `You can ask for a review until ${day(r.concerns_close_at)}`
                : reviewClosedText(r.concerns_close_at)
              : 'Every mark has a reason and the evidence it is based on.'}
          </span>
        </div>
        <ol>
          {r.criteria.map((c) => showLost && lostById.has(c.criterion_id) ? (
            // Round 11 #1: a skill that lost marks gets a short label here; the detail is in "Where you lost marks".
            <li key={c.criterion_id} id={`skill-${c.criterion_id}`} tabIndex={-1} className={cn('flex scroll-mt-20 flex-col gap-1.5 border-t px-5 py-4 outline-none first:border-t-0 sm:px-6', flash === `skill-${c.criterion_id}` && 'bg-status-neutral-bg/60')}>
              <div className="flex items-start justify-between gap-3">
                <span className="flex flex-wrap items-center gap-2 font-semibold">
                  {c.name}
                  {c.adjusted && <StatusBadge label="Adjusted by your faculty" tone="neutral" className="h-5 text-[11px]" />}
                </span>
                <span className="shrink-0 font-semibold tabular-nums">
                  {fmt(c.marks)} / {fmt(c.max_marks)}
                </span>
              </div>
              <MarksBar marks={c.marks} max={c.max_marks} />
              <LevelLine c={c} r={r} />
              {/* Round 12D #13: one link straight to this deduction (no second copy of it here). */}
              <span className="text-[13px] tabular-nums">
                <span className="text-muted-foreground">
                  −{fmt(lostById.get(c.criterion_id)!)} {lostById.get(c.criterion_id) === 1 ? 'mark' : 'marks'} ·{' '}
                </span>
                <a
                  href={`#lost-${c.criterion_id}`}
                  onClick={(ev) => {
                    ev.preventDefault()
                    const el = document.getElementById(`lost-${c.criterion_id}`)
                    el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                    el?.focus({ preventScroll: true })
                    setFlash(`lost-${c.criterion_id}`)
                  }}
                  aria-label={`View reason: ${c.name}, ${fmt(lostById.get(c.criterion_id)!)} ${lostById.get(c.criterion_id) === 1 ? 'mark' : 'marks'} lost`}
                  className="font-medium text-link hover:underline"
                >
                  View reason
                </a>
              </span>
            </li>
          ) : (
            <li key={c.criterion_id} id={`skill-${c.criterion_id}`} tabIndex={-1} className={cn('flex scroll-mt-20 flex-col gap-1.5 border-t px-5 py-4 outline-none first:border-t-0 sm:px-6', flash === `skill-${c.criterion_id}` && 'bg-status-neutral-bg/60')}>
              <div className="flex items-start justify-between gap-3">
                <span className="flex flex-wrap items-center gap-2 font-semibold">
                  {c.name}
                  {c.adjusted && <StatusBadge label="Adjusted by your faculty" tone="neutral" className="h-5 text-[11px]" />}
                </span>
                <span className="shrink-0 font-semibold tabular-nums">
                  {fmt(c.marks)} / {fmt(c.max_marks)}
                </span>
              </div>
              <MarksBar marks={c.marks} max={c.max_marks} />
              <LevelLine c={c} r={r} />
              {c.faculty_note && (
                <p className="rounded-lg bg-muted px-3 py-2 text-[13px] leading-relaxed">
                  <span className="font-semibold">From your faculty:</span> {c.faculty_note}
                </p>
              )}
              {c.reason &&
                (!c.adjusted ? (
                  // Round 6 §4: the headline stays in view; the full reason and the evidence are one click away.
                  <HeadlineAndDetail text={noDeadlineLine(c.reason)} full={c.marks >= c.max_marks} lost={c.lost_because && noDeadlineLine(c.lost_because)} evidence={c.evidence} from={{ id: `skill-${c.criterion_id}`, name: c.name }} />
                ) : c.marks === 0 && !c.faculty_note ? (
                  // Round 5 P1-11: set to 0 with no note: the AI's first reading (which may name credit) stays folded.
                  <details className="group text-[#34403A]">
                    <summary className="cursor-pointer text-[13px] font-medium text-muted-foreground">AI's first reading — your faculty changed this mark</summary>
                    <p className="mt-1 leading-relaxed">
                      <BoldFirst text={noDeadlineLine(c.reason)} full={false} lost={c.lost_because && noDeadlineLine(c.lost_because)} />
                    </p>
                  </details>
                ) : (
                  <div className="flex flex-col gap-0.5 text-[#34403A]">
                    <span className="text-[13px] font-medium text-muted-foreground">AI's first reading — your faculty changed this mark</span>
                    <p className="leading-relaxed">
                      <BoldFirst text={noDeadlineLine(c.reason)} full={c.marks >= c.max_marks} lost={c.lost_because && noDeadlineLine(c.lost_because)} />
                    </p>
                  </div>
                ))}
              {c.evidence.length > 0 && (c.adjusted || !c.reason) && <EvidenceLine evidence={c.evidence} from={{ id: `skill-${c.criterion_id}`, name: c.name }} />}
              <ConcernSlot
                concern={latest(c.criterion_id)}
                canRaise={canRaise(c.criterion_id)}
                open={form === c.criterion_id}
                onOpen={() => setForm(form === c.criterion_id ? null : c.criterion_id)}
              />
              {form === c.criterion_id && <ConcernForm submissionId={s.id} criterionId={c.criterion_id} name={c.name} mark={`${fmt(c.marks)} / ${fmt(c.max_marks)}`} r={r} onDone={() => setForm(null)} />}
            </li>
          ))}
          {/* Round 12D #8: with the window closed and no overall request, the whole row goes (no orphan heading). */}
          {(canRaise(null) || latest(null)) && (
            <li className="flex flex-col gap-1.5 border-t px-5 py-4 sm:px-6" data-testid="overall-review">
              {canRaise(null) && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[13px] text-muted-foreground">Something else, or about the result as a whole?</span>
                </div>
              )}
              {!canRaise(null) && <span className="text-[13px] text-muted-foreground">About the result as a whole</span>}
              <ConcernSlot concern={latest(null)} canRaise={canRaise(null)} open={form === 'overall'} onOpen={() => setForm(form === 'overall' ? null : 'overall')} overall />
              {form === 'overall' && <ConcernForm submissionId={s.id} criterionId={null} name="the overall result" mark={`${fmt(r.total_after_penalty)} / ${fmt(r.max_total)}`} r={r} onDone={() => setForm(null)} />}
            </li>
          )}
        </ol>
      </section>

      {showLost && lm?.ok && (
        <LostMarksSection
          r={r}
          items={lostItems}
          penalty={lm.penalty}
          totalLost={lm.totalLost}
          improvements={matched!.byCriterion}
          form={form}
          setForm={setForm}
          latest={latest}
          canRaise={canRaise}
          submissionId={s.id}
          flash={flash}
        />
      )}

      {r.sql && <SqlResults sql={r.sql} answers={s.sql_answers ?? []} deadline={s.deadline} open={sqlOpen} setOpen={setSqlOpen} back={back} onBack={goBack} />}

      {r.checks && r.checks.length > 0 &&
        (r.off_topic && crossKpi ? (
          // Round 5 P2-16: off-topic dashboard: one summary, the KPI rows one click away.
          <details className="rounded-xl border bg-card px-5 py-4 sm:px-6">
            <summary className="cursor-pointer text-[15px] font-semibold">
              {r.checks_title} <span className="text-meta font-normal">· {r.checks.filter((c) => c.status !== 'pass').length} of {r.checks.length} KPIs not found on the dashboard</span>
            </summary>
            <div className="mt-2">
              <ChecksList title="" checks={r.checks} deadline={s.deadline} kpi={false} />
            </div>
          </details>
        ) : (
          <ChecksList title={r.checks_title ?? 'Checked with code'} note={r.checks_note} checks={r.checks} deadline={s.deadline} kpi={false} back={back} onBack={goBack} />
        ))}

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
        <section className="flex items-start gap-3 rounded-xl border bg-card px-5 py-4 sm:px-6" aria-label="From your faculty">
          {by && (
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-status-neutral-bg text-xs font-semibold text-status-neutral-fg" aria-hidden>
              {initials(by)}
            </span>
          )}
          <div className="min-w-0">
            <div className="text-[13px] font-semibold">From your faculty{by ? ` · ${by}` : ''}</div>
            <p className="leading-relaxed whitespace-pre-line text-[#34403A]">{r.note_to_student}</p>
          </div>
        </section>
      )}
    </div>
    </EvidenceNav.Provider>
  )
}

function FeedbackCard({ title, tone, items, max = 3 }: { title: string; tone: 'good' | 'next'; items: string[]; max?: number }) {
  // Round 12D #12: the first few in view, the rest one click away (never dropped).
  const shown = items.slice(0, max)
  const more = items.slice(max)
  const list = (xs: string[]) => (
    <ul className="flex list-disc flex-col gap-1.5 pl-5 leading-relaxed text-[#34403A]">
      {xs.map((x, i) => (
        <li key={i}>{x}</li>
      ))}
    </ul>
  )
  return (
    <section className="flex flex-col gap-2 rounded-xl border bg-card px-5 py-4">
      <h2 className={cn('text-[15px] font-semibold', tone === 'good' ? 'text-status-success-fg' : 'text-status-warning-fg')}>{title}</h2>
      {list(shown)}
      {more.length > 0 && (
        <details className="group">
          <summary className="w-fit cursor-pointer rounded text-[13px] font-medium text-link hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
            <span className="group-open:hidden">Show {more.length} more</span>
            <span className="hidden group-open:inline">Show fewer</span>
          </summary>
          <div className="mt-1.5">{list(more)}</div>
        </details>
      )}
    </section>
  )
}

type Back = { id: string; name: string }
type Nav = { flash: string | null; canGo: (e: ResultEvidence) => boolean; go: (e: ResultEvidence, from?: Back) => void }
const EvidenceNav = createContext<Nav | null>(null)

/**
 * Round 12D #14: a chip that names a place this page shows (an SQL question, a check row) is a button that goes
 * there; any other place (a cell, a file and line, a page) is plain location text, not a fake link.
 */
function EvidenceLine({ evidence, from }: { evidence: ResultEvidence[]; from?: Back }) {
  const nav = useContext(EvidenceNav)
  const shown = evidence.slice(0, 6)
  return (
    <div className="flex flex-wrap items-center gap-1 text-[13px]">
      <span className="text-muted-foreground">Evidence:</span>
      {shown.map((e, i) =>
        nav?.canGo(e) ? (
          <button
            key={i}
            type="button"
            title={e.quote}
            onClick={() => nav.go(e, from)}
            aria-label={`Go to ${evidenceLabel(e)}`}
            className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11.5px] text-link underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {evidenceLabel(e)}
          </button>
        ) : (
          <span key={i} title={e.quote} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11.5px] text-[#34403A]">
            {evidenceLabel(e)}
          </span>
        ),
      )}
      {evidence.length > shown.length && <span className="text-muted-foreground">and {evidence.length - shown.length} more</span>}
    </div>
  )
}

/** Round 12D #14: "Calc!I2 and 3 more" (on a phone "Calc!I2 +3"). */
function WhereLabel({ evidence }: { evidence: ResultEvidence[] }) {
  const first = evidenceLabel(evidence[0])
  const more = evidence.length - 1
  if (more <= 0) return <>{first}</>
  return (
    <>
      {first}
      <span className="sm:hidden"> +{more}</span>
      <span className="max-sm:hidden"> and {more} more</span>
    </>
  )
}

function BackLink({ back, onBack }: { back: Back | null; onBack: () => void }) {
  if (!back) return null
  return (
    <button type="button" onClick={onBack} className="w-fit text-[13px] font-medium text-link hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
      ← Back to {back.name}
    </button>
  )
}

function SqlResults({
  sql,
  answers,
  deadline,
  open,
  setOpen,
  back,
  onBack,
}: {
  sql: NonNullable<StudentResult['sql']>
  answers: { label: string; query: string }[]
  deadline: string
  open: string | null
  setOpen: (label: string) => void
  back: Back | null
  onBack: () => void
}) {
  const nav = useContext(EvidenceNav)
  const sel = sql.results.find((q) => q.label === open)
  const query = answers.find((a) => a.label === open)?.query
  return (
    <section
      id="sql-results"
      tabIndex={-1}
      className={cn('flex scroll-mt-20 flex-col gap-3 rounded-xl border bg-card px-5 py-4 outline-none sm:px-6', nav?.flash === 'sql-results' && 'ring-2 ring-primary/40')}
      aria-label="Your queries, run by code"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold">Your queries, run by code</h2>
        <span className="text-meta tabular-nums">
          {outputsMatchText(sql.matched, sql.total)}
        </span>
      </div>
      {!!sql.typed_in?.length && (
        <p className="text-[13px] text-status-warning-fg" data-testid="sql-typed-in">
          {typedInLine(sql.typed_in)}
        </p>
      )}
      <BackLink back={back} onBack={onBack} />
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Questions">
        {sql.results.map((q) => (
          <button
            key={q.label}
            type="button"
            role="tab"
            id={`sql-tab-${q.label}`}
            aria-controls="sql-panel"
            aria-label={q.label}
            title={sql.typed_in?.includes(q.label) ? 'Matches, but the answer looks typed in' : q.status === 'match' ? 'Matches the expected output' : q.status === 'empty' ? 'Not answered' : 'Does not match the expected output'}
            aria-selected={open === q.label}
            onClick={() => setOpen(q.label)}
            className={cn('rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', open === q.label && 'ring-2 ring-primary/40')}
          >
            <VerifyChip label={q.label} kind={sql.typed_in?.includes(q.label) ? 'warning' : q.status === 'match' ? 'passed' : q.status === 'empty' ? 'not_run' : 'failed'} className="cursor-pointer" />
          </button>
        ))}
      </div>
      {sel && (
        <div className="flex flex-col gap-2.5" role="tabpanel" id="sql-panel" aria-labelledby={`sql-tab-${sel.label}`}>
          <p className="text-sm">
            <span className="font-semibold">{sel.label}:</span> {forStudent(sel.summary)}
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

// Round 12D #6: five different states, never mixed up (absence of evidence is not "Passed").
const MARK: Record<string, { kind: VerifyKind; label: string }> = {
  pass: { kind: 'passed', label: 'Passed' },
  warn: { kind: 'warning', label: 'Needs attention' },
  fail: { kind: 'failed', label: 'Failed' },
  unverified: { kind: 'not_run', label: 'Could not verify' },
  skipped: { kind: 'not_run', label: 'Not checked' },
  na: { kind: 'not_run', label: 'Not applicable' },
}

/** Round 5 P2-17: the "values open after the deadline" clause lives in one banner at the top, not in every reason. */
function noDeadlineLine(text: string): string {
  return text
    .replace(/;\s*the exact (?:values|rows) open after the deadline\./g, '.')
    .replace(/\s*(?:(?:Q\d+(?:(?:, | and )Q\d+)*): the|The) exact expected values open after the deadline\./g, '')
    .trim()
}

function ChecksList({ title, note, checks, deadline, kpi, back, onBack }: { title: string; note?: string | null; checks: { label: string; status: string; detail: string; verified?: boolean }[]; deadline: string; kpi: boolean; back?: Back | null; onBack?: () => void }) {
  const nav = useContext(EvidenceNav)
  return (
    <section className="flex flex-col gap-2 rounded-xl border bg-card px-5 py-4 sm:px-6" aria-label={title}>
      {title && <h2 className="text-[15px] font-semibold">{title}</h2>}
      {/* Round 13 #9b: what was done to the work, and only that. */}
      {note && <p className="text-meta -mt-1">{note}</p>}
      {back && onBack && <BackLink back={back} onBack={onBack} />}
      <ul className="flex flex-col">
        {checks.map((c, i) => {
          // Round 14 A2: a pattern check that found what it looks for says "Found"; "Passed" is for values code compared.
          const m = c.status === 'pass' && c.verified === false ? { kind: 'passed' as const, label: 'Found' } : (MARK[c.status] ?? { kind: 'not_run' as const, label: 'Not checked' })
          return (
            <li
              key={i}
              id={`check-${i}`}
              tabIndex={-1}
              className={cn('flex scroll-mt-20 items-start gap-3 border-t py-2 text-sm outline-none first:border-t-0', nav?.flash === `check-${i}` && 'rounded bg-status-neutral-bg/60')}
            >
              <VerifyChip kind={m.kind} label={m.label} className="mt-0.5 shrink-0" />
              <span className="min-w-0">
                {/* Round 13.2: a description that starts with the label is shown alone (no label twice). */}
                {detailRepeatsLabel(studentCheckLabel(c.label, c.status), forStudent(c.detail)) ? (
                  <span className="break-words">{forStudent(c.detail)}</span>
                ) : (
                  <>
                    <span className="font-medium">{studentCheckLabel(c.label, c.status)}</span> <span className="break-words text-muted-foreground">{forStudent(c.detail)}</span>
                  </>
                )}
              </span>
            </li>
          )
        })}
      </ul>
      {kpi && Date.now() < new Date(deadline).getTime() && <p className="text-meta">The expected values open after the deadline ({formatWhen(deadline)}).</p>}
    </section>
  )
}

/** Under a criterion: the review request's status and reply, or the "Ask for review" button. */
function ConcernSlot({ concern, canRaise, open, onOpen, overall }: { concern?: StudentConcern; canRaise: boolean; open: boolean; onOpen: () => void; overall?: boolean }) {
  const preview = useContext(PreviewMode)
  return (
    <div className="flex flex-col gap-1.5">
      {/* Round 12D #16: Sent to faculty → Under review → Resolved (marks unchanged / updated). */}
      {concern && concern.status !== 'resolved' && (
        <p className="text-[13px] text-muted-foreground" data-testid="concern-status">
          <StatusBadge label={concern.status === 'in_review' ? `Under review · sent ${day(concern.created_at)}` : `Sent to faculty · ${day(concern.created_at)}`} tone="neutral" />
        </p>
      )}
      {concern && concern.status === 'resolved' && (
        <div className="flex flex-col gap-1 rounded-lg border px-3 py-2 text-[13px]">
          <span className="font-semibold">
            {concern.marks_changed
              ? `Resolved — marks updated${concern.marks_before !== null && concern.marks_after !== null ? ` ${fmt(concern.marks_before)} → ${fmt(concern.marks_after)}` : ''}`
              : 'Resolved — marks unchanged'}
            <span className="font-normal text-muted-foreground"> · answered {day(concern.resolved_at!)}</span>
          </span>
          {concern.faculty_reply && <span className="leading-relaxed whitespace-pre-line">{concern.faculty_reply}</span>}
        </div>
      )}
      {canRaise && (
        <button
          type="button"
          aria-expanded={open}
          onClick={onOpen}
          disabled={preview}
          title={preview ? 'The student can use this after release. Disabled in the preview.' : undefined}
          className={cn(
            'self-start rounded-lg px-3 py-1.5 text-[13px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60',
            open ? 'border border-foreground font-semibold' : 'font-medium text-[#475249] hover:bg-muted',
          )}
        >
          {overall ? 'Ask for a review of the overall result' : 'Ask for review'} {open ? '▴' : ''}
        </button>
      )}
    </div>
  )
}

function ConcernForm({ submissionId, criterionId, name, mark, r, onDone }: { submissionId: string; criterionId: string | null; name: string; mark: string; r: StudentResult; onDone: () => void }) {
  const qc = useQueryClient()
  const [message, setMessage] = useState('')
  const [extra, setExtra] = useState(false)
  const [link, setLink] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const short = message.trim().length < r.concern_min_chars
  const id = `concern-${criterionId ?? 'overall'}`

  async function send() {
    if (busy || short) return
    setBusy(true)
    try {
      const fd = new FormData()
      if (criterionId) fd.append('criterion_id', criterionId)
      fd.append('message', message.trim())
      if (link.trim()) fd.append('link', link.trim())
      if (file) fd.append('file', file)
      await api(`/student/submissions/${submissionId}/concerns`, { method: 'POST', body: fd })
      toast.success('Review request sent to your faculty')
      await qc.invalidateQueries({ queryKey: ['student', 'submission', submissionId] })
      onDone()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't send the review request. Try again.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-1 flex flex-col gap-2.5 rounded-[10px] border border-[#C9D3CB] bg-background p-4">
      {/* Round 12D #16: which skill and which mark the request is about, and until when requests are open. */}
      <div className="flex flex-col gap-0.5">
        <span className="font-semibold">Ask for a review of {name}</span>
        <span className="text-meta tabular-nums" data-testid="concern-mark">
          {criterionId ? 'Your mark' : 'Your score'}: {mark}
          {r.concerns_close_at && ` · Requests close on ${day(r.concerns_close_at)}`}
        </span>
      </div>
      <label htmlFor={id} className="text-[13px] text-[#34403A]">
        What do you think was missed?
      </label>
      {/* Round 2 P0: uncontrolled box; the live count reads it, React never writes it back. */}
      <StableTextarea id={id} rows={3} value="" maxLength={2000} onLive={setMessage} onValue={setMessage} className="bg-card" />
      <span className="text-meta">{short ? `At least ${r.concern_min_chars} characters (${message.trim().length} so far). Point to the line, cell or query you mean.` : 'Your faculty sees your work and the original reason next to this.'}</span>
      {extra && (
        <div className="flex flex-col gap-2 text-[13px]">
          <label className="flex flex-col gap-1">
            Link (optional)
            <input type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" className="h-9 rounded-md border bg-card px-2.5 text-sm" />
          </label>
          <label className="flex flex-col gap-1">
            File (optional: PDF, PNG, JPG or TXT, up to 5 MB)
            <input type="file" accept=".pdf,.png,.jpg,.jpeg,.txt" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-sm" />
          </label>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2.5">
        {!extra && (
          <Button type="button" variant="outline" size="sm" onClick={() => setExtra(true)}>
            <Paperclip className="size-3.5" /> Attach a file or link
          </Button>
        )}
        <Button type="button" size="sm" onClick={send} disabled={busy || short}>
          {busy && <Loader2 className="size-3.5 animate-spin" />} Send to faculty
        </Button>
        {r.concern_reply_hint && <span className="text-meta">{r.concern_reply_hint}</span>}
      </div>
    </div>
  )
}

/** The first sentence of a reason in bold, the rest as normal text. */
/**
 * Round 6 §4: a headline cut inside brackets ("… not just 2024 (e.g.") takes the text up to the closing bracket
 * and the end of that sentence, so the line in view always reads whole. Display only.
 */
function wholeHeadline(head: string, rest: string): { head: string; rest: string } {
  const open = (head.match(/\(/g) ?? []).length - (head.match(/\)/g) ?? []).length
  if (open <= 0 || !rest) return { head, rest }
  const m = rest.match(/^[^)]*\)[^.!?]*[.!?]?/)
  if (!m) return { head, rest }
  return { head: `${head} ${m[0]}`.trim(), rest: rest.slice(m[0].length).trim() }
}

function HeadlineAndDetail({ text, full, lost, evidence, from }: { text: string; full: boolean; lost?: string | null; evidence: ResultEvidence[]; from?: Back }) {
  const { head, rest } = (({ head, rest }) => wholeHeadline(head, rest))(reasonHeadline(text, full, lost))
  return (
    <div className="flex flex-col gap-1">
      <p className="leading-relaxed font-semibold text-foreground">{head}</p>
      {(rest || evidence.length > 0) && (
        <details className="group">
          <summary className="w-fit cursor-pointer rounded text-[13px] font-medium text-link hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
            <span className="group-open:hidden">View evidence</span>
            <span className="hidden group-open:inline">Hide evidence</span>
          </summary>
          <div className="mt-1.5 flex flex-col gap-1.5">
            {rest && <p className="leading-relaxed text-[#34403A]">{rest}</p>}
            {evidence.length > 0 && <EvidenceLine evidence={evidence} from={from} />}
          </div>
        </details>
      )}
    </div>
  )
}

function BoldFirst({ text, full, lost }: { text: string; full: boolean; lost?: string | null }) {
  const { head, rest } = reasonHeadline(text, full, lost)
  // When the headline was taken from later in the reason, the full reason follows it.
  return (
    <>
      <span className="font-semibold text-foreground">{head}</span>
      {rest && ` ${rest}`}
    </>
  )
}

function LevelLine({ c }: { c: StudentResult['criteria'][number]; r?: StudentResult }) {
  const levels = c.levels ?? []
  const text = levelText(c)
  if (!levels.length && !text) return null
  return (
    <div className="flex flex-col gap-1 text-[13px]" data-testid="level-line">
      {text && <p className="text-[#34403A]">{text}</p>}
      {levels.length > 0 && (
        <details className="group">
          <summary className="w-fit cursor-pointer rounded font-medium text-link hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">How this was scored</summary>
          <ul className="mt-1 flex flex-col gap-0.5 text-[#34403A]">
            {levels.map((l) => (
              <li key={l.label} className={cn(l.marks === c.marks && 'font-semibold')}>
                {l.label} · {fmt(l.marks)} {l.marks === 1 ? 'mark' : 'marks'}
                {l.description && <span className="font-normal text-muted-foreground"> — {l.description}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

// Round 7 #10: a small marks bar per criterion (CSS only). ≥80% green, 50–79% amber, under 50% red.
function MarksBar({ marks, max }: { marks: number; max: number }) {
  if (!(max > 0)) return null
  const pct = Math.max(0, Math.min(100, (marks / max) * 100))
  const color = pct >= 80 ? 'bg-verified' : pct >= 50 ? 'bg-warning-icon' : 'bg-critical'
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
      <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
    </div>
  )
}

/**
 * Round 11 #1: every skill that lost marks, largest deduction first (the first one is the biggest gap): what
 * happened, how to improve (only the result's own improvement lines), the evidence, and "Ask for review".
 * The late penalty is its own line; the footer adds everything up to the score shown at the top.
 */
function LostMarksSection({
  r,
  items,
  penalty,
  totalLost,
  improvements,
  form,
  setForm,
  latest,
  canRaise,
  submissionId,
  flash,
}: {
  r: StudentResult
  items: { criterion_id: string; lost: number }[]
  penalty: number
  totalLost: number
  improvements: Map<string, string[]>
  form: string | null
  setForm: (v: string | null) => void
  latest: (cid: string | null) => StudentConcern | undefined
  canRaise: (cid: string | null) => boolean
  submissionId: string
  flash: string | null
}) {
  const marks = (n: number) => `${fmt(n)} ${n === 1 ? 'mark' : 'marks'}`
  return (
    <section className="rounded-xl border bg-card" aria-labelledby="lost-marks">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5 sm:px-6">
        <h2 id="lost-marks" className="text-[15px] font-semibold">
          Where you lost marks
        </h2>
        <span className="text-meta">Largest first</span>
      </div>
      <ol>
        {items.map((x, i) => {
          const c = r.criteria.find((k) => k.criterion_id === x.criterion_id)!
          const reason = c.reason ? noDeadlineLine(c.reason) : ''
          const lost = c.lost_because ? noDeadlineLine(c.lost_because) : null
          const h = reason ? reasonHeadline(reason, false, lost) : { head: '', rest: '' }
          const { head, rest } = wholeHeadline(h.head, h.rest)
          const fix = improvements.get(c.criterion_id) ?? []
          const foldAi = c.adjusted && c.marks === 0 && !c.faculty_note
          const where = c.evidence.length > 0 ? <WhereLabel evidence={c.evidence} /> : null
          return (
            <li
              key={c.criterion_id}
              id={`lost-${c.criterion_id}`}
              tabIndex={-1}
              className={cn('flex scroll-mt-20 flex-col gap-2 border-t px-5 py-4 outline-none first:border-t-0 sm:px-6', flash === `lost-${c.criterion_id}` && 'bg-status-neutral-bg/60')}
            >
              <div className="flex items-start justify-between gap-3">
                <span className="flex flex-wrap items-center gap-2 font-semibold">
                  {c.name}
                  {i === 0 && items.length > 1 && <StatusBadge label="Biggest gap" tone="warning" className="h-5 text-[11px]" />}
                  {c.adjusted && <StatusBadge label="Adjusted by your faculty" tone="neutral" className="h-5 text-[11px]" />}
                </span>
                <span className="shrink-0 font-semibold tabular-nums">−{marks(x.lost)}</span>
              </div>
              {c.faculty_note && (
                <p className="rounded-lg bg-muted px-3 py-2 text-[13px] leading-relaxed">
                  <span className="font-semibold">From your faculty:</span> {c.faculty_note}
                </p>
              )}
              {head && !foldAi && (
                <div className="flex flex-col gap-0.5">
                  <span className="text-[13px] font-medium text-muted-foreground">{c.adjusted ? "What happened (AI's first reading — your faculty changed this mark)" : 'What happened'}</span>
                  {/* Round 13 #17: a short headline reads as one; a long one is a paragraph in normal weight. */}
                  <p className={cn('leading-relaxed text-foreground', head.length <= 120 ? 'font-semibold' : 'font-normal')}>{head}</p>
                </div>
              )}
              {fix.length > 0 && (
                <div className="flex flex-col gap-0.5">
                  <span className="text-[13px] font-medium text-muted-foreground">How to improve</span>
                  {fix.map((t, j) => (
                    <p key={j} className="leading-relaxed text-[#34403A]">
                      {t}
                    </p>
                  ))}
                </div>
              )}
              {(foldAi ? !!reason : rest || c.evidence.length > 0) && (
                <details className="group">
                  <summary className="w-fit cursor-pointer rounded text-[13px] font-medium text-link hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                    {foldAi ? (
                      "AI's first reading — your faculty changed this mark"
                    ) : (
                      <>
                        <span className="group-open:hidden">View evidence</span>
                        <span className="hidden group-open:inline">Hide evidence</span>
                        {where && <span className="font-normal text-muted-foreground"> · {where}</span>}
                      </>
                    )}
                  </summary>
                  <div className="mt-1.5 flex flex-col gap-1.5">
                    {foldAi ? (
                      <p className="leading-relaxed text-[#34403A]">
                        <BoldFirst text={reason} full={false} lost={lost} />
                      </p>
                    ) : (
                      rest && <p className="leading-relaxed text-[#34403A]">{rest}</p>
                    )}
                    {c.evidence.length > 0 && <EvidenceLine evidence={c.evidence} from={{ id: `lost-${c.criterion_id}`, name: c.name }} />}
                  </div>
                </details>
              )}
              <ConcernSlot
                concern={latest(c.criterion_id)}
                canRaise={canRaise(c.criterion_id)}
                open={form === c.criterion_id}
                onOpen={() => setForm(form === c.criterion_id ? null : c.criterion_id)}
              />
              {form === c.criterion_id && <ConcernForm submissionId={submissionId} criterionId={c.criterion_id} name={c.name} mark={`${fmt(c.marks)} / ${fmt(c.max_marks)}`} r={r} onDone={() => setForm(null)} />}
            </li>
          )
        })}
        {penalty > 0 && (
          <li className="flex items-start justify-between gap-3 border-t px-5 py-4 sm:px-6">
            <span className="flex flex-col gap-0.5">
              <span className="font-semibold">Late penalty</span>
              <span className="text-[13px] text-muted-foreground tabular-nums">Submitted after the deadline · {r.penalty_pct}% of {fmt(r.total)} marks</span>
            </span>
            <span className="shrink-0 font-semibold tabular-nums">−{marks(penalty)}</span>
          </li>
        )}
        <li className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/40 px-5 py-3 text-[13px] sm:px-6">
          <span className="text-muted-foreground tabular-nums">
            {fmt(r.max_total)} − {fmt(totalLost)} lost = {fmt(r.total_after_penalty)}
          </span>
          <span className="font-semibold tabular-nums">
            Your score {fmt(r.total_after_penalty)} / {fmt(r.max_total)}
          </span>
        </li>
      </ol>
    </section>
  )
}
