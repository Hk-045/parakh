import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Loader2, Search } from 'lucide-react'
import { api } from '@/lib/api'
import { useAdminMutation } from '@/lib/adminMutation'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  cohortId: string
  cohortName: string
  /** ids already in the cohort (hidden from the list) */
  existingIds: Set<string>
  initialRole?: 'student' | 'faculty'
}

export default function AddPeopleDialog({ open, onOpenChange, cohortId, cohortName, existingIds, initialRole = 'student' }: Props) {
  const [role, setRole] = useState<'student' | 'faculty'>(initialRole)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())

  useEffect(() => {
    if (open) {
      setRole(initialRole)
      setQuery('')
      setSelected(new Set())
    }
  }, [open, initialRole])

  // Active people of the chosen role (deactivated people can't be added; reactivate them in People first).
  const users = useQuery({
    queryKey: ['admin', 'people', role === 'faculty' ? 'faculty' : 'students'],
    queryFn: () => api<{ items: { id: string; name: string; email: string; inactive: boolean }[] }>(`/admin/people/${role === 'faculty' ? 'faculty' : 'students'}`),
    enabled: open,
  })

  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (users.data?.items ?? [])
      .filter((u) => !u.inactive && !existingIds.has(u.id))
      .filter((u) => !q || `${u.name} ${u.email}`.toLowerCase().includes(q))
  }, [users.data, role, existingIds, query])

  const add = useAdminMutation({
    fn: () =>
      api<{ added: number }>(`/admin/cohorts/${cohortId}/members`, {
        method: 'POST',
        body: JSON.stringify({ role, user_ids: [...selected] }),
      }),
    success: (r) => `Added ${r.added} ${role === 'faculty' ? 'faculty' : r.added === 1 ? 'student' : 'students'}`,
    alsoRefresh: [['me']],
    onSuccess: () => onOpenChange(false),
  })

  function toggle(id: string) {
    setSelected((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const allShownSelected = candidates.length > 0 && candidates.every((u) => selected.has(u.id))

  return (
    <Dialog open={open} onOpenChange={(o) => !add.isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add people</DialogTitle>
          <DialogDescription>To {cohortName}</DialogDescription>
        </DialogHeader>

        <Tabs
          value={role}
          onValueChange={(v) => {
            setRole(v as 'student' | 'faculty')
            setSelected(new Set())
          }}
        >
          <TabsList>
            <TabsTrigger value="student">Students</TabsTrigger>
            <TabsTrigger value="faculty">Faculty</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Search people" placeholder="Search by name or email" className="pl-8" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>

        <div className="max-h-72 overflow-y-auto rounded-lg border">
          {users.isPending ? (
            <div className="text-meta flex items-center gap-2 p-4">
              <Loader2 className="size-4 animate-spin" /> Loading people
            </div>
          ) : users.isError ? (
            <div className="text-meta p-4">Couldn't load people. Close and try again.</div>
          ) : candidates.length === 0 ? (
            <div className="text-meta p-4">
              {query ? 'No one matches that search.' : `Everyone with the ${role} role is already in this batch.`}{' '}
              <Link to={`/admin/people?tab=${role === 'faculty' ? 'faculty' : 'students'}`} className="text-primary hover:underline">
                Add someone new
              </Link>
            </div>
          ) : (
            <>
              <label className="flex cursor-pointer items-center gap-3 border-b bg-background px-3 py-2 text-xs font-medium text-muted-foreground">
                <Checkbox
                  className="border-muted-foreground/60"
                  checked={allShownSelected}
                  onCheckedChange={(c) => setSelected(c ? new Set(candidates.map((u) => u.id)) : new Set())}
                />
                Select all {candidates.length}
                {selected.size > 0 && <span className="ml-auto tabular-nums">{selected.size} selected</span>}
              </label>
              {candidates.map((u) => (
                <label key={u.id} className="flex cursor-pointer items-center gap-3 border-b px-3 py-2 last:border-0 hover:bg-background">
                  <Checkbox className="border-muted-foreground/60" checked={selected.has(u.id)} onCheckedChange={() => toggle(u.id)} />
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{u.name}</span>
                    <span className="text-meta block truncate">{u.email}</span>
                  </span>
                </label>
              ))}
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={add.isPending} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={selected.size === 0 || add.isPending} onClick={() => !add.isPending && add.mutate(undefined)}>
            {add.isPending && <Loader2 className="size-4 animate-spin" />}
            Add {selected.size > 0 ? selected.size : ''} {role === 'faculty' ? 'faculty' : selected.size === 1 ? 'student' : 'students'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
