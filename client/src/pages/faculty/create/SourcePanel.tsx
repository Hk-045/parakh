import { useRef, useState } from 'react'
import { STUDENT_UPLOADS } from '@/lib/uploadText'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, FileText, Loader2, Upload, X } from 'lucide-react'
import { api } from '@/lib/api'
import { DOMAINS, type Domain } from '@/lib/types'
import { domainOptions } from '@/lib/facultyDomains'
import { MAX_UPLOAD_MB, SUBMISSION_TYPES, formatBytes, type SubmissionType, type TemplateSummary } from '@/lib/assignments'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'

export interface PromptInput {
  prompt: string
  submission_type: SubmissionType
  total_marks: number
  domain: Domain
}

export interface UploadInput {
  file: File
  submission_type: SubmissionType
  total_marks: number
  /** Round 3 P0: true when the faculty typed the total (the document's own marks otherwise win) */
  total_marks_explicit: boolean
  domain: Domain
  instruction: string
}

export type SourceTab = 'prompt' | 'upload' | 'template'

interface Props {
  initial: PromptInput
  initialTab?: SourceTab
  /** true on an existing draft: buttons say "Regenerate" / "Replace" */
  existing?: boolean
  busy: 'prompt' | 'upload' | string | null
  disabled?: boolean
  onGenerate: (input: PromptInput) => void
  onUpload: (input: UploadInput) => void
  onTemplate: (templateId: string) => void
  /** Round 5 P3-19: the picked type, so the page's empty state can speak about it */
  onTypeChange?: (t: SubmissionType) => void
  /** Round 14.4: the domains of my batches (null while they load or when they failed to load) */
  domains?: Domain[] | null
  domainsState?: 'loading' | 'error' | 'ready'
}

const TABS: [SourceTab, string][] = [
  ['prompt', 'Describe it'],
  ['upload', 'Upload'],
  ['template', 'Template'],
]

/** Client-side check (the server checks again). Returns a problem or null. */
function fileProblem(f: File): string | null {
  const ext = f.name.toLowerCase().split('.').pop()
  if (ext === 'doc') return 'Old .doc files are not supported. Save it as .docx or PDF.'
  if (ext !== 'pdf' && ext !== 'docx') return 'Pick a PDF or a Word (.docx) file.'
  if (f.size > MAX_UPLOAD_MB * 1024 * 1024) return `This file is ${formatBytes(f.size)}. The limit is ${MAX_UPLOAD_MB} MB.`
  if (f.size === 0) return 'This file is empty.'
  return null
}

/** Example prompt shown in the empty "Describe it" box, one per submission type. */
const PROMPT_EXAMPLE: Record<SubmissionType, string> = {
  sql: 'Intermediate SQL assignment on joins and GROUP BY for IOI DA. Use a sales database with orders, customers and regions. 5 questions.',
  excel: 'Excel workbook on HR attrition: headcount and leavers by department with formulas, one chart and a short insights note.',
  notebook: 'Notebook on customer churn: EDA, a train/test split, one baseline model and the metrics explained in plain words.',
  github: 'Full-stack todo app with login, CRUD for tasks, input validation and a README with run steps. Submit a public GitHub repo.',
  dashboard: 'Power BI sales dashboard: revenue by region and month, top products, clear titles and three written insights.',
  code: 'Python script that cleans a sales CSV, handles missing values and prints monthly totals. Upload the .py file.',
}

