import { Navigate, Outlet } from 'react-router'
import { AlertTriangle } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { useAuth } from './AuthProvider'
import { homePathFor, type Role } from '@/lib/demo'
import FullPageLoader from '@/components/FullPageLoader'
import AppShell from '@/components/AppShell'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

/** Guards a group of routes: signed in, profile loaded, and the right role. */
export default function RequireRole({ role }: { role: Role }) {
  const { session, loading, me, meError, signOut } = useAuth()
  const queryClient = useQueryClient()

  if (loading) return <FullPageLoader label="Signing in" />
  if (!session) return <Navigate to="/" replace />

  if (meError || !me) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <Card className="max-w-md">
          <CardHeader>
            <AlertTriangle className="size-6 text-amber-500" />
            <CardTitle className="mt-2">Couldn't load your account</CardTitle>
            <CardDescription>{meError?.message ?? 'Try again.'}</CardDescription>
          </CardHeader>
          <CardContent className="flex gap-2">
            <Button onClick={() => queryClient.invalidateQueries({ queryKey: ['me'] })}>Try again</Button>
            <Button variant="outline" onClick={signOut}>
              Sign out
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (me.profile.role !== role) return <Navigate to={homePathFor(me.profile.role)} replace />

  // Round 12D #9: a new person gets a fresh screen: no selection, open dialog or banner from the previous persona.
  return (
    <AppShell key={me.profile.id}>
      <Outlet />
    </AppShell>
  )
}
