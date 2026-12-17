import { useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { Check, ChevronDown, Loader2, Users } from 'lucide-react'
import { useAuth } from '@/auth/AuthProvider'
import { DEMO_PERSONAS, homePathFor } from '@/lib/demo'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

/** Demo accounts only: sign out and into another demo account in one click. */
export default function PersonaSwitcher() {
  const { me, signInDemo } = useAuth()
  const navigate = useNavigate()
  const [switching, setSwitching] = useState<string | null>(null)

  if (!me?.profile.is_demo) return null
  const current = DEMO_PERSONAS.find((p) => p.email === me.profile.email)

  async function switchTo(email: string) {
    if (email === me?.profile.email) return
    setSwitching(email)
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
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5" disabled={!!switching}>
          {switching ? <Loader2 className="size-4 animate-spin" /> : <Users className="size-4" />}
          <span className="hidden sm:inline">
            <span className="text-muted-foreground">Viewing as:</span> {current?.name ?? me.profile.name}
          </span>
          <ChevronDown className="size-3.5 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel>Switch demo persona</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {DEMO_PERSONAS.map((p) => (
          <DropdownMenuItem key={p.email} onSelect={() => switchTo(p.email)} className="justify-between">
            <span className="flex flex-col">
              <span>{p.name}</span>
              <span className="text-xs text-muted-foreground">{p.detail}</span>
            </span>
            {p.email === me.profile.email && <Check className="size-4 text-primary" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
