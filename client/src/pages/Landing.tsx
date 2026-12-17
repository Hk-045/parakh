import { useState, type FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { ShieldCheck, GraduationCap, BookOpenCheck, BarChart3, CheckCircle2, Loader2 } from 'lucide-react'
import { useAuth } from '@/auth/AuthProvider'
import { DEFAULT_PERSONA, homePathFor, type Role } from '@/lib/demo'
import FullPageLoader from '@/components/FullPageLoader'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

const roles: { key: Role; label: string; icon: typeof ShieldCheck; desc: string; alt?: { email: string; label: string } }[] = [
  { key: 'admin', label: 'Admin', icon: ShieldCheck, desc: 'Cohorts, faculty, students, CSV import' },
  { key: 'faculty', label: 'Faculty', icon: BookOpenCheck, desc: 'Create assignments, review AI marks, release' },
  { key: 'student', label: 'Student', icon: GraduationCap, desc: 'Submit work, watch the live check, see results' },
  {
    key: 'head',
    label: 'Head',
    icon: BarChart3,
    desc: 'Command center across cohorts and domains',
    alt: { email: 'head.da@parakh.demo', label: 'or as DA domain head' },
  },
]

const points = [
  'SQL answers are actually run and matched to the reference output',
  'Excel formulas, notebooks and Power BI / Tableau dashboards are read',
  'Every mark cites evidence; low-confidence results go to faculty',
]

export default function Landing() {
  const { session, me, loading, signIn, signInDemo } = useAuth()
  const navigate = useNavigate()
  const [busy, setBusy] = useState<string | null>(null)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')

  if (loading) return <FullPageLoader />
  if (session && me) return <Navigate to={homePathFor(me.profile.role)} replace />

  async function run(key: string, fn: () => Promise<{ profile: { role: Role } }>) {
    setBusy(key)
    try {
      const next = await fn()
      navigate(homePathFor(next.profile.role), { replace: true })
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    run('form', () => signIn(email.trim(), password))
  }

  return (
    <main className="min-h-screen bg-gradient-to-b from-slate-50 to-white">
      <div className="mx-auto max-w-5xl px-4 py-12 sm:py-20">
        <p className="text-sm font-medium tracking-wide text-indigo-600 uppercase">Parakh</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900 sm:text-5xl">
          Assignment evaluation that checks the facts before the AI judges.
        </h1>
        <p className="mt-4 max-w-2xl text-lg text-slate-600">
          Code verifies the work, Claude grades it against your rubric with evidence, and faculty review and release.
        </p>
        <ul className="mt-6 space-y-2">
          {points.map((p) => (
            <li key={p} className="flex items-start gap-2 text-slate-700">
              <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-emerald-600" />
              <span>{p}</span>
            </li>
          ))}
        </ul>

        <h2 className="mt-12 text-lg font-semibold text-slate-900">Try it: one-click demo login</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {roles.map(({ key, label, icon: Icon, desc, alt }) => (
            <Card key={key} className="flex flex-col">
              <CardHeader>
                <Icon className="size-6 text-indigo-600" />
                <CardTitle className="mt-2">{label}</CardTitle>
                <CardDescription>{desc}</CardDescription>
              </CardHeader>
              <CardContent className="mt-auto space-y-2">
                <Button
                  className="w-full"
                  size="lg"
                  disabled={!!busy}
                  onClick={() => run(key, () => signInDemo(DEFAULT_PERSONA[key]))}
                >
                  {busy === key && <Loader2 className="size-4 animate-spin" />}
                  Login as {label}
                </Button>
                {alt && (
                  <button
                    type="button"
                    className="w-full text-center text-sm text-indigo-600 hover:underline disabled:opacity-50"
                    disabled={!!busy}
                    onClick={() => run(alt.email, () => signInDemo(alt.email))}
                  >
                    {busy === alt.email ? 'Signing in…' : alt.label}
                  </button>
                )}
              </CardContent>
            </Card>
          ))}
        </div>

        <Card className="mt-10 max-w-md">
          <CardHeader>
            <CardTitle className="text-base">Sign in with email</CardTitle>
            <CardDescription>For faculty, students and admins with a Parakh account.</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={onSubmit} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="email">Email</Label>
                <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="password">Password</Label>
                <Input
                  id="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
              <Button type="submit" className="w-full" disabled={!!busy}>
                {busy === 'form' && <Loader2 className="size-4 animate-spin" />}
                Sign in
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </main>
  )
}
