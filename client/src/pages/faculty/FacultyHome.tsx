import { useAuth } from '@/auth/AuthProvider'
import CohortCards from '@/components/CohortCards'

export default function FacultyHome() {
  const { me } = useAuth()
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Welcome, {me!.profile.name}</h1>
        <p className="text-slate-600">Your cohorts, assignments and review queue.</p>
      </div>
      <section className="space-y-3">
        <h2 className="font-semibold">My cohorts</h2>
        <CohortCards cohorts={me!.cohorts} empty="You are not assigned to any cohort yet. Ask an admin to add you." />
      </section>
    </div>
  )
}
