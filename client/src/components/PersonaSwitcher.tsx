import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, ChevronDown, Loader2, Search, Users } from 'lucide-react'
import { useAuth } from '@/auth/AuthProvider'
import { api } from '@/lib/api'
import { DEMO_PERSONAS, homePathFor, type Role } from '@/lib/demo'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

interface Persona {
  id: string
  name: string
  email: string
  role: Role
  batches: string
}

const GROUPS: { role: Role; label: string }[] = [
  { role: 'admin', label: 'Admin' },
  { role: 'faculty', label: 'Faculty' },
  { role: 'student', label: 'Students' },
]

/**
 * Demo accounts only: sign out and into another demo account in one click. Round 10: the list comes from the server
 * (active demo accounts, including ones the demo admin added), grouped by role, with a search box.
 */
export default function PersonaSwitcher() {
  const { me, signInDemo } = useAuth()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [switching, setSwitching] = useState<string | null>(null)

  const isDemo = !!me?.profile.is_demo
  const list = useQuery({
    queryKey: ['demo-personas'],
    queryFn: () => api<{ items: Persona[] }>('/demo/personas'),
    enabled: isDemo,
    staleTime: 30_000,
  })

  // The seed accounts' short descriptions ("Faculty · IOI DA + DS") where we have them; batches otherwise.
  const people = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (list.data?.items ?? [])
      .map((p) => ({ ...p, detail: DEMO_PERSONAS.find((d) => d.email === p.email)?.detail ?? (p.batches || (p.role === 'student' ? 'No batch' : '')) }))
      .filter((p) => !q || `${p.name} ${p.email} ${p.detail}`.toLowerCase().includes(q))
  }, [list.data, query])

  if (!isDemo || !me) return null

  async function switchTo(email: string) {
    if (email === me?.profile.email) return
    setSwitching(email)
    setOpen(false)
    try {
      const next = await signInDemo(email)
      navigate(homePathFor(next.profile.role), { replace: true })
      toast.success(`Signed in as ${next.profile.name}`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSwitching(null)
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (!o) setQuery('')
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5" disabled={!!switching} aria-label="Switch demo persona">
          {switching ? <Loader2 className="size-4 animate-spin" /> : <Users className="size-4" />}
          <span className="hidden sm:inline">
            <span className="text-muted-foreground">Viewing as:</span> {me.profile.name}
          </span>
          <ChevronDown className="size-3.5 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="border-b p-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              autoFocus
              aria-label="Search demo accounts"
              placeholder="Search by name or batch"
              className="h-8 pl-8"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>
        <div className="max-h-[60vh] overflow-y-auto py-1" role="listbox" aria-label="Demo accounts">
          {list.isPending ? (
            <div className="text-meta flex items-center gap-2 px-3 py-3">
              <Loader2 className="size-4 animate-spin" /> Loading accounts
            </div>
          ) : list.isError ? (
            <div className="text-meta px-3 py-3">
              Couldn't load accounts.{' '}
              <button type="button" className="font-medium text-link underline-offset-2 hover:underline" onClick={() => list.refetch()}>
                Try again
              </button>
            </div>
          ) : people.length === 0 ? (
            <div className="text-meta px-3 py-3">No one matches that search.</div>
          ) : (
            GROUPS.map((g) => {
              const items = people.filter((p) => p.role === g.role)
              if (!items.length) return null
              return (
                <div key={g.role} className="py-1">
                  <div className="px-3 py-1 text-xs font-medium text-muted-foreground">{g.label}</div>
                  {items.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      role="option"
                      aria-selected={p.email === me.profile.email}
                      onClick={() => switchTo(p.email)}
                      className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate">{p.name}</span>
                        {p.detail && <span className="truncate text-xs text-muted-foreground">{p.detail}</span>}
                      </span>
                      {p.email === me.profile.email && <Check className="size-4 shrink-0 text-primary" />}
                    </button>
                  ))}
                </div>
              )
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
