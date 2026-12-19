import { useState, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: ReactNode
  confirmLabel: string
  destructive?: boolean
  /** Dialog stays open with a spinner until this settles; errors are shown by the caller's toast. */
  onConfirm: () => Promise<unknown>
  /** An optional second way forward, shown as an outline button before the main one (e.g. "Release after the deadline"). */
  secondary?: { label: string; onConfirm: () => Promise<unknown> }
}

export default function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel, destructive, onConfirm, secondary }: Props) {
  const [busy, setBusy] = useState<'main' | 'secondary' | null>(null)

  async function confirm(which: 'main' | 'secondary' = 'main') {
    if (busy) return
    setBusy(which)
    try {
      await (which === 'main' ? onConfirm() : secondary!.onConfirm())
      onOpenChange(false)
    } catch {
      // caller shows the error toast; keep the dialog open so the user can retry
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent showCloseButton={false} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" disabled={!!busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {secondary && (
            <Button variant="outline" disabled={!!busy} onClick={() => confirm('secondary')}>
              {busy === 'secondary' && <Loader2 className="size-4 animate-spin" />}
              {secondary.label}
            </Button>
          )}
          <Button variant={destructive ? 'destructive' : 'default'} disabled={!!busy} onClick={() => confirm('main')}>
            {busy === 'main' && <Loader2 className="size-4 animate-spin" />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