/** Left panel: "Describe it" (AI), "Upload" (PDF/DOCX) or "Template". */
export default function SourcePanel({ initial, initialTab = 'prompt', existing, busy, disabled, onGenerate, onUpload, onTemplate, onTypeChange, domains = null, domainsState = 'ready' }: Props) {
  const [tab, setTab] = useState<SourceTab>(initialTab)
  const [input, setInput] = useState<PromptInput>(initial)
  // Round 14.4: a new assignment starts with the first domain of my batches once they are known (an existing draft
  // keeps its own domain, even one outside my batches).
  // Derived during render (no effect): a new assignment whose domain is not one of mine takes my first domain.
  const domain = (existing || (input.domain && domains?.includes(input.domain)) ? input.domain : (domains?.[0] ?? '')) as Domain
  const domainList = domainOptions(domains, domain, DOMAINS)
  const domainOk = !!domain
  const [marksText, setMarksText] = useState(String(initial.total_marks))
  const [marksTouched, setMarksTouched] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [instruction, setInstruction] = useState('')
  // Round 12B #15: once a draft exists, the template list folds away behind "Change template".
  const [showTemplates, setShowTemplates] = useState(!existing)
  const fileRef = useRef<HTMLInputElement>(null)
  const templates = useQuery({ queryKey: ['faculty', 'templates'], queryFn: () => api<TemplateSummary[]>('/faculty/templates'), staleTime: Infinity })

  const marks = Number(marksText)
  const marksOk = Number.isInteger(marks) && marks >= 1 && marks <= 200
  const promptOk = input.prompt.trim().length >= 15
  const isBusy = busy !== null
  const problem = file ? fileProblem(file) : null

  const settings = (
    <>
      <div className="flex flex-wrap gap-3">
        <div className="min-w-[140px] flex-1 space-y-1.5">
          <Label htmlFor="src-type">Type</Label>
          <Select
            value={input.submission_type}
            onValueChange={(v) => {
              setInput({ ...input, submission_type: v as SubmissionType })
              onTypeChange?.(v as SubmissionType)
            }}
          >
            <SelectTrigger id="src-type" className="w-full bg-card">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SUBMISSION_TYPES.map((t) => (
                <SelectItem key={t.value} value={t.value}>
                  {t.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-meta" data-testid="type-uploads">{STUDENT_UPLOADS[input.submission_type]}</p>
        </div>
        <div className="w-24 space-y-1.5">
          <Label htmlFor="src-marks">Total marks</Label>
          <Input
            id="src-marks"
            inputMode="numeric"
            value={marksText}
            onChange={(e) => {
              setMarksText(e.target.value)
              setMarksTouched(true)
            }}
            aria-invalid={!marksOk}
            className="bg-card tabular-nums"
          />
        </div>
        <div className="w-28 space-y-1.5">
          <Label htmlFor="src-domain">Domain</Label>
          <Select value={domain || undefined} onValueChange={(v) => setInput({ ...input, domain: v as Domain })} disabled={!domainList.length}>
            <SelectTrigger id="src-domain" className="w-full bg-card">
              <SelectValue placeholder={domainsState === 'loading' ? 'Loading…' : domainsState === 'error' ? 'Unavailable' : 'None'} />
            </SelectTrigger>
            <SelectContent>
              {domainList.map((d) => (
                <SelectItem key={d} value={d}>
                  {d}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      {!marksOk && <p className="text-meta text-status-warning-fg">Total marks must be a whole number from 1 to 200.</p>}
      {!domainOk && domainsState === 'error' && <p className="text-meta text-status-warning-fg">Couldn't load your batches, so no domain can be picked. Reload the page.</p>}
      {!domainOk && domainsState === 'ready' && <p className="text-meta text-status-warning-fg">You are not in any batch yet, so there is no domain to pick. Ask an admin to add you to a batch.</p>}
    </>
  )

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-base font-semibold">Start from</h2>
      <div role="tablist" aria-label="Source" className="grid grid-cols-3 gap-1 rounded-[10px] border bg-[#EBF0EC] p-1">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={cn(
              'min-h-9 rounded-[7px] border text-sm transition-colors',
              tab === key
                ? 'border-border bg-card font-semibold shadow-[0_1px_2px_rgba(23,34,29,0.08)]'
                : 'border-transparent font-medium text-[#475249] hover:text-foreground',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'prompt' && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            if (promptOk && marksOk && domainOk && !isBusy) onGenerate({ ...input, domain, total_marks: marks })
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="src-prompt">What should students do?</Label>
            <Textarea
              id="src-prompt"
              rows={6}
              value={input.prompt}
              onChange={(e) => setInput({ ...input, prompt: e.target.value })}
              placeholder={PROMPT_EXAMPLE[input.submission_type]}
              className="bg-card"
            />
            {!promptOk && input.prompt.length > 0 && <p className="text-meta">Add a little more detail (at least 15 characters).</p>}
          </div>
          {settings}
          <Button type="submit" variant={existing ? 'outline' : 'default'} disabled={!promptOk || !marksOk || !domainOk || isBusy || disabled}>
            {busy === 'prompt' && <Loader2 className="size-4 animate-spin" />}
            {busy === 'prompt' ? 'Drafting…' : existing ? 'Regenerate draft' : 'Generate draft'}
          </Button>
          <p className="text-meta">The AI drafts the title, questions and rubric. You can edit everything before publishing.</p>
        </form>
      )}

      {tab === 'upload' && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            if (file && !problem && marksOk && domainOk && !isBusy) onUpload({ ...input, domain, total_marks: marks, total_marks_explicit: marksTouched, file, instruction: instruction.trim() })
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="src-file">Assignment document</Label>
            <input
              ref={fileRef}
              id="src-file"
              type="file"
              accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              className="sr-only"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            {file ? (
              <div className="flex items-center gap-3 rounded-lg border bg-card px-3 py-2.5">
                <FileText className="size-5 shrink-0 text-link" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium" title={file.name}>
                    {file.name}
                  </span>
                  <span className="text-meta">{formatBytes(file.size)}</span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Remove file"
                  onClick={() => {
                    setFile(null)
                    if (fileRef.current) fileRef.current.value = ''
                  }}
                >
                  <X className="size-4" />
                </Button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  const f = e.dataTransfer.files?.[0]
                  if (f) setFile(f)
                }}
                className="flex flex-col items-center gap-1.5 rounded-lg border border-dashed bg-card px-4 py-6 text-center transition-colors hover:border-link/60 focus-visible:outline-2 focus-visible:outline-ring"
              >
                <Upload className="size-5 text-link" />
                <span className="font-medium">Choose a PDF or Word file</span>
                <span className="text-meta">or drop it here · up to {MAX_UPLOAD_MB} MB</span>
              </button>
            )}
            {problem && <p className="text-meta text-status-warning-fg">{problem}</p>}
          </div>
          {settings}
          <div className="space-y-1.5">
            <Label htmlFor="src-instruction">
              Extra instruction <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Textarea
              id="src-instruction"
              rows={2}
              maxLength={1000}
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder="e.g. Use only Part B. Give more weight to query correctness."
              className="bg-card"
            />
          </div>
          <Button type="submit" variant={existing ? 'outline' : 'default'} disabled={!file || !!problem || !marksOk || !domainOk || isBusy || disabled}>
            {busy === 'upload' && <Loader2 className="size-4 animate-spin" />}
            {busy === 'upload' ? 'Reading the document…' : existing ? 'Replace with this document' : 'Convert to draft'}
          </Button>
          <p className="text-meta">
            The AI keeps your questions as they are and fills in what's missing, like a rubric or SQL sample data. You review everything before publishing.
          </p>
        </form>
      )}

      {tab === 'template' && existing && !showTemplates && (
        <div className="flex flex-col items-start gap-2">
          <p className="text-meta">Your draft is on the right. Picking another template replaces it.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => setShowTemplates(true)} disabled={isBusy || disabled}>
            Change template
          </Button>
        </div>
      )}

      {tab === 'template' && showTemplates && (
        <div className="flex flex-col gap-2">
          {templates.isPending && <p className="text-meta">Loading templates…</p>}
          {templates.isError && <p className="text-meta">Couldn't load templates. Try again.</p>}
          {templates.data?.map((t) => (
            <button
              key={t.id}
              type="button"
              disabled={isBusy || disabled}
              onClick={() => onTemplate(t.id)}
              className="flex items-center gap-3 rounded-lg border bg-card px-4 py-3 text-left transition-colors hover:border-link/50 disabled:opacity-60"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="font-semibold">{t.name}</span>
                <span className="text-meta">{t.summary}</span>
              </span>
              {busy === t.id ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : <ChevronRight className="size-4 text-muted-foreground" />}
            </button>
          ))}
          <p className="text-meta">Each template includes questions, marking rules and any supporting material needed for that assignment.</p>
          {existing && (
            <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setShowTemplates(false)}>
              Hide templates
            </Button>
          )}
        </div>
      )}
    </section>
  )
}
