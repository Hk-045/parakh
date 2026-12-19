import { useQuery } from '@tanstack/react-query'
import { Download, ExternalLink, Loader2 } from 'lucide-react'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'

interface Signed {
  view_url: string
  download_url: string
  expires_in: number
}

/**
 * "View original" and "Download" for one stored submission file, as real links (audit P0-5). The short-lived
 * signed URLs are fetched before the click and refreshed before they expire, so the browser never blocks a
 * pop-up opened after a wait, and both look and behave like normal links.
 */
export function SubmissionFileLink({ submissionId, index, className }: { submissionId: string; index: number; className?: string }) {
  const q = useQuery({
    queryKey: ['submission-file', submissionId, index],
    queryFn: () => api<Signed>(`/submissions/${submissionId}/files/${index}`),
    staleTime: 200_000,
    refetchInterval: 240_000, // links last 5 minutes
  })
  const link = 'inline-flex items-center gap-1 font-medium text-link underline-offset-2 hover:underline focus-visible:rounded focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'
  if (q.isPending) {
    return (
      <span className={cn('text-meta inline-flex items-center gap-1', className)}>
        <Loader2 className="size-3.5 animate-spin" /> Preparing link…
      </span>
    )
  }
  if (q.isError || !q.data) {
    return (
      <button type="button" className={cn(link, className)} onClick={() => void q.refetch()}>
        Couldn't get the file link. Try again.
      </button>
    )
  }
  return (
    <span className={cn('inline-flex items-center gap-3', className)}>
      <a href={q.data.view_url} target="_blank" rel="noopener noreferrer" className={link}>
        <ExternalLink className="size-3.5" /> View original
      </a>
      <a href={q.data.download_url} rel="noopener" className={link}>
        <Download className="size-3.5" /> Download
      </a>
    </span>
  )
}
