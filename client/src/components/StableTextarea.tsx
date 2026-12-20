import { useEffect, useRef } from 'react'
import { Textarea } from '@/components/ui/textarea'

/** Every mounted box's flush, so an action (save, release) can collect the last keystrokes first (round 3 P1-3a). */
const mounted = new Set<() => void>()
/** Hands every box's pending text to its owner now, then waits a tick so React has rendered it. */
/** Lets another uncontrolled box (StableInput) join the same flush (round 6 P0). */
export function registerStableFlush(f: () => void) {
  mounted.add(f)
  return () => {
    mounted.delete(f)
  }
}
export async function flushStableTextareas() {
  mounted.forEach((f) => f())
  await new Promise((r) => setTimeout(r, 0))
}

type Props = Omit<React.ComponentProps<typeof Textarea>, 'value' | 'defaultValue' | 'onChange'> & {
  /** The value from outside (draft, AI text, "Undo my edits"). Written into the box only while it does not have focus. */
  value: string
  /** The typed text, debounced (and flushed on blur and unmount). */
  onValue: (v: string) => void
  /** Every keystroke, for the box's own owner (e.g. "edited since this run"). Never writes the box. */
  onLive?: (v: string) => void
  debounceMs?: number
}

/**
 * A textarea that React never writes to while someone types (round 2 P0: dropped characters).
 * The DOM holds the text (uncontrolled); a native `input` listener reads it, so even input that React's
 * change tracking would skip is kept. The parent gets the value debounced, so a keystroke re-renders nothing
 * above this box.
 */
export default function StableTextarea({ value, onValue, onLive, debounceMs = 250, onBlur, ...rest }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const focused = useRef(false)
  const sent = useRef(value)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cb = useRef({ onValue, onLive })
  cb.current = { onValue, onLive }

  const flush = () => {
    clearTimeout(timer.current)
    timer.current = undefined
    const v = ref.current?.value
    if (v !== undefined && v !== sent.current) {
      sent.current = v
      cb.current.onValue(v)
    }
  }

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onInput = () => {
      cb.current.onLive?.(el.value)
      clearTimeout(timer.current)
      timer.current = setTimeout(flush, debounceMs)
    }
    el.addEventListener('input', onInput)
    mounted.add(flush)
    // A reload or tab close inside the debounce window still hands the last keystrokes up.
    window.addEventListener('beforeunload', flush)
    return () => {
      el.removeEventListener('input', onInput)
      mounted.delete(flush)
      window.removeEventListener('beforeunload', flush)
      flush()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounceMs])

  // A new value from outside lands only when the box is not being typed in.
  useEffect(() => {
    const el = ref.current
    if (!el || focused.current || timer.current) return
    if (el.value !== value) el.value = value
    sent.current = value
  }, [value])

  return (
    <Textarea
      {...rest}
      ref={ref}
      defaultValue={value}
      onFocus={(e) => {
        focused.current = true
        rest.onFocus?.(e)
      }}
      onBlur={(e) => {
        focused.current = false
        flush()
        onBlur?.(e)
      }}
    />
  )
}
