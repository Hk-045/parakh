import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Download, ImageIcon, Loader2, Plus, X } from 'lucide-react'
import { ApiError, api, apiBlob, downloadText } from '@/lib/api'
import { TYPE_LABEL } from '@/lib/assignments'
import { dueLabel, formatWhen, penaltyNow, withMime, type QuickCheck, type Receipt, type StudentAssignment, type SubmitResult } from '@/lib/student'
import { goToFirstProblem } from '@/lib/goToProblem'
import { clearSubmittedSqlDraft, hasSqlDraft, readSqlDraft, sameAnswers, writeSqlDraft } from '@/lib/sqlDraft'
import { useAuth } from '@/auth/AuthProvider'
import PageHeader from '@/components/PageHeader'
import StatusBadge from '@/components/StatusBadge'
import EmptyState from '@/components/EmptyState'
import { PageSkeleton } from '@/components/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import StableInput from '@/components/StableInput'
import StableTextarea, { flushStableTextareas } from '@/components/StableTextarea'
import { Label } from '@/components/ui/label'
import QuickChecks from './submit/QuickChecks'
import ConfirmDialog from '@/components/ConfirmDialog'
import { withoutOwnNumber } from '@/lib/questionText'
import { asksForFormulas, tooBigText, uploadGuidance } from '@/lib/uploadText'
import { blankConfirmText, blankLabels } from '@/lib/sqlBlank'
import FilePicker from './submit/FilePicker'
import SqlAnswers from './submit/SqlAnswers'
import { reviewClosedText, reviewWindowOpen } from '@/lib/studentWords'
import { studentStatus } from '@/lib/studentStatus'

const shortCohort = (name: string) => name.split(/\s+[–-]\s+/)[0]

/** Student: one assignment and its submit form (design/Submit). /student/assignments/:id */
const CLOUD_LINK = /^\s*https?:\/\/([a-z0-9-]+\.)*(drive\.google\.com|docs\.google\.com|onedrive\.live\.com|1drv\.ms|sharepoint\.com|dropbox\.com)\//i

export default function StudentAssignmentPage() {
  const { id } = useParams()
  const { me } = useAuth()
  const studentId = me?.profile.id
  const q = useQuery({
    queryKey: ['student', 'assignment', studentId, id],
    queryFn: () => api<StudentAssignment>(`/student/assignments/${id}`),
  })
  const back = (
    <Link to="/student" className="text-meta mb-4 inline-flex items-center gap-1 font-medium hover:text-foreground">
      <ArrowLeft className="size-4" /> My assignments
    </Link>
  )
  if (q.isPending) return <PageSkeleton />
  if (q.isError) {
    const forbidden = q.error instanceof ApiError && (q.error.status === 403 || q.error.status === 404)
    return (
      <>
        <PageHeader title="Assignment" />
        {back}
        <EmptyState
          title={forbidden ? "This assignment isn't available" : "Couldn't load this assignment"}
          description={q.error.message}
          action={!forbidden && <Button variant="outline" onClick={() => q.refetch()}>Try again</Button>}
        />
      </>
    )
  }
  // Round 13 #1: one view per student and assignment. A new identity or another assignment mounts a fresh view, so
  // answers never carry over (not even for one frame) and a pending save keeps its own owner.
  if (!studentId) return <PageSkeleton />
  return <AssignmentView key={`${studentId}:${q.data.id}`} a={q.data} back={back} studentId={studentId} />
}


