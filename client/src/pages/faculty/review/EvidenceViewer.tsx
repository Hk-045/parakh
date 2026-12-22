import { useEffect, useMemo, useRef, useState } from 'react'
import { withoutOwnNumber } from '@/lib/questionText'
import StatusBadge from '@/components/StatusBadge'
import { VerifyChip, type VerifyKind } from '@/components/CheckBadge'
import { cn } from '@/lib/utils'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  CELL_FLAG,
  chipText,
  CrossChecks,
  ExcelChecks,
  MiniTable,
  StaticChecks,
  VisualsList,
  type Detail,
  type Evidence,
  type QuestionCheck,
  type StaticReport,
} from '../SubmissionPanel'

// ---- What the server sends for the middle column (values were masked at ingestion) --------------------

export type Viewer =
  | { kind: 'none' }
  | { kind: 'files'; files: { path: string; numbered: string; lines: number; truncated: boolean }[]; sample_outputs: { sample: number; input: string; output: string | null }[] }
  | {
      kind: 'notebook'
      cells: { cell: number; type: 'code' | 'markdown'; execution_count: number | null; source: string; outputs: { kind: string; text: string }[]; error: { ename: string; evalue: string } | null }[]
    }
  | { kind: 'sql'; questions: { label: string; prompt: string; query: string }[] }
  | {
      kind: 'excel'
      sheets: {
        name: string
        formulas: { cell: string; formula: string; value: string | null; display?: string }[]
        first_rows: { row: number; cells: Record<string, string> }[]
        text_cells: { cell: string; text: string }[]
      }[]
    }
  | { kind: 'pages'; insights: string | null }

/** An evidence chip the faculty clicked: the viewer opens and highlights it (Round 6: one amber outline everywhere). n changes on every click. */
export type Focus = (Evidence & { check?: string; n: number }) | null

/** "cell 7" (how notebook evidence is stored) → 7 */
const cellOf = (e: Evidence & { check?: string }) => {
  const m = e.file?.match(/^cell (\d+)$/i)
  return m ? Number(m[1]) : null
}

