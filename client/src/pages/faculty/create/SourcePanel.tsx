import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Loader2 } from 'lucide-react'
import { api } from '@/lib/api'
import { DOMAINS, type Domain } from '@/lib/types'
import { SUBMISSION_TYPES, type SubmissionType, type TemplateSummary } from '@/lib/assignments'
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

interface Props {
  initial: PromptInput
  initialTab?: 'prompt' | 'template'
  /** "Generate draft" on a new assignment, "Regenerate draft" on an existing one */
  generateLabel: string
  busy: 'prompt' | string | null
  disabled?: boolean
  onGenerate: (input: PromptInput) => void
  onTemplate: (templateId: string) => void
}

/** Left panel: "Describe it" (AI) or "Template". Upload comes in Step 10. */
export default function SourcePanel({ initial, initialTab = 'prompt', generateLabel, busy, disabled, onGenerate, onTemplate }: Props) {
  const [tab, setTab] = useState<'prompt' | 'template'>(initialTab)
  const [input, setInput] = useState<PromptInput>(initial)
  const [marksText, setMarksText] = useState(String(initial.total_marks))
  const templates = useQuery({ queryKey: ['faculty', 'templates'], queryFn: () => api<TemplateSummary[]>('/faculty/templates'), staleTime: Infinity })

  const marks = Number(marksText)
  const marksOk = Number.isInteger(marks) && marks >= 1 && marks <= 200
  const promptOk = input.prompt.trim().length >= 15
  const isBusy = busy !== null

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-base font-semibold">Start from</h2>
      <div role="tablist" aria-label="Source" className="grid grid-cols-2 gap-1 rounded-[10px] border bg-[#EBF0EC] p-1">
        {(
          [
            ['prompt', 'Describe it'],
            ['template', 'Template'],
          ] as const
        ).map(([key, label]) => (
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

      {tab === 'prompt' ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            if (promptOk && marksOk && !isBusy) onGenerate({ ...input, total_marks: marks })
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="src-prompt">What should students do?</Label>
            <Textarea
              id="src-prompt"
              rows={6}
              value={input.prompt}
              onChange={(e) => setInput({ ...input, prompt: e.target.value })}
              placeholder="Intermediate SQL assignment on joins and GROUP BY for IOI DA. Use a sales database with orders, customers and regions. 5 questions."
              className="bg-card"
            />
            {!promptOk && input.prompt.length > 0 && <p className="text-meta">Add a little more detail (at least 15 characters).</p>}
          </div>
          <div className="flex flex-wrap gap-3">
            <div className="min-w-[140px] flex-1 space-y-1.5">
              <Label htmlFor="src-type">Type</Label>
              <Select value={input.submission_type} onValueChange={(v) => setInput({ ...input, submission_type: v as SubmissionType })}>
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
            </div>
            <div className="w-24 space-y-1.5">
              <Label htmlFor="src-marks">Total marks</Label>
              <Input
                id="src-marks"
                inputMode="numeric"
                value={marksText}
                onChange={(e) => setMarksText(e.target.value)}
                aria-invalid={!marksOk}
                className="bg-card tabular-nums"
              />
            </div>
            <div className="w-28 space-y-1.5">
              <Label htmlFor="src-domain">Domain</Label>
              <Select value={input.domain} onValueChange={(v) => setInput({ ...input, domain: v as Domain })}>
                <SelectTrigger id="src-domain" className="w-full bg-card">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DOMAINS.map((d) => (
                    <SelectItem key={d} value={d}>
                      {d}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {!marksOk && <p className="text-meta text-status-warning-fg">Total marks must be a whole number from 1 to 200.</p>}
          <Button type="submit" variant={generateLabel.startsWith('Re') ? 'outline' : 'default'} disabled={!promptOk || !marksOk || isBusy || disabled}>
            {busy === 'prompt' && <Loader2 className="size-4 animate-spin" />}
            {busy === 'prompt' ? 'Drafting… about a minute' : generateLabel}
          </Button>
          <p className="text-meta">The AI drafts the title, questions and rubric. You can edit everything before publishing.</p>
        </form>
      ) : (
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
          <p className="text-meta">Each template is complete, including SQL schema, sample data and reference queries.</p>
        </div>
      )}
    </section>
  )
}
