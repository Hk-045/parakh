import { useEffect, useRef, useState } from 'react'
import { Download, FileUp, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { api, downloadText } from '@/lib/api'
import { CSV_TEMPLATE, previewSummary, type ImportPreview, type ImportResult, type ImportRow } from '@/lib/people'
import StatusBadge from '@/components/StatusBadge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

const MAX_ROWS = 2000


function RowChip({ r }: { r: ImportRow }) {
  if (r.status === 'error') return <StatusBadge tone="error" label={r.label.replace(/^Error: /, '')} />
  if (r.status === 'already_enrolled') return <StatusBadge tone="neutral" label="Already enrolled · no change" />
  if (r.status === 'add_to_batch') return <StatusBadge tone="success" label={r.label} />
  return <StatusBadge tone="success" label="New" />
}

/**
 * Round 10: CSV import of students. Upload → preview (nothing is saved) → "Import N students".
 * Each row is saved on its own; the summary says what was added and what was skipped (downloadable).
 */
export default function ImportCsvDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const queryClient = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [csv, setCsv] = useState<string | null>(null)
  const [fileName, setFileName] = useState('')
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [busy, setBusy] = useState<null | 'preview' | 'import'>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setCsv(null)
    setFileName('')
    setPreview(null)
    setResult(null)
    setError(null)
  }, [open])

  async function pick(file: File | undefined) {
    if (!file) return
    setError(null)
    setPreview(null)
    setResult(null)
    if (file.size > 2_000_000) {
      setError('The file is too large. Split it into smaller files.')
      return
    }
    const text = await file.text()
    setCsv(text)
    setFileName(file.name)
    setBusy('preview')
    try {
      setPreview(await api<ImportPreview>('/admin/people/import/preview', { method: 'POST', body: JSON.stringify({ csv: text }) }))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
      if (input.current) input.current.value = ''
    }
  }

  async function runImport() {
    if (!csv || busy) return
    setBusy('import')
    try {
      const r = await api<ImportResult>('/admin/people/import', { method: 'POST', body: JSON.stringify({ csv }) })
      // Round 12 #1: the lists behind the dialog are fresh before the summary shows (Import stays busy until then).
      await Promise.all([queryClient.invalidateQueries({ queryKey: ['admin'], refetchType: 'all' }), queryClient.invalidateQueries({ queryKey: ['demo-personas'], refetchType: 'all' })]).catch(() => undefined)
      setResult(r)
      toast.success(`${r.added} added`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const toSave = preview ? preview.counts.new + preview.counts.add_to_batch : 0

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      {/* Round 12 #20: ~820px; the body scrolls between a fixed header and footer. */}
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-[820px]">
        <DialogHeader>
          <DialogTitle>Import students from CSV</DialogTitle>
          <DialogDescription>
            Columns: name, email, batch, and domain if two batches share a name. Up to {MAX_ROWS} rows. Nothing is saved until you
            press Import.
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-4 min-h-0 overflow-y-auto px-4">
        {result ? (
          <div className="space-y-3" data-testid="import-summary">
            <p className="text-[15px]">
              <span className="font-medium tabular-nums">{result.added} added</span>
              {result.unchanged > 0 && <span className="tabular-nums">, {result.unchanged} already enrolled</span>}
              <span className="tabular-nums">, {result.skipped} skipped</span>
              {result.skipped_csv && (
                <>
                  {' — '}
                  <button
                    type="button"
                    className="font-medium text-link underline-offset-2 hover:underline"
                    onClick={() => downloadText('skipped-rows.csv', result.skipped_csv!, 'text/csv')}
                  >
                    download skipped rows
                  </button>
                </>
              )}
            </p>
            {result.skipped_rows.length > 0 && (
              <ul className="max-h-48 overflow-y-auto rounded-lg border text-sm">
                {result.skipped_rows.map((r) => (
                  <li key={r.line} className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 last:border-0">
                    <span className="min-w-0 truncate">
                      Row {r.line}: {r.email || r.name || '(empty)'}
                    </span>
                    <span className="text-meta">{r.reason}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <input ref={input} type="file" accept=".csv,text/csv" className="sr-only" id="csv-file" onChange={(e) => pick(e.target.files?.[0])} />
              <Button variant="outline" asChild disabled={!!busy}>
                <label htmlFor="csv-file" className="cursor-pointer">
                  {busy === 'preview' ? <Loader2 className="size-4 animate-spin" /> : <FileUp className="size-4" />}
                  {fileName ? 'Choose another file' : 'Choose CSV file'}
                </label>
              </Button>
              <Button variant="ghost" onClick={() => downloadText('students-template.csv', CSV_TEMPLATE, 'text/csv')}>
                <Download className="size-4" /> Download template
              </Button>
              {fileName && <span className="text-meta truncate">{fileName}</span>}
            </div>
            <p className="text-meta">Batch names must match an existing batch exactly.</p>
            {error && (
              <p role="alert" className="rounded-lg border border-status-error-fg/25 bg-status-error-bg px-3 py-2 text-sm text-status-error-fg">
                {error}
              </p>
            )}
            {preview && (
              <>
                <p className="text-sm font-medium tabular-nums" data-testid="import-counts">
                  {previewSummary(preview.counts)}
                </p>
                <div className="max-h-72 overflow-auto rounded-lg border">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-background text-left text-xs text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 font-medium">Row</th>
                        <th className="px-3 py-2 font-medium">Student</th>
                        <th className="hidden px-3 py-2 font-medium sm:table-cell">Batch</th>
                        <th className="px-3 py-2 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.map((r) => (
                        <tr key={r.line} className="border-t align-top" data-status={r.status}>
                          <td className="px-3 py-2 tabular-nums text-muted-foreground">{r.line}</td>
                          <td className="min-w-[140px] sm:min-w-[160px] px-3 py-2">
                            <span className="line-clamp-2 [overflow-wrap:anywhere]" title={r.name}>
                              {r.name || '–'}
                            </span>
                            <span className="text-meta line-clamp-2 [overflow-wrap:anywhere]" title={r.email}>
                              {r.email || '–'}
                            </span>
                          </td>
                          <td className="hidden min-w-[180px] px-3 py-2 sm:table-cell">
                            <span className="line-clamp-2 [overflow-wrap:anywhere]" title={r.batch}>
                              {r.batch || '–'}
                            </span>
                          </td>
                          <td className="px-3 py-2">
                            <RowChip r={r} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}
        </div>

        <DialogFooter>
          {result ? (
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          ) : (
            <>
              <Button variant="outline" disabled={!!busy} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button disabled={!preview || toSave === 0 || !!busy} onClick={runImport}>
                {busy === 'import' && <Loader2 className="size-4 animate-spin" />}
                Import {toSave} {toSave === 1 ? 'student' : 'students'}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
