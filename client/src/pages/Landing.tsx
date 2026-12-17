import { ShieldCheck, GraduationCap, BookOpenCheck, BarChart3, CheckCircle2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

const roles = [
  { key: 'admin', label: 'Admin', icon: ShieldCheck, desc: 'Cohorts, faculty, students, CSV import' },
  { key: 'faculty', label: 'Faculty', icon: BookOpenCheck, desc: 'Create assignments, review AI marks, release' },
  { key: 'student', label: 'Student', icon: GraduationCap, desc: 'Submit work, watch the live check, see results' },
  { key: 'head', label: 'Head', icon: BarChart3, desc: 'Command center across cohorts and domains' },
] as const

const points = [
  'SQL answers are actually run and matched to the reference output',
  'Excel formulas, notebooks and Power BI / Tableau dashboards are read',
  'Every mark cites evidence; low-confidence results go to faculty',
]

export default function Landing() {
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
          {roles.map(({ key, label, icon: Icon, desc }) => (
            <Card key={key} className="flex flex-col">
              <CardHeader>
                <Icon className="size-6 text-indigo-600" />
                <CardTitle className="mt-2">{label}</CardTitle>
                <CardDescription>{desc}</CardDescription>
              </CardHeader>
              <CardContent className="mt-auto">
                <Button className="w-full" size="lg" disabled title="Demo login arrives in the next step">
                  Login as {label}
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </main>
  )
}
