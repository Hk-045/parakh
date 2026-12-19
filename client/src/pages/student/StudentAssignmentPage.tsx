import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Download, ImageIcon, Loader2, Plus, ShieldCheck, X } from 'lucide-react'
import { ApiError, api, apiBlob, downloadText } from '@/lib/api'
import { TYPE_LABEL } from '@/lib/assignments'
import { MANUAL_REVIEW_TEXT, dueLabel, formatWhen, penaltyNow, withMime, type QuickCheck, type StudentAssignment, type SubmitResult } from '@/lib/student'
import PageHeader from '@/components/PageHeader'
import StatusBadge from '@/components/StatusBadge'
import EmptyState from '@/components/EmptyState'
import { PageSkeleton } from '@/components/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import QuickChecks from './submit/QuickChecks'
import FilePicker from './submit/FilePicker'
import SqlAnswers from './submit/SqlAnswers'

const shortCohort = (name: string) => name.split(/\s+[–-]\s+/)[0]

/** Student: one assignment and its submit form (design/Submit). /student/assignments/:id */
export default function StudentAssignmentPage() {
  const { id } = useParams()
  const q = useQuery({
    queryKey: ['student', 'assignment', id],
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
  return <AssignmentView a={q.data} back={back} />
}

type SampleKind = 'good' | 'mistakes' | 'screenshot'
const SAMPLE_LABEL: Record<SampleKind, string> = { good: 'Good answer', mistakes: 'Answer with mistakes', screenshot: 'Screenshot (PNG)' }
const SAMPLE_FILE: Record<SampleKind, string> = { good: 'good-answer', mistakes: 'with-mistakes', screenshot: 'screenshot' }
const MIME_EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'application/zip': 'zip' }

function AssignmentView({ a, back }: { a: StudentAssignment; back: React.ReactNode }) {
  const offset = useMemo(() => new Date(a.server_time).getTime() - Date.now(), [a.server_time])
  const now = Date.now() + offset
  const due = dueLabel(a.deadline, now)
  const sql = a.submission_type === 'sql'
  const latest = a.submissions.find((s) => s.is_latest)
  const subtitle = [a.cohorts.map((c) => shortCohort(c.name)).join(', '), TYPE_LABEL[a.submission_type], `${a.total_marks} marks`].join(' · ')
  const [sqlAnswers, setSqlAnswers] = useSqlDraft(a.id, a.questions.length)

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
                      <span className="leading-relaxed">{q.prompt}</span>
                    </li>
                  ))}
                </ol>
              </section>
            )
          )}
          <RubricCard a={a} />
        </div>
        <div className="lg:sticky lg:top-6">
          <SubmitPanel a={a} now={now} latest={latest} sqlAnswers={sqlAnswers} setSqlAnswers={setSqlAnswers} />
        </div>
      </div>
    </>
  )
}

