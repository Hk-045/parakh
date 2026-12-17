import { useState, type ReactNode } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router'
import { LogOut, Menu } from 'lucide-react'
import { useAuth } from '@/auth/AuthProvider'
import { NAV, sectionTitle } from '@/lib/nav'
import PersonaSwitcher from '@/components/PersonaSwitcher'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'

const roleLabel = { admin: 'Admin', faculty: 'Faculty', student: 'Student', head: 'Head' } as const

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const { me, signOut } = useAuth()
  const navigate = useNavigate()
  const profile = me!.profile

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 items-center gap-2 border-b px-4">
        <span className="flex size-7 items-center justify-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground">
          P
        </span>
        <span className="font-semibold tracking-tight">Parakh</span>
      </div>
      <nav aria-label="Main" className="flex-1 space-y-0.5 p-2">
        {NAV[profile.role].map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                'flex h-8 items-center gap-2.5 rounded-lg px-2.5 font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-foreground',
                isActive && 'bg-status-teal-bg/60 text-status-teal-fg hover:bg-status-teal-bg/60 hover:text-status-teal-fg',
              )
            }
          >
            <Icon className="size-4" strokeWidth={2} />
            {label}
          </NavLink>
        ))}
      </nav>
      <div className="border-t p-3">
        <div className="truncate font-medium">{profile.name}</div>
        <div className="text-meta truncate">
          {roleLabel[profile.role]}
          {profile.is_demo && ' · Demo account'}
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="mt-2 w-full justify-start px-2"
          onClick={async () => {
            await signOut()
            navigate('/', { replace: true })
          }}
        >
          <LogOut className="size-4" />
          Sign out
        </Button>
      </div>
    </div>
  )
}

/** 240px white sidebar + header (section title, persona switcher) + content up to 1280px. */
export default function AppShell({ children }: { children: ReactNode }) {
  const { me } = useAuth()
  const { pathname } = useLocation()
  const [mobileOpen, setMobileOpen] = useState(false)

  return (
    <div className="min-h-screen">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 border-r bg-card md:block">
        <SidebarContent />
      </aside>
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="left" className="w-60 p-0">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SidebarContent onNavigate={() => setMobileOpen(false)} />
        </SheetContent>
      </Sheet>

      <div className="md:pl-60">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b bg-card px-4 md:px-6">
          <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open navigation" onClick={() => setMobileOpen(true)}>
            <Menu className="size-5" />
          </Button>
          <div className="font-medium">{sectionTitle(me!.profile.role, pathname)}</div>
          <div className="ml-auto">
            <PersonaSwitcher />
          </div>
        </header>
        <main className="mx-auto max-w-[1280px] px-4 py-6 md:px-6">{children}</main>
      </div>
    </div>
  )
}
