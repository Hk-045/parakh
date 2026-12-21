import { useEffect, useState, type FormEvent } from 'react'
import { Loader2 } from 'lucide-react'
import { api } from '@/lib/api'
import { useApiMutation } from '@/lib/useApiMutation'
import { DOMAINS, type AdminCohort, type Domain } from '@/lib/types'
import { fieldError } from '@/lib/people'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Edit this cohort; omit to create a new one */
  cohort?: Pick<AdminCohort, 'id' | 'name' | 'domain' | 'program' | 'start_date'>
  onSaved?: (c: AdminCohort) => void
}

export default function CohortFormDialog({ open, onOpenChange, cohort, onSaved }: Props) {
  const [name, setName] = useState('')
  const [domain, setDomain] = useState<Domain>('DA')
  const [program, setProgram] = useState<'skills' | 'ioi'>('ioi')
  const [startDate, setStartDate] = useState('')

  useEffect(() => {
    if (!open) return
    setName(cohort?.name ?? '')
    setDomain(cohort?.domain ?? 'DA')
    setProgram(cohort?.program ?? 'ioi')
    setStartDate(cohort?.start_date?.slice(0, 10) ?? '')
  }, [open, cohort])

  const save = useApiMutation({
    fn: (body: object) =>
      cohort ? api<AdminCohort>(`/admin/cohorts/${cohort.id}`, { method: 'PATCH', body: JSON.stringify(body) }) : api<AdminCohort>('/admin/cohorts', { method: 'POST', body: JSON.stringify(body) }),
    success: cohort ? 'Batch updated' : 'Batch created',
    invalidate: [['admin'], ['me']],
    onSuccess: (c) => {
      onOpenChange(false)
      onSaved?.(c)
    },
  })

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (save.isPending) return
    save.mutate({ name: name.trim(), domain, program, start_date: startDate || null })
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !save.isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{cohort ? 'Edit batch' : 'New batch'}</DialogTitle>
          <DialogDescription>{cohort ? 'Changes apply right away.' : 'Add faculty and students after you create it.'}</DialogDescription>
        </DialogHeader>
        <form id="batch-form" onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="batch-name">Name</Label>
            <Input
              id="batch-name"
              required
              minLength={3}
              placeholder="IOI Data Analytics – Batch Jul 2026"
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={!!fieldError(save.error, 'name')}
            />
            {fieldError(save.error, 'name') && <p className="text-xs text-status-error-fg">{fieldError(save.error, 'name')}</p>}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="batch-domain">Domain</Label>
              <Select value={domain} onValueChange={(v) => setDomain(v as Domain)}>
                <SelectTrigger id="batch-domain" className="w-full">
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
            <div className="space-y-1.5">
              <Label htmlFor="batch-program">Program</Label>
              <Select value={program} onValueChange={(v) => setProgram(v as 'skills' | 'ioi')}>
                <SelectTrigger id="batch-program" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ioi">IOI</SelectItem>
                  <SelectItem value="skills">Skills</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="batch-start">Start date</Label>
            <Input id="batch-start" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </div>
        </form>
        <DialogFooter>
          <Button variant="outline" disabled={save.isPending} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="batch-form" disabled={save.isPending}>
            {save.isPending && <Loader2 className="size-4 animate-spin" />}
            {cohort ? 'Save changes' : 'Create batch'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