/** SQL answers autosave to this device, so a refresh never loses work. */
function useSqlDraft(id: string, n: number): [string[], (v: string[]) => void] {
  const key = `parakh:sql-answers:${id}`
  const [answers, setAnswers] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? '[]')
      return Array.isArray(saved) ? Array.from({ length: n }, (_, i) => String(saved[i] ?? '')) : Array(n).fill('')
    } catch {
      return Array(n).fill('')
    }
  })
  const set = useCallback(
    (v: string[]) => {
      setAnswers(v)
      try {
        localStorage.setItem(key, JSON.stringify(v))
      } catch {
        /* storage full or blocked: the answers still live in memory */
      }
    },
    [key],
  )
  return [answers, set]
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
            <button type="button" onClick={dataset} className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-primary hover:underline">
              <Download className="size-3.5" /> Download dataset ({a.dataset})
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
  setSqlAnswers,
}: {
  a: StudentAssignment
  now: number
  latest?: StudentAssignment['submissions'][number]
  sqlAnswers: string[]
  setSqlAnswers: (v: string[]) => void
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
  const [checks, setChecks] = useState<QuickCheck[] | null>(null)
  const [checking, setChecking] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [sampleBusy, setSampleBusy] = useState<string | null>(null)
  const checkSeq = useRef(0)

  const past = now > new Date(a.deadline).getTime()
  const penalty = penaltyNow(a, now)
  const history = a.submissions.filter((s) => !s.is_latest)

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
    }
    if (type === 'dashboard') fd.append('insights_text', insights)
    if (type === 'code' && pasted.trim()) fd.append('text_answer', pasted)
    for (const f of files) fd.append('files', f)
    return fd
  }, [type, genai, sqlAnswers, githubUrl, deployedUrl, insights, pasted, files, pairs])

  const runChecks = useCallback(async () => {
    const seq = ++checkSeq.current
    setChecking(true)
    try {
      const r = await api<{ ok: boolean; checks: QuickCheck[] }>(`/student/assignments/${a.id}/check`, { method: 'POST', body: buildForm() })
      if (seq === checkSeq.current) setChecks(r.checks)
    } catch (e) {
      if (seq === checkSeq.current) {
        setChecks(null)
        toast.error((e as Error).message)
      }
    } finally {
      if (seq === checkSeq.current) setChecking(false)
    }
  }, [a.id, buildForm])

  // Files: check as soon as they are picked (design/Submit). Other inputs: checks go stale on edit.
  useEffect(() => {
    if (files.length > 0) void runChecks()
    else if (type !== 'sql' && type !== 'github') setChecks(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files])
  useEffect(() => {
    if (type === 'sql' || type === 'github' || type === 'code') setChecks(null)
  }, [sqlAnswers, githubUrl, deployedUrl, pasted, type, pairs])

  async function loadSample(kind: SampleKind) {
    setSampleBusy(kind)
    try {
      if (type === 'sql') {
        const r = await api<{ sql_answers: string[] }>(`/student/assignments/${a.id}/samples/${kind}`)
        setSqlAnswers(a.questions.map((_, i) => r.sql_answers[i] ?? ''))
      } else if (type === 'github') {
        const r = await api<{ github_url: string; deployed_url: string; sample_outputs: { input: string; output: string }[] }>(
          `/student/assignments/${a.id}/samples/${kind}`,
        )
        setGithubUrl(r.github_url)
        setDeployedUrl(r.deployed_url)
        if (genai) setPairs(r.sample_outputs.length ? r.sample_outputs.map((p) => ({ input: p.input, output: p.output, image: null })) : threePairs())
      } else {
        const blob = await apiBlob(`/student/assignments/${a.id}/samples/${kind}`)
        const ext = MIME_EXT[blob.type] ?? a.accepts.exts[0]
        setFiles([withMime(new File([blob], `sample-${SAMPLE_FILE[kind]}.${ext}`, { type: blob.type }))])
        if (type === 'dashboard') {
          const meta = await api<{ insights_text: string }>(`/student/assignments/${a.id}/samples/${kind}?meta=1`)
          setInsights(meta.insights_text)
        }
      }
      toast.success(`Sample loaded: ${SAMPLE_LABEL[kind].toLowerCase()}`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSampleBusy(null)
    }
  }

  async function submit() {
    if (submitting) return
    setSubmitting(true)
    try {
      const r = await api<SubmitResult>(`/student/assignments/${a.id}/submissions`, { method: 'POST', body: buildForm() })
      toast.success(`Submitted · Receipt #${r.receipt_code}`)
      await queryClient.invalidateQueries({ queryKey: ['student'] })
      navigate(`/student/submissions/${r.id}`)
    } catch (e) {
      if (e instanceof ApiError && Array.isArray(e.body.checks)) setChecks(e.body.checks as QuickCheck[])
      toast.error((e as Error).message, { duration: 8000 })
    } finally {
      setSubmitting(false)
    }
  }

  const hasInput =
    type === 'sql' ? sqlAnswers.some((s) => s.trim()) : type === 'github' ? !!githubUrl.trim() : type === 'code' ? files.length > 0 || !!pasted.trim() : files.length > 0
  const blocked = checks?.some((c) => c.level === 'error') ?? false
  const busy = submitting || checking

  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card px-4 py-5 sm:px-5" aria-labelledby="submit-work">
      <h2 id="submit-work" className="text-[15px] font-semibold">
        Submit your work
      </h2>

      {latest && (
        <div className="flex flex-col gap-1 rounded-[10px] border bg-background px-4 py-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={latest.status} label={['ai_draft_ready', 'under_review', 'reviewed'].includes(latest.status) ? 'With faculty' : undefined} />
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
              {latest.concerns_close_at &&
                (now <= new Date(latest.concerns_close_at).getTime()
                  ? ` · Concerns open until ${formatWhen(latest.concerns_close_at)}`
                  : ` · Concerns closed on ${formatWhen(latest.concerns_close_at)}`)}
            </span>
          ) : (
            <>
              <span className="text-meta">
                {latest.status === 'needs_manual_review'
                  ? `${MANUAL_REVIEW_TEXT} Submitted ${formatWhen(latest.submitted_at)}.`
                  : `Submitted ${formatWhen(latest.submitted_at)}. Your faculty reviews it before marks are released.`}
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
        <p className="text-meta">Your result is released, so this assignment takes no more submissions. Changes now go through a concern on the result page.</p>
      ) : a.closed ? (
        <p className="rounded-lg bg-status-neutral-bg px-3 py-2.5 text-sm text-status-neutral-fg">
          The deadline was {formatWhen(a.deadline)}, and this assignment doesn't accept late work.
        </p>
      ) : (
        <>
          {type === 'github' ? (
            <div className="flex flex-col gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="gh-url">GitHub repository link</Label>
                <Input
                  id="gh-url"
                  inputMode="url"
                  placeholder="https://github.com/your-name/your-project"
                  value={githubUrl}
                  onChange={(e) => setGithubUrl(e.target.value)}
                  onBlur={() => githubUrl.trim() && void runChecks()}
                />
                <p className="text-meta">The repo must be public. We evaluate the latest commit at the time you submit.</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="gh-deployed">
                  Deployed link <span className="font-normal text-muted-foreground">(optional)</span>
                </Label>
                <Input id="gh-deployed" inputMode="url" placeholder="https://your-app.example.com" value={deployedUrl} onChange={(e) => setDeployedUrl(e.target.value)} />
                <p className="text-meta">We check that it responds. Only public http(s) links are opened.</p>
              </div>
              {genai && <SamplePairs pairs={pairs} onChange={setPairs} disabled={submitting} />}
            </div>
          ) : type !== 'sql' ? (
            <FilePicker files={files} onChange={setFiles} exts={a.accepts.exts} maxFiles={a.accepts.maxFiles} label={a.accepts.label} disabled={submitting} />
          ) : (
            <p className="text-meta">Write a query for each question on the left, then submit them together.</p>
          )}

          {type === 'dashboard' && (
            <div className="space-y-1.5">
              <Label htmlFor="insights">
                Key insights <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Textarea id="insights" rows={4} value={insights} onChange={(e) => setInsights(e.target.value)} placeholder="What does the dashboard show? Three findings backed by numbers." />
            </div>
          )}
          {type === 'code' && (
            <div className="space-y-1.5">
              <Label htmlFor="pasted">
                Or paste your code <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Textarea id="pasted" rows={5} value={pasted} onChange={(e) => setPasted(e.target.value)} spellCheck={false} className="font-mono text-[13px]" />
            </div>
          )}

          <QuickChecks checks={checks} checking={checking} />

          {(type === 'sql' || type === 'github' || type === 'code') && !checks && hasInput && (
            <Button type="button" variant="outline" size="sm" className="self-start" onClick={runChecks} disabled={busy}>
              {checking ? <Loader2 className="size-4 animate-spin" /> : <ShieldCheck className="size-4" />}
              Run quick checks
            </Button>
          )}

          {a.samples_available && (
            <div className="flex flex-col gap-2">
              <span className="text-meta">Just exploring? Try a sample answer</span>
              <div className="flex flex-wrap gap-2">
                {(a.sample_kinds.length ? a.sample_kinds : (['good', 'mistakes'] as SampleKind[])).map((k) => (
                  <Button key={k} type="button" variant="outline" size="sm" onClick={() => loadSample(k)} disabled={!!sampleBusy || submitting}>
                    {sampleBusy === k && <Loader2 className="size-3.5 animate-spin" />}
                    {SAMPLE_LABEL[k]}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {past && penalty.pct > 0 && !a.resubmit_request && (
            <p className="rounded-lg bg-status-warning-bg px-3 py-2.5 text-sm text-status-warning-fg">
              The deadline has passed. Submitting now counts as late: −{penalty.pct}% ({penalty.days} {penalty.days === 1 ? 'day' : 'days'} late).
            </p>
          )}

          <Button type="button" size="lg" className="h-11 text-[15px] font-semibold" onClick={submit} disabled={!hasInput || blocked || busy}>
            {submitting && <Loader2 className="size-4 animate-spin" />}
            {submitting ? 'Submitting…' : latest ? 'Submit again' : 'Submit for evaluation'}
          </Button>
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

function SamplePairs({ pairs, onChange, disabled }: { pairs: PairDraft[]; onChange: (p: PairDraft[]) => void; disabled: boolean }) {
  const set = (i: number, patch: Partial<PairDraft>) => onChange(pairs.map((p, k) => (k === i ? { ...p, ...patch } : p)))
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
          <Textarea id={`pair-in-${i}`} rows={2} value={p.input} onChange={(e) => set(i, { input: e.target.value })} placeholder="What you asked the app" disabled={disabled} />
          <Label htmlFor={`pair-out-${i}`} className="text-[13px]">
            Output
          </Label>
          <Textarea id={`pair-out-${i}`} rows={2} value={p.output} onChange={(e) => set(i, { output: e.target.value })} placeholder="What the app answered" disabled={disabled} />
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
