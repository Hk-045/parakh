import { formatIst, istInputToIso } from '@/lib/deadline'
import { defaultDomain as pickDefaultDomain, domainsFromBatches } from '@/lib/facultyDomains'
import { plural } from '@/lib/plural'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, ArrowLeft, Check, CircleX, ExternalLink, FileText, Loader2, ShieldCheck, Trash2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { problemField, showField } from '@/lib/draftField'
import {
  formatBytes,
  rubricTotal,
  UPLOAD_MIME,
  LATE_POLICIES,
  type AiMeta,
  type AssignmentDetail,
  type DraftDoc,
  type FacultyCohort,
  type SubmissionType,
  type SqlCheck,
  questionChecks,
  HINT_PREFIX,
  hintPlace,
  moveHint,
  removeLeak,
  settleMarks,
  parseHint,
} from '@/lib/assignments'
import { DOMAINS, type Domain } from '@/lib/types'
import PageHeader from '@/components/PageHeader'
import SubmissionsCard from '../SubmissionsCard'
import EmptyState from '@/components/EmptyState'
import ConfirmDialog from '@/components/ConfirmDialog'
import { PageSkeleton, StillLoading } from '@/components/LoadingSkeleton'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import SourcePanel, { type PromptInput, type SourceTab, type UploadInput } from './SourcePanel'
import DraftCard from './DraftCard'
import DatasetBlock from './DatasetBlock'
import PublishBar, { defaultDeadline, type PublishSettings } from './PublishBar'

type SaveState = 'saved' | 'dirty' | 'saving' | 'error'

/** Round 5 P3-19: the empty draft area says what the draft holds for the picked submission type. */
const DRAFT_HINT: Record<SubmissionType, string> = {
  sql: 'Title, questions, rubric, and a sample database with a model answer for each question. Everything stays editable.',
  excel: 'Title, questions, rubric, a dataset students download, and the values code checks in their workbook. Everything stays editable.',
  dashboard: 'Title, questions, rubric, a dataset students download, and the KPI values code compares with their dashboard. Everything stays editable.',
  notebook: 'Title, questions, rubric, and a dataset for the notebook, with what to report (metrics, plots, conclusions). Everything stays editable.',
  github: 'Title, the features the repo must have, and a rubric (structure, routes, auth, README, deployment). Everything stays editable.',
  code: 'Title, what the script or code must do, and a rubric for correctness, structure and edge cases. Everything stays editable.',
}

const SAVE_LABEL: Record<SaveState, string> = {
  saved: 'Draft saved',
  dirty: 'Unsaved changes',
  saving: 'Saving…',
  error: "Couldn't save. Retrying…",
}

