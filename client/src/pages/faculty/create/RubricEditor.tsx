import { useState } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react'
import type { Criterion } from '@/lib/assignments'
import { CATEGORY_OPTIONS } from '@/lib/head'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import NumberField from './NumberField'
import { cn } from '@/lib/utils'

interface Props {
  rubric: Criterion[]
  total: number
  onChange: (rubric: Criterion[]) => void
  onTotalChange: (total: number) => void
  readOnly?: boolean
}

const move = <T,>(arr: T[], from: number, to: number) => {
  const next = [...arr]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

export default function RubricEditor({ rubric, total, onChange, onTotalChange, readOnly }: Props) {
  const [open, setOpen] = useState<number | null>(null)
  const sum = Math.round(rubric.reduce((s, c) => s + (c.max_marks || 0), 0) * 100) / 100
  const matches = sum === total

  const update = (i: number, patch: Partial<Criterion>) => onChange(rubric.map((c, j) => (j === i ? { ...c, ...patch } : c)))

  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full min-w-[560px] border-collapse">
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th className="h-9 w-8 pl-3 font-medium" />
              <th className="h-9 px-2 font-medium">Criterion</th>
              <th className="h-9 px-2 font-medium">Full marks when</th>
              <th className="h-9 w-20 px-2 text-right font-medium">Marks</th>
              {!readOnly && <th className="h-9 w-[100px] pr-3" />}
            </tr>
          </thead>
          <tbody>
            {rubric.map((c, i) => (
              <RubricRow
                key={i}
                c={c}
                index={i}
                count={rubric.length}
                open={open === i}
                readOnly={readOnly}
                onToggle={() => setOpen(open === i ? null : i)}
                onChange={(patch) => update(i, patch)}
                onMove={(to) => {
                  onChange(move(rubric, i, to))
                  setOpen(null)
                }}
                onRemove={() => {
                  onChange(rubric.filter((_, j) => j !== i))
                  setOpen(null)
                }}
              />
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t bg-background">
              <td />
              <td className="px-2 py-2 font-semibold" colSpan={2}>
                Rubric total
              </td>
              <td className="px-2 py-2 text-right font-semibold tabular-nums">
                <span className={cn(!matches && 'text-status-warning-fg')}>{sum}</span>
                <span className="text-muted-foreground"> / </span>
                {readOnly ? (
                  total
                ) : (
                  <NumberField label="Assignment total marks" value={total} onChange={onTotalChange} className="inline-flex w-14" />
                )}
              </td>
              {!readOnly && <td />}
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {matches ? (
          <p className="text-meta">Marks add up to the total.</p>
        ) : (
          <p role="status" className="rounded-md bg-status-warning-bg px-2.5 py-1 text-[13px] text-status-warning-fg">
            Rubric adds up to {sum}, but the total is {total}. Change the marks so they match.
          </p>
        )}
        {!readOnly && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              onChange([
                ...rubric,
                {
                  name: '',
                  description: '',
                  max_marks: 0,
                  levels: [
                    { label: 'Full', description: '', marks: 0 },
                    { label: 'Missing', description: 'Not attempted or does not work.', marks: 0 },
                  ],
                },
              ])
              setOpen(rubric.length)
            }}
          >
            <Plus className="size-4" /> Add criterion
          </Button>
        )}
      </div>
    </div>
  )
}

function RubricRow({
  c,
  index,
  count,
  open,
  readOnly,
  onToggle,
  onChange,
  onMove,
  onRemove,
}: {
  c: Criterion
  index: number
  count: number
  open: boolean
  readOnly?: boolean
  onToggle: () => void
  onChange: (patch: Partial<Criterion>) => void
  onMove: (to: number) => void
  onRemove: () => void
}) {
  const levelsOver = c.levels.some((l) => l.marks > c.max_marks)
  return (
    <>
      <tr className="border-b last:border-0 align-top">
        <td className="pt-2.5 pl-2">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            aria-label={`${open ? 'Hide' : 'Show'} levels for ${c.name || `criterion ${index + 1}`}`}
            className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-muted"
          >
            {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          </button>
        </td>
        <td className="px-2 py-2">
          <Input aria-label={`Criterion ${index + 1} name`} value={c.name} onChange={(e) => onChange({ name: e.target.value })} className="h-8 font-medium" placeholder="Criterion name" />
          <select
            aria-label={`Criterion ${index + 1} category`}
            title="Groups this criterion with similar ones across assignments in the weak-areas heatmap"
            value={c.category ?? ''}
            disabled={readOnly}
            onChange={(e) => onChange({ category: (e.target.value || undefined) as Criterion['category'] })}
            className="mt-1 h-7 w-full rounded-md border bg-card px-1.5 text-[12px] text-muted-foreground"
          >
            <option value="">Category: from the name</option>
            {CATEGORY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                Category: {o.label}
              </option>
            ))}
          </select>
        </td>
        <td className="px-2 py-2">
          <Input aria-label={`Criterion ${index + 1}: full marks when`} value={c.description} onChange={(e) => onChange({ description: e.target.value })} className="h-8" placeholder="Full marks when…" />
        </td>
        <td className="px-2 py-2">
          <NumberField label={`Criterion ${index + 1} marks`} value={c.max_marks} onChange={(n) => onChange({ max_marks: n })} />
        </td>
        {!readOnly && (
          <td className="py-2 pr-2">
            <div className="flex justify-end">
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Move up" disabled={index === 0} onClick={() => onMove(index - 1)}>
                <ArrowUp className="size-4" />
              </Button>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Move down" disabled={index === count - 1} onClick={() => onMove(index + 1)}>
                <ArrowDown className="size-4" />
              </Button>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove criterion" onClick={onRemove}>
                <Trash2 className="size-4" />
              </Button>
            </div>
          </td>
        )}
      </tr>
      {open && (
        <tr className="border-b bg-background">
          <td />
          <td colSpan={readOnly ? 3 : 4} className="px-2 py-3">
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-muted-foreground">Levels, best first</span>
              {c.levels.map((l, li) => (
                <div key={li} className="flex items-center gap-2">
                  <Input
                    aria-label="Level name"
                    value={l.label}
                    onChange={(e) => onChange({ levels: c.levels.map((x, k) => (k === li ? { ...x, label: e.target.value } : x)) })}
                    className="h-8 w-28"
                  />
                  <Input
                    aria-label="Level description"
                    value={l.description}
                    onChange={(e) => onChange({ levels: c.levels.map((x, k) => (k === li ? { ...x, description: e.target.value } : x)) })}
                    className="h-8 flex-1"
                  />
                  <NumberField
                    label="Level marks"
                    value={l.marks}
                    onChange={(n) => onChange({ levels: c.levels.map((x, k) => (k === li ? { ...x, marks: n } : x)) })}
                    className="w-16"
                  />
                  {!readOnly && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Remove level"
                      disabled={c.levels.length <= 1}
                      onClick={() => onChange({ levels: c.levels.filter((_, k) => k !== li) })}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  )}
                </div>
              ))}
              {levelsOver && <p className="text-[13px] text-status-warning-fg">A level gives more marks than the criterion allows.</p>}
              {!readOnly && c.levels.length < 6 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="self-start"
                  onClick={() => onChange({ levels: [...c.levels, { label: '', description: '', marks: 0 }] })}
                >
                  <Plus className="size-4" /> Add level
                </Button>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  )
}
