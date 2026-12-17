import { useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import StatusBadge from '@/components/StatusBadge'
import { rowsLabel, type QuestionCheckState } from '@/lib/assignments'

/** Status of one reference query: "Verified · 4 rows", a warning, an error, or "Not checked". */
export default function QueryCheckView({ state }: { state: QuestionCheckState }) {
  const [open, setOpen] = useState(false)

  if (state.status === 'unchecked') {
    return (
      <div className="flex items-center gap-2">
        <StatusBadge label="Not checked" tone="neutral" />
        <span className="text-meta">Run "Check queries" to verify it on the sample data.</span>
      </div>
    )
  }

  const rows = state.row_count ?? 0
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {state.status === 'error' ? (
          <StatusBadge label="Error" tone="error" />
        ) : (
          <StatusBadge
            tone={state.status === 'verified' ? 'success' : 'warning'}
            label={
              <span className="inline-flex items-center gap-1">
                <ShieldCheck className="size-3.5" />
                {rows === 0 ? '0 rows' : `Verified · ${rowsLabel(rows)}`}
              </span>
            }
          />
        )}
        {state.status !== 'error' && state.columns && state.columns.length > 0 && (
          <button type="button" onClick={() => setOpen(!open)} className="text-[13px] font-medium text-link hover:underline" aria-expanded={open}>
            {open ? 'Hide output' : 'Show output'}
          </button>
        )}
      </div>
      {state.message && (
        <p className={state.status === 'error' ? 'text-[13px] text-status-error-fg' : 'text-[13px] text-status-warning-fg'}>{state.message}</p>
      )}
      {open && state.columns && (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full border-collapse font-mono text-xs">
            <thead>
              <tr className="border-b bg-background">
                {state.columns.map((c, i) => (
                  <th key={i} className="px-2 py-1 text-left font-medium">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(state.sample_rows ?? []).map((r, i) => (
                <tr key={i} className="border-b last:border-0">
                  {r.map((v, j) => (
                    <td key={j} className="px-2 py-1 tabular-nums">
                      {v === null ? <span className="text-muted-foreground">NULL</span> : String(v)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {rows > (state.sample_rows?.length ?? 0) && <p className="text-meta border-t px-2 py-1">First {state.sample_rows?.length} of {rows} rows</p>}
        </div>
      )}
    </div>
  )
}
