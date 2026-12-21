import { AlertTriangle, Check, CircleX, Loader2 } from 'lucide-react'
import type { QuickCheck } from '@/lib/student'

/**
 * "Quick checks before you submit" (design/Submit): facts, amber warnings, errors that block.
 * A passed check is a fact ("it runs"), never a grade, so it wears a quiet grey tick, not the green of a correct answer.
 */
export default function QuickChecks({ checks, checking, title = 'Quick checks before you submit' }: { checks: QuickCheck[] | null; checking?: boolean; title?: string }) {
  if (!checks && !checking) return null
  return (
    <div className="flex flex-col gap-2.5" aria-live="polite">
      <span className="flex items-center gap-2 text-[13px] font-semibold">
        {title}
        {checking && <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden />}
      </span>
      {checking && !checks && <p className="text-meta">Checking…</p>}
      {checks?.map((c, i) =>
        c.level === 'hint' ? (
          <p key={i} className="text-meta pl-[26px]">
            {c.text}
          </p>
        ) : c.level === 'ok' ? (
          <div key={i} className="flex items-start gap-2.5 text-sm">
            <Check className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Checked" />
            <span>{c.text}</span>
          </div>
        ) : (
          <div
            key={i}
            // Round 13.3: a blocking row is where "N items to fix" goes when no field matches it.
            {...(c.level === 'error' ? { 'data-problem': true, tabIndex: -1 } : {})}
            className={
              c.level === 'warning'
                ? 'flex items-start gap-2.5 rounded-lg bg-status-warning-bg px-3 py-2.5 text-sm text-status-warning-fg'
                : 'flex items-start gap-2.5 rounded-lg bg-status-error-bg px-3 py-2.5 text-sm text-status-error-fg'
            }
          >
            {c.level === 'warning' ? (
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-label="Warning" />
            ) : (
              <CircleX className="mt-0.5 size-4 shrink-0" aria-label="Must fix" />
            )}
            <span>{c.text}</span>
          </div>
        ),
      )}
    </div>
  )
}