/** Faculty: create an assignment (design/Create). /faculty/assignments/new and /faculty/assignments/:id */
export default function AssignmentEditorPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const cohorts = useQuery({ queryKey: ['faculty', 'cohorts'], queryFn: () => api<FacultyCohort[]>('/faculty/cohorts') })
  const myDomains = useMemo(() => domainsFromBatches(cohorts.data, DOMAINS), [cohorts.data])
  const domainsState: 'loading' | 'error' | 'ready' = cohorts.isPending ? 'loading' : cohorts.isError ? 'error' : 'ready'
  const detail = useQuery({
    queryKey: ['faculty', 'assignment', id],
    queryFn: () => api<AssignmentDetail>(`/faculty/assignments/${id}`),
    enabled: !!id,
    // Local edits are the source of truth while the page is open.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })

  const [doc, setDoc] = useState<DraftDoc | null>(null)
  const [newType, setNewType] = useState<SubmissionType>('sql')
  const [loadedId, setLoadedId] = useState<string | null>(null)
  const [problems, setProblems] = useState<string[]>([])
  const [ai, setAi] = useState<AiMeta | null>(null)
  const [sqlCheck, setSqlCheck] = useState<SqlCheck | null>(null)
  const [checking, setChecking] = useState(false)
  const [save, setSave] = useState<SaveState>('saved')
  const [busy, setBusy] = useState<'prompt' | 'upload' | string | null>(null)
  const [publishing, setPublishing] = useState(false)
  const [settings, setSettings] = useState<PublishSettings | null>(null)
  const [confirm, setConfirm] = useState<
    | null
    | { kind: 'regenerate'; input: PromptInput }
    | { kind: 'upload'; input: UploadInput }
    | { kind: 'template'; templateId: string }
    | { kind: 'discard' }
  >(null)

  const docRef = useRef<DraftDoc | null>(null)
  const publishingRef = useRef(false)
  const dirtyRef = useRef(false)
  const chainRef = useRef<Promise<void>>(Promise.resolve())

  // Load the draft into local state once per assignment.
  useEffect(() => {
    if (detail.data && loadedId !== detail.data.id) {
      setDoc(detail.data.draft)
      docRef.current = detail.data.draft
      setProblems(detail.data.problems)
      setAi(detail.data.ai)
      setSqlCheck(detail.data.sql_check)
      setLoadedId(detail.data.id)
      setSave('saved')
      dirtyRef.current = false
      setSettings(null)
    }
  }, [detail.data, loadedId])

  // Default publish settings: my cohorts in the assignment's domain, a week from now, -10%/day.
  useEffect(() => {
    if (!settings && doc && cohorts.data) {
      const same = cohorts.data.filter((c) => c.domain === doc.domain).map((c) => c.id)
      setSettings({ cohortIds: same, deadline: defaultDeadline(), latePolicy: 'penalty', deploymentRequired: false })
    }
  }, [settings, doc, cohorts.data])

  const readOnly = !!detail.data && (detail.data.status !== 'draft' || !detail.data.mine)

  const flush = useCallback(() => {
    chainRef.current = chainRef.current.then(async () => {
      if (!dirtyRef.current || !id || !docRef.current) return
      dirtyRef.current = false
      setSave('saving')
      try {
        const r = await api<{ problems: string[] }>(`/faculty/assignments/${id}/draft`, {
          method: 'PUT',
          body: JSON.stringify(docRef.current),
        })
        // Round 12B #15: an answer for a draft that has changed since it was sent is stale: the next save brings
        // the problems for what is on screen now.
        if (!dirtyRef.current) setProblems(r.problems)
        setSave(dirtyRef.current ? 'dirty' : 'saved')
      } catch (e) {
        dirtyRef.current = true
        setSave('error')
        // Round 8: a draft over a limit says which field, in the checks list, instead of failing quietly.
        const ps = serverProblems(e)
        if (ps) setProblems(ps)
        console.warn('autosave failed', e)
      }
    })
    return chainRef.current
  }, [id])

  function change(patch: Partial<DraftDoc>) {
    if (readOnly) return
    setDoc((d) => {
      const next = { ...d!, ...patch }
      docRef.current = next
      return next
    })
    dirtyRef.current = true
    setSave('dirty')
  }

  // Debounced autosave; retry a failed save after a few seconds.
  useEffect(() => {
    if (save === 'dirty') {
      const t = setTimeout(flush, 800)
      return () => clearTimeout(t)
    }
    if (save === 'error') {
      const t = setTimeout(flush, 4000)
      return () => clearTimeout(t)
    }
  }, [doc, save, flush])

  // Warn before closing the tab with unsaved changes; save on leaving the page.
  useEffect(() => {
    if (save === 'saved') return
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', onUnload)
    return () => window.removeEventListener('beforeunload', onUnload)
  }, [save])
  useEffect(() => () => void flush(), [flush])

  async function generateNew(input: PromptInput) {
    setBusy('prompt')
    try {
      const r = await api<{ id: string; ai: AiMeta }>('/faculty/assignments/drafts', {
        method: 'POST',
        body: JSON.stringify({ source: 'prompt', ...input }),
      })
      toast.success('Draft ready')
      queryClient.invalidateQueries({ queryKey: ['faculty', 'assignments'] })
      navigate(`/faculty/assignments/${r.id}`, { replace: !!id })
      return r.id
    } catch (e) {
      toast.error((e as Error).message, { duration: 10000 })
    } finally {
      setBusy(null)
    }
  }

  /** Convert an uploaded PDF/DOCX into a draft: a new one, or replacing this draft. */
  async function uploadDoc(input: UploadInput) {
    setBusy('upload')
    try {
      if (id) await chainRef.current
      const ext = input.file.name.toLowerCase().endsWith('.docx') ? 'docx' : 'pdf'
      // Some browsers leave the type empty (e.g. .docx without Office installed); name it from the extension.
      const file = input.file.type ? input.file : new File([input.file], input.file.name, { type: UPLOAD_MIME[ext] })
      const form = new FormData()
      form.append('submission_type', input.submission_type)
      form.append('total_marks', String(input.total_marks))
      form.append('total_marks_explicit', input.total_marks_explicit ? '1' : '0')
      form.append('domain', input.domain)
      if (input.instruction) form.append('instruction', input.instruction)
      if (id) form.append('replace_id', id)
      form.append('file', file)
      const r = await api<{ id: string; ai: AiMeta }>('/faculty/assignments/upload', { method: 'POST', body: form })
      toast.success(`Draft ready from ${input.file.name}`)
      queryClient.invalidateQueries({ queryKey: ['faculty', 'assignments'] })
      if (id) {
        // Same assignment, new content: fetch it first, then let the load effect take the fresh copy.
        dirtyRef.current = false
        await queryClient.refetchQueries({ queryKey: ['faculty', 'assignment', id] })
        setLoadedId(null)
      } else {
        navigate(`/faculty/assignments/${r.id}`)
      }
    } catch (e) {
      toast.error((e as Error).message, { duration: 10000 })
    } finally {
      setBusy(null)
    }
  }

  async function fromTemplate(templateId: string) {
    setBusy(templateId)
    try {
      const r = await api<{ id: string }>('/faculty/assignments/drafts', {
        method: 'POST',
        body: JSON.stringify({ source: 'template', template_id: templateId }),
      })
      if (id) await api(`/faculty/assignments/${id}`, { method: 'DELETE' }).catch(() => undefined)
      toast.success('Template loaded')
      queryClient.invalidateQueries({ queryKey: ['faculty', 'assignments'] })
      navigate(`/faculty/assignments/${r.id}`, { replace: !!id })
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function regenerate(input: PromptInput) {
    if (!id) return
    setBusy('prompt')
    try {
      await chainRef.current
      const r = await api<{ draft: DraftDoc; ai: AiMeta; sql_check: SqlCheck | null }>(`/faculty/assignments/${id}/regenerate`, {
        method: 'POST',
        body: JSON.stringify(input),
      })
      dirtyRef.current = false
      docRef.current = r.draft
      setDoc(r.draft)
      setAi(r.ai)
      setSqlCheck(r.sql_check)
      setProblems([])
      setSave('saved')
      setSettings(null)
      // The server drops the uploaded original when the draft is regenerated from a description.
      queryClient.setQueryData<AssignmentDetail>(['faculty', 'assignment', id], (old) => (old ? { ...old, source_file: null } : old))
      queryClient.invalidateQueries({ queryKey: ['faculty', 'assignments'] })
      toast.success('New draft ready')
    } catch (e) {
      toast.error((e as Error).message, { duration: 10000 })
    } finally {
      setBusy(null)
    }
  }

  /** Save, then run every reference query on the sample data. Returns the fresh check (or null on failure). */
  async function checkQueries(): Promise<SqlCheck | null> {
    if (!id) return null
    setChecking(true)
    try {
      await flush()
      if (dirtyRef.current) throw new Error("Couldn't save the latest changes. Check your connection and try again.")
      const r = await api<SqlCheck & { problems?: string[] }>(`/faculty/assignments/${id}/check-sql`, { method: 'POST' })
      setSqlCheck(r)
      if (r.problems) setProblems(r.problems)
      return r
    } catch (e) {
      toast.error((e as Error).message)
      return null
    } finally {
      setChecking(false)
    }
  }

  async function publish() {
    // Audit P1-8: one publish at a time, even on a fast double click (state updates are not instant).
    if (!id || !settings || !doc || publishingRef.current) return
    publishingRef.current = true
    setPublishing(true)
    try {
      await flush()
      if (dirtyRef.current) throw new Error("Couldn't save the latest changes. Check your connection and try again.")
      // SQL: make sure every reference query has been checked on the current data.
      if (doc.submission_type === 'sql' && questionChecks(doc, sqlCheck).some((c) => c.status === 'unchecked')) {
        const fresh = await checkQueries()
        if (!fresh) throw new Error("Couldn't check the model answers, so nothing was published. Try again.")
        const states = questionChecks(docRef.current!, fresh)
        const bad = states.findIndex((c) => c.status === 'error' || c.status === 'unchecked')
        if (bad !== -1) throw new Error(`Q${bad + 1}'s model answer fails. Fix it, then publish.`)
      }
      const deadline = istInputToIso(settings.deadline)
      if (!deadline) throw new Error('Pick a valid deadline.')
      const r = await api<{ students: number; already_published?: boolean }>(`/faculty/assignments/${id}/publish`, {
        method: 'POST',
        body: JSON.stringify({
          cohort_ids: settings.cohortIds,
          deadline,
          late_policy: settings.latePolicy,
          deployment_required: doc.submission_type === 'github' && settings.deploymentRequired,
        }),
      })
      toast.success(r.already_published ? `Already published to ${plural(r.students, 'student')}` : `Published to ${plural(r.students, 'student')}`)
      queryClient.invalidateQueries({ queryKey: ['faculty', 'assignments'] })
      queryClient.removeQueries({ queryKey: ['faculty', 'assignment', id] })
      navigate('/faculty/assignments')
    } catch (e) {
      // Round 8: the server names each field; show them in the checks list and take the faculty to the first one.
      const ps = serverProblems(e)
      if (ps?.length) {
        setProblems(ps)
        showField(problemField(ps[0], docRef.current?.rubric.map((c) => c.name) ?? []))
        toast.error(`Not published. ${ps[0]}${ps.length > 1 ? ` (${ps.length - 1} more in "Checked before you publish")` : ''}`, { duration: 10000 })
      } else {
        toast.error(`Not published. ${(e as Error).message}`, { duration: 10000 })
      }
    } finally {
      publishingRef.current = false
      setPublishing(false)
    }
  }

  async function discard() {
    if (!id) return
    dirtyRef.current = false
    await api(`/faculty/assignments/${id}`, { method: 'DELETE' })
    toast.success('Draft deleted')
    queryClient.invalidateQueries({ queryKey: ['faculty', 'assignments'] })
    navigate('/faculty/assignments')
  }

  // Round 14.4: only the domains of my own batches (the publish picker's list); none while it loads or failed.
  const defaultDomain = pickDefaultDomain(myDomains) as Domain
  const back = (
    <Link to="/faculty/assignments" className="text-meta mb-4 inline-flex items-center gap-1 font-medium hover:text-foreground">
      <ArrowLeft className="size-4" /> Assignments
    </Link>
  )

  // ----- New assignment: source panel + placeholder -----
  // (newType: Round 5 P3-19, the empty state names what the draft holds for the picked type)
  if (!id) {
    return (
      <>
        <PageHeader title="Create assignment" subtitle="Describe it, upload a document or start from a template. You review everything before publishing." />
        {back}
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(320px,380px)_1fr]">
          <SourcePanel
            initial={{ prompt: '', submission_type: 'sql', total_marks: 10, domain: defaultDomain }}
            domains={myDomains}
            domainsState={domainsState}
            busy={busy}
            onGenerate={generateNew}
            onUpload={uploadDoc}
            onTemplate={fromTemplate}
            onTypeChange={setNewType}
          />
          {busy ? <DraftingPlaceholder mode={placeholderMode(busy)} /> : (
            <section className="flex min-h-[320px] flex-col items-center justify-center rounded-xl border border-dashed bg-card px-6 text-center">
              <h2 className="font-semibold">The draft appears here</h2>
              <p className="text-meta mt-1 max-w-sm">{DRAFT_HINT[newType]}</p>
            </section>
          )}
        </div>
      </>
    )
  }

  // ----- Existing assignment -----
  if (detail.isPending) return <PageSkeleton />
  if (detail.isError || !doc) {
    return (
      <>
        <PageHeader title="Assignment" />
        {back}
        <EmptyState
          title="Couldn't load this assignment"
          description={detail.error?.message ?? 'Try again.'}
          action={<Button variant="outline" onClick={() => detail.refetch()}>Try again</Button>}
        />
      </>
    )
  }

  const a = detail.data!
  const total = rubricTotal(doc)
  const totalOk = total === doc.total_marks
  const checks = questionChecks(doc, sqlCheck)
  const firstError = checks.findIndex((c) => c.status === 'error')
  // The rubric total is checked here from the current values (totalOk); the server's own "add up to" line can be
  // from an older save, so it never blocks or shows next to a tick. Publish still runs the server's full check.
  const blocking = problems.filter((p) => !p.startsWith(NO_DATASET) && !p.startsWith(SHEET_WARNING) && !p.startsWith(HINT_PREFIX) && !ADDS_UP.test(p))
  const blockedReason = !totalOk
    ? 'Rubric marks must add up to the total.'
    : firstError !== -1
      ? `Fix Q${firstError + 1}'s model answer.`
      : blocking.length
      ? blocking[0]
      : save === 'error'
        ? "Couldn't save the draft. Check your connection."
        : null

  const subtitle = readOnly
    ? `Published · deadline ${a.deadline ? formatIst(a.deadline) : '–'}${a.deadline && Date.parse(a.deadline) < Date.now() ? ' (closed)' : ''}${a.mine ? '' : ' · created by a colleague'}`
    : `Draft · ${doc.origin?.source === 'template' ? 'from a template' : doc.origin?.source === 'upload' ? 'from an uploaded document' : 'AI draft'}`

  return (
    <>
      <PageHeader
        title={doc.title.trim() || 'Untitled assignment'}
        subtitle={subtitle}
        actions={
          !readOnly && (
            <Button variant="ghost" onClick={() => setConfirm({ kind: 'discard' })}>
              <Trash2 className="size-4" /> Delete draft
            </Button>
          )
        }
      />
      {back}
      <div className={readOnly ? 'flex max-w-[960px] flex-col gap-6' : 'grid items-start gap-6 lg:grid-cols-[minmax(320px,380px)_1fr]'}>
        {readOnly && a.status === 'published' && <SubmissionsCard assignmentId={a.id} />}
        {!readOnly && (
          <div className="flex flex-col gap-6 lg:sticky lg:top-6">
            <SourcePanel
              key={a.id}
              initial={{
                prompt: doc.origin?.source === 'upload' ? '' : (doc.origin?.prompt ?? ''),
                submission_type: doc.submission_type,
                total_marks: doc.total_marks,
                domain: doc.domain,
              }}
              initialTab={(doc.origin?.source ?? 'prompt') as SourceTab}
              domains={myDomains}
              domainsState={domainsState}
              existing
              busy={busy}
              disabled={publishing}
              onGenerate={(input) => setConfirm({ kind: 'regenerate', input })}
              onUpload={(input) => setConfirm({ kind: 'upload', input })}
              onTemplate={(templateId) => setConfirm({ kind: 'template', templateId })}
            />
            {doc.origin?.marks_conflict && (
              // Round 3 P0: the document and the form disagree on the total; publish waits for this choice.
              <div role="alert" className="flex flex-col gap-2 rounded-xl border border-[#F5D58A] bg-status-warning-bg px-4 py-3 text-[13px] text-status-warning-fg">
                <p className="font-semibold">
                  Document says {doc.origin.marks_conflict.document}, form says {doc.origin.marks_conflict.form}: which one?
                </p>
                <p>The draft uses the document's marks. Publishing waits until you pick.</p>
                {!readOnly && (
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" onClick={() => { change(settleMarks(doc, 'document')); setProblems((all) => all.filter((x) => !x.startsWith('The document says'))) }}>
                      Use {doc.origin.marks_conflict.document} (document)
                    </Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => { change(settleMarks(doc, 'form')); setProblems((all) => all.filter((x) => !x.startsWith('The document says'))) }}>
                      Use {doc.origin.marks_conflict.form} (form, rescale the rubric)
                    </Button>
                  </div>
                )}
              </div>
            )}
            <ChecksPanel doc={doc} total={total} problems={problems} ai={ai} sqlCheck={sqlCheck} checking={checking} onCheckQueries={checkQueries} onMoveHint={readOnly ? undefined : (p) => { change(moveHint(doc, p)); setProblems((all) => all.filter((x) => x !== p)) }} onFixLeak={readOnly ? undefined : (p) => { const next = removeLeak(doc, p); if (next !== doc) { change(next); setProblems((all) => all.filter((x) => x !== p)) } }} />
          </div>
        )}

        {busy ? (
          <DraftingPlaceholder mode={placeholderMode(busy)} />
        ) : (
          <DraftCard
            doc={doc}
            domains={myDomains}
            sourceFile={a.source_file ? <SourceFileLink assignmentId={a.id} file={a.source_file} /> : undefined}
            onChange={change}
            readOnly={readOnly}
            checks={readOnly ? undefined : checks}
            checking={checking}
            onCheckQueries={checkQueries}
            datasetBlock={
              ['excel', 'dashboard', 'notebook'].includes(doc.submission_type) && (!readOnly || doc.dataset) ? (
                <DatasetBlock
                  assignmentId={a.id}
                  doc={doc}
                  readOnly={readOnly}
                  beforeReplace={flush}
                  onReplaced={(r) => {
                    setDoc((d) => {
                      const next = { ...d!, dataset: r.draft.dataset, value_checks: r.draft.value_checks }
                      docRef.current = next
                      return next
                    })
                    setProblems(r.problems)
                  }}
                />
              ) : undefined
            }
            saveLabel={readOnly ? null : (
              <span className="inline-flex items-center gap-1.5">
                {save === 'saving' && <Loader2 className="size-3.5 animate-spin" />}
                {save === 'saved' && <Check className="size-3.5 text-status-success-fg" />}
                {SAVE_LABEL[save]}
              </span>
            )}
            footer={
              readOnly ? (
                <PublishedSummary detail={a} cohorts={cohorts.data ?? []} />
              ) : settings ? (
                <PublishBar
                  cohorts={cohorts.data ?? []}
                  value={settings}
                  onChange={setSettings}
                  blockedReason={blockedReason}
                  publishing={publishing}
                  onPublish={publish}
                  showDeployment={doc?.submission_type === 'github'}
                />
              ) : (
                <Skeleton className="h-16 w-full" />
              )
            }
          />
        )}
      </div>

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm?.kind === 'discard' ? 'Delete this draft?' : 'Replace this draft?'}
        description={
          confirm?.kind === 'discard'
            ? 'The draft and its edits are deleted. Published assignments are not affected.'
            : confirm?.kind === 'template'
              ? 'The template replaces this draft, and your edits are lost.'
              : confirm?.kind === 'upload'
                ? `A draft from ${confirm.input.file.name} replaces this one, and your edits are lost.`
                : 'A new AI draft replaces this one, and your edits are lost.'
        }
        confirmLabel={
          confirm?.kind === 'discard' ? 'Delete draft' : confirm?.kind === 'template' ? 'Use template' : confirm?.kind === 'upload' ? 'Replace draft' : 'Regenerate'
        }
        destructive={confirm?.kind === 'discard'}
        onConfirm={async () => {
          const c = confirm
          setConfirm(null)
          if (!c) return
          if (c.kind === 'discard') await discard()
          else if (c.kind === 'template') await fromTemplate(c.templateId)
          else if (c.kind === 'upload') await uploadDoc(c.input)
          else await regenerate(c.input)
        }}
      />
    </>
  )
}

