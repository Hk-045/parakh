import { useEffect, useRef } from 'react'
import { Input } from '@/components/ui/input'
import { registerStableFlush } from '@/components/StableTextarea'

type Props = Omit<React.ComponentProps<typeof Input>, 'value' | 'defaultValue' | 'onChange'> & {
  /** The value from outside (draft, reset). Written into the box only while it is not being typed in. */
  value: string
  /** The typed text, debounced (and flushed on blur, unmount and flushStableTextareas()). */
  onValue: (v: string) => void
  debounceMs?: number
}

/**
 * A one-line input that React never writes to while someone types (round 6 P0: "management" typed into the
 * repo link became "manaement"). Same pattern as StableTextarea: the DOM holds the text, a native `input`
 * listener reads it, the parent gets it debounced, so a keystroke re-renders nothing above this box and no
 * re-render (quick checks, autosave) can put an older value back.
 */
export default function StableInput({ value, onValue, debounceMs = 250, onBlur, ...rest }: Props) {
  const ref = useRef<HTMLInputElement>(null)
  const focused = useRef(false)
  const sent = useRef(value)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cb = useRef(onValue)
  cb.current = onValue

  const flush = () => {
    clearTimeout(timer.current)
    timer.current = undefined
    const v = ref.current?.value
    if (v !== undefined && v !== sent.current) {
      sent.current = v
      cb.current(v)
    }
  }

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onInput = () => {
      clearTimeout(timer.current)
      timer.current = setTimeout(flush, debounceMs)
    }
    el.addEventListener('input', onInput)
    const unregister = registerStableFlush(flush)
    window.addEventListener('beforeunload', flush)
    return () => {
      el.removeEventListener('input', onInput)
      unregister()
      window.removeEventListener('beforeunload', flush)
      flush()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounceMs])

  useEffect(() => {
    const el = ref.current
    if (!el || focused.current || timer.current) return
    if (el.value !== value) el.value = value
    sent.current = value
  }, [value])

  return (
    <Input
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
