import { useEffect, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Copy, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { useAdminMutation } from '@/lib/adminMutation'
import { fieldError, type BatchRef, type PeopleBatch } from '@/lib/people'
import { DOMAINS, type Domain } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export interface EditablePerson {
  id: string
  name: string
  email: string
  batches: BatchRef[]
  domains?: Domain[]
}

interface Created {
  id: string
  email: string
  temp_password: string | null
  demo: boolean
}

interface Props {
  open: boolean
  onOpenChange: (o: boolean) => void
  role: 'student' | 'faculty'
  /** Edit this person; omit to add a new one */
  person?: EditablePerson | null
}

/** Round 12 #19: an unchecked box with a border you can see (#56625B at 60% on white), admin forms only. */
const BOX = 'border-muted-foreground/60'

function FieldError({ id, text }: { id: string; text: string | null }) {
  if (!text) return null
  return (
    <p id={id} className="text-xs text-status-error-fg">
      {text}
    </p>
  )
}

/** Round 10: add or edit a student or a faculty member (name, email, batches; faculty also domains). */
export default function PersonDialog({ open, onOpenChange, role, person }: Props) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [batchIds, setBatchIds] = useState<Set<string>>(new Set())
  const [domains, setDomains] = useState<Set<Domain>>(new Set())
  const [created, setCreated] = useState<Created | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!open) return
    setName(person?.name ?? '')
    setEmail(person?.email ?? '')
    setBatchIds(new Set((person?.batches ?? []).map((b) => b.id)))
    setDomains(new Set(person?.domains ?? []))
    setCreated(null)
    setCopied(false)
  }, [open, person])

  const batches = useQuery({
    queryKey: ['admin', 'people', 'batches'],
    queryFn: () => api<{ items: PeopleBatch[] }>('/admin/people/batches'),
    enabled: open,
    select: (d) => d.items.filter((b) => !b.archived),
  })

  const save = useAdminMutation({
    fn: (body: object) =>
      person
        ? api<Created>(`/admin/people/${person.id}`, { method: 'PATCH', body: JSON.stringify(body) })
        : api<Created>('/admin/people', { method: 'POST', body: JSON.stringify(body) }),
    success: person ? 'Changes saved' : role === 'student' ? 'Student added' : 'Faculty added',
    alsoRefresh: [['me'], ['demo-personas']],
    inlineFieldErrors: ['name', 'email', 'cohort_ids'],
    onSuccess: (r) => {
      if (!person && r.temp_password) setCreated(r)
      else onOpenChange(false)
    },
  })

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (save.isPending) return
    save.mutate({
      ...(person ? {} : { role }),
      name: name.trim(),
      email: email.trim(),
      cohort_ids: [...batchIds],
      ...(role === 'faculty' ? { domains: [...domains] } : {}),
    })
  }

  function toggle<T>(set: Set<T>, v: T, on: boolean) {
    const next = new Set(set)
    if (on) next.add(v)
    else next.delete(v)
    return next
  }

  const nameErr = fieldError(save.error, 'name')
  const emailErr = fieldError(save.error, 'email')
  const batchErr = fieldError(save.error, 'cohort_ids')
  const noun = role === 'student' ? 'student' : 'faculty member'

  return (
    <Dialog open={open} onOpenChange={(o) => !save.isPending && onOpenChange(o)}>
      {/* Round 12 #19: header and footer stay put and the form scrolls between them, so the footer never covers
          the last checkbox or an error (1280×632, 375px). */}
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-md">
        {created ? (
          <>
            <DialogHeader>
              <DialogTitle>{role === 'student' ? 'Student added' : 'Faculty added'}</DialogTitle>
              <DialogDescription>
                Share this one-time password with {created.email}. It is shown only once; no email is sent.
              </DialogDescription>
            </DialogHeader>
            <div className="flex items-center gap-2">
              <code className="flex-1 rounded-lg border bg-background px-3 py-2 text-sm">{created.temp_password}</code>
              <Button
                variant="outline"
                aria-label="Copy password"
                onClick={async () => {
                  await navigator.clipboard.writeText(created.temp_password ?? '')
                  setCopied(true)
                  toast.success('Password copied')
                }}
              >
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
              <DialogTitle>{person ? `Edit ${person.name}` : `Add ${noun}`}</DialogTitle>
              <DialogDescription>
                {person
                  ? 'Removing a batch keeps their past results.'
                  : role === 'student'
                    ? "They see the open assignments of the batches you pick. Closed ones don't count for them."
                    : 'They can create assignments for the batches you pick.'}
              </DialogDescription>
            </DialogHeader>
            <form id="person-form" onSubmit={onSubmit} className="-mx-4 min-h-0 space-y-4 overflow-y-auto px-4 pb-1" noValidate>
              <div className="space-y-1.5">
                <Label htmlFor="person-name">Full name</Label>
                <Input
                  id="person-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  aria-invalid={!!nameErr}
                  aria-describedby={nameErr ? 'person-name-err' : undefined}
                />
                <FieldError id="person-name-err" text={nameErr} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="person-email">Email</Label>
                <Input
                  id="person-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  aria-invalid={!!emailErr}
                  aria-describedby={emailErr ? 'person-email-err' : undefined}
                />
                <FieldError id="person-email-err" text={emailErr} />
              </div>
              {role === 'faculty' && (
                <fieldset className="space-y-1.5">
                  <legend className="text-sm font-medium">Domains</legend>
                  <div className="flex flex-wrap gap-3">
                    {DOMAINS.map((d) => (
                      <label key={d} className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox className={BOX} checked={domains.has(d)} onCheckedChange={(c) => setDomains((s) => toggle(s, d, !!c))} />
                        {d}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              <fieldset className="space-y-1.5">
                <legend className="text-sm font-medium">
                  Batches{role === 'faculty' ? '' : ' (optional)'}
                  {batchIds.size > 0 && <span className="text-meta font-normal tabular-nums"> · {batchIds.size} selected</span>}
                </legend>
                <div className="max-h-44 overflow-y-auto rounded-lg border">
                  {(batches.data ?? []).map((b) => (
                    <label key={b.id} className="flex cursor-pointer items-center gap-3 border-b px-3 py-2 last:border-0 hover:bg-background">
                      <Checkbox className={BOX} checked={batchIds.has(b.id)} onCheckedChange={(c) => setBatchIds((s) => toggle(s, b.id, !!c))} />
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{b.name}</span>
                      <span className="text-meta">{b.domain}</span>
                    </label>
                  ))}
                  {batches.isPending && <div className="text-meta p-3">Loading batches</div>}
                  {batches.isError && <div className="text-meta p-3">Couldn't load batches. Close and try again.</div>}
                  {batches.data?.length === 0 && <div className="text-meta p-3">No batches yet. Create one in the Batches tab.</div>}
                </div>
                <FieldError id="person-batch-err" text={batchErr} />
              </fieldset>
            </form>
            <DialogFooter>
              <Button variant="outline" disabled={save.isPending} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" form="person-form" disabled={save.isPending}>
                {save.isPending && <Loader2 className="size-4 animate-spin" />}
                {person ? 'Save changes' : `Add ${noun}`}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