/** m:ss since the component mounted */
function useElapsed() {
  const [start] = useState(() => Date.now())
  const [now, setNow] = useState(start)
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const s = Math.floor((now - start) / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

type PlaceholderMode = 'prompt' | 'upload' | 'template'
const placeholderMode = (busy: string): PlaceholderMode => (busy === 'prompt' || busy === 'upload' ? busy : 'template')
const PLACEHOLDER_LABEL: Record<PlaceholderMode, string> = {
  prompt: 'Drafting…',
  upload: 'Reading your document and drafting…',
  template: 'Loading the template…',
}

function DraftingPlaceholder({ mode }: { mode: PlaceholderMode }) {
  const elapsed = useElapsed()
  const template = mode === 'template'
  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card p-5">
      <div className="flex items-center gap-2 font-semibold">
        <Loader2 className="size-4 animate-spin text-link" />
        <span aria-live="polite">{PLACEHOLDER_LABEL[mode]}</span>
        {!template && (
          <span className="font-medium text-muted-foreground tabular-nums" aria-label={`${elapsed} elapsed`}>
            {elapsed}
          </span>
        )}
      </div>
      {!template && <p className="text-meta -mt-2">Usually takes 1–2 minutes.</p>}
      <Skeleton className="h-9 w-2/3" />
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-28 w-full" />
      <Skeleton className="h-36 w-full" />
      <StillLoading />
    </section>
  )
}

/** "Made from sales.pdf · View original": opens a short-lived signed link from the server. */
function SourceFileLink({ assignmentId, file }: { assignmentId: string; file: NonNullable<AssignmentDetail['source_file']> }) {
  const [opening, setOpening] = useState(false)
  async function open() {
    // Open the tab now (inside the click) so pop-up blockers allow it, then point it at the signed link.
    const tab = window.open('about:blank', '_blank')
    if (tab) tab.opener = null
    setOpening(true)
    try {
      const r = await api<{ url: string }>(`/faculty/assignments/${assignmentId}/source-url`)
      if (tab) tab.location.href = r.url
      else window.location.href = r.url
    } catch (e) {
      tab?.close()
      toast.error((e as Error).message)
    } finally {
      setOpening(false)
    }
  }
  const meta = [file.pages ? `${file.pages} ${file.pages === 1 ? 'page' : 'pages'}` : null, formatBytes(file.size)].filter(Boolean).join(' · ')
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border bg-background px-3 py-2 text-[13px]">
      <FileText className="size-4 shrink-0 text-link" />
      <span className="text-muted-foreground">Made from</span>
      <span className="min-w-0 truncate font-medium" title={file.name}>
        {file.name}
      </span>
      <span className="text-muted-foreground">{meta}</span>
      <button type="button" onClick={open} disabled={opening} className="ml-auto inline-flex items-center gap-1 font-medium text-link hover:underline disabled:opacity-60">
        {opening ? <Loader2 className="size-3.5 animate-spin" /> : <ExternalLink className="size-3.5" />}
        View original
      </button>
    </div>
  )
}

