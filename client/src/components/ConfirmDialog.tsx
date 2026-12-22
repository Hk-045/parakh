import { useState, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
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
  /** Shown while the confirm runs, e.g. "Resetting demo data… this takes about a minute." */
  busyText?: ReactNode
  /** An optional second way forward, shown as an outline button before the main one (e.g. "Release after the deadline"). */
  secondary?: { label: string; onConfirm: () => Promise<unknown> }
  /** Cancel is the default (focused) choice, for confirms where the safe answer is "no". */
  cancelFirst?: boolean
  /** Round 12B: the cancel button's words when "Cancel" would be unclear (e.g. "Keep editing"). Default "Cancel". */
  cancelLabel?: string
  /** Round 14.2 #3: the confirm button works only after this exact word is typed (e.g. "RESET"). */
  typeToConfirm?: string
}

export default function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel, destructive, onConfirm, busyText, secondary, cancelFirst, cancelLabel = 'Cancel', typeToConfirm }: Props) {
  const [busy, setBusy] = useState<'main' | 'secondary' | null>(null)
  const [typed, setTyped] = useState('')
  const typedOk = !typeToConfirm || typed.trim() === typeToConfirm

  async function confirm(which: 'main' | 'secondary' = 'main') {
    if (busy || (which === 'main' && !typedOk)) return
    setBusy(which)
    try {
      await (which === 'main' ? onConfirm() : secondary!.onConfirm())
      setTyped('')
      onOpenChange(false)
    } catch {
      // caller shows the error toast; keep the dialog open so the user can retry
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (busy) return
        if (!o) setTyped('')
        onOpenChange(o)
      }}
    >
      <DialogContent showCloseButton={false} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {typeToConfirm && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="type-to-confirm">
              Type <span className="font-mono font-semibold">{typeToConfirm}</span> to confirm
            </Label>
            <Input
              id="type-to-confirm"
              value={typed}
              autoComplete="off"
              spellCheck={false}
              disabled={!!busy}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && typedOk) confirm('main')
              }}
            />
          </div>
        )}
        {busy && busyText && (
          <p className="flex items-center gap-2 text-sm font-medium" role="status">
            <Loader2 className="size-4 animate-spin" /> {busyText}
          </p>
        )}
        <DialogFooter>
          <Button variant={cancelFirst ? 'outline' : 'ghost'} autoFocus={cancelFirst} disabled={!!busy} onClick={() => onOpenChange(false)}>
            {cancelLabel}
          </Button>
          {secondary && (
            <Button variant="outline" disabled={!!busy} onClick={() => confirm('secondary')}>
              {busy === 'secondary' && <Loader2 className="size-4 animate-spin" />}
              {secondary.label}
            </Button>
          )}
          <Button variant={destructive ? 'destructive' : 'default'} disabled={!!busy || !typedOk} onClick={() => confirm('main')}>
            {busy === 'main' && <Loader2 className="size-4 animate-spin" />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
