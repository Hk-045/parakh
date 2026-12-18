import type { LucideIcon } from 'lucide-react'
import { AlertTriangle, Award, BarChart3, ClipboardList, GraduationCap, Home, LayoutDashboard, MessageSquareWarning, Users } from 'lucide-react'
import type { Role } from './demo'

export interface NavItem {
  to: string
  label: string
  icon: LucideIcon
  /** Match only the exact path (for role home links) */
  end?: boolean
  /** Small pill with a to-do count; leave undefined until the API gives a real number */
  count?: number
}

// Add items here as their pages are built; never link to a page that does not exist yet.
export const NAV: Record<Role, NavItem[]> = {
  admin: [
    { to: '/admin', label: 'Overview', icon: LayoutDashboard, end: true },
    { to: '/admin/cohorts', label: 'Cohorts', icon: GraduationCap },
    { to: '/admin/users', label: 'People', icon: Users },
  ],
  faculty: [
    { to: '/faculty', label: 'Today', icon: Home, end: true },
    { to: '/faculty/assignments', label: 'Assignments', icon: ClipboardList },
    { to: '/faculty/concerns', label: 'Concerns', icon: MessageSquareWarning },
  ],
  student: [
    { to: '/student', label: 'My assignments', icon: ClipboardList, end: true },
    { to: '/student/results', label: 'Results', icon: Award },
  ],
  head: [
    { to: '/head', label: 'Command center', icon: BarChart3, end: true },
    { to: '/head/at-risk', label: 'At risk', icon: AlertTriangle },
  ],
}

/** Label of the nav item that best matches the path (longest prefix). */
export function sectionTitle(role: Role, pathname: string): string {
  const items = NAV[role]
  const match = items
    .filter((i) => (i.end ? pathname === i.to : pathname === i.to || pathname.startsWith(i.to + '/')))
    .sort((a, b) => b.to.length - a.to.length)[0]
  return match?.label ?? items[0]?.label ?? ''
}