/** The server's rubric-total problem ("Rubric marks add up to 23, but the total is 20."): checked live on the client. */
const ADDS_UP = /add up to/

function ChecksPanel({
  doc,
  total,
  problems,
  ai,
  sqlCheck,
  checking,
  onCheckQueries,
  onMoveHint,
  onFixLeak,
}: {
  onMoveHint?: (problem: string) => void
  /** Round 3 P1-9: take the answer out of the student-facing text */
  onFixLeak?: (problem: string) => void
  doc: DraftDoc
  total: number
  problems: string[]
  ai: AiMeta | null
  sqlCheck: SqlCheck | null
  checking: boolean
  onCheckQueries: () => void
}) {
  const totalOk = total === doc.total_marks
  const sql = doc.submission_type === 'sql'
  // Round 8: a tick only when publish would accept it (the server's limits and rules included).
  const rubricBad = problems.some((p) => /^(Rubric\b|Criterion \d|Skill \d|Rubric row \d)/.test(p) && !ADDS_UP.test(p))
  const questionsBad = problems.some((p) => /^(Questions:|Q\d+\b)/.test(p) && !p.startsWith(LEAK_PREFIX))
  const items: { ok: boolean; text: string }[] = [
    {
      ok: totalOk && !rubricBad,
      text: totalOk
        ? `Rubric adds up to ${total}. ${doc.rubric.length} skills, each with levels.`
        : `Rubric adds up to ${total}, not ${doc.total_marks}.`,
    },
    {
      ok: doc.questions.length > 0 && !questionsBad,
      text: `${doc.questions.length} ${doc.questions.length === 1 ? 'question' : 'questions'}${sql ? ', each with a model answer' : ''}.`,
    },
  ]
  const others = problems.filter((p) => !/add up to/.test(p))
  const checks = questionChecks(doc, sqlCheck)
  const n = checks.length
  const ok = checks.filter((c) => c.status === 'verified' || c.status === 'warning').length
  const warnings = checks.filter((c) => c.status === 'warning').length
  const errors = checks.filter((c) => c.status === 'error').length
  const unchecked = checks.filter((c) => c.status === 'unchecked').length
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <h2 className="text-sm font-semibold">Checked before you publish</h2>
      <ul className="flex flex-col gap-2">
        {items.map((i) => (
          <li key={i.text} className="flex items-start gap-2 text-[13px]">
            {i.ok ? (
              <Check className="mt-0.5 size-4 shrink-0 text-status-success-fg" />
            ) : (
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-status-warning-fg" />
            )}
            <span>{i.text}</span>
          </li>
        ))}
        {sql && n > 0 && (
          <li className="flex items-start gap-2 text-[13px]">
            {errors ? (
              <CircleX className="mt-0.5 size-4 shrink-0 text-status-error-fg" />
            ) : unchecked ? (
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            ) : (
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-status-success-fg" />
            )}
            <span>
              <b className="font-semibold">
                {ok} of {n} model answers checked: they run and return rows.
              </b>{' '}
              {errors > 0 && <span className="text-status-error-fg">{errors} failed; fix before publishing. </span>}
              {warnings > 0 && <span className="text-status-warning-fg">{warnings} weak (0 or 1 row). </span>}
              {unchecked > 0 && <span className="text-muted-foreground">{unchecked} not checked since the last edit. </span>}
              {!errors && !unchecked && !warnings && 'Each ran on the sample data and returned rows.'}
            </span>
          </li>
        )}
        {others.map((p) =>
          p.startsWith(HINT_PREFIX) ? (
            // A method hint in student-facing text (final audit P0): a warning with a one-click fix.
            <li key={p} className="flex flex-col gap-1.5 rounded-md bg-status-warning-bg px-2 py-1.5 text-[13px] text-status-warning-fg">
              <span className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <span>
                  <b className="font-semibold">Hint in {hintPlace(parseHint(p)?.path ?? '')}.</b> Students would read: “{parseHint(p)?.sentence}”
                </span>
              </span>
              {onMoveHint && (
                <Button type="button" variant="outline" size="sm" className="ml-6 self-start bg-card" onClick={() => onMoveHint(p)}>
                  Move to grader notes
                </Button>
              )}
            </li>
          ) : p.startsWith(LEAK_PREFIX) ? (
            // An answer in the task text blocks publishing (audit P0-2): red, with the value picked out.
            <li key={p} className="flex flex-col gap-1.5 rounded-md bg-status-error-bg px-2 py-1.5 text-[13px] text-status-error-fg">
              <span className="flex items-start gap-2">
                <CircleX className="mt-0.5 size-4 shrink-0" />
                <span>
                  <b className="font-semibold">Gives away an answer.</b> <LeakText text={p.slice(LEAK_PREFIX.length).trim()} />
                </span>
              </span>
              {onFixLeak && (
                <Button type="button" variant="outline" size="sm" className="ml-6 self-start bg-card" onClick={() => onFixLeak(p)}>
                  Fix it for me
                </Button>
              )}
            </li>
          ) : (
            <li key={p} className="flex items-start gap-2 text-[13px]">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-status-warning-fg" />
              <span>
                {p}
                {problemField(p, doc.rubric.map((c) => c.name)) && (
                  <>
                    {' '}
                    <button type="button" className="font-medium text-link hover:underline" onClick={() => showField(problemField(p, doc.rubric.map((c) => c.name)))}>
                      Show
                    </button>
                  </>
                )}
              </span>
            </li>
          ),
        )}
      </ul>
      {sql && (
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={onCheckQueries} disabled={checking}>
          {checking ? <Loader2 className="size-4 animate-spin" /> : <ShieldCheck className="size-4" />}
          {checking ? 'Checking…' : 'Check queries'}
        </Button>
      )}
      {ai?.fallback_used && (
        <p className="rounded-md bg-status-warning-bg px-2.5 py-1.5 text-[13px] text-status-warning-fg">
          The main model declined part of this request, so a fallback model drafted it. Review it closely.
        </p>
      )}
    </section>
  )
}

