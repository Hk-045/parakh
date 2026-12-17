import { useState, type FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { ArrowRight, BarChart3, BookOpenCheck, GraduationCap, Loader2, ShieldCheck, type LucideIcon } from 'lucide-react'
import { useAuth } from '@/auth/AuthProvider'
import { DEFAULT_PERSONA, homePathFor, type Role } from '@/lib/demo'
import FullPageLoader from '@/components/FullPageLoader'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const ROLES: { key: Role; label: string; icon: LucideIcon; desc: string; alt?: { email: string; label: string } }[] = [
  { key: 'faculty', label: 'Faculty', icon: BookOpenCheck, desc: 'Create an assignment, review AI drafts, release results.' },
  { key: 'student', label: 'Student', icon: GraduationCap, desc: 'Submit work, watch it get checked, read feedback.' },
  {
    key: 'head',
    label: 'Head',
    icon: BarChart3,
    desc: 'See every cohort: submissions, scores, weak areas.',
    alt: { email: 'head.da@parakh.demo', label: 'DA domain head' },
  },
  { key: 'admin', label: 'Admin', icon: ShieldCheck, desc: 'Set up cohorts, faculty and students.' },
]

const POINTS = [
  { title: 'Checks facts first', text: 'SQL answers are run against the reference output. Excel formulas and notebook outputs are inspected.' },
  { title: 'Every mark has evidence', text: 'Each mark cites a file, line, cell or query. Low-confidence results go to faculty, never guessed.' },
  { title: 'Faculty stay in control', text: 'The AI writes a draft. Faculty review, override and release. Students can raise a concern.' },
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
    if (busy) return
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
    <div className="min-h-screen">
      <header className="border-b bg-card">
        <div className="mx-auto flex h-14 max-w-[1080px] items-center gap-2 px-4">
          <span className="flex size-7 items-center justify-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground">
            P
          </span>
          <span className="font-semibold tracking-tight">Parakh</span>
          <span className="text-meta ml-2 hidden sm:inline">Assignment evaluation for PW Skills and IOI</span>
        </div>
      </header>

      <main className="mx-auto max-w-[1080px] px-4 py-10 md:py-14">
        <h1 className="max-w-2xl text-2xl leading-8 font-semibold tracking-tight md:text-[28px] md:leading-9">
          Assignment marking that checks the work with code first, then drafts marks with evidence for faculty to release.
        </h1>

        <section aria-labelledby="demo-heading" className="mt-8">
          <h2 id="demo-heading" className="text-meta font-medium">
            Try a demo account (one click, no sign-up)
          </h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {ROLES.map(({ key, label, icon: Icon, desc, alt }) => (
              <div key={key} className="flex flex-col rounded-xl border bg-card p-4">
                <div className="flex items-center gap-2">
                  <Icon className="size-4 text-primary" strokeWidth={2} />
                  <span className="font-semibold">{label}</span>
                </div>
                <p className="text-meta mt-1.5 flex-1">{desc}</p>
                <Button className="mt-4 w-full" disabled={!!busy} onClick={() => run(key, () => signInDemo(DEFAULT_PERSONA[key]))}>
                  {busy === key ? <Loader2 className="size-4 animate-spin" /> : <ArrowRight className="size-4" />}
                  Login as {label}
                </Button>
                {alt && (
                  <Button
                    variant="link"
                    size="sm"
                    className="mt-1 h-6"
                    disabled={!!busy}
                    onClick={() => run(alt.email, () => signInDemo(alt.email))}
                  >
                    {busy === alt.email && <Loader2 className="size-3.5 animate-spin" />}
                    or as {alt.label}
                  </Button>
                )}
              </div>
            ))}
          </div>
        </section>

        <section aria-label="What Parakh does" className="mt-10 grid gap-6 border-t pt-8 md:grid-cols-3">
          {POINTS.map((p) => (
            <div key={p.title}>
              <h3 className="font-semibold">{p.title}</h3>
              <p className="text-meta mt-1">{p.text}</p>
            </div>
          ))}
        </section>

        <section aria-labelledby="signin-heading" className="mt-10 max-w-sm border-t pt-8">
          <h2 id="signin-heading" className="font-semibold">
            Sign in with email
          </h2>
          <p className="text-meta mt-1">For faculty, students and admins with a Parakh account.</p>
          <form onSubmit={onSubmit} className="mt-4 space-y-3">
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
            <Button type="submit" variant="outline" className="w-full" disabled={!!busy}>
              {busy === 'form' && <Loader2 className="size-4 animate-spin" />}
              Sign in
            </Button>
          </form>
        </section>
      </main>
    </div>
  )
}
