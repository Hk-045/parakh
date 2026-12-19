import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ExternalLink, FileText, Loader2, RotateCcw, Send } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'

export interface OriginalWork {
  id: string
  status: string
  github_url?: string | null
  deployed_url?: string | null
  commit_sha?: string | null
  files?: { index: number; name: string; size: number; mime: string }[]
  resubmit_requested_at?: string | null
  resubmit_reason?: string | null
}

function size(n: number) {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
}

/** The student's original work, always reachable: files open as short-lived signed links, a repo shows its locked commit. */
export function OriginalWorkLinks({ sub }: { sub: OriginalWork }) {
  const [opening, setOpening] = useState<number | null>(null)
  const files = sub.files ?? []
  if (!files.length && !sub.github_url) return null
  async function open(index: number) {
    setOpening(index)
    try {
      const r = await api<{ url: string }>(`/submissions/${sub.id}/files/${index}`)
      window.open(r.url, '_blank', 'noopener')
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't open the file. Try again.")
    } finally {
      setOpening(null)
    }
  }
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">Original work</span>
      <ul className="flex flex-col gap-1 text-[13px]">
        {files.map((f) => (
          <li key={f.index}>
            <button type="button" onClick={() => open(f.index)} disabled={opening !== null} className="inline-flex items-center gap-1.5 font-medium text-accent hover:underline">
              {opening === f.index ? <Loader2 className="size-3.5 animate-spin" /> : <FileText className="size-3.5" />}
              {f.name}
              <span className="text-meta font-normal">· {size(f.size)}</span>
            </button>
          </li>
        ))}
        {sub.github_url && (
          <li className="flex flex-wrap items-center gap-x-1.5">
            <a href={sub.commit_sha ? `${sub.github_url.replace(/\/$/, '')}/tree/${sub.commit_sha}` : sub.github_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 font-medium text-accent hover:underline">
              <ExternalLink className="size-3.5" />
              {sub.github_url.replace(/^https?:\/\/(www\.)?github\.com\//, '')}
            </a>
            <span className="text-meta">{sub.commit_sha ? `· locked commit ${sub.commit_sha.slice(0, 7)}` : '· commit not locked'}</span>
          </li>
        )}
        {sub.deployed_url && (
          <li>
            <a href={sub.deployed_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-accent hover:underline">
              <ExternalLink className="size-3.5" /> Deployed app
            </a>
          </li>
        )}
      </ul>
    </div>
  )
}

/** A submission with no AI draft is never a dead end: read it again, or ask the student to submit again. */
export default function ManualReviewTools({ sub, canRetry }: { sub: OriginalWork; canRetry: boolean }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState<'retry' | 'request' | null>(null)
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState('')

  async function refresh() {
    await Promise.all([qc.invalidateQueries({ queryKey: ['review'] }), qc.invalidateQueries({ queryKey: ['faculty', 'submission', sub.id] })])
  }
  async function retry() {
    setBusy('retry')
    try {
      await api(`/faculty/review/${sub.id}/retry`, { method: 'POST' })
      toast.success('Reading it again. The AI draft appears here when it is ready.')
      await refresh()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't start reading again. Try again.")
    } finally {
      setBusy(null)
    }
  }
  async function request() {
    setBusy('request')
    try {
      await api(`/faculty/review/${sub.id}/request-resubmission`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) })
      toast.success('Resubmission requested. The student was notified.')
      setAsking(false)
      setReason('')
      await refresh()
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't send the request. Try again.")
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-card px-3 py-2.5">
      <OriginalWorkLinks sub={sub} />
      {sub.resubmit_requested_at && (
        <p className="text-meta">
          Resubmission requested {new Date(sub.resubmit_requested_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
          {sub.resubmit_reason ? `: "${sub.resubmit_reason}"` : ''}. The student's window is open, and it won't count as late.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {canRetry && (
          <Button size="sm" variant="outline" onClick={retry} disabled={busy !== null}>
            {busy === 'retry' ? <Loader2 className="animate-spin" /> : <RotateCcw />} Retry reading
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={() => setAsking(true)} disabled={busy !== null}>
          <Send /> {sub.resubmit_requested_at ? 'Ask again' : 'Request resubmission'}
        </Button>
      </div>
      <Dialog open={asking} onOpenChange={(o) => !busy && setAsking(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Request resubmission</DialogTitle>
            <DialogDescription>The student gets a notification with your reason. Their submission window opens again, even after the deadline, and it won't count as late.</DialogDescription>
          </DialogHeader>
          <label htmlFor="resubmit-reason" className="text-[13px] font-medium">
            What should the student fix?
          </label>
          <Textarea id="resubmit-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={4} maxLength={500} placeholder="The file is empty. Upload the .xlsx with your formulas." />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setAsking(false)} disabled={busy !== null}>
              Cancel
            </Button>
            <Button onClick={request} disabled={busy !== null || reason.trim().length < 10}>
              {busy === 'request' && <Loader2 className="animate-spin" />} Send request
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
