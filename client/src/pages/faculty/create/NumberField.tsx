import { useEffect, useState } from 'react'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

/** Number input that lets people type "1." or clear the box while editing. */
export default function NumberField({
  value,
  onChange,
  label,
  className,
}: {
  value: number
  onChange: (n: number) => void
  label: string
  className?: string
}) {
  const [text, setText] = useState(String(value))
  useEffect(() => {
    if (Number(text) !== value) setText(String(value))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])
  const n = Number(text)
  return (
    <Input
      aria-label={label}
      inputMode="decimal"
      value={text}
      aria-invalid={text.trim() === '' || Number.isNaN(n) || n < 0}
      onChange={(e) => {
        setText(e.target.value)
        const next = Number(e.target.value)
        if (e.target.value.trim() !== '' && !Number.isNaN(next) && next >= 0) onChange(next)
        else onChange(0)
      }}
      className={cn('h-8 text-right tabular-nums', className)}
    />
  )
}
