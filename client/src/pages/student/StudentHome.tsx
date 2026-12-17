import { ClipboardList } from 'lucide-react'
import { useAuth } from '@/auth/AuthProvider'
import PageHeader from '@/components/PageHeader'
import CohortTable from '@/components/CohortTable'
import EmptyState from '@/components/EmptyState'

export default function StudentHome() {
  const { me } = useAuth()
  return (
    <>
      <PageHeader title="My assignments" subtitle="Across all your cohorts, nearest deadline first." />
      <section className="space-y-6">
        <EmptyState
          icon={ClipboardList}
          title="No assignments yet"
          description="Your faculty haven't published an assignment. New ones appear here with their deadline."
        />
        <div>
          <h2 className="mb-2 font-semibold">My cohorts</h2>
          <CohortTable
            cohorts={me!.cohorts}
            empty={<EmptyState title="Not enrolled yet" description="Ask your program admin to add you to a cohort." />}
          />
        </div>
      </section>
    </>
  )
}
