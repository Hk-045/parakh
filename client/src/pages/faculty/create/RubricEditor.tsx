import { useState } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react'
import type { Criterion } from '@/lib/assignments'
import { CATEGORY_OPTIONS } from '@/lib/head'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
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

  // Audit P2-18: one card per criterion (no table), so nothing is cut or scrolls sideways at 1280px.
  return (
    <div className="flex flex-col gap-2">
      <ol className="flex flex-col gap-2">
        {rubric.map((c, i) => (
          <RubricCard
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
      </ol>
      <div className="flex items-center justify-between gap-3 rounded-lg border bg-background px-3 py-2">
        <span className="font-semibold">Rubric total</span>
        <span className="flex items-center gap-1 font-semibold tabular-nums">
          <span className={cn(!matches && 'text-status-warning-fg')}>{sum}</span>
          <span className="text-muted-foreground"> / </span>
          {readOnly ? total : <NumberField label="Assignment total marks" value={total} onChange={onTotalChange} className="inline-flex w-14" />}
        </span>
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

function RubricCard({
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
  const n = index + 1
  return (
    <li data-field={`c-${index}`} className="flex flex-col gap-2 rounded-lg border bg-card p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-5 shrink-0 text-[13px] font-semibold text-muted-foreground tabular-nums">{n}.</span>
        <Input aria-label={`Criterion ${n} name`} value={c.name} onChange={(e) => onChange({ name: e.target.value })} className="h-8 min-w-40 flex-1 font-medium" placeholder="Criterion name" readOnly={readOnly} />
        <label className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
          Marks
          <NumberField label={`Criterion ${n} marks`} value={c.max_marks} onChange={(m) => onChange({ max_marks: m })} className="w-16" />
        </label>
        {!readOnly && (
          <div className="flex">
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
        )}
      </div>
      <label className="flex flex-col gap-1 pl-7">
        <span className="text-xs font-medium text-muted-foreground">Full marks when</span>
        <Textarea
          aria-label={`Criterion ${n}: full marks when`}
          value={c.description}
          onChange={(e) => onChange({ description: e.target.value })}
          rows={2}
          className="min-h-0 resize-y text-[14px]"
          placeholder="What earns full marks"
          readOnly={readOnly}
        />
      </label>
      <div className="flex flex-wrap items-center gap-2 pl-7">
        <select
          aria-label={`Criterion ${n} category`}
          title="Groups this criterion with similar ones across assignments in the weak-areas heatmap"
          value={c.category ?? ''}
          disabled={readOnly}
          onChange={(e) => onChange({ category: (e.target.value || undefined) as Criterion['category'] })}
          className="h-7 rounded-md border bg-card px-1.5 text-[12px] text-muted-foreground"
        >
          <option value="">Category: from the name</option>
          {CATEGORY_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              Category: {o.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="inline-flex items-center gap-1 rounded px-1 text-[13px] font-medium text-link hover:underline"
        >
          {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          Levels ({c.levels.length})
        </button>
      </div>
      {open && (
        <div className="ml-7 flex flex-col gap-2 rounded-md bg-background p-2.5">
          <span className="text-xs font-medium text-muted-foreground">Levels, best first</span>
          {c.levels.map((l, li) => (
            <div key={li} className="flex flex-wrap items-center gap-2">
              <Input
                aria-label="Level name"
                value={l.label}
                onChange={(e) => onChange({ levels: c.levels.map((x, k) => (k === li ? { ...x, label: e.target.value } : x)) })}
                className="h-8 w-28"
                readOnly={readOnly}
              />
              <Input
                aria-label="Level description"
                value={l.description}
                onChange={(e) => onChange({ levels: c.levels.map((x, k) => (k === li ? { ...x, description: e.target.value } : x)) })}
                className="h-8 min-w-40 flex-1"
                readOnly={readOnly}
              />
              <NumberField
                label="Level marks"
                value={l.marks}
                onChange={(m) => onChange({ levels: c.levels.map((x, k) => (k === li ? { ...x, marks: m } : x)) })}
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
            <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => onChange({ levels: [...c.levels, { label: '', description: '', marks: 0 }] })}>
              <Plus className="size-4" /> Add level
            </Button>
          )}
        </div>
      )}
    </li>
  )
}
