import { useState, type ReactNode } from 'react'
import { answerKeySummary } from '@/lib/answerKey'
import { AlertTriangle, ArrowDown, ArrowUp, ChevronRight, Loader2, Lock, Plus, ShieldCheck, Trash2 } from 'lucide-react'
import { DOMAINS, type Domain } from '@/lib/types'
import { domainOptions } from '@/lib/facultyDomains'
import { TYPE_LABEL, hasOuterOrderBy, type DraftDoc, type Question, type ValueCheck, type QuestionCheckState } from '@/lib/assignments'
import StatusBadge from '@/components/StatusBadge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import StableInput from '@/components/StableInput'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import RubricEditor from './RubricEditor'
import QueryCheckView from './QueryCheckView'

const NOTES_LABEL: Record<DraftDoc['submission_type'], string> = {
  sql: 'Tables and columns',
  excel: 'Required sheets, formulas and charts',
  notebook: 'Dataset and expected metrics',
  github: 'Required features',
  dashboard: 'Required visuals and KPIs',
  code: 'Required behaviour and sample inputs',
}

/** Lines in the notes that warn about the document itself ("Document states 200 marks but only 9 questions (180)"). */
const WARNING_LINE = /\b(warning|inconsisten|mismatch|but only|does not match|doesn't match|do not match|don't match|unclear|ambiguous|check this)\b/i

/**
 * Round 12B #14: the grader notes as "Answer key & marking guide", folded by default with a one-line summary. Any
 * warning line in them stays visible while folded. The content and how it is made are unchanged.
 */