function useScrollTo(dep: unknown) {
  const ref = useRef<HTMLElement | null>(null)
  useEffect(() => {
    ref.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [dep])
  return ref
}

export default function EvidenceViewer({ viewer, detail, focus }: { viewer: Viewer; detail: Detail | undefined; focus: Focus }) {
  const checksRef = useRef<HTMLDivElement>(null)
  // {check: "Data leakage"}: scroll to that check in the lists below the work.
  useEffect(() => {
    if (!focus?.check) return
    // The check lists start closed: open them so the check can be shown.
    checksRef.current?.querySelectorAll('details[data-checks]').forEach((d) => ((d as HTMLDetailsElement).open = true))
    const el = checksRef.current?.querySelector(`[data-check="${CSS.escape(focus.check.toLowerCase())}"]`) ?? checksRef.current
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [focus])

  const r = detail?.evaluation?.ai_result
  return (
    <div className="flex flex-col gap-5">
      {viewer.kind === 'files' && <FilesViewer viewer={viewer} focus={focus} report={detail?.static_check ?? null} />}
      {viewer.kind === 'notebook' && <NotebookViewer viewer={viewer} focus={focus} report={detail?.static_check ?? null} />}
      {viewer.kind === 'sql' && <SqlViewer viewer={viewer} focus={focus} checks={detail?.sql_check?.results ?? []} typedIn={detail?.sql_check?.typed_in ?? []} />}
      {viewer.kind === 'excel' && <ExcelViewer viewer={viewer} focus={focus} />}
      {viewer.kind === 'pages' && <PagesViewer pages={detail?.pages ?? []} insights={viewer.insights} focus={focus} />}
      {viewer.kind === 'none' && (
        <div className="rounded-xl border border-dashed bg-card p-6 text-sm text-muted-foreground">
          Nothing could be read from this submission. Open the student's files or repository from the details below and mark it from the rubric.
        </div>
      )}

      <div ref={checksRef} className="flex flex-col gap-5">
        {detail?.excel_check && <ExcelChecks report={detail.excel_check} />}
        {detail?.static_check && <StaticChecks report={detail.static_check} />}
        {r?.cross_check && <CrossChecks check={r.cross_check} onOpen={() => undefined} />}
        {r?.visuals && r.visuals.length > 0 && <VisualsList visuals={r.visuals} />}
      </div>
    </div>
  )
}

// ---- Repos and code: file list + code with line numbers ------------------------------------------------

/** "  12| code" → [12, "code"]; lines that are not numbered (e.g. "… cut here") keep a null number. */
function parseNumbered(text: string): { n: number | null; text: string }[] {
  return text.split('\n').map((l) => {
    const m = l.match(/^\s*(\d+)\| ?(.*)$/)
    return m ? { n: Number(m[1]), text: m[2] } : { n: null, text: l }
  })
}

function FilesViewer({ viewer, focus, report }: { viewer: Extract<Viewer, { kind: 'files' }>; focus: Focus; report: StaticReport | null }) {
  const files = viewer.files
  const [path, setPath] = useState<string>(files.find((f) => /readme/i.test(f.path))?.path ?? files[0]?.path ?? '')
  const range = focus?.file && files.some((f) => f.path === focus.file) ? { start: focus.line_start ?? 0, end: focus.line_end ?? focus.line_start ?? 0 } : null
  useEffect(() => {
    if (focus?.file && files.some((f) => f.path === focus.file)) setPath(focus.file)
  }, [focus, files])
  const file = files.find((f) => f.path === path)
  const lines = useMemo(() => (file ? parseNumbered(file.numbered) : []), [file])
  // Lines static checks point at (warning ones), to mark them in the gutter.
  const flagged = useMemo(() => {
    const set = new Set<number>()
    for (const c of report?.checks ?? []) {
      if (c.status !== 'fail' && c.status !== 'warn') continue
      for (const r of c.refs) if (r.file === path && r.line_start) for (let i = r.line_start; i <= (r.line_end ?? r.line_start); i++) set.add(i)
    }
    return set
  }, [report, path])
  const target = useScrollTo(`${focus?.n}-${path}`)
  const sampleRef = useScrollTo(focus?.sample ? focus.n : null)

  if (!files.length) return <p className="text-meta">No files were read.</p>
  const inRange = (n: number | null) => !!range && focus?.file === path && n !== null && n >= range.start && n <= range.end
  return (
    <section aria-label="Files" className="flex flex-col gap-3">
      <div className="flex min-h-0 overflow-hidden rounded-xl border bg-card">
        <ul className="max-h-[max(300px,calc(100dvh-230px))] w-52 shrink-0 overflow-y-auto border-r py-1 text-[13px]" aria-label="Files read">
          {files.map((f) => (
            <li key={f.path}>
              <button
                type="button"
                onClick={() => setPath(f.path)}
                title={f.path}
                className={cn(
                  'block w-full truncate px-3 py-1 text-left font-mono text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                  f.path === path && 'bg-[#EEF5F0] font-semibold text-primary',
                )}
              >
                {f.path}
              </button>
            </li>
          ))}
        </ul>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2 border-b px-3 py-2 text-xs">
            <span className="truncate font-mono font-medium">{path}</span>
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {file?.lines} lines{file?.truncated ? ' · cut for length' : ''}
            </span>
          </div>
          <pre className="max-h-[max(267px,calc(100dvh-263px))] overflow-x-hidden overflow-y-auto bg-[#17221D] py-2 font-mono text-[12.5px] leading-[1.6] text-[#DCE5DD]">
            {lines.map((l, i) => (
              <div
                key={i}
                ref={inRange(l.n) && l.n === range?.start ? (el) => void (target.current = el) : undefined}
                className={cn('flex pr-4', inRange(l.n) && 'bg-[rgba(250,204,21,0.16)] outline outline-1 outline-[rgba(250,204,21,0.55)]')}
              >
                <span className={cn('w-12 shrink-0 pr-3 text-right text-[#7C8A82] select-none', l.n !== null && flagged.has(l.n) && 'text-[#FACC15]')}>{l.n ?? ''}</span>
                <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{l.text}</span>
              </div>
            ))}
          </pre>
        </div>
      </div>
      {viewer.sample_outputs.length > 0 && (
        <div ref={(el) => void (sampleRef.current = el)} className="flex flex-col gap-2">
          <h3 className="text-[13px] font-semibold">Sample inputs and outputs (from the student)</h3>
          <ol className="flex flex-col gap-2">
            {viewer.sample_outputs.map((s) => (
              <li key={s.sample} className={cn('rounded-lg border bg-card p-3 text-sm', focus?.sample === s.sample && 'ring-2 ring-warning-icon')}>
                <div className="text-meta">Sample {s.sample}</div>
                <p className="mt-1">
                  <span className="font-medium">Input:</span> {s.input}
                </p>
                {s.output && (
                  <p className="mt-1 whitespace-pre-wrap">
                    <span className="font-medium">Output:</span> {s.output}
                  </p>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  )
}

// ---- Notebooks: every cell, flagged ones highlighted ----------------------------------------------------

function NotebookViewer({ viewer, focus, report }: { viewer: Extract<Viewer, { kind: 'notebook' }>; focus: Focus; report: StaticReport | null }) {
  const focusCell = focus ? (focus.cell ? Number(focus.cell) : cellOf(focus)) : null
  const target = useScrollTo(focusCell !== null ? `${focus?.n}` : null)
  const flags = report?.cells ?? []
  return (
    <section aria-label="Notebook" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold">Notebook</h3>
        <span className="text-meta tabular-nums">
          {viewer.cells.filter((c) => c.type === 'code').length} code cells · {viewer.cells.filter((c) => c.type === 'markdown').length} markdown
        </span>
      </div>
      <ol className="flex flex-col gap-2">
        {viewer.cells.map((c) => {
          const mine = flags.filter((f) => f.cell === c.cell)
          const focused = focusCell === c.cell
          return (
            <li
              key={c.cell}
              ref={focused ? (el) => void (target.current = el) : undefined}
              className={cn('rounded-lg border bg-card', mine.length > 0 && 'border-status-warning-fg/40 bg-status-warning-bg/40', focused && 'ring-2 ring-warning-icon')}
            >
              <div className="flex items-center justify-between gap-2 border-b px-3 py-1 text-[11px] text-muted-foreground">
                <span className="font-mono tabular-nums">
                  Cell {c.cell}
                  {c.type === 'code' ? ` · In [${c.execution_count ?? ' '}]` : ' · markdown'}
                </span>
                <span className="flex flex-wrap gap-1">
                  {mine.map((f, i) => (
                    <StatusBadge key={i} label={CELL_FLAG[f.kind]} tone="warning" className="h-5 text-[11px]" />
                  ))}
                </span>
              </div>
              {c.type === 'code' ? (
                <pre className="px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{c.source || ' '}</pre>
              ) : (
                <p className="px-3 py-2 text-[13px] whitespace-pre-wrap">{c.source}</p>
              )}
              {mine.map((f, i) => (
                <p key={i} className="border-t px-3 py-1 text-[12px] text-status-warning-fg">
                  <span className="font-semibold">{CELL_FLAG[f.kind]}:</span> {f.detail}
                </p>
              ))}
              {c.outputs.length > 0 && (
                <div className="border-t bg-muted/40 px-3 py-2">
                  {c.outputs.map((o, i) => (
                    <pre key={i} className={cn('max-h-48 overflow-auto font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap', o.kind === 'error' && 'text-status-error-fg')}>
                      {o.text}
                    </pre>
                  ))}
                </div>
              )}
            </li>
          )
        })}
      </ol>
      {report && report.metrics.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-meta">Metrics printed in the outputs</span>
          <ul className="flex flex-wrap gap-1.5">
            {report.metrics.map((m, i) => (
              <li key={i} className="rounded bg-muted px-2 py-0.5 font-mono text-xs tabular-nums">
                {m.text} <span className="text-muted-foreground">· cell {m.cell}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

// ---- SQL: question chips, the query, student output vs expected ------------------------------------------

const SQL_TOKEN =
  /(--[^\n]*|'(?:[^']|'')*'|\b(?:SELECT|FROM|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|FULL|CROSS|ON|GROUP|BY|ORDER|HAVING|LIMIT|OFFSET|AS|AND|OR|NOT|IN|IS|NULL|DISTINCT|CASE|WHEN|THEN|ELSE|END|WITH|UNION|ALL|DESC|ASC|LIKE|BETWEEN|EXISTS|OVER|PARTITION)\b|\b(?:COUNT|SUM|AVG|MIN|MAX|ROUND|COALESCE|STRFTIME|DATE|CAST|SUBSTR|UPPER|LOWER|RANK|DENSE_RANK|ROW_NUMBER|IFNULL|NULLIF|LENGTH)\b(?=\s*\()|\b\d+(?:\.\d+)?\b)/gi

const SQL_FUNCS = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'ROUND', 'COALESCE', 'STRFTIME', 'DATE', 'CAST', 'SUBSTR', 'UPPER', 'LOWER', 'RANK', 'DENSE_RANK', 'ROW_NUMBER', 'IFNULL', 'NULLIF', 'LENGTH'])

function SqlText({ text }: { text: string }) {
  const parts = text.split(SQL_TOKEN)
  return (
    <>
      {parts.map((p, i) => {
        if (i % 2 === 0) return p
        if (p.startsWith('--')) return <span key={i} className="text-[#7C8A82] italic">{p}</span>
        if (p.startsWith("'")) return <span key={i} className="text-[#F5C38B]">{p}</span>
        if (/^\d/.test(p)) return <span key={i} className="text-[#B9E2C9]">{p}</span>
        if (SQL_FUNCS.has(p.toUpperCase())) return <span key={i} className="text-[#9CD3F0]">{p}</span>
        return <span key={i} className="font-semibold text-[#8FD6AE]">{p}</span>
      })}
    </>
  )
}

// Round 14.2 #1: a matching output whose answer looks typed in (no credit) gets a warning, not a green tick.
const QUESTION_KIND = (c?: QuestionCheck, typed?: boolean): VerifyKind => (!c ? 'info' : typed ? 'warning' : c.status === 'match' ? 'passed' : c.status === 'empty' ? 'not_run' : 'failed')

function SqlViewer({ viewer, focus, checks, typedIn = [] }: { viewer: Extract<Viewer, { kind: 'sql' }>; focus: Focus; checks: QuestionCheck[]; typedIn?: string[] }) {
  const firstWrong = checks.find((c) => c.status !== 'match')?.label
  const [label, setLabel] = useState<string>(firstWrong ?? viewer.questions[0]?.label ?? '')
  useEffect(() => {
    if (focus?.question && viewer.questions.some((q) => q.label === focus.question)) setLabel(focus.question)
  }, [focus, viewer.questions])
  const q = viewer.questions.find((x) => x.label === label)
  const c = checks.find((x) => x.label === label)
  return (
    <section aria-label="SQL answers" className="rounded-xl border bg-card">
      <div className="flex flex-wrap gap-2 border-b px-4 py-3" role="tablist" aria-label="Questions">
        {viewer.questions.map((x) => {
          const ck = checks.find((y) => y.label === x.label)
          return (
            <button
              key={x.label}
              type="button"
              role="tab"
              aria-selected={x.label === label}
              onClick={() => setLabel(x.label)}
              className={cn('rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', x.label === label && 'ring-2 ring-primary/50')}
            >
              <VerifyChip
                label={`${x.label}${typedIn.includes(x.label) ? ' typed in' : !ck || ck.status === 'match' ? '' : ` ${chipText(ck.chip)}`}`}
                kind={QUESTION_KIND(ck, typedIn.includes(x.label))}
                className="cursor-pointer"
              />
            </button>
          )
        })}
      </div>
      {q && (
        <div className="flex flex-col gap-3 p-4">
          <p className="text-[13px] text-muted-foreground">
            {q.label} · {withoutOwnNumber(q.label, q.prompt)}
          </p>
          <pre className="rounded-lg bg-[#17221D] px-4 py-3 font-mono text-[13px] leading-[1.6] whitespace-pre-wrap [overflow-wrap:anywhere] text-[#DCE5DD]">
            {q.query.trim() ? <SqlText text={q.query} /> : <span className="text-[#7C8A82]">No answer</span>}
          </pre>
          {c && (
            <>
              <p className="text-sm">
                <span className="font-semibold">Code check:</span> {c.summary}
                {c.order_matters && <span className="text-meta"> Row order is checked.</span>}
              </p>
              {c.status !== 'empty' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  {c.got_preview ? (
                    <MiniTable title={`Student output · ${c.got_rows} rows`} data={c.got_preview} />
                  ) : (
                    <div className="text-meta rounded border border-dashed p-2">No output: {c.error ?? 'the query did not run.'}</div>
                  )}
                  <MiniTable title={`Expected · ${c.expected_rows} rows`} data={c.expected_preview} />
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  )
}

// ---- Excel: formulas and values per sheet, cited cells highlighted ---------------------------------------

/** "B7" inside "B2:B10"? (single cells and simple ranges) */
function covers(range: string, cell: string) {
  const col = (s: string) => s.replace(/\d+/g, '').toUpperCase()
  const row = (s: string) => Number(s.replace(/\D+/g, ''))
  const colNum = (c: string) => [...c].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0)
  const [a, b = a] = range.replace(/\$/g, '').split(':')
  const c = cell.replace(/\$/g, '')
  return colNum(col(c)) >= colNum(col(a)) && colNum(col(c)) <= colNum(col(b)) && row(c) >= row(a) && row(c) <= row(b)
}

function ExcelViewer({ viewer, focus }: { viewer: Extract<Viewer, { kind: 'excel' }>; focus: Focus }) {
  const [sheet, setSheet] = useState(viewer.sheets.find((s) => s.formulas.length)?.name ?? viewer.sheets[0]?.name ?? '')
  useEffect(() => {
    if (focus?.sheet) {
      const s = viewer.sheets.find((x) => x.name.toLowerCase() === focus.sheet!.toLowerCase())
      if (s) setSheet(s.name)
    }
  }, [focus, viewer.sheets])
  const s = viewer.sheets.find((x) => x.name === sheet)
  const hit = (cell: string) => !!focus?.cell && !!focus.sheet && focus.sheet.toLowerCase() === sheet.toLowerCase() && covers(focus.cell, cell)
  const target = useScrollTo(focus?.cell ? focus.n : null)
  const cols = useMemo(() => [...new Set((s?.first_rows ?? []).flatMap((r) => Object.keys(r.cells)))], [s])
  return (
    <section aria-label="Workbook" className="rounded-xl border bg-card">
      <div className="flex flex-wrap gap-1 border-b px-3 py-2" role="tablist" aria-label="Sheets">
        {viewer.sheets.map((x) => (
          <button
            key={x.name}
            type="button"
            role="tab"
            aria-selected={x.name === sheet}
            onClick={() => setSheet(x.name)}
            className={cn('rounded-md px-2.5 py-1 text-[13px] font-medium hover:bg-muted', x.name === sheet && 'bg-[#EEF5F0] text-primary')}
          >
            {x.name} <span className="text-muted-foreground tabular-nums">· {x.formulas.length} formulas</span>
          </button>
        ))}
      </div>
      {s && (
        <div className="flex flex-col gap-4 p-4">
          {s.formulas.length > 0 && (
            <div className="max-h-[360px] overflow-auto rounded border">
              <table className="w-full font-mono text-xs">
                <thead className="sticky top-0 bg-muted text-left">
                  <tr>
                    <th className="px-2 py-1 font-medium">Cell</th>
                    <th className="px-2 py-1 font-medium">Formula</th>
                    <th className="px-2 py-1 text-right font-medium">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {s.formulas.map((f) => (
                    <tr key={f.cell} ref={hit(f.cell) ? (el) => void (target.current = el) : undefined} className={cn('border-t', hit(f.cell) && 'bg-[rgba(250,204,21,0.22)] outline outline-1 -outline-offset-1 outline-warning-icon')}>
                      <td className="px-2 py-1 font-semibold">{f.cell}</td>
                      <td className="px-2 py-1 break-all">{f.formula.startsWith('=') ? f.formula : `=${f.formula}`}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{f.display ?? f.value ?? '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {s.first_rows.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="text-meta">First rows (values)</span>
              <div className="overflow-x-auto rounded border">
                <table className="w-full font-mono text-[11px] tabular-nums">
                  <thead className="bg-muted text-left">
                    <tr>
                      <th className="px-1.5 py-1" />
                      {cols.map((c) => (
                        <th key={c} className="px-1.5 py-1 font-medium">
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {s.first_rows.map((r) => (
                      <tr key={r.row} className="border-t">
                        <td className="px-1.5 py-1 text-muted-foreground">{r.row}</td>
                        {cols.map((c) => (
                          <td key={c} className={cn('px-1.5 py-1 whitespace-nowrap', hit(`${c}${r.row}`) && 'bg-[rgba(250,204,21,0.22)] outline outline-1 -outline-offset-1 outline-warning-icon')}>
                            <CellText text={r.cells[c] ?? ''} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {s.text_cells.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="text-meta">Text on this sheet</span>
              <ul className="rounded border text-[13px]">
                {s.text_cells.map((t) => (
                  <li key={t.cell} className={cn('flex gap-2 border-t px-2 py-1 first:border-t-0', hit(t.cell) && 'bg-[rgba(250,204,21,0.22)] outline outline-1 -outline-offset-1 outline-warning-icon')}>
                    <span className="w-10 shrink-0 font-mono text-xs text-muted-foreground">{t.cell}</span>
                    <span className="min-w-0 break-words">{t.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!s.formulas.length && !s.first_rows.length && <p className="text-meta">This sheet is empty.</p>}
        </div>
      )}
    </section>
  )
}

// ---- Dashboards: one page large, thumbnails to switch ----------------------------------------------------

function PagesViewer({ pages, insights, focus }: { pages: Detail['pages']; insights: string | null; focus: Focus }) {
  const [page, setPage] = useState(pages[0]?.page ?? 1)
  useEffect(() => {
    if (focus?.page) setPage(focus.page)
  }, [focus])
  const shown = pages.find((p) => p.page === page)
  return (
    <section aria-label="Dashboard pages" className="flex flex-col gap-3">
      {pages.length > 1 && (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {pages.map((p) => (
            <button
              key={p.page}
              type="button"
              onClick={() => setPage(p.page)}
              className={cn('flex shrink-0 flex-col items-center gap-1 rounded-lg border bg-card p-1 hover:border-primary', p.page === page && 'border-primary ring-2 ring-primary/30')}
            >
              {p.url ? <img src={p.url} alt={`Page ${p.page}`} className="h-16 w-auto rounded" loading="lazy" /> : <span className="flex h-16 w-24 items-center justify-center text-meta">No preview</span>}
              <span className="text-[11px] tabular-nums text-muted-foreground">Page {p.page}</span>
            </button>
          ))}
        </div>
      )}
      <div className={cn('rounded-xl border bg-card p-2', focus?.page === page && 'ring-2 ring-warning-icon')}>
        {shown?.url ? (
          <img src={shown.url} alt={`Page ${page} of the dashboard`} className="w-full rounded" width={shown.width} height={shown.height} />
        ) : (
          <p className="p-6 text-meta">{pages.length ? "The picture of this page isn't available." : 'No pages were read.'}</p>
        )}
        {focus?.visual && focus.page === page && <p className="px-2 pt-2 text-[13px]">Cited visual: <span className="font-medium">{focus.visual}</span></p>}
      </div>
      {insights && (
        <div className="flex flex-col gap-1">
          <h3 className="text-[13px] font-semibold">Student's key insights</h3>
          <p className="rounded-lg border bg-card p-3 text-sm whitespace-pre-wrap">{insights}</p>
        </div>
      )}
    </section>
  )
}

/** Round 2 P1: a long text cell (a written note) shows its start; hover shows all of it, a click opens it in place. */
/** Round 3 P2-12: a long text cell shows 80 characters; a click opens the full text in a popover. */
function CellText({ text }: { text: string }) {
  if (text.length <= 80) return <>{text}</>
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" title="Show the full text" className="text-left hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
          {`${text.slice(0, 80)}…`}
        </button>
      </PopoverTrigger>
      <PopoverContent className="max-h-72 w-[28rem] overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</PopoverContent>
    </Popover>
  )
}
