import { Link } from 'react-router'
import { Plus } from 'lucide-react'
import { useAuth } from '@/auth/AuthProvider'
import PageHeader from '@/components/PageHeader'
import CohortTable from '@/components/CohortTable'
import EmptyState from '@/components/EmptyState'
import { Button } from '@/components/ui/button'

export default function AdminHome() {
  const { me } = useAuth()
  return (
    <>
      <PageHeader
        title="Overview"
        subtitle="Cohorts, faculty and students across PW Skills and IOI."
        actions={
          <Button asChild>
            <Link to="/admin/cohorts">
              <Plus className="size-4" /> New cohort
            </Link>
          </Button>
        }
      />
      <h2 className="mb-2 font-semibold">Cohorts</h2>
      <CohortTable cohorts={me!.cohorts} empty={<EmptyState title="No cohorts yet" description="Create a cohort, then add faculty and students to it." />} />
    </>
  )
}
