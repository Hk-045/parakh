import { useAuth } from '@/auth/AuthProvider'
import CohortCards from '@/components/CohortCards'

export default function AdminHome() {
  const { me } = useAuth()
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Welcome, {me!.profile.name}</h1>
        <p className="text-slate-600">Manage cohorts, faculty and students.</p>
      </div>
      <section className="space-y-3">
        <h2 className="font-semibold">All cohorts</h2>
        <CohortCards cohorts={me!.cohorts} empty="No cohorts yet." />
      </section>
    </div>
  )
}
