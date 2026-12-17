import { CalendarDays, GraduationCap, Users } from 'lucide-react'
import type { CohortSummary } from '@/auth/AuthProvider'
import { Badge } from '@/components/ui/badge'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

export default function CohortCards({ cohorts, empty }: { cohorts: CohortSummary[]; empty: string }) {
  if (cohorts.length === 0) {
    return <p className="rounded-lg border border-dashed bg-white p-6 text-center text-slate-500">{empty}</p>
  }
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {cohorts.map((c) => (
        <Card key={c.id}>
          <CardHeader>
            <div className="flex gap-1.5">
              <Badge>{c.domain}</Badge>
              <Badge variant="outline">{c.program === 'ioi' ? 'IOI' : 'Skills'}</Badge>
            </div>
            <CardTitle className="mt-2 text-base leading-snug">{c.name}</CardTitle>
            <CardDescription className="space-y-1 pt-1">
              <span className="flex items-center gap-1.5">
                <GraduationCap className="size-4" /> {c.student_count} students
              </span>
              <span className="flex items-center gap-1.5">
                <Users className="size-4" /> {c.faculty_count} faculty
              </span>
              {c.start_date && (
                <span className="flex items-center gap-1.5">
                  <CalendarDays className="size-4" /> Started{' '}
                  {new Date(c.start_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                </span>
              )}
            </CardDescription>
          </CardHeader>
        </Card>
      ))}
    </div>
  )
}