/** Must match the server's "no dataset" warning (routes/faculty.ts NO_DATASET): shown, but publishing goes ahead. */
const NO_DATASET = 'No dataset attached:'

/** Round 14 A6: must match server/src/assignments/sheets.ts SHEET_WARNING_PREFIX (a warning; publishing goes ahead). */
const SHEET_WARNING = 'Your instructions mention a sheet called'

/** Must match the server's marker (server/src/assignments/draft.ts LEAK_PREFIX). */
const LEAK_PREFIX = 'Answer shown to students:'

/** "the task description contains 4970, which is Q3's model answer": the place and the number in bold. */
function LeakText({ text }: { text: string }) {
  const m = text.match(/^(.*?) contains (\S+), (.*)$/)
  if (!m) return <>{text}</>
  return (
    <>
      <b className="font-semibold">{m[1].charAt(0).toUpperCase() + m[1].slice(1)}</b> contains <mark className="rounded bg-white/70 px-1 font-semibold tabular-nums text-inherit">{m[2]}</mark>, {m[3]}
    </>
  )
}

function PublishedSummary({ detail, cohorts }: { detail: AssignmentDetail; cohorts: FacultyCohort[] }) {
  const names = cohorts.filter((c) => detail.cohort_ids.includes(c.id)).map((c) => c.name)
  const late =
    detail.late_policy === 'hard'
      ? LATE_POLICIES.find((p) => p.value === 'hard')!.label
      : detail.late_penalty_pct_per_day > 0
        ? `Allow late, −${detail.late_penalty_pct_per_day}% per day`
        : 'Allow late, no penalty'
  return (
    <dl className="grid gap-3 text-sm sm:grid-cols-3">
      <div>
        <dt className="text-meta">Batches</dt>
        <dd className="font-medium">{names.length ? names.join(', ') : `${detail.cohort_ids.length} batch(s)`}</dd>
      </div>
      <div>
        <dt className="text-meta">Deadline</dt>
        <dd className="font-medium">{detail.deadline ? formatIst(detail.deadline) : '–'}</dd>
      </div>
      <div>
        <dt className="text-meta">Late policy</dt>
        <dd className="font-medium">{late}</dd>
      </div>
    </dl>
  )
}

/** Round 8: the field-by-field problems a refused publish or autosave sends ({ details: { problems } }). */
function serverProblems(e: unknown): string[] | null {
  if (!(e instanceof ApiError)) return null
  const ps = (e.body.details as { problems?: unknown } | undefined)?.problems
  return Array.isArray(ps) && ps.every((x) => typeof x === 'string') ? ps : null
}