function AnswerKey({ notes, summary, readOnly, onChange }: { notes: string; summary: string; readOnly?: boolean; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false)
  const warnings = notes
    .split(/\n+/)
    .map((l) => l.replace(/^[\s*•-]+/, '').trim())
    .filter((l) => l && WARNING_LINE.test(l))
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-dashed bg-muted/40 p-3" data-testid="answer-key">
      <button type="button" aria-expanded={open} aria-controls="d-grader-body" onClick={() => setOpen(!open)} className="flex items-start gap-1.5 text-left">
        <ChevronRight className={`mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
        <span className="flex min-w-0 flex-col">
          <span className="flex flex-wrap items-center gap-x-1.5 text-sm font-medium">
            <Lock className="size-3.5 text-muted-foreground" aria-hidden />
            Answer key &amp; marking guide
            <span className="font-normal text-muted-foreground">· students never see this</span>
          </span>
          {!open && <span className="text-meta">{summary}</span>}
        </span>
      </button>
      {warnings.length > 0 && (
        <ul className="flex flex-col gap-1 rounded-md bg-status-warning-bg px-2.5 py-1.5 text-[13px] text-status-warning-fg" data-testid="answer-key-warnings">
          {warnings.map((w) => (
            <li key={w} className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>{w}</span>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div id="d-grader-body">
          <Label htmlFor="d-grader" className="sr-only">
            Answer key and marking guide
          </Label>
          <Textarea
            id="d-grader"
            rows={6}
            value={notes}
            readOnly={readOnly}
            placeholder="Expected approach, edge cases in the data, common mistakes. The AI uses these when it marks."
            onChange={(e) => onChange(e.target.value)}
          />
        </div>
      )}
    </div>
  )
}

function Block({ title, tag, hint, action, field, children }: { title: string; tag?: ReactNode; hint?: string; action?: ReactNode; field?: string; children: ReactNode }) {
  return (
    <div data-field={field} className="flex flex-col gap-2.5 border-t px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 className="text-sm font-semibold">{title}</h3>
          {tag}
          {hint && <span className="text-meta">{hint}</span>}
        </div>
        {action}
      </div>
      {children}
    </div>
  )
}

interface Props {
  /** Round 14.4: the domains of my batches (null while they load or failed: only the draft's own domain is listed) */
  domains?: Domain[] | null
  doc: DraftDoc
  onChange: (patch: Partial<DraftDoc>) => void
  readOnly: boolean
  saveLabel: ReactNode
  footer?: ReactNode
  /** SQL only: check state per question, and the "Check queries" action */
  checks?: QuestionCheckState[]
  checking?: boolean
  onCheckQueries?: () => void
  /** "Made from <file> · View original", for drafts made from an uploaded document */
  sourceFile?: ReactNode
  /** Excel, dashboard and notebook: the Dataset section */
  datasetBlock?: ReactNode
}

const HEADING: Record<string, string> = { template: 'Template draft', upload: 'Draft from your document' }

/** The editable AI/template draft (design/Create: right card). */
export default function DraftCard({ doc, onChange, readOnly, saveLabel, footer, checks, checking, onCheckQueries, sourceFile, datasetBlock, domains = null }: Props) {
  // Round 14.4: my batches' domains, plus this draft's own domain if it is another one (shown, never changed).
  const domainList = domains ? domainOptions(domains, doc.domain, DOMAINS) : DOMAINS.filter((d) => d === doc.domain)
  const sql = doc.submission_type === 'sql'
  const origin = doc.origin
  const setQ = (i: number, patch: Partial<Question>) => onChange({ questions: doc.questions.map((q, j) => (j === i ? { ...q, ...patch } : q)) })
  const moveQ = (from: number, to: number) => {
    const next = [...doc.questions]
    const [q] = next.splice(from, 1)
    next.splice(to, 0, q)
    onChange({ questions: next })
  }

  return (
    <section aria-label="Assignment draft" className="min-w-0 rounded-xl border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-4 pb-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-base font-semibold">{readOnly ? 'Assignment' : (HEADING[origin?.source ?? ''] ?? 'AI draft')}</h2>
          {!readOnly && <span className="text-meta">Everything below is editable</span>}
        </div>
        <span className="text-meta" aria-live="polite">
          {saveLabel}
        </span>
        {sourceFile && <div className="w-full">{sourceFile}</div>}
      </div>

      <fieldset disabled={readOnly} className="contents">
        <div className="flex flex-col gap-3 px-5 pb-4">
          <div className="space-y-1.5">
            <Label htmlFor="d-title">Title</Label>
            <StableInput id="d-title" value={doc.title} onValue={(v) => onChange({ title: v })} className="font-medium" />
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <span className="text-sm font-medium">Type</span>
              <div className="flex h-9 items-center">
                <StatusBadge label={TYPE_LABEL[doc.submission_type]} tone="neutral" />
              </div>
            </div>
            <div className="w-28 space-y-1.5">
              <Label htmlFor="d-domain">Domain</Label>
              <Select value={doc.domain} onValueChange={(v) => onChange({ domain: v as Domain })} disabled={readOnly}>
                <SelectTrigger id="d-domain" className="w-full">
                  <SelectValue />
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
          <div className="space-y-1.5">
            <Label htmlFor="d-task">Task description</Label>
            <Textarea id="d-task" rows={4} value={doc.problem_statement} onChange={(e) => onChange({ problem_statement: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="d-notes">{NOTES_LABEL[doc.submission_type]}</Label>
            <Textarea id="d-notes" rows={3} value={doc.type_notes} onChange={(e) => onChange({ type_notes: e.target.value })} />
          </div>
          <AnswerKey notes={doc.grader_notes ?? ''} summary={answerKeySummary(doc)} readOnly={readOnly} onChange={(v) => onChange({ grader_notes: v })} />
        </div>

        <Block
          title="Questions"
          field="questions"
          hint={sql ? 'Model answer for each' : undefined}
          action={
            sql && !readOnly && onCheckQueries ? (
              <Button type="button" variant="outline" size="sm" onClick={onCheckQueries} disabled={checking}>
                {checking ? <Loader2 className="size-4 animate-spin" /> : <ShieldCheck className="size-4" />}
                {checking ? 'Checking…' : 'Check queries'}
              </Button>
            ) : undefined
          }
        >
          <ol className="flex flex-col gap-3">
            {doc.questions.map((q, i) => (
              <li key={i} data-field={`q-${i}`} className="flex flex-col gap-2 rounded-lg border p-3">
                <div className="flex items-start gap-2">
                  <span className="w-7 pt-2 font-semibold tabular-nums">Q{i + 1}</span>
                  <Textarea
                    aria-label={`Question ${i + 1}`}
                    rows={2}
                    value={q.prompt}
                    onChange={(e) => setQ(i, { prompt: e.target.value })}
                    className="min-h-0 flex-1"
                  />
                  {!readOnly && (
                    <div className="flex flex-col">
                      <Button type="button" variant="ghost" size="icon-sm" aria-label="Move question up" disabled={i === 0} onClick={() => moveQ(i, i - 1)}>
                        <ArrowUp className="size-4" />
                      </Button>
                      <Button type="button" variant="ghost" size="icon-sm" aria-label="Move question down" disabled={i === doc.questions.length - 1} onClick={() => moveQ(i, i + 1)}>
                        <ArrowDown className="size-4" />
                      </Button>
                      <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove question" onClick={() => onChange({ questions: doc.questions.filter((_, j) => j !== i) })}>
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  )}
                </div>
                {sql && (
                  <div className="ml-9 flex flex-col gap-1.5">
                    <Label htmlFor={`d-ref-${i}`} className="text-xs text-muted-foreground">
                      Model answer (SQLite query)
                    </Label>
                    <Textarea
                      id={`d-ref-${i}`}
                      rows={Math.min(8, Math.max(3, q.reference_query.split('\n').length))}
                      value={q.reference_query}
                      onChange={(e) => {
                        const v = e.target.value
                        // Keep "Row order matters" on its default (ORDER BY at the end) unless faculty changed it.
                        const onDefault = q.order_matters === hasOuterOrderBy(q.reference_query)
                        setQ(i, onDefault ? { reference_query: v, order_matters: hasOuterOrderBy(v) } : { reference_query: v })
                      }}
                      spellCheck={false}
                      className="font-mono text-[13px]"
                    />
                    <label className="flex items-center gap-2 text-[13px] text-muted-foreground">
                      <Checkbox checked={q.order_matters} onCheckedChange={(v) => setQ(i, { order_matters: v === true })} />
                      Row order matters
                      <span className="text-xs">(on by default when the query ends with ORDER BY)</span>
                    </label>
                    {checks?.[i] && <QueryCheckView state={checks[i]} />}
                  </div>
                )}
              </li>
            ))}
          </ol>
          {!readOnly && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() => onChange({ questions: [...doc.questions, { prompt: '', reference_query: '', order_matters: false }] })}
            >
              <Plus className="size-4" /> Add question
            </Button>
          )}
        </Block>

        {sql && (
          <Block title="Database" hint="Students see the tables; the model answers run on this data">
            {origin?.sample_data_ai_generated && !readOnly && (
              <p role="note" className="flex items-start gap-2 rounded-md bg-status-warning-bg px-3 py-2 text-[13px] text-status-warning-fg">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                Sample data created by AI. Check it before publishing.
              </p>
            )}
            <details className="group rounded-lg border">
              <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Schema (CREATE TABLE)</summary>
              <Textarea
                aria-label="SQL schema"
                rows={10}
                value={doc.sql_schema}
                onChange={(e) => onChange({ sql_schema: e.target.value })}
                spellCheck={false}
                className="rounded-none border-0 border-t font-mono text-[13px]"
              />
            </details>
            <details className="group rounded-lg border">
              <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Sample data (INSERT)</summary>
              <Textarea
                aria-label="SQL sample data"
                rows={12}
                value={doc.sql_seed}
                onChange={(e) => onChange({ sql_seed: e.target.value })}
                spellCheck={false}
                className="rounded-none border-0 border-t font-mono text-[13px]"
              />
            </details>
          </Block>
        )}

        {datasetBlock}

        {(doc.submission_type === 'excel' || doc.submission_type === 'dashboard') && (
          <Block
            title="Value checks"
            hint={
              doc.submission_type === 'excel'
                ? 'Code looks for each answer in every cell of the workbook. Leave empty to run only the structural checks.'
                : 'The AI reads each KPI from the dashboard; code compares it with the expected value. Optional.'
            }
          >
            {(doc.value_checks ?? []).length > 0 && (
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="bg-muted text-left text-[13px] text-muted-foreground">
                    <tr>
                      <th className="w-20 px-2 py-1.5 font-medium">Question</th>
                      <th className="px-2 py-1.5 font-medium">Label</th>
                      <th className="w-40 px-2 py-1.5 font-medium">Expected</th>
                      <th className="w-28 px-2 py-1.5 font-medium">Tolerance</th>
                      {!readOnly && <th className="w-10" />}
                    </tr>
                  </thead>
                  <tbody>
                    {(doc.value_checks ?? []).map((v, i) => {
                      const setV = (patch: Partial<ValueCheck>) =>
                        onChange({ value_checks: (doc.value_checks ?? []).map((x, j) => (j === i ? { ...x, ...patch } : x)) })
                      return (
                        <tr key={i} className="border-t">
                          <td className="px-2 py-1.5">
                            <Input aria-label={`Value check ${i + 1} question`} placeholder="Q1" value={v.question ?? ''} onChange={(e) => setV({ question: e.target.value.toUpperCase().slice(0, 4) })} />
                          </td>
                          <td className="px-2 py-1.5">
                            <Input aria-label={`Value check ${i + 1} label`} value={v.label} onChange={(e) => setV({ label: e.target.value })} />
                          </td>
                          <td className="px-2 py-1.5">
                            <Input aria-label={`Value check ${i + 1} expected value`} value={v.expected} onChange={(e) => setV({ expected: e.target.value })} className="tabular-nums" />
                            {v.percent && <span className="mt-0.5 block text-[12px] text-muted-foreground">A fraction: 0.6 = 60%</span>}
                          </td>
                          <td className="px-2 py-1.5">
                            <Input
                              aria-label={`Value check ${i + 1} tolerance`}
                              type="number"
                              min={0}
                              step="any"
                              value={v.tolerance}
                              onChange={(e) => setV({ tolerance: Math.max(0, Number(e.target.value) || 0) })}
                              className="tabular-nums"
                            />
                          </td>
                          {!readOnly && (
                            <td className="px-1 py-1.5">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                aria-label="Remove value check"
                                onClick={() => onChange({ value_checks: (doc.value_checks ?? []).filter((_, j) => j !== i) })}
                              >
                                <Trash2 className="size-4" />
                              </Button>
                            </td>
                          )}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="text-meta">Numbers match within the tolerance; text matches ignoring case.</p>
            {!readOnly && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-start"
                disabled={(doc.value_checks ?? []).length >= 20}
                onClick={() => onChange({ value_checks: [...(doc.value_checks ?? []), { label: '', expected: '', tolerance: 0 }] })}
              >
                <Plus className="size-4" /> Add value check
              </Button>
            )}
          </Block>
        )}

        <Block
          title="Rubric"
          field="rubric"
          tag={
            origin?.rubric_ai_suggested && !readOnly ? (
              <span title="Your document had no rubric, so the AI suggested this one. Edit it as needed.">
                <StatusBadge label="AI suggested" tone="neutral" />
              </span>
            ) : undefined
          }
          hint={origin?.rubric_ai_suggested && !readOnly ? 'Your document had no rubric' : undefined}
        >
          <RubricEditor
            rubric={doc.rubric}
            total={doc.total_marks}
            readOnly={readOnly}
            onChange={(rubric) => onChange({ rubric })}
            onTotalChange={(total_marks) => onChange({ total_marks })}
          />
        </Block>
      </fieldset>

      {footer && <div className="border-t px-5 py-4">{footer}</div>}
    </section>
  )
}
