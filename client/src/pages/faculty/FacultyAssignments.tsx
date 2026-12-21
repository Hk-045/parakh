import { useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ClipboardList, Plus } from 'lucide-react'
import { api } from '@/lib/api'
import type { AssignmentListItem } from '@/lib/assignments'
import PageHeader from '@/components/PageHeader'
import EmptyState from '@/components/EmptyState'
import AssignmentTable from '@/components/AssignmentTable'
import { TableSkeleton } from '@/components/LoadingSkeleton'
import { Button } from '@/components/ui/button'

export default function FacultyAssignments() {
  const navigate = useNavigate()
  const list = useQuery({ queryKey: ['faculty', 'assignments'], queryFn: () => api<AssignmentListItem[]>('/faculty/assignments') })
  const create = (
    <Button onClick={() => navigate('/faculty/assignments/new')}>
      <Plus className="size-4" /> Create assignment
    </Button>
  )
  const drafts = list.data?.filter((a) => a.status === 'draft').length ?? 0
  return (
    <>
      <PageHeader
        title="Assignments"
        subtitle={list.data ? `${list.data.length - drafts} published · ${drafts} ${drafts === 1 ? 'draft' : 'drafts'}` : 'Drafts first, then by deadline.'}
        actions={create}
      />
      {list.isPending ? (
        <TableSkeleton rows={4} cols={5} />
      ) : list.isError ? (
        <EmptyState title="Couldn't load assignments" description={list.error.message} action={<Button variant="outline" onClick={() => list.refetch()}>Try again</Button>} />
      ) : (
        <AssignmentTable
          rows={list.data}
          searchable
          filterable
          empty={
            <EmptyState
              icon={ClipboardList}
              title="No assignments yet"
              description="Describe one and the AI drafts the questions and rubric, or start from a template."
              action={create}
            />
          }
        />
      )}
    </>
  )
}
