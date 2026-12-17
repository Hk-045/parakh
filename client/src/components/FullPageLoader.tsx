import { Loader2 } from 'lucide-react'

export default function FullPageLoader({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center gap-2 text-slate-500">
      <Loader2 className="size-5 animate-spin" />
      <span>{label}</span>
    </div>
  )
}
