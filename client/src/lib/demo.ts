// One-click demo accounts. The demo password is public on purpose: these are demo-only accounts.
export const DEMO_PASSWORD = (import.meta.env.VITE_DEMO_PASSWORD as string) || ''

export type Role = 'admin' | 'faculty' | 'student' | 'head'

export interface DemoPersona {
  email: string
  label: string
  role: Role
}

export const DEMO_PERSONAS: DemoPersona[] = [
  { email: 'admin@parakh.demo', label: 'Admin', role: 'admin' },
  { email: 'faculty.a@parakh.demo', label: 'Faculty A (DA + DS)', role: 'faculty' },
  { email: 'faculty.b@parakh.demo', label: 'Faculty B (FSD + GenAI)', role: 'faculty' },
  { email: 'student1@parakh.demo', label: 'Student 1 (DA + DS)', role: 'student' },
  { email: 'student2@parakh.demo', label: 'Student 2 (FSD + GenAI)', role: 'student' },
  { email: 'student3@parakh.demo', label: 'Student 3 (DA)', role: 'student' },
  { email: 'head.da@parakh.demo', label: 'Head: DA domain', role: 'head' },
  { email: 'head.org@parakh.demo', label: 'Academic Head (org)', role: 'head' },
]

/** The account each big landing-page button signs into. */
export const DEFAULT_PERSONA: Record<Role, string> = {
  admin: 'admin@parakh.demo',
  faculty: 'faculty.a@parakh.demo',
  student: 'student1@parakh.demo',
  head: 'head.org@parakh.demo',
}

export const homePathFor = (role: Role) => `/${role}`
