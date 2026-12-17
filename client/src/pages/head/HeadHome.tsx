import { useState } from 'react'
import { useAuth } from '@/auth/AuthProvider'
import PageHeader from '@/components/PageHeader'
import StatCard from '@/components/StatCard'
import CohortTable from '@/components/CohortTable'
import EmptyState from '@/components/EmptyState'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

// KPI cards for assignments, submissions, pending, late, average and concerns, the
// submission-rate/pending/late/average columns, the weakness heatmap, score distribution
// and at-risk students come back with the evaluation APIs (Day 4). No placeholder numbers.
export default function HeadHome() {
  const { me } = useAuth()
  const p = me!.profile
  const all = me!.cohorts
  const [domain, setDomain] = useState('all')
  const domains = [...new Set(all.map((c) => c.domain))].sort()
  const cohorts = domain === 'all' ? all : all.filter((c) => c.domain === domain)

  const scope = p.head_scope === 'org' ? 'All domains' : `${p.head_domain} domain`
  const students = cohorts.reduce((n, c) => n + c.student_count, 0)
  const faculty = new Set(cohorts.flatMap((c) => (c.faculty_names ? c.faculty_names.split(', ') : []))).size

  return (
    <>
      <PageHeader
        title="Command center"
        subtitle={`${scope} · read-only${p.is_demo ? ' · demo data' : ''}`}
        actions={
          domains.length > 1 && (
            <Select value={domain} onValueChange={setDomain}>
              <SelectTrigger aria-label="Filter by domain" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Domain: All</SelectItem>
                {domains.map((d) => (
                  <SelectItem key={d} value={d}>
                    Domain: {d}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )
        }
      />
      <div className="flex flex-col gap-5">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          <StatCard label="Cohorts" value={cohorts.length} />
          <StatCard label="Student enrolments" value={students} />
          <StatCard label="Faculty" value={faculty} />
        </div>
        <CohortTable
          title="Cohorts"
          cohorts={cohorts}
          empty={<EmptyState title="No cohorts in your scope" description="Cohorts appear here once an admin creates them." />}
        />
      </div>
    </>
  )
}
