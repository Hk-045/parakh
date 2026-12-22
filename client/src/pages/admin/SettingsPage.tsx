import { useState } from 'react'
import { api } from '@/lib/api'
import { useApiMutation } from '@/lib/useApiMutation'
import type { ResetSummary } from '@/lib/types'
import PageHeader from '@/components/PageHeader'
import ConfirmDialog from '@/components/ConfirmDialog'
import { Button } from '@/components/ui/button'

/** Round 10: admin housekeeping moved off the Overview. Reset demo data behaves exactly as before. */
export default function SettingsPage() {
  const [confirmReset, setConfirmReset] = useState(false)
  const reset = useApiMutation({
    fn: () => api<ResetSummary>('/admin/reset-demo', { method: 'POST', body: JSON.stringify({ confirm: 'RESET' }) }),
    success: (s) => `Demo data restored: ${s.cohorts} batches, ${s.students} students, ${s.story.submissions} submissions.`,
    invalidate: [['admin'], ['me']],
  })

  return (
    <>
      <PageHeader title="Settings" subtitle="Demo data and housekeeping" />
      <section aria-labelledby="demo-data" className="flex max-w-xl flex-col gap-2.5 rounded-xl border bg-card px-5 py-[18px]">
        <h2 id="demo-data" className="text-[15px] font-semibold">
          Demo data
        </h2>
        <p className="text-meta">Restores demo batches, demo users and everything they created. Real users and real batches are never touched.</p>
        <Button
          variant="outline"
          className="self-start border-destructive text-destructive hover:bg-status-error-bg hover:text-destructive"
          onClick={() => setConfirmReset(true)}
          disabled={reset.isPending}
        >
          Reset demo data
        </Button>
        {reset.isSuccess && (
          <p className="text-sm text-status-success-fg" role="status">
            Demo data restored: {reset.data.cohorts} batches, {reset.data.students} students, {reset.data.story.submissions} submissions.
          </p>
        )}
      </section>
      <ConfirmDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title="Reset demo data?"
        description="Demo batches, demo users and everything they created go back to the starting state. Real users and their data are not touched."
        confirmLabel="Reset demo data"
        destructive
        typeToConfirm="RESET"
        busyText="Resetting demo data… this takes about a minute."
        onConfirm={() => reset.mutateAsync(undefined)}
      />
    </>
  )
}
