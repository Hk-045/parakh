import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { Download, Loader2, Upload } from 'lucide-react'
import { api, apiBlob, downloadText } from '@/lib/api'
import type { DatasetMeta, DraftDoc } from '@/lib/assignments'
import { Button } from '@/components/ui/button'

const SOURCE: Record<DatasetMeta['source'], string> = {
  ai: 'Made from the AI draft. Expected values are computed from this file.',
  faculty: 'Your file. Expected values are computed from it where possible.',
  template: 'The template’s dataset.',
}

/** Excel, dashboard and notebook drafts: the file students download (audit P0-5). Preview, download, replace. */
export default function DatasetBlock({
  assignmentId,
  doc,
  readOnly,
  beforeReplace,
  onReplaced,
}: {
  assignmentId: string
  doc: DraftDoc
  readOnly: boolean
  /** Saves pending edits first, so the server's copy is current */
  beforeReplace: () => Promise<void>
  onReplaced: (r: { draft: DraftDoc; problems: string[]; recomputed: number }) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState<'download' | 'replace' | null>(null)
  const d = doc.dataset

  async function download() {
    if (!d) return
    setBusy('download')
    try {
      downloadText(d.name, await apiBlob(`/faculty/assignments/${assignmentId}/dataset`))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function replace(file: File) {
    if (file.size > 10 * 1024 * 1024) return toast.error('The file is larger than 10 MB.')
    setBusy('replace')
    try {
      await beforeReplace()
      const form = new FormData()
      form.append('file', file)
      const r = await api<{ draft: DraftDoc; problems: string[]; recomputed: number }>(`/faculty/assignments/${assignmentId}/dataset`, {
        method: 'POST',
        body: form,
      })
      onReplaced(r)
      toast.success(r.recomputed ? `Dataset replaced. ${r.recomputed} expected values computed again.` : 'Dataset replaced')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
      if (input.current) input.current.value = ''
    }
  }

  return (
    <div className="flex flex-col gap-2.5 border-t px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 className="text-sm font-semibold">Dataset</h3>
          <span className="text-meta">{d ? `${d.name} · ${new Intl.NumberFormat('en-IN').format(d.rows)} rows · students get a Download button` : 'No file yet. Students need one to work on.'}</span>
        </div>
        <div className="flex gap-2">
          {d && (
            <Button type="button" variant="outline" size="sm" onClick={download} disabled={!!busy}>
              {busy === 'download' ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />} Download
            </Button>
          )}
          {!readOnly && (
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => input.current?.click()} disabled={!!busy}>
                {busy === 'replace' ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
                {d ? 'Replace with my file' : 'Add my file'}
              </Button>
              <input
                ref={input}
                type="file"
                accept=".xlsx,.csv"
                className="hidden"
                aria-label="Dataset file (.xlsx or .csv)"
                onChange={(e) => e.target.files?.[0] && replace(e.target.files[0])}
              />
            </>
          )}
        </div>
      </div>
      {d && (
        <>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-[13px]">
              <thead className="bg-muted text-left text-muted-foreground">
                <tr>
                  {d.columns.map((c) => (
                    <th key={c} className="whitespace-nowrap px-2 py-1.5 font-medium">{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {d.preview.map((r, i) => (
                  <tr key={i} className="border-t">
                    {d.columns.map((_, j) => (
                      <td key={j} className="whitespace-nowrap px-2 py-1 tabular-nums">{r[j] ?? ''}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-meta">First {d.preview.length} rows. {SOURCE[d.source]}</p>
        </>
      )}
    </div>
  )
}
