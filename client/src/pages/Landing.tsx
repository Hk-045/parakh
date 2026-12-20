import { useState, type FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { ArrowRight, Check, FileSearch, Loader2, ShieldCheck, UserCheck } from 'lucide-react'
import { useAuth } from '@/auth/AuthProvider'
import { DEFAULT_PERSONA, homePathFor, personaByEmail, type Role } from '@/lib/demo'
import FullPageLoader from '@/components/FullPageLoader'
import StatusBadge, { type Tone } from '@/components/StatusBadge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

/** "Demo account: Prof. Neha Rao, Faculty · IOI DA + DS" */
function account(email: string) {
  const p = personaByEmail(email)!
  return `Demo account: ${p.name}, ${p.detail}`
}

interface RolePanel {
  tag: string
  title: string
  desc: string
  points: string[]
  account: string
  /** Second demo account for the same role */
  alt?: { email: string; label: string }
  screens: { name: string; note: string; badge: string; tone: Tone }[]
}

const ORDER: [Role, string][] = [
  ['student', 'Student'],
  ['faculty', 'Faculty'],
  ['admin', 'Admin'],
  ['head', 'Head'],
]

const DIFFERENTIATORS = [
  { icon: ShieldCheck, title: 'Code verification', line: 'Queries are run, formulas and outputs checked before any mark.' },
  { icon: FileSearch, title: 'Explainable grading', line: 'Every mark cites the file, line, cell or query it rests on.' },
  { icon: UserCheck, title: 'Faculty control', line: 'Faculty review, change and release the marks; every change is logged.' },
]

const PANELS: Record<Role, RolePanel> = {
  student: {
    tag: 'Student',
    title: 'Submit and improve',
    desc: 'See what is due across all your cohorts, submit in the right format, and get marks for every rubric point.',
    points: [
      'Assignments from all your cohorts, sorted by deadline',
      'Submit SQL, Excel, notebooks or a GitHub repo in one place',
      'Watch your submission get checked, step by step',
      'Raise a concern on any mark',
    ],
    account: account('student1@parakh.demo'),
    screens: [
      { name: 'My assignments', note: 'Everything due, nearest deadline first', badge: 'Due soon', tone: 'warning' },
      { name: 'Live pipeline', note: 'Each check as it happens', badge: 'Evaluating', tone: 'neutral' },
      { name: 'Result and feedback', note: 'Marks, reasons, next steps', badge: 'Released', tone: 'success' },
    ],
  },
  faculty: {
    tag: 'Faculty',
    title: 'Evaluate with evidence',
    desc: 'Draft an assignment with AI, let Parakh check every submission, then review the AI draft and release.',
    points: [
      'Generate an assignment and rubric from a prompt, a PDF or a template',
      'Review queue sorted by low confidence first',
      'Edit any mark, add a note, release one or the whole batch',
      'Answer student concerns with an AI second opinion',
    ],
    account: account('faculty.a@parakh.demo'),
    screens: [
      { name: 'Today', note: 'Reviews, concerns and late work', badge: 'To do', tone: 'success' },
      { name: 'Review workspace', note: 'Work beside the AI draft', badge: 'AI draft ready', tone: 'success' },
      { name: 'Cohort progress', note: 'Who is behind and where', badge: 'At risk', tone: 'warning' },
    ],
  },
  admin: {
    tag: 'Admin',
    title: 'Manage your institution',
    desc: 'Create cohorts, assign faculty and enrol students. People can belong to several cohorts.',
    points: [
      'Cohorts by domain and program',
      'Add faculty and students to any cohort',
      'People can belong to several cohorts',
      'Reset the demo data in one click',
    ],
    account: account('admin@parakh.demo'),
    screens: [
      { name: 'Cohorts', note: 'Every cohort with its faculty', badge: 'Active', tone: 'success' },
      { name: 'Cohort detail', note: 'Faculty and students', badge: 'Manage', tone: 'neutral' },
      { name: 'People', note: 'Faculty, students and heads', badge: 'Directory', tone: 'neutral' },
    ],
  },
  head: {
    tag: 'Academic head',
    title: 'Understand learning outcomes',
    desc: 'Submissions, pending evaluations, late work and weak rubric areas across faculty and domains.',
    points: [
      'Overview by cohort, faculty and domain',
      'Weak rubric areas as a heatmap',
      'At-risk cohorts and students, early',
      'Every number opens the list behind it',
    ],
    account: account('head.org@parakh.demo'),
    alt: { email: 'head.da@parakh.demo', label: 'or continue as the DA domain head' },
    screens: [
      { name: 'Command center', note: 'All cohorts in one table', badge: 'Read-only', tone: 'neutral' },
      { name: 'Weakness heatmap', note: 'Cohort by rubric criterion', badge: 'Insight', tone: 'neutral' },
      { name: 'At risk', note: 'Cohorts and students', badge: 'Watch', tone: 'warning' },
    ],
  },
}

const STEPS = [
  { step: '1 · Student submits', title: 'sales_dashboard.xlsx', note: 'Timestamped, on time' },
  { step: '2 · Code verifies', title: '14 formulas checked', note: '1 typed number flagged', verified: true },
  { step: '3 · AI drafts marks', title: '16 / 20, per criterion', note: 'Reason and evidence for each' },
  { step: '4 · Faculty release', title: '1 mark edited, released', note: 'Student sees what to improve' },
]

export default function Landing() {
  const { session, me, loading, signIn, signInDemo } = useAuth()
  const navigate = useNavigate()
  const [role, setRole] = useState<Role>('faculty')
  const [busy, setBusy] = useState<string | null>(null)
  const [signInOpen, setSignInOpen] = useState(false)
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

  const cur = PANELS[role]
  const roleLabel = ORDER.find(([r]) => r === role)![1].toLowerCase()

  return (
    <div className="min-h-screen">
      <header className="border-b bg-card">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-4 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 items-center justify-center rounded-lg bg-primary">
              <Check className="size-[18px] text-white" strokeWidth={2.5} />
            </span>
            <span className="text-lg font-semibold tracking-tight">Parakh</span>
            <span className="text-meta hidden border-l pl-3 sm:inline">Assignment evaluation for Skills and IOI</span>
          </div>
          <Button variant="outline" size="lg" onClick={() => setSignInOpen(true)}>
            Sign in with email
          </Button>
        </div>
      </header>

      <main className="mx-auto flex max-w-[1200px] flex-col gap-5 px-6 pt-6 pb-16 md:pt-8">
        <div className="flex flex-col items-center gap-2 text-center">
          <h1 className="text-[32px] leading-tight font-semibold tracking-tight md:text-[36px]">Every mark has a reason.</h1>
          <p className="max-w-[760px] text-[17px] leading-normal font-medium text-link">Evidence-backed assignment evaluation — AI explains, code verifies, faculty decides.</p>
        </div>

        {/* Round 6 §7: what sets Parakh apart, one line each. */}
        <ul className="mx-auto grid w-full max-w-[980px] gap-3 sm:grid-cols-3" aria-label="Why Parakh">
          {DIFFERENTIATORS.map((d) => (
            <li key={d.title} className="flex items-start gap-3 rounded-xl border bg-card px-4 py-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-status-success-bg text-status-success-fg">
                <d.icon className="size-4" aria-hidden />
              </span>
              <span className="flex flex-col">
                <span className="text-sm font-semibold">{d.title}</span>
                <span className="text-meta">{d.line}</span>
              </span>
            </li>
          ))}
        </ul>
        <p className="text-center text-[13px] text-muted-foreground">Pick a role to try it.</p>

        <div className="flex justify-center">
          <div role="tablist" aria-label="Choose a role" className="flex flex-wrap gap-1 rounded-[10px] border bg-[#EBF0EC] p-1">
            {ORDER.map(([r, label]) => {
              const sel = r === role
              return (
                <button
                  key={r}
                  role="tab"
                  id={`tab-${r}`}
                  aria-selected={sel}
                  aria-controls="role-panel"
                  onClick={() => setRole(r)}
                  className={cn(
                    'min-h-11 rounded-[7px] border px-5 text-sm transition-colors md:px-[22px]',
                    sel
                      ? 'border-border bg-card font-semibold text-foreground shadow-[0_1px_2px_rgba(23,34,29,0.08)]'
                      : 'border-transparent font-medium text-[#475249] hover:text-foreground',
                  )}
                >
                  {label}
                </button>
              )
            })}
          </div>
        </div>

        <div
          id="role-panel"
          role="tabpanel"
          aria-labelledby={`tab-${role}`}
          className="flex flex-wrap gap-6 rounded-xl border bg-card p-5 md:px-8 md:py-6"
        >
          <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold tracking-[0.6px] text-primary uppercase">{cur.tag}</span>
              <h2 className="text-2xl font-semibold tracking-tight">{cur.title}</h2>
              <p className="text-[15px] leading-relaxed text-muted-foreground">{cur.desc}</p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button size="lg" className="h-11 px-5 font-semibold" disabled={!!busy} onClick={() => run(role, () => signInDemo(DEFAULT_PERSONA[role]))}>
                {busy === role ? <Loader2 className="size-4 animate-spin" /> : <ArrowRight className="size-4" />}
                Continue as {roleLabel}
              </Button>
              <span className="text-meta">{cur.account}</span>
            </div>
            {cur.alt && (
              <button
                type="button"
                disabled={!!busy}
                onClick={() => run(cur.alt!.email, () => signInDemo(cur.alt!.email))}
                className="-mt-2 inline-flex items-center gap-1.5 self-start text-[13px] font-medium text-link hover:underline disabled:opacity-50"
              >
                {busy === cur.alt.email && <Loader2 className="size-3.5 animate-spin" />}
                {cur.alt.label}
              </button>
            )}
            <ul className="flex flex-col gap-3">
              {cur.points.map((p) => (
                <li key={p} className="flex items-start gap-2.5 leading-normal">
                  <Check className="mt-0.5 size-[18px] shrink-0 text-primary" strokeWidth={2.2} />
                  <span>{p}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex min-w-0 flex-[1_1_380px] flex-col gap-3 rounded-[10px] border bg-background p-5">
            <span className="text-[13px] font-semibold text-[#34403A]">You'll land on</span>
            {cur.screens.map((s) => (
              <div key={s.name} className="flex items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3.5">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-semibold">{s.name}</span>
                  <span className="text-meta">{s.note}</span>
                </div>
                <StatusBadge label={s.badge} tone={s.tone} />
              </div>
            ))}
          </div>
        </div>

        <section aria-labelledby="flow-heading" className="flex flex-col gap-3.5">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 id="flow-heading" className="text-lg font-semibold">
              What happens to every submission
            </h2>
            <span className="text-meta">Works for SQL, Excel, Power BI, Tableau, notebooks, scripts, web apps and LLM apps</span>
          </div>
          <ol className="flex flex-wrap items-stretch gap-2.5">
            {STEPS.map((s, i) => (
              <li key={s.step} className="flex flex-[1_1_200px] items-stretch gap-2.5">
                <div className={cn('flex flex-1 flex-col gap-2 rounded-xl border bg-card p-4', s.verified && 'border-[#BFD8C8]')}>
                  <span
                    className={cn(
                      'flex items-center gap-1.5 text-xs font-semibold',
                      s.verified ? 'text-status-success-fg' : 'text-muted-foreground',
                    )}
                  >
                    {s.verified && <ShieldCheck className="size-3.5" strokeWidth={2.2} />}
                    {s.step}
                  </span>
                  <span className="font-semibold">{s.title}</span>
                  <span className={cn('text-[13px]', s.verified ? 'text-status-warning-fg' : 'text-muted-foreground')}>{s.note}</span>
                </div>
                {i < STEPS.length - 1 && (
                  <span aria-hidden="true" className="hidden self-center text-lg text-[#97A39C] lg:block">
                    →
                  </span>
                )}
              </li>
            ))}
          </ol>
        </section>
      </main>

      <Dialog open={signInOpen} onOpenChange={setSignInOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Sign in with email</DialogTitle>
            <DialogDescription>For faculty, students and admins with a Parakh account.</DialogDescription>
          </DialogHeader>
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
        </DialogContent>
      </Dialog>
    </div>
  )
}
