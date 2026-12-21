import { createContext, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, NavLink, useLocation, useNavigate } from 'react-router'
import { Check, LogOut, Menu } from 'lucide-react'
import { useAuth } from '@/auth/AuthProvider'
import PersonaChangedBanner from '@/components/PersonaChangedBanner'
import { NAV } from '@/lib/nav'
import { homePathFor } from '@/lib/demo'
import PersonaSwitcher from '@/components/PersonaSwitcher'
import NotificationBell from '@/components/NotificationBell'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

const roleLabel = { admin: 'Admin · Academic head', faculty: 'Faculty', student: 'Student' } as const

/** The header element PageHeader portals its title and actions into. */
export const HeaderSlotContext = createContext<HTMLElement | null>(null)

/** Round 13: the logo is a link to the signed-in role's home (same mapping as the login redirect). */
function Logo({ compact, to, onNavigate }: { compact?: boolean; to: string; onNavigate?: () => void }) {
  return (
    <div className={cn('flex pb-5', compact ? 'justify-center' : 'px-2')}>
      <Link
        to={to}
        onClick={onNavigate}
        aria-label="Parakh home"
        className="flex cursor-pointer items-center gap-2.5 rounded-lg no-underline focus-visible:outline-white"
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-[7px] bg-sidebar-logo">
          <Check className="size-4 text-white" strokeWidth={2.5} />
        </span>
        {!compact && <span className="text-base font-semibold text-white">Parakh</span>}
      </Link>
    </div>
  )
}

/** Dark sidebar. compact = icon rail (tablet). */
function SidebarContent({ compact, onNavigate }: { compact?: boolean; onNavigate?: () => void }) {
  const { me, signOut } = useAuth()
  const navigate = useNavigate()
  const profile = me!.profile
  // Live to-do counts for nav pills (only from the API; never a placeholder).
  const concerns = useQuery({
    queryKey: ['faculty', 'concerns', 'summary'],
    queryFn: () => api<{ open_count: number }>('/faculty/concerns/summary'),
    enabled: profile.role === 'faculty',
    refetchInterval: 30_000,
  })
  const counts: Record<string, number | undefined> = { '/faculty/concerns': concerns.data?.open_count }

  async function onSignOut() {
    await signOut()
    navigate('/', { replace: true })
  }

  return (
    <div className={cn('flex h-full flex-col bg-sidebar py-5', compact ? 'px-2' : 'px-3.5')}>
      <Logo compact={compact} to={homePathFor(profile.role)} onNavigate={onNavigate} />
      <nav aria-label="Main" className="flex flex-1 flex-col gap-1">
        {NAV[profile.role].map(({ to, label, icon: Icon, end, count: staticCount }) => {
          const count = counts[to] ?? staticCount
          const link = (
            <NavLink
              key={to}
              to={to}
              end={end}
              onClick={onNavigate}
              aria-label={compact ? label : undefined}
              className={({ isActive }) =>
                cn(
                  'flex h-10 items-center gap-2.5 rounded-lg text-sidebar-text no-underline transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-white',
                  compact ? 'justify-center' : 'px-3',
                  isActive && 'bg-white/[0.12] font-semibold text-white hover:bg-white/[0.12]',
                )
              }
            >
              <Icon className="size-4 shrink-0" strokeWidth={2} />
              {!compact && <span className="flex-1 truncate">{label}</span>}
              {!compact && count != null && count > 0 && (
                <span className="rounded-full bg-white/15 px-2 text-xs leading-5 font-medium text-white tabular-nums">{count}</span>
              )}
            </NavLink>
          )
          if (!compact) return link
          return (
            <Tooltip key={to}>
              <TooltipTrigger asChild>{link}</TooltipTrigger>
              <TooltipContent side="right">{label}</TooltipContent>
            </Tooltip>
          )
        })}
      </nav>
      <div className={cn('border-t border-white/10 pt-3', compact ? 'flex justify-center' : 'px-2')}>
        {!compact && (
          <>
            <div className="truncate font-medium text-white">{profile.name}</div>
            {/* Round 12 #11 (admin only): "Admin · Academic head · Demo account" was cut off; the demo label gets its own line. */}
            {profile.role === 'admin' ? (
              <>
                <div className="truncate text-[13px] text-sidebar-text">{roleLabel.admin}</div>
                {profile.is_demo && <div className="text-xs text-sidebar-text/80">Demo account</div>}
              </>
            ) : (
              <div className="truncate text-[13px] text-sidebar-text">
                {roleLabel[profile.role]}
                {profile.is_demo && ' · Demo account'}
              </div>
            )}
          </>
        )}
        <button
          type="button"
          onClick={onSignOut}
          aria-label="Sign out"
          className={cn(
            'flex h-9 items-center gap-2 rounded-lg text-sidebar-text transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-white',
            compact ? 'w-10 justify-center' : 'mt-2 -ml-2 w-[calc(100%+16px)] px-2',
          )}
        >
          <LogOut className="size-4" />
          {!compact && 'Sign out'}
        </button>
      </div>
    </div>
  )
}

/**
 * Dark sidebar (240px desktop, icon rail on tablet, drawer on mobile)
 * + white header (page title from PageHeader, persona switcher) + content up to 1280px.
 */
export default function AppShell({ children }: { children: ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false)
  const [slot, setSlot] = useState<HTMLDivElement | null>(null)
  // The review workspace uses the full width (three columns), without the page padding.
  const fullBleed = useLocation().pathname.startsWith('/faculty/review/')

  return (
    <div className="min-h-screen">
      {/* The review workspace needs the width for its three columns: icon rail up to 1536px. */}
      <aside className={cn('fixed inset-y-0 left-0 z-30 hidden w-16 md:block', fullBleed ? '2xl:hidden' : 'lg:hidden')}>
        <SidebarContent compact />
      </aside>
      <aside className={cn('fixed inset-y-0 left-0 z-30 hidden w-60', fullBleed ? '2xl:block' : 'lg:block')}>
        <SidebarContent />
      </aside>
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="left" className="w-60 border-0 p-0">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SidebarContent onNavigate={() => setMobileOpen(false)} />
        </SheetContent>
      </Sheet>

      {/* Workspace on a laptop: exactly one screen tall (header + columns), whatever the header's height; only the columns scroll. */}
      <div className={cn('md:pl-16', fullBleed ? '2xl:pl-60 lg:flex lg:h-dvh lg:flex-col' : 'lg:pl-60')}>
        <header className="flex min-h-[72px] shrink-0 items-center gap-3 border-b bg-card px-4 py-3 md:px-6 lg:px-10">
          <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open navigation" onClick={() => setMobileOpen(true)}>
            <Menu className="size-5" />
          </Button>
          <div ref={setSlot} className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3" />
          <NotificationBell />
          <PersonaSwitcher />
        </header>
        <PersonaChangedBanner />
        <HeaderSlotContext.Provider value={slot}>
          <main className={fullBleed ? 'lg:flex lg:min-h-0 lg:flex-1 lg:flex-col' : 'max-w-[1360px] px-4 py-6 md:px-6 lg:px-10 lg:py-9'}>{children}</main>
        </HeaderSlotContext.Provider>
      </div>
    </div>
  )
}
