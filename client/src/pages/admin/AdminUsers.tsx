import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { api } from '@/lib/api'
import { ROLE_LABEL, type AdminUser } from '@/lib/types'
import type { Role } from '@/lib/demo'
import PageHeader from '@/components/PageHeader'
import DataTable, { type Column } from '@/components/DataTable'
import EmptyState from '@/components/EmptyState'
import StatusBadge from '@/components/StatusBadge'
import { TableSkeleton } from '@/components/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import NewUserDialog from './NewUserDialog'

const ROLES: Role[] = ['student', 'faculty', 'head', 'admin']

const columns: Column<AdminUser>[] = [
  { key: 'name', header: 'Name', sortValue: (u) => u.name, cell: (u) => <span className="font-medium">{u.name}</span> },
  { key: 'email', header: 'Email', sortValue: (u) => u.email, cell: (u) => <span className="text-muted-foreground">{u.email}</span>, hideOnMobile: true },
  {
    key: 'role',
    header: 'Role',
    sortValue: (u) => u.role,
    cell: (u) => (
      <span>
        {ROLE_LABEL[u.role]}
        {u.role === 'head' && <span className="text-meta"> · {u.head_scope === 'org' ? 'Org' : u.head_domain}</span>}
      </span>
    ),
  },
  {
    key: 'cohorts',
    header: 'Cohorts',
    sortValue: (u) => u.cohorts.length,
    hideOnMobile: true,
    cell: (u) =>
      u.role === 'student' || u.role === 'faculty' ? (
        u.cohorts.length ? (
          <span className="flex flex-wrap gap-1">
            {u.cohorts.map((c) => (
              <StatusBadge key={c.id} label={c.domain} tone="neutral" />
            ))}
          </span>
        ) : (
          <StatusBadge status="missing" label="No cohort" />
        )
      ) : (
        <span className="text-meta">–</span>
      ),
  },
]

export default function AdminUsers() {
  const [params, setParams] = useSearchParams()
  const roleFilter = (ROLES as string[]).includes(params.get('role') ?? '') ? (params.get('role') as Role) : 'all'
  const [creating, setCreating] = useState(false)

  const users = useQuery({ queryKey: ['admin', 'users'], queryFn: () => api<AdminUser[]>('/admin/users') })
  const rows = useMemo(() => (users.data ?? []).filter((u) => roleFilter === 'all' || u.role === roleFilter), [users.data, roleFilter])

  return (
    <>
      <PageHeader
        title="People"
        subtitle="Faculty, students, heads and admins."
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus className="size-4" /> New user
          </Button>
        }
      />
      {users.isPending ? (
        <TableSkeleton rows={8} cols={4} />
      ) : users.isError ? (
        <EmptyState title="Couldn't load users" description={users.error.message} action={<Button variant="outline" onClick={() => users.refetch()}>Try again</Button>} />
      ) : (
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(u) => u.id}
          searchText={(u) => `${u.name} ${u.email}`}
          searchPlaceholder="Search by name or email"
          initialSort={{ key: 'name', dir: 'asc' }}
          toolbar={
            <Select
              value={roleFilter}
              onValueChange={(v) => {
                const next = new URLSearchParams(params)
                if (v === 'all') next.delete('role')
                else next.set('role', v)
                setParams(next, { replace: true })
              }}
            >
              <SelectTrigger aria-label="Filter by role" className="h-8 w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All roles ({users.data.length})</SelectItem>
                {ROLES.map((r) => (
                  <SelectItem key={r} value={r}>
                    {ROLE_LABEL[r]} ({users.data.filter((u) => u.role === r).length})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
          empty={
            <EmptyState
              title={roleFilter === 'all' ? 'No users yet' : `No ${ROLE_LABEL[roleFilter].toLowerCase()} users`}
              description="Create a user and share their one-time password."
              action={<Button onClick={() => setCreating(true)}><Plus className="size-4" /> New user</Button>}
            />
          }
        />
      )}
      <NewUserDialog open={creating} onOpenChange={setCreating} defaultRole={roleFilter === 'all' ? 'student' : roleFilter} />
    </>
  )
}
