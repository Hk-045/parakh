import { useAuth } from '@/auth/AuthProvider'
import PageHeader from '@/components/PageHeader'
import StatCard from '@/components/StatCard'
import CohortTable from '@/components/CohortTable'
import EmptyState from '@/components/EmptyState'

export default function HeadHome() {
  const { me } = useAuth()
  const p = me!.profile
  const cohorts = me!.cohorts
  const scope = p.head_scope === 'org' ? 'All domains' : `${p.head_domain} domain`
  const enrolments = cohorts.reduce((n, c) => n + c.student_count, 0)
  const domains = new Set(cohorts.map((c) => c.domain)).size

  return (
    <>
      <PageHeader title="Command center" subtitle={`Scope: ${scope}. Read-only.`} />
      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        <StatCard label="Cohorts in scope" value={cohorts.length} />
        <StatCard label="Student enrolments" value={enrolments} />
        <StatCard label="Domains" value={domains} />
      </div>
      <h2 className="mb-2 font-semibold">Cohort overview</h2>
      <CohortTable cohorts={cohorts} empty={<EmptyState title="No cohorts in your scope" description="Cohorts appear here once an admin creates them." />} />
    </>
  )
}
