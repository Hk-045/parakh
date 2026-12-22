import { useRef } from 'react'
import { useMutation, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api'

/**
 * Round 12 #1: admin People actions (add, edit, remove, deactivate, reactivate, archive, restore, faculty assign/remove).
 * On the live site the list could still show the old state after the toast: the dialog closed and the toast showed
 * as soon as the POST returned, while the refetch from Render to the database was still on its way.
 *
 * Here, after the server says yes:
 *   1. `patch` writes the new state into the cached lists at once (the row changes immediately), then
 *   2. every admin list is refetched (['admin'] + extra keys), and the action stays pending until that is back,
 *      so the button keeps its spinner, a second click does nothing, and the dialog closes on fresh data.
 * A second call while one is running is ignored at once (a double-click sent two requests before the button had
 * re-rendered as disabled).
 * Admin-only on purpose: the shared useApiMutation (faculty and student screens) is unchanged.
 */
export function useAdminMutation<TVars, TResult>(opts: {
  fn: (vars: TVars) => Promise<TResult>
  success?: string | ((result: TResult, vars: TVars) => string)
  /** Write the known new state into the cache before the refetch lands */
  patch?: (qc: QueryClient, vars: TVars, result: TResult) => void
  /** Refetched as well as ['admin'] */
  alsoRefresh?: QueryKey[]
  onSuccess?: (result: TResult, vars: TVars) => void
  /** Round 13 #13: the form shows field errors (fieldError) next to the input, so no toast repeats them. */
  inlineFieldErrors?: string[]
}) {
  const qc = useQueryClient()
  const running = useRef(false)
  const m = useMutation({
    mutationFn: opts.fn,
    onMutate: () => {
      running.current = true
    },
    onSettled: () => {
      running.current = false
    },
    onSuccess: async (result, vars) => {
      opts.patch?.(qc, vars, result)
      // Refetch what is on screen now (and mark the rest stale); errors here keep the patched state.
      // Round 14 B2: every cached admin view (Overview, Batches, reports), not only the one on screen, plus the persona
      // switcher, so a page opened next never shows a count from before the change.
      await Promise.all(
        [['admin'], ['demo-personas'], ...(opts.alsoRefresh ?? [])].map((key) => qc.invalidateQueries({ queryKey: key, refetchType: 'all' }).catch(() => undefined)),
      )
      if (opts.success) toast.success(typeof opts.success === 'function' ? opts.success(result, vars) : opts.success)
      opts.onSuccess?.(result, vars)
    },
    onError: (err: Error) => {
      if (opts.inlineFieldErrors?.some((f) => fieldOf(err) === f || fieldOf(err)?.startsWith(`${f}.`))) return
      toast.error(err.message)
    },
  })
  return {
    ...m,
    mutate: (vars: TVars) => {
      if (running.current) return
      running.current = true
      m.mutate(vars)
    },
    mutateAsync: (vars: TVars): Promise<TResult | undefined> => {
      if (running.current) return Promise.resolve(undefined)
      running.current = true
      return m.mutateAsync(vars)
    },
  }
}

type Items<T> = { items: T[] } | undefined

/** Changes one person's row (by id) in every cached admin people list and batch detail. */
export function patchPerson(qc: QueryClient, id: string, change: { inactive?: boolean }) {
  for (const key of [['admin', 'people', 'students'], ['admin', 'people', 'faculty']]) {
    qc.setQueryData<Items<{ id: string; inactive: boolean }>>(key, (d) => (d ? { ...d, items: d.items.map((p) => (p.id === id ? { ...p, ...change } : p)) } : d))
  }
  qc.setQueriesData<{ students: { id: string; inactive?: boolean }[] } | undefined>({ queryKey: ['admin', 'cohort'] }, (d) =>
    d && Array.isArray(d.students) ? { ...d, students: d.students.map((p) => (p.id === id ? { ...p, ...change } : p)) } : d,
  )
}

/** The form field an API error is about (details.field), if any: such a form shows it next to that input. */
function fieldOf(err: unknown): string | undefined {
  const f = err instanceof ApiError ? (err.body.details as { field?: unknown } | undefined)?.field : undefined
  return typeof f === 'string' ? f : undefined
}
