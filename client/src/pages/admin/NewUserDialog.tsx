import { useEffect, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Copy, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { useApiMutation } from '@/lib/useApiMutation'
import { DOMAINS, type AdminCohort, type Domain } from '@/lib/types'
import type { Role } from '@/lib/demo'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

interface Created {
  id: string
  email: string
  temp_password: string
}

export default function NewUserDialog({ open, onOpenChange, defaultRole = 'student' }: { open: boolean; onOpenChange: (o: boolean) => void; defaultRole?: Role }) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Role>(defaultRole)
  const [headScope, setHeadScope] = useState<'domain' | 'org'>('domain')
  const [headDomain, setHeadDomain] = useState<Domain>('DA')
  const [cohortIds, setCohortIds] = useState<Set<string>>(new Set())
  const [created, setCreated] = useState<Created | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!open) return
    setName('')
    setEmail('')
    setRole(defaultRole)
    setHeadScope('domain')
    setHeadDomain('DA')
    setCohortIds(new Set())
    setCreated(null)
    setCopied(false)
  }, [open, defaultRole])

  const cohorts = useQuery({ queryKey: ['admin', 'cohorts'], queryFn: () => api<AdminCohort[]>('/admin/cohorts'), enabled: open })
  const takesCohorts = role === 'student' || role === 'faculty'

  const create = useApiMutation({
    fn: (body: object) => api<Created>('/admin/users', { method: 'POST', body: JSON.stringify(body) }),
    success: 'User created',
    invalidate: [['admin'], ['me']],
    onSuccess: setCreated,
  })

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (create.isPending) return
    create.mutate({
      name: name.trim(),
      email: email.trim(),
      role,
      head_scope: role === 'head' ? headScope : null,
      head_domain: role === 'head' && headScope === 'domain' ? headDomain : null,
      cohort_ids: takesCohorts ? [...cohortIds] : [],
    })
  }

  async function copyPassword() {
    if (!created) return
    await navigator.clipboard.writeText(created.temp_password)
    setCopied(true)
    toast.success('Password copied')
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !create.isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        {created ? (
          <>
            <DialogHeader>
              <DialogTitle>User created</DialogTitle>
              <DialogDescription>
                Share this one-time password with {created.email}. It is shown only once; no email is sent.
              </DialogDescription>
            </DialogHeader>
            <div className="flex items-center gap-2">
              <code className="flex-1 rounded-lg border bg-background px-3 py-2 text-sm">{created.temp_password}</code>
              <Button variant="outline" onClick={copyPassword} aria-label="Copy password">
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>New user</DialogTitle>
              <DialogDescription>They sign in with this email and a one-time password you share.</DialogDescription>
            </DialogHeader>
            <form id="user-form" onSubmit={onSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="user-name">Full name</Label>
                <Input id="user-name" required minLength={2} value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="user-email">Email</Label>
                <Input id="user-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="user-role">Role</Label>
                <Select value={role} onValueChange={(v) => setRole(v as Role)}>
                  <SelectTrigger id="user-role" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="student">Student</SelectItem>
                    <SelectItem value="faculty">Faculty</SelectItem>
                    <SelectItem value="head">Head (read-only monitoring)</SelectItem>
                    <SelectItem value="admin">Admin</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {role === 'head' && (
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="user-scope">Scope</Label>
                    <Select value={headScope} onValueChange={(v) => setHeadScope(v as 'domain' | 'org')}>
                      <SelectTrigger id="user-scope" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="domain">One domain</SelectItem>
                        <SelectItem value="org">Whole organization</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {headScope === 'domain' && (
                    <div className="space-y-1.5">
                      <Label htmlFor="user-domain">Domain</Label>
                      <Select value={headDomain} onValueChange={(v) => setHeadDomain(v as Domain)}>
                        <SelectTrigger id="user-domain" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {DOMAINS.map((d) => (
                            <SelectItem key={d} value={d}>
                              {d}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </div>
              )}
              {takesCohorts && (
                <fieldset className="space-y-1.5">
                  <legend className="text-sm font-medium">Cohorts (optional)</legend>
                  <div className="max-h-40 overflow-y-auto rounded-lg border">
                    {(cohorts.data ?? []).map((c) => (
                      <label key={c.id} className="flex cursor-pointer items-center gap-3 border-b px-3 py-2 last:border-0 hover:bg-background">
                        <Checkbox
                          checked={cohortIds.has(c.id)}
                          onCheckedChange={(checked) =>
                            setCohortIds((s) => {
                              const next = new Set(s)
                              if (checked) next.add(c.id)
                              else next.delete(c.id)
                              return next
                            })
                          }
                        />
                        <span className="truncate">{c.name}</span>
                      </label>
                    ))}
                    {cohorts.isPending && <div className="text-meta p-3">Loading cohorts</div>}
                  </div>
                </fieldset>
              )}
            </form>
            <DialogFooter>
              <Button variant="outline" disabled={create.isPending} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" form="user-form" disabled={create.isPending}>
                {create.isPending && <Loader2 className="size-4 animate-spin" />}
                Create user
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