function AssignmentView({ a, back, studentId }: { a: StudentAssignment; back: React.ReactNode; studentId: string }) {
  const offset = useMemo(() => new Date(a.server_time).getTime() - Date.now(), [a.server_time])
  const now = Date.now() + offset
  const due = dueLabel(a.deadline, now)
  const sql = a.submission_type === 'sql'
  const latest = a.submissions.find((s) => s.is_latest)
  const subtitle = [a.cohorts.map((c) => shortCohort(c.name)).join(', '), TYPE_LABEL[a.submission_type], `${a.total_marks} marks`].join(' · ')
  const [sqlAnswers, setSqlAnswers, markSqlSubmitted, prefillSql] = useSqlDraft(studentId, a.id, a.questions.length)
  // Resubmitting a SQL assignment starts from the answers last submitted (read from the server for this student).
  const [startedEmpty] = useState(() => !hasSqlDraft(studentId, a.id))
  const lastSent = useQuery({
    queryKey: ['student', 'receipt', studentId, latest?.id],
    queryFn: () => api<Receipt>(`/student/submissions/${latest!.id}`),
    enabled: sql && startedEmpty && !a.closed && !!latest,
    staleTime: 60_000,
  })
  useEffect(() => {
    const got = lastSent.data?.sql_answers
    if (got) prefillSql(a.questions.map((q) => got.find((x) => x.label === q.label)?.query ?? ''))
  }, [lastSent.data, a.questions, prefillSql])

  return (
    <>
      <PageHeader
        title={a.title}
        subtitle={subtitle}
        actions={<StatusBadge label={a.closed ? 'Closed' : due.text} tone={a.closed ? 'neutral' : due.tone} className="h-8 rounded-lg px-3 text-[13px] font-semibold" />}
      />
      {back}
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(340px,2fr)] lg:items-start">
        <div className="flex min-w-0 flex-col gap-4">
          <TaskCard a={a} />
          {sql && a.tables.length > 0 && <TablesCard a={a} />}
          {sql ? (
            <section className="rounded-xl border bg-card" aria-labelledby="answers">
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-4 py-3.5 sm:px-5">
                <h2 id="answers" className="text-[15px] font-semibold">
                  Your answers
                </h2>
                <span className="text-meta">One query per question · saved on this device as you type</span>
              </div>
              <SqlAnswers assignmentId={a.id} questions={a.questions} answers={sqlAnswers} onChange={setSqlAnswers} disabled={a.closed} />
            </section>
          ) : (
            a.questions.length > 0 && (
              <section className="rounded-xl border bg-card">
                <h2 className="border-b px-4 py-3.5 text-[15px] font-semibold sm:px-5">What to do</h2>
                <ol className="flex flex-col divide-y">
                  {a.questions.map((q) => (
                    <li key={q.label} className="flex gap-2 px-4 py-3 sm:px-5">
                      <span className="w-7 shrink-0 font-semibold tabular-nums">{q.label}</span>
                      <span className="leading-relaxed">{withoutOwnNumber(q.label, q.prompt)}</span>
                    </li>
                  ))}
                </ol>
              </section>
            )
          )}
          <RubricCard a={a} />
        </div>
        <div className="lg:sticky lg:top-6">
          <SubmitPanel a={a} now={now} latest={latest} sqlAnswers={sqlAnswers} onSqlSubmitted={markSqlSubmitted} />
        </div>
      </div>
    </>
  )
}

/**
 * SQL answers autosave to this device, so a refresh never loses work. Each box owns its text (see
 * SqlAnswers); here one answer changes at a time with a functional update, and the save to
 * localStorage is debounced (800 ms) and flushed when the page closes.
 * Round 13 #1 (P0): the draft belongs to one student and one assignment (lib/sqlDraft). The owner is fixed when the
 * view mounts (the view is keyed by student + assignment), so a pending save of student A can only ever write A's
 * draft, even if B signs in before the debounce fires.
 */
function useSqlDraft(studentId: string, id: string, n: number): [string[], (i: number, v: string) => void, (submitted: string[]) => void, (values: string[]) => void] {
  const [answers, setAnswers] = useState<string[]>(() => readSqlDraft(studentId, id, n))
  // Round 2 P0: the ref is written by set() itself, never from a render (a render can run before a pending
  // update and would put an older list back).
  const latest = useRef(answers)
  const submitted = useRef<string[] | null>(null)
  const gone = useRef(false)
  const save = useCallback(() => {
    // After a successful submit the submitted answers are not a draft any more (Round 13 #1); anything typed after
    // that is, and is kept.
    if (submitted.current && sameAnswers(latest.current, submitted.current)) {
      clearSubmittedSqlDraft(studentId, id, submitted.current)
      return
    }
    writeSqlDraft(studentId, id, latest.current)
  }, [studentId, id])
  useEffect(() => {
    const t = setTimeout(save, 800)
    return () => clearTimeout(t)
  }, [save, answers])
  useEffect(() => {
    gone.current = false
    // Flush on leaving the page or the route, so the last 800 ms of typing is never lost.
    window.addEventListener('beforeunload', save)
    return () => {
      window.removeEventListener('beforeunload', save)
      save()
      gone.current = true
    }
  }, [save])
  const set = useCallback(
    (i: number, v: string) => {
      latest.current = latest.current.map((x, j) => (j === i ? v : x))
      // A box's last keystrokes can arrive after the view has unmounted: save them straight to the same owner.
      if (gone.current) save()
      else setAnswers(latest.current)
    },
    [save],
  )
  const markSubmitted = useCallback(
    (sent: string[]) => {
      submitted.current = sent
      clearSubmittedSqlDraft(studentId, id, sent)
    },
    [studentId, id],
  )
  /** Resubmitting: start from the latest submitted answers, only while every box is still empty (never over a draft). */
  const prefill = useCallback((values: string[]) => {
    if (latest.current.some((x) => x.trim() !== '') || !values.some((x) => x.trim() !== '')) return
    latest.current = Array.from({ length: latest.current.length }, (_, i) => values[i] ?? '')
    // Starting point only: it is not a draft until the student edits it.
    submitted.current = latest.current
    setAnswers(latest.current)
  }, [])
  return [answers, set, markSubmitted, prefill]
}

