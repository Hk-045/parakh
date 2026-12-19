import { useEffect, useRef, useState } from 'react'
import { useAuth } from '@/auth/AuthProvider'
import { Button } from '@/components/ui/button'

/**
 * Another tab signed in as someone else (e.g. the persona switcher). Supabase shares one session
 * per browser, so this tab is now acting as that person too: say so and offer a reload.
 */
export default function PersonaChangedBanner() {
  const { me } = useAuth()
  // The account this tab is showing; a storage event arrives before this tab re-renders as anyone else.
  const current = useRef(me?.profile.id)
  current.current = me?.profile.id ?? current.current
  const [changed, setChanged] = useState(false)
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (!e.key?.startsWith('sb-') || !e.key.endsWith('-auth-token') || !e.newValue) return
      try {
        const id = (JSON.parse(e.newValue) as { user?: { id?: string } }).user?.id
        if (id && current.current && id !== current.current) setChanged(true)
      } catch {
        // Not a session value; ignore.
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])
  if (!changed) return null
  return (
    <div role="alert" className="flex flex-wrap items-center justify-center gap-3 border-b bg-status-warning-bg px-4 py-2 text-sm text-status-warning-fg">
      Persona changed in another tab — reload to continue as the new account.
      <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
        Reload
      </Button>
    </div>
  )
}
