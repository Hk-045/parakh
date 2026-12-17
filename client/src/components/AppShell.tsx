import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { LogOut } from 'lucide-react'
import { useAuth } from '@/auth/AuthProvider'
import { homePathFor } from '@/lib/demo'
import PersonaSwitcher from '@/components/PersonaSwitcher'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

const roleLabel = { admin: 'Admin', faculty: 'Faculty', student: 'Student', head: 'Head' } as const

export default function AppShell({ children }: { children: ReactNode }) {
  const { me, signOut } = useAuth()
  const navigate = useNavigate()
  const profile = me!.profile

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="sticky top-0 z-30 border-b bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-4">
          <Link to={homePathFor(profile.role)} className="font-semibold tracking-tight text-indigo-700">
            Parakh
          </Link>
          <Badge variant="secondary">{roleLabel[profile.role]}</Badge>
          {profile.is_demo && (
            <Badge variant="outline" className="hidden border-amber-300 text-amber-700 sm:inline-flex">
              Demo
            </Badge>
          )}
          <div className="ml-auto flex items-center gap-2">
            <span className="hidden text-sm text-slate-600 md:inline">{profile.name}</span>
            <PersonaSwitcher />
            <Button
              variant="ghost"
              size="sm"
              onClick={async () => {
                await signOut()
                navigate('/', { replace: true })
              }}
              title="Sign out"
            >
              <LogOut className="size-4" />
              <span className="hidden sm:inline">Sign out</span>
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-6">{children}</main>
    </div>
  )
}
