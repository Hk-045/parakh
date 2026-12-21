import { useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useAuth } from '@/auth/AuthProvider'
import { forStudent } from '@/lib/studentWords'

interface Notification {
  id: string
  type: string
  title: string
  link: string | null
  read: boolean
  created_at: string
}

function ago(iso: string) {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  return d === 1 ? 'yesterday' : `${d} days ago`
}

/** Header bell (every role): unread count, latest 20, polled every 30 seconds. No email. */
export default function NotificationBell() {
  const qc = useQueryClient()
  const student = useAuth().me?.profile.role === 'student'
  const navigate = useNavigate()
  const q = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<{ unread: number; items: Notification[] }>('/notifications'),
    refetchInterval: 30_000,
  })
  const unread = q.data?.unread ?? 0

  async function open(n: Notification) {
    if (!n.read) {
      await api(`/notifications/${n.id}/read`, { method: 'POST' }).catch(() => undefined)
      void qc.invalidateQueries({ queryKey: ['notifications'] })
    }
    if (n.link) navigate(n.link)
  }
  async function readAll() {
    await api('/notifications/read-all', { method: 'POST' }).catch(() => undefined)
    void qc.invalidateQueries({ queryKey: ['notifications'] })
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}>
          <Bell className="size-5" />
          {unread > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary px-1 text-[11px] leading-none font-semibold text-primary-foreground tabular-nums">
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[340px] max-w-[calc(100vw-24px)] p-0">
        <div className="flex items-center justify-between border-b px-3 py-2.5">
          <span className="text-sm font-semibold">Notifications</span>
          {unread > 0 && (
            <button type="button" className="text-[13px] font-medium text-link hover:underline" onClick={readAll}>
              Mark all as read
            </button>
          )}
        </div>
        <div className="max-h-[420px] overflow-y-auto">
          {q.isError ? (
            <p className="px-3 py-4 text-meta">Couldn't load notifications. Trying again shortly.</p>
          ) : !q.data ? (
            <p className="px-3 py-4 text-meta">Loading…</p>
          ) : q.data.items.length === 0 ? (
            <p className="px-3 py-4 text-meta">{student ? 'No notifications yet. New assignments, results and review replies show up here.' : 'No notifications yet. New assignments, results and concerns show up here.'}</p>
          ) : (
            q.data.items.map((n) => (
              <DropdownMenuItem key={n.id} onSelect={() => void open(n)} className="flex items-start gap-2.5 rounded-none border-t px-3 py-2.5 first:border-t-0">
                <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', n.read ? 'bg-transparent' : 'bg-primary')} aria-hidden />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className={cn('text-[13px] leading-snug whitespace-normal', !n.read && 'font-semibold')}>{student ? forStudent(n.title) : n.title}</span>
                  <span className="text-[12px] text-muted-foreground">
                    {ago(n.created_at)}
                    {!n.read && <span className="sr-only"> · unread</span>}
                  </span>
                </span>
              </DropdownMenuItem>
            ))
          )}
          {/* Round 12B #18: the badge counts every unread one; say so when some are older than the 20 shown. */}
          {q.data && unread > q.data.items.filter((n) => !n.read).length && (
            <p className="border-t px-3 py-2 text-[12px] text-muted-foreground" data-testid="more-unread">
              {unread - q.data.items.filter((n) => !n.read).length} older unread not shown. Mark all as read to clear them.
            </p>
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