function TaskCard({ a }: { a: StudentAssignment }) {
  const [opening, setOpening] = useState(false)
  async function questionFile() {
    const tab = window.open('about:blank', '_blank')
    if (tab) tab.opener = null
    setOpening(true)
    try {
      const r = await api<{ url: string }>(`/student/assignments/${a.id}/question-file`)
      if (tab) tab.location.href = r.url
      else window.location.href = r.url
    } catch (e) {
      tab?.close()
      toast.error((e as Error).message)
    } finally {
      setOpening(false)
    }
  }
  async function sampleData() {
    try {
      const r = await api<{ filename: string; sql: string }>(`/student/assignments/${a.id}/sample-data`)
      downloadText(r.filename, r.sql, 'application/sql')
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  async function dataset() {
    try {
      const blob = await apiBlob(`/student/assignments/${a.id}/dataset`)
      downloadText(a.dataset ?? 'dataset.xlsx', blob)
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const isPdf = a.question_file?.mime === 'application/pdf'
  return (
    <section className="flex flex-col gap-2.5 rounded-xl border bg-card px-4 py-4 sm:px-5">
      <h2 className="text-[15px] font-semibold">Your task</h2>
      <p className="leading-relaxed whitespace-pre-line text-[#34403A]">{a.problem_statement}</p>
      {a.type_notes && <p className="text-meta leading-relaxed whitespace-pre-line">{a.type_notes}</p>}
      {(a.question_file || a.submission_type === 'sql' || a.dataset) && (
        <div className="flex flex-wrap gap-x-5 gap-y-2 pt-1">
          {a.question_file && (
            <button type="button" onClick={questionFile} disabled={opening} className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-primary hover:underline disabled:opacity-60">
              {opening ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
              {isPdf ? 'Download question PDF' : 'Download question file'}
            </button>
          )}
          {a.submission_type === 'sql' && (
            <button type="button" onClick={sampleData} className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-primary hover:underline">
              <Download className="size-3.5" /> Download sample data (.sql)
            </button>
          )}
          {a.dataset && (
            // Round 12D #20: a long file name wraps on a phone instead of pushing the page sideways.
            <button type="button" onClick={dataset} className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 text-left text-[13px] font-semibold text-primary [overflow-wrap:anywhere] hover:underline">
              <Download className="size-3.5 shrink-0" /> Download dataset ({a.dataset})
              {a.dataset_info && (
                <span className="font-normal text-muted-foreground tabular-nums">
                  · {a.dataset_info.rows} rows{a.dataset_info.dates ? ` · ${a.dataset_info.dates}` : ''}
                </span>
              )}
            </button>
          )}
        </div>
      )}
    </section>
  )
}

function TablesCard({ a }: { a: StudentAssignment }) {
  return (
    <section className="rounded-xl border bg-card">
      <div className="flex items-baseline justify-between gap-2 border-b px-4 py-3.5 sm:px-5">
        <h2 className="text-[15px] font-semibold">Tables</h2>
        <span className="text-meta">SQLite</span>
      </div>
      <div className="grid gap-3 p-4 sm:grid-cols-2 sm:px-5">
        {a.tables.map((t) => (
          <div key={t.name} className="rounded-lg border">
            <div className="border-b bg-muted/50 px-3 py-1.5 font-mono text-[13px] font-semibold">{t.name}</div>
            <ul className="px-3 py-1.5">
              {t.columns.map((c) => (
                <li key={c.name} className="flex justify-between gap-3 py-0.5 font-mono text-[12.5px]">
                  <span>{c.name}</span>
                  <span className="text-muted-foreground">{c.type}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  )
}

function RubricCard({ a }: { a: StudentAssignment }) {
  if (a.rubric.length === 0) return null
  return (
    <section className="rounded-xl border bg-card">
      <div className="flex justify-between border-b px-4 py-3.5 sm:px-5">
        <h2 className="text-[15px] font-semibold">How you'll be marked</h2>
        <span className="text-meta tabular-nums">{a.total_marks} marks</span>
      </div>
      <ul className="divide-y">
        {a.rubric.map((c) => (
          <li key={c.id} className="flex justify-between gap-3 px-4 py-3 sm:px-5">
            <div>
              <div className="font-semibold">{c.name}</div>
              {c.description && <div className="text-meta">{c.description}</div>}
            </div>
            <span className="font-semibold tabular-nums">{c.max_marks}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

// ---------------------------------------------------------------------------
// Submit panel
// ---------------------------------------------------------------------------
function SubmitPanel({
  a,
  now,
  latest,
  sqlAnswers,
  onSqlSubmitted,
}: {
  a: StudentAssignment
  now: number
  latest?: StudentAssignment['submissions'][number]
  sqlAnswers: string[]
  onSqlSubmitted: (submitted: string[]) => void
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const type = a.submission_type
  const [files, setFiles] = useState<File[]>([])
  const [githubUrl, setGithubUrl] = useState('')
  const [deployedUrl, setDeployedUrl] = useState('')
  const [insights, setInsights] = useState('')
  const [pasted, setPasted] = useState('')
  const genai = type === 'github' && a.domain === 'GenAI'
  const [pairs, setPairs] = useState<PairDraft[]>(threePairs)
  // Round 12D #5: optional, the PDF the student tested their RAG app with (sent after the screenshots).
  const [testPdf, setTestPdf] = useState<File | null>(null)
  const [checks, setChecks] = useState<QuickCheck[] | null>(null)
  const [checking, setChecking] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const checkSeq = useRef(0)

  const past = now > new Date(a.deadline).getTime()
  const penalty = penaltyNow(a, now)
  const history = a.submissions.filter((s) => !s.is_latest)
  const latestStatus = latest ? studentStatus({ status: latest.status, is_latest: true, release_at: latest.release_at, is_late: latest.is_late }) : null
  // Round 12D #1: the backend drops a scheduled release when a newer submission arrives (releaseDue: "the student
  // has submitted again"), and the new one is checked and reviewed from the start. Say so before the student submits.
  const scheduledAt = latestStatus?.key === 'scheduled' ? latest!.release_at! : null

  const buildForm = useCallback(() => {
    const fd = new FormData()
    if (type === 'sql') fd.append('sql_answers', JSON.stringify(sqlAnswers))
    if (type === 'github') {
      fd.append('github_url', githubUrl.trim())
      if (deployedUrl.trim()) fd.append('deployed_url', deployedUrl.trim())
    }
    if (genai) {
      // Screenshots go in files[]; each pair points at its screenshot by index.
      const used = pairs.filter((p) => p.input.trim() || p.output.trim() || p.image)
      let img = 0
      const out = used.map((p) => ({ input: p.input, output: p.output || undefined, image_index: p.image ? img++ : undefined }))
      fd.append('sample_outputs', JSON.stringify(out))
      for (const p of used) if (p.image) fd.append('files', p.image)
      if (testPdf) fd.append('files', testPdf)
    }
    if (type === 'dashboard') fd.append('insights_text', insights)
    if (type === 'code' && pasted.trim()) fd.append('text_answer', pasted)
    for (const f of files) fd.append('files', f)
    return fd
  }, [type, genai, sqlAnswers, githubUrl, deployedUrl, insights, pasted, files, pairs, testPdf])

  // Audit P1-12: a file over its limit is refused the moment it is picked (the server refuses it too).
  const tooBig = files
    .map((f) => {
      const ext = f.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? ''
      const max = a.accepts.max_bytes?.[ext]
      // Round 14 B9: what to do depends on the file (a ZIP is not a notebook).
      return max && f.size > max ? tooBigText(f.name, f.size, max) : null
    })
    .filter((t): t is string => !!t)
  const sizeChecks: QuickCheck[] = tooBig.map((text) => ({ level: 'error', text }))

  /** Runs the server's quick checks on the current inputs; returns them (null if they could not run). */
  const runChecks = useCallback(async (): Promise<QuickCheck[] | null> => {
    const seq = ++checkSeq.current
    if (tooBig.length) {
      setChecks(null)
      setChecking(false)
      return sizeChecks
    }
    setChecking(true)
    try {
      // Round 2 P2: a check that hangs never keeps the button locked: after 20 s it counts as "couldn't run".
      const r = await Promise.race([
        api<{ ok: boolean; checks: QuickCheck[] }>(`/student/assignments/${a.id}/check`, { method: 'POST', body: buildForm() }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 20_000)),
      ])
      if (seq === checkSeq.current) setChecks(r.checks)
      return r.checks
    } catch (e) {
      // Keep a visible state: an error the server explains (e.g. 413 too big) blocks like any other.
      const failed: QuickCheck[] | null = e instanceof ApiError && e.status >= 400 && e.status < 500 ? [{ level: 'error', text: e.message }] : null
      // Our failure (network, 5xx, timeout) is a warning, never a block: the student can still submit.
      const couldNot: QuickCheck[] = [{ level: 'warning', text: "Quick checks couldn't run right now. You can still submit; your work is checked in full after submission." }]
      if (seq === checkSeq.current) setChecks(failed ?? couldNot)
      return failed
    } finally {
      if (seq === checkSeq.current) setChecking(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.id, buildForm, tooBig.join('|')])

  // Audit P1-10: checks always describe the current inputs. Every change re-runs them (debounced), so a warning
  // such as "add your key insights" or "add 3 samples" goes away as soon as it is fixed.
  // Round 12D #17: a Google Drive / OneDrive / Dropbox link is checked too, so the student is told what to paste instead.
  const hasInputNow =
    type === 'sql' ? sqlAnswers.some((x) => x.trim()) : type === 'github' ? /github\.com\/[^/\s]+\/[^/\s]+/i.test(githubUrl) || CLOUD_LINK.test(githubUrl) : type === 'code' ? files.length > 0 || !!pasted.trim() : files.length > 0
  useEffect(() => {
    if (!hasInputNow) {
      checkSeq.current++
      setChecks(null)
      setChecking(false)
      return
    }
    // Final audit P2: the old result goes at once and "Checking…" shows until the new one is back
    // (no stale error for the seconds the debounce and the request take).
    checkSeq.current++
    setChecks(null)
    setChecking(true)
    const t = setTimeout(() => void runChecks(), files.length && !checks ? 0 : 700)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildForm, hasInputNow])

  // Final audit P2: after the deadline, replacing an on-time submission with a late one needs a clear yes.
  const onTime = a.submissions.find((x) => x.is_latest && !x.is_late)
  const [confirmLate, setConfirmLate] = useState(false)
  // Round 6 P0: hand the last keystrokes of every box up first, then run the submit of the render that has them.
  const submitNow = useRef<() => void>(() => undefined)
  // Round 12D: a double click lands twice in the same render, where `submitting` is still false for both; refs
  // change at once, so the second click is dropped (one request, one receipt).
  const clicking = useRef(false)
  const sending = useRef(false)
  async function submit() {
    if (submitting || clicking.current || sending.current) return
    clicking.current = true
    try {
      await flushStableTextareas()
      submitNow.current()
    } finally {
      clicking.current = false
    }
  }
  const [confirmScheduled, setConfirmScheduled] = useState(false)
  // Round 14 A5: blank SQL questions are allowed after one confirm (Go back / Submit anyway), which also carries
  // the resubmit warning, so the student sees one dialog, not two.
  const blanks = type === 'sql' ? blankLabels(a.questions.map((q) => q.label), sqlAnswers) : []
  const [confirmBlank, setConfirmBlank] = useState(false)
  const lateReplace = past && penalty.pct > 0 && onTime && !a.resubmit_request
  submitNow.current = () => {
    if (submitting) return
    if (blanks.length) {
      setConfirmBlank(true)
      return
    }
    if (scheduledAt) {
      setConfirmScheduled(true)
      return
    }
    if (past && penalty.pct > 0 && onTime && !a.resubmit_request) {
      setConfirmLate(true)
      return
    }
    void send()
  }

  async function send() {
    if (submitting || sending.current) return
    sending.current = true
    setSubmitting(true)
    try {
      // Audit P1-11: one click runs the checks on what is on screen now, then submits if nothing blocks.
      const fresh = await runChecks()
      if (fresh?.some((c) => c.level === 'error')) {
        toast.error('Fix the items marked in red, then submit.')
        return
      }
      const sentSql = sqlAnswers
      const r = await api<SubmitResult>(`/student/assignments/${a.id}/submissions`, { method: 'POST', body: buildForm() })
      // Round 13 #1: the submitted answers stop being a draft; a failed submit (catch below) keeps the draft.
      if (type === 'sql') onSqlSubmitted(sentSql)
      toast.success(`Submitted · Receipt #${r.receipt_code}`)
      await queryClient.invalidateQueries({ queryKey: ['student'] })
      navigate(`/student/submissions/${r.id}`)
    } catch (e) {
      if (e instanceof ApiError && Array.isArray(e.body.checks)) setChecks(e.body.checks as QuickCheck[])
      toast.error((e as Error).message, { duration: 8000 })
    } finally {
      sending.current = false
      setSubmitting(false)
    }
  }

  const guidance = uploadGuidance(type, a.accepts, { genai, asksFormulas: asksForFormulas(`${a.problem_statement}\n${a.type_notes ?? ''}\n${a.questions.map((q) => q.prompt).join('\n')}`) })
  const hasInput =
    type === 'sql' ? sqlAnswers.some((s) => s.trim()) : type === 'github' ? !!githubUrl.trim() : type === 'code' ? files.length > 0 || !!pasted.trim() : files.length > 0
  const shown = tooBig.length ? sizeChecks : checks
  const problemCount = (shown ?? []).filter((c) => c.level === 'error').length
  const blocked = shown?.some((c) => c.level === 'error') ?? false

  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card px-4 py-5 sm:px-5" aria-labelledby="submit-work">
      <h2 id="submit-work" className="text-[15px] font-semibold">
        Submit your work
      </h2>

      {latest && (
        <div className="flex flex-col gap-1 rounded-[10px] border bg-background px-4 py-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            {/* Round 12D #1: the same words as the home row and the receipt (one resolver). */}
            <StatusBadge label={latestStatus!.label.replace(/ · Late$/, '')} tone={latestStatus!.key === 'released' ? 'success' : latestStatus!.key === 'manual' ? 'error' : 'neutral'} className="h-auto min-h-[22px] py-0.5 whitespace-normal" />
            {latest.is_late && <StatusBadge label={`Late · −${latest.late_penalty_pct}%`} tone="warning" />}
            <span className="font-semibold">Receipt #{latest.receipt_code}</span>
          </div>
          {latest.status === 'released' ? (
            // The next step comes from the status: the result is out, so look at it (and raise a concern while the window is open).
            <span className="text-meta">
              Result released ·{' '}
              <Link to={`/student/submissions/${latest.id}`} className="font-semibold text-primary">
                View result →
              </Link>
              {/* Round 12C: when the window has closed, the line under the form says so (once). */}
              {latest.concerns_close_at && reviewWindowOpen(latest.concerns_close_at, now) && ` · You can ask for a review until ${formatWhen(latest.concerns_close_at)}`}
            </span>
          ) : (
            <>
              <span className="text-meta" data-testid="latest-status-line">
                {latestStatus!.line} Submitted {formatWhen(latest.submitted_at)}.
              </span>
              <Link to={`/student/submissions/${latest.id}`} className="text-[13px] font-semibold text-primary">
                View receipt →
              </Link>
            </>
          )}
        </div>
      )}

      {a.resubmit_request && (
        <p className="rounded-lg bg-status-warning-bg px-3 py-2.5 text-sm text-status-warning-fg" role="status">
          <span className="font-semibold">Your faculty asked you to submit again:</span> {a.resubmit_request.reason} Your submission window is open
          {past ? ' even though the deadline has passed' : ''}, and it won't count as late.
        </p>
      )}

      {latest?.status === 'released' ? (
        // Round 12B #9: the server refuses a resubmission after release too.
        // Round 12C: "Ask for review" only while the review window is open.
        latest.concerns_close_at && !reviewWindowOpen(latest.concerns_close_at, now) ? (
          <p className="text-meta" data-testid="resubmit-closed">
            {reviewClosedText(latest.concerns_close_at)}
          </p>
        ) : (
          <p className="text-meta" data-testid="resubmit-closed">
            Your result has been released, so resubmission is closed. Think something's wrong?{' '}
            <Link to={`/student/submissions/${latest.id}`} className="font-semibold text-primary underline-offset-2 hover:underline">
              Ask for review
            </Link>
            .
          </p>
        )
      ) : a.closed ? (
        <p className="rounded-lg bg-status-neutral-bg px-3 py-2.5 text-sm text-status-neutral-fg">
          The deadline was {formatWhen(a.deadline)}, and this assignment doesn't accept late work.
        </p>
      ) : (
        <>
          {/* Round 14 B8: one line on what to upload, above the picker or link box (formats from the assignment's own rules). */}
          {guidance && (
            <p className="text-[13px] leading-relaxed" data-testid="upload-guidance">
              {guidance}
            </p>
          )}
          {type === 'github' ? (
            <div className="flex flex-col gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="gh-url">GitHub repository link</Label>
                {/* Round 6 P0: uncontrolled, so a re-render (quick checks) can never drop a typed character. */}
                <StableInput id="gh-url" inputMode="url" placeholder="https://github.com/your-name/your-project" value={githubUrl} onValue={setGithubUrl} />

              </div>
              <div className="space-y-1.5">
                <Label htmlFor="gh-deployed">
                  Deployed link <span className="font-normal text-muted-foreground">(optional)</span>
                </Label>
                <StableInput id="gh-deployed" inputMode="url" placeholder="https://your-app.example.com" value={deployedUrl} onValue={setDeployedUrl} />
                <p className="text-meta">Checked after you submit: we confirm it responds. Only public http(s) links are opened.</p>
              </div>
              {genai && <SamplePairs pairs={pairs} onChange={setPairs} disabled={submitting} />}
              {genai && <TestedPdf file={testPdf} onChange={setTestPdf} disabled={submitting} />}
            </div>
          ) : type !== 'sql' ? (
            <FilePicker files={files} onChange={setFiles} exts={a.accepts.exts} maxFiles={a.accepts.maxFiles} label={a.accepts.label} disabled={submitting} hideLabel={!!guidance} />
          ) : null}

          {type === 'dashboard' && (
            <div className="space-y-1.5">
              <Label htmlFor="insights">
                Key insights{' '}
                <span className="font-normal text-muted-foreground">
                  {/* Round 5 P1-7: optional to submit, but the rubric marks it */}
                  {(() => {
                    const c = a.rubric.find((r) => /insight/i.test(r.name))
                    return c ? `(optional to submit · the ${c.name} skill is worth ${c.max_marks} marks)` : '(optional)'
                  })()}
                </span>
              </Label>
              <StableTextarea id="insights" rows={4} value={insights} onValue={setInsights} placeholder="What does the dashboard show? Three findings backed by numbers." />
            </div>
          )}
          {type === 'code' && (
            // Round 13 #8: static guidance only (no scanner at upload); masking still happens before the AI reads it.
            <p className="text-meta" data-testid="code-secrets-hint">Remove API keys, passwords and private configuration files before submitting.</p>
          )}
          {type === 'code' && (
            <div className="space-y-1.5">
              <Label htmlFor="pasted">
                Or paste your code <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <StableTextarea id="pasted" rows={5} value={pasted} onValue={setPasted} spellCheck={false} className="font-mono text-[13px]" />
            </div>
          )}

          {past && penalty.pct > 0 && !a.resubmit_request && (
            <p className="rounded-lg bg-status-warning-bg px-3 py-2.5 text-sm text-status-warning-fg">
              The deadline has passed. Submitting now counts as late: −{penalty.pct}% ({penalty.days} {penalty.days === 1 ? 'day' : 'days'} late).
            </p>
          )}

          {/* Sticky so the main action stays on screen on short laptops and long forms (GenAI samples, insights). */}
          {/* The checks ride in the sticky bar, so the button can never cover a warning (audit P1-10). */}
          {scheduledAt && (
            <p className="rounded-lg bg-status-warning-bg px-3 py-2.5 text-sm text-status-warning-fg" data-testid="scheduled-resubmit-warning">
              Your work has been reviewed and its result opens on {formatWhen(scheduledAt)}. If you submit again, that reviewed result is cancelled and your new
              submission is checked and reviewed from the start.
            </p>
          )}
          <ConfirmDialog
            open={confirmScheduled}
            onOpenChange={setConfirmScheduled}
            title="Cancel your reviewed result?"
            description={`Your faculty has already reviewed receipt #${latest?.receipt_code ?? ''}. Submitting again cancels that result; the new submission is checked and reviewed from the start.`}
            confirmLabel="Submit again"
            cancelFirst
            onConfirm={async () => {
              setConfirmScheduled(false)
              if (past && penalty.pct > 0 && onTime && !a.resubmit_request) setConfirmLate(true)
              else await send()
            }}
          />
          <ConfirmDialog
            open={confirmBlank}
            onOpenChange={setConfirmBlank}
            title="Submit with blank questions?"
            description={blankConfirmText(blanks, { scheduledReceipt: scheduledAt ? latest?.receipt_code ?? '' : null, lateReplace: lateReplace ? { receipt: onTime?.receipt_code ?? '', pct: penalty.pct } : null })}
            confirmLabel="Submit anyway"
            cancelLabel="Go back"
            cancelFirst
            onConfirm={send}
          />
          <ConfirmDialog
            open={confirmLate}
            onOpenChange={setConfirmLate}
            title="Replace your on-time submission?"
            description={`Your on-time submission #${onTime?.receipt_code ?? ''} will be replaced by a late one (−${penalty.pct}%). Continue?`}
            confirmLabel="Submit late"
            cancelFirst
            onConfirm={send}
          />
          {/* Round 12D #17: the checks are part of the page (no box with its own scroll), and the bar below holds only
              the button, sticky on screens tall enough for it, so on a short laptop nothing is covered. */}
          {(shown || checking) && (
            <div id="quick-checks">
              <QuickChecks checks={shown} checking={checking && !submitting} />
            </div>
          )}
          <div className="z-10 -mx-1 flex flex-col gap-2 border-t bg-card px-1 pt-3 pb-2 [@media(min-height:700px)]:sticky [@media(min-height:700px)]:bottom-0">
            {problemCount > 0 && (
              <a
                href="#quick-checks"
                className="text-[13px] font-medium text-status-error-fg hover:underline"
                onClick={(e) => {
                  // Round 13.3: to the first problem's field (scrolled into view, focused), not just the list.
                  if (goToFirstProblem(document, (shown ?? []).filter((c) => c.level === 'error'))) e.preventDefault()
                }}
              >
                {problemCount} {problemCount === 1 ? 'item' : 'items'} to fix in the checks above
              </a>
            )}
            {/* Round 2 P2: no submit while the quick checks are still running; if they fail or time out, a warning shows and submit opens. */}
            <Button type="button" size="lg" className="h-11 w-full text-[15px] font-semibold" onClick={() => {
                // Round 13.3: while a check blocks it, the button looks disabled but takes the student to the problem.
                if (blocked) goToFirstProblem(document, (shown ?? []).filter((c) => c.level === 'error'))
                else void submit()
              }}
              disabled={!hasInput || submitting || checking}
              aria-disabled={blocked || undefined}
              data-blocked={blocked || undefined}
              title={blocked ? 'Fix the items above first' : undefined}
              style={blocked ? { opacity: 0.5 } : undefined}
            >
              {(submitting || checking) && <Loader2 className="size-4 animate-spin" />}
              {submitting ? 'Submitting…' : checking ? 'Checking your work…' : latest ? 'Submit again' : 'Submit for evaluation'}
            </Button>
          </div>
          <p className="text-meta leading-relaxed">
            {latest
              ? `This replaces receipt #${latest.receipt_code}; only your latest submission is evaluated. `
              : past
                ? 'Only your latest submission is evaluated. '
                : 'You can resubmit until the deadline; only your latest submission is evaluated. '}
            {a.resubmit_request
              ? ''
              : a.late_policy === 'hard'
              ? 'Late work is not accepted.'
              : a.late_penalty_pct_per_day > 0
                ? `After the deadline, late work loses ${a.late_penalty_pct_per_day}% per day.`
                : 'Late work is accepted without a penalty.'}
          </p>
        </>
      )}

      {history.length > 0 && (
        <div className="flex flex-col gap-1 border-t pt-3">
          <span className="text-[13px] font-semibold">Earlier submissions</span>
          {history.map((h) => (
            <Link key={h.id} to={`/student/submissions/${h.id}`} className="text-meta flex justify-between gap-2 hover:text-foreground">
              <span>#{h.receipt_code}</span>
              <span>{formatWhen(h.submitted_at)}</span>
            </Link>
          ))}
        </div>
      )}
    </section>
  )
}

/**
 * Round 12D #5: optional. Without the PDF the student tested with, nobody can check whether the sample answers are
 * right; with it, the samples are checked against it. Same file checks as any PDF upload (type, size).
 */
function TestedPdf({ file, onChange, disabled }: { file: File | null; onChange: (f: File | null) => void; disabled: boolean }) {
  return (
    <div className="space-y-1.5">
      <span className="text-sm font-medium" id="tested-pdf-label">
        PDF you tested with <span className="font-normal text-muted-foreground">(optional)</span>
      </span>
      {/* Round 14 B8: why it helps is said once, in the guidance line at the top of the panel. */}
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border bg-card px-3 py-1.5 text-[13px] font-medium text-primary hover:bg-muted">
          <Plus className="size-4" aria-hidden />
          {file ? 'Change PDF' : 'Attach the PDF'}
          <input
            type="file"
            accept=".pdf,application/pdf"
            className="sr-only"
            aria-labelledby="tested-pdf-label"
            disabled={disabled}
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) onChange(withMime(f))
            }}
          />
        </label>
        {file && (
          <span className="text-meta flex items-center gap-1">
            {file.name}
            <button type="button" className="rounded p-0.5 hover:bg-muted" onClick={() => onChange(null)} aria-label="Remove the PDF">
              <X className="size-3.5" />
            </button>
          </span>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// GenAI: 3 sample inputs with the app's output (text or a screenshot)
// ---------------------------------------------------------------------------
interface PairDraft {
  input: string
  output: string
  image: File | null
}
const emptyPair = (): PairDraft => ({ input: '', output: '', image: null })

/** GenAI repos are asked for 3 samples (server SAMPLE_PAIRS); the form starts with all 3 slots. */
const SAMPLE_PAIRS = 3
const threePairs = () => Array.from({ length: SAMPLE_PAIRS }, emptyPair)

function SamplePairs({ pairs, onChange, disabled }: { pairs: PairDraft[]; onChange: React.Dispatch<React.SetStateAction<PairDraft[]>>; disabled: boolean }) {
  // Functional update: two boxes flushed in the same tick (submit) must not overwrite each other.
  const set = (i: number, patch: Partial<PairDraft>) => onChange((prev) => prev.map((p, k) => (k === i ? { ...p, ...patch } : p)))
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 text-sm font-medium">Sample inputs and outputs</legend>
      <p className="text-meta -mt-1">Add 3 things you asked your app and what it answered. Paste the answer or attach a screenshot. These 3 are marked; examples only in your README don't count.</p>
      {pairs.map((p, i) => (
        <div key={i} className="flex flex-col gap-2 rounded-[10px] border bg-background p-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold">Sample {i + 1}</span>
            {pairs.length > 1 && (
              <Button type="button" variant="ghost" size="sm" onClick={() => onChange(pairs.filter((_, k) => k !== i))} disabled={disabled} aria-label={`Remove sample ${i + 1}`}>
                <X className="size-3.5" />
              </Button>
            )}
          </div>
          <Label htmlFor={`pair-in-${i}`} className="text-[13px]">
            Input
          </Label>
          <StableTextarea id={`pair-in-${i}`} rows={2} value={p.input} onValue={(v) => set(i, { input: v })} placeholder="What you asked the app" disabled={disabled} />
          <Label htmlFor={`pair-out-${i}`} className="text-[13px]">
            Output
          </Label>
          <StableTextarea id={`pair-out-${i}`} rows={2} value={p.output} onValue={(v) => set(i, { output: v })} placeholder="What the app answered" disabled={disabled} />
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[13px] font-medium text-primary">
              <ImageIcon className="size-4" />
              {p.image ? 'Change screenshot' : 'Attach a screenshot'}
              <input
                type="file"
                accept=".png,.jpg,.jpeg,image/png,image/jpeg"
                className="sr-only"
                disabled={disabled}
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) set(i, { image: withMime(f) })
                }}
              />
            </label>
            {p.image && (
              <span className="text-meta flex items-center gap-1">
                {p.image.name}
                <button type="button" className="rounded p-0.5 hover:bg-muted" onClick={() => set(i, { image: null })} aria-label="Remove screenshot">
                  <X className="size-3.5" />
                </button>
              </span>
            )}
          </div>
        </div>
      ))}
      {pairs.length < SAMPLE_PAIRS && (
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => onChange([...pairs, emptyPair()])} disabled={disabled}>
          <Plus className="size-4" />
          Add a sample
        </Button>
      )}
    </fieldset>
  )
}
