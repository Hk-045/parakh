import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { toast } from 'sonner'

/**
 * Standard action wrapper (CLAUDE.md §18.3): loading state via isPending (use it to disable the
 * button and block double submit), a success toast, an error toast, and cache refresh.
 */
export function useApiMutation<TVars, TResult>(opts: {
  fn: (vars: TVars) => Promise<TResult>
  success?: string | ((result: TResult) => string)
  invalidate?: QueryKey[]
  onSuccess?: (result: TResult) => void
}) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: opts.fn,
    onSuccess: (result) => {
      if (opts.success) toast.success(typeof opts.success === 'function' ? opts.success(result) : opts.success)
      opts.invalidate?.forEach((key) => queryClient.invalidateQueries({ queryKey: key }))
      opts.onSuccess?.(result)
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })
}
