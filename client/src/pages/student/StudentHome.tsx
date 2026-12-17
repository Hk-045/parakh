import { useAuth } from '@/auth/AuthProvider'
import PageHeader from '@/components/PageHeader'
import CohortTable from '@/components/CohortTable'
import EmptyState from '@/components/EmptyState'
import { cohortList } from '@/lib/greeting'

// Stat cards, "Due next", the live pipeline card and "Where you lose marks" come back
// once the assignments and submissions APIs exist (Day 2+). No placeholder numbers.
export default function StudentHome() {
  const { me } = useAuth()
  const { profile, cohorts } = me!
  return (
    <>
      <PageHeader title="My assignments" subtitle={[profile.name, cohortList(cohorts.map((c) => c.name))].filter(Boolean).join(' · ')} />
      <CohortTable
        title="My cohorts"
        cohorts={cohorts}
        empty={<EmptyState title="Not enrolled yet" description="Ask your program admin to add you to a cohort." />}
      />
    </>
  )
}
