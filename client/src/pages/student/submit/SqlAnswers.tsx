import { useEffect, useState } from 'react'
import { withoutOwnNumber } from '@/lib/questionText'
import { Loader2, Play } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import StableTextarea from '@/components/StableTextarea'
import { useCodeKeys } from '@/lib/useCodeKeys'

type RunResult =
  | { ok: true; columns: string[]; rows: unknown[][]; row_count: number; ms: number }
  | { ok: false; error: string; line: number | null }

interface Props {
  assignmentId: string
  questions: { label: string; prompt: string }[]
  answers: string[]
  /** One answer changed. The box keeps its own text; this only reports it upward. */
  onChange: (index: number, value: string) => void
  disabled?: boolean
}

/** One monospace query box per question. "Run" shows only the student's own output on the sample data. */
export default function SqlAnswers({ assignmentId, questions, answers, onChange, disabled }: Props) {
  return (
    <>
      {/* Round 13 #15: the keys and what Run does, said once for every box (each box also has its own screen-reader hint). */}
      <p className="text-meta border-b px-4 py-2.5 sm:px-5" data-testid="sql-keys-hint">
        Tab indents · Esc then Tab moves on · Ctrl+Enter runs. Run uses the sample data and shows only your output; answers are checked after you submit.
      </p>
    <ol className="flex flex-col divide-y">
      {questions.map((q, i) => (
        <SqlQuestion
          key={q.label}
          assignmentId={assignmentId}
          label={q.label}
          prompt={q.prompt}
          value={answers[i] ?? ''}
          disabled={disabled}
          onChange={(v) => onChange(i, v)}
        />
      ))}
    </ol>
    </>
  )
}

function SqlQuestion({ assignmentId, label, prompt, value: initial, onChange, disabled }: { assignmentId: string; label: string; prompt: string; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  // Round 2 P0: the box is uncontrolled (StableTextarea); React never writes it while the student types.
  // `value` here only mirrors it, for Run and "edited since this run". The parent gets it debounced.
  const [value, setValue] = useState(initial)
  // A value from outside (resubmit prefill) also counts for Run; while typing it equals the typed text anyway.
  useEffect(() => setValue(initial), [initial])
  const [result, setResult] = useState<RunResult | null>(null)
  const [ran, setRan] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const codeKeys = useCodeKeys()
  async function run() {
    setRunning(true)
    try {
      setResult(await api<RunResult>(`/student/assignments/${assignmentId}/run-sql`, { method: 'POST', body: JSON.stringify({ query: value }) }))
      setRan(value)
    } catch (e) {
      setResult({ ok: false, error: (e as Error).message, line: null })
      setRan(value)
    } finally {
      setRunning(false)
    }
  }
  const stale = result && ran !== value
  return (
    <li className="flex flex-col gap-2 px-4 py-4 sm:px-5">
      <div className="flex gap-2">
        <span className="w-7 shrink-0 font-semibold tabular-nums">{label}</span>
        <p className="leading-relaxed">{withoutOwnNumber(label, prompt)}</p>
      </div>
      <StableTextarea
        aria-label={`Your query for ${label}`}
        rows={Math.min(14, Math.max(6, value.split('\n').length + 1))}
        value={initial}
        onLive={setValue}
        onValue={onChange}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && value.trim() && !running) {
            e.preventDefault()
            void run()
            return
          }
          codeKeys.onKeyDown(e)
        }}
        onFocus={codeKeys.onFocus}
        aria-describedby={`sql-keys-${label}`}
        placeholder="SELECT …"
        spellCheck={false}
        disabled={disabled}
        // Round 13.2: the base textarea sizes to its content with a 64px floor, so `rows` alone did nothing. Lines are
        // 20px (leading-5): start at 6 lines and grow with the text up to 14, then scroll. 1.125rem = padding + border.
        className="font-mono text-[13px] leading-5 min-h-[calc(6*1.25rem+1.125rem)] max-h-[calc(14*1.25rem+1.125rem)] overflow-y-auto"
      />
      <span id={`sql-keys-${label}`} className="sr-only">Tab indents. Press Escape, then Tab, to move on. Control+Enter runs the query on the sample data.</span>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={run} disabled={!value.trim() || running || disabled}>
          {running ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
          Run
        </Button>
      </div>
      {result && (
        <div className={stale ? 'opacity-60' : undefined}>
          {stale && <p className="text-meta mb-1">Edited since this run.</p>}
          {result.ok ? (
            <div className="overflow-hidden rounded-lg border">
              <div className="max-h-64 overflow-auto">
                <table className="w-full text-left font-mono text-[12.5px]">
                  <thead className="sticky top-0 bg-muted">
                    <tr>
                      {result.columns.map((c) => (
                        <th key={c} className="px-2.5 py-1.5 font-semibold whitespace-nowrap">
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((r, i) => (
                      <tr key={i} className="border-t">
                        {r.map((v, j) => (
                          <td key={j} className="px-2.5 py-1 whitespace-nowrap tabular-nums">
                            {v === null ? <span className="text-muted-foreground">NULL</span> : String(v)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="text-meta border-t px-2.5 py-1.5">
                {result.row_count} {result.row_count === 1 ? 'row' : 'rows'}
                {result.row_count > result.rows.length ? `, first ${result.rows.length} shown` : ''} · {Math.round(result.ms)} ms
              </div>
              {result.row_count === 0 && <div className="text-meta border-t px-2.5 py-1.5">{label} returned no rows. Is that expected?</div>}
            </div>
          ) : (
            <p className="rounded-lg bg-status-warning-bg px-3 py-2 font-mono text-[12.5px] text-status-warning-fg">
              {result.error}
            </p>
          )}
        </div>
      )}
    </li>
  )
}
