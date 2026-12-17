import { useAuth } from '@/auth/AuthProvider'
import CohortCards from '@/components/CohortCards'

export default function StudentHome() {
  const { me } = useAuth()
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Hi, {me!.profile.name.split(' ')[0]}</h1>
        <p className="text-slate-600">Your assignments across all your cohorts.</p>
      </div>
      <section className="space-y-3">
        <h2 className="font-semibold">My cohorts</h2>
        <CohortCards cohorts={me!.cohorts} empty="You are not enrolled in any cohort yet." />
      </section>
    </div>
  )
}
