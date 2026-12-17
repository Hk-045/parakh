import { Loader2 } from 'lucide-react'

export default function FullPageLoader({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" className="flex min-h-screen items-center justify-center gap-2 text-muted-foreground">
      <Loader2 className="size-4 animate-spin" />
      <span>{label}</span>
    </div>
  )
}
