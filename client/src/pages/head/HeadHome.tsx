import { useAuth } from '@/auth/AuthProvider'
import CohortCards from '@/components/CohortCards'

export default function HeadHome() {
  const { me } = useAuth()
  const p = me!.profile
  const scope = p.head_scope === 'org' ? 'All domains' : `${p.head_domain} domain`
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Command center</h1>
        <p className="text-slate-600">
          {p.name} · Scope: <span className="font-medium">{scope}</span> (read-only)
        </p>
      </div>
      <section className="space-y-3">
        <h2 className="font-semibold">Cohorts in scope</h2>
        <CohortCards cohorts={me!.cohorts} empty="No cohorts in your scope yet." />
      </section>
    </div>
  )
}
