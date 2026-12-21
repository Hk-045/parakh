import { toast } from 'sonner'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { api } from '@/lib/api'
import { DEMO_PASSWORD, type Role } from '@/lib/demo'

export interface Profile {
  id: string
  email: string
  name: string
  role: Role
  head_scope: 'domain' | 'org' | null
  head_domain: string | null
  is_demo: boolean
}

export interface CohortSummary {
  id: string
  name: string
  domain: string
  program: 'skills' | 'ioi'
  start_date: string | null
  student_count: number
  faculty_count: number
  /** Comma-separated faculty names */
  faculty_names: string
}

export interface MeResponse {
  profile: Profile
  cohorts: CohortSummary[]
}

interface AuthContextValue {
  session: Session | null
  /** True until we know whether there is a session (and, if so, the profile). */
  loading: boolean
  me: MeResponse | undefined
  meError: Error | null
  signIn: (email: string, password: string) => Promise<MeResponse>
  signInDemo: (email: string) => Promise<MeResponse>
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const [session, setSession] = useState<Session | null>(null)
  const [sessionReady, setSessionReady] = useState(false)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setSessionReady(true)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => setSession(s))
    return () => sub.subscription.unsubscribe()
  }, [])

  const userId = session?.user.id
  const meQuery = useQuery({
    queryKey: ['me', userId],
    queryFn: () => api<MeResponse>('/me'),
    enabled: !!userId,
    staleTime: 60_000,
  })

  async function signIn(email: string, password: string) {
    // Clear the previous user's cached data before switching accounts, and (Round 12D #9) their toasts: a faculty
    // "Result released to …" must never show on the next persona's screen.
    queryClient.clear()
    toast.dismiss()
    const { data, error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Wrong email or password.' : error.message)
    setSession(data.session)
    const me = await api<MeResponse>('/me')
    queryClient.setQueryData(['me', data.user.id], me)
    toast.dismiss()
    return me
  }

  async function signInDemo(email: string) {
    if (!DEMO_PASSWORD) throw new Error('Demo login is not configured (VITE_DEMO_PASSWORD is missing).')
    await supabase.auth.signOut()
    return signIn(email, DEMO_PASSWORD)
  }

  async function signOut() {
    await supabase.auth.signOut()
    setSession(null)
    queryClient.clear()
    toast.dismiss()
  }

  const loading = !sessionReady || (!!userId && meQuery.isPending)

  return (
    <AuthContext.Provider
      value={{ session, loading, me: meQuery.data, meError: meQuery.error, signIn, signInDemo, signOut }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}
