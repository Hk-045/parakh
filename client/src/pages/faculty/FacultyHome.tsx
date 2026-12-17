import { ClipboardCheck } from 'lucide-react'
import { useAuth } from '@/auth/AuthProvider'
import PageHeader from '@/components/PageHeader'
import CohortTable from '@/components/CohortTable'
import EmptyState from '@/components/EmptyState'

export default function FacultyHome() {
  const { me } = useAuth()
  const first = me!.profile.name.replace(/^Dr\.\s*/, '').split(' ')[0]
  return (
    <>
      <PageHeader title={`Hi ${first}`} subtitle="Reviews, concerns and late submissions that need you." />
      <section className="space-y-6">
        <div>
          <h2 className="mb-2 font-semibold">To do</h2>
          <EmptyState
            icon={ClipboardCheck}
            title="Nothing to review"
            description="When students submit, AI drafts show up here for you to review and release."
          />
        </div>
        <div>
          <h2 className="mb-2 font-semibold">My cohorts</h2>
          <CohortTable
            cohorts={me!.cohorts}
            empty={<EmptyState title="No cohorts yet" description="Ask an admin to add you to a cohort." />}
          />
        </div>
      </section>
    </>
  )
}
