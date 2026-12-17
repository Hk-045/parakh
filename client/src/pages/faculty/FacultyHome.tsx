import { useAuth } from '@/auth/AuthProvider'
import PageHeader from '@/components/PageHeader'
import CohortTable from '@/components/CohortTable'
import EmptyState from '@/components/EmptyState'
import { cohortList, firstName, greeting } from '@/lib/greeting'

// To-review / concerns / late cards, "Active assignments", cohort "at a glance",
// "Coming up" and "Recent activity" come back with their APIs (Day 2-4). No placeholder numbers.
export default function FacultyHome() {
  const { me } = useAuth()
  const { profile, cohorts } = me!
  return (
    <>
      <PageHeader title={`${greeting()}, ${firstName(profile.name)}`} subtitle={cohortList(cohorts.map((c) => c.name)) || 'No cohorts yet'} />
      <CohortTable
        title="My cohorts"
        cohorts={cohorts}
        empty={<EmptyState title="No cohorts yet" description="Ask an admin to add you to a cohort." />}
      />
    </>
  )
}
