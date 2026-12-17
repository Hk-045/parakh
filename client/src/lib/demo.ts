// One-click demo accounts. The demo password is public on purpose: these are demo-only accounts.
export const DEMO_PASSWORD = (import.meta.env.VITE_DEMO_PASSWORD as string) || ''

export type Role = 'admin' | 'faculty' | 'student' | 'head'

export interface DemoPersona {
  email: string
  /** Display name, same as the seed (server/src/seed/data.ts) */
  name: string
  /** Role and scope, e.g. "Faculty · DA + DS" */
  detail: string
  role: Role
}

export const DEMO_PERSONAS: DemoPersona[] = [
  { email: 'admin@parakh.demo', name: 'Farah Siddiqui', detail: 'Admin', role: 'admin' },
  { email: 'faculty.a@parakh.demo', name: 'Prof. Neha Rao', detail: 'Faculty · IOI DA + DS', role: 'faculty' },
  { email: 'faculty.b@parakh.demo', name: 'Vikram Joshi', detail: 'Faculty · Skills FSD + GenAI', role: 'faculty' },
  { email: 'student1@parakh.demo', name: 'Aarav Mehta', detail: 'Student · IOI DA + DS', role: 'student' },
  { email: 'student2@parakh.demo', name: 'Meghna Barua', detail: 'Student · Skills FSD + GenAI', role: 'student' },
  { email: 'student3@parakh.demo', name: 'Riya Sharma', detail: 'Student · IOI DA', role: 'student' },
  { email: 'head.da@parakh.demo', name: 'Meera Krishnan', detail: 'Head · DA domain', role: 'head' },
  { email: 'head.org@parakh.demo', name: 'Anil Deshpande', detail: 'Academic head · all domains', role: 'head' },
]

export const personaByEmail = (email: string) => DEMO_PERSONAS.find((p) => p.email === email)

/** The account each big landing-page button signs into. */
export const DEFAULT_PERSONA: Record<Role, string> = {
  admin: 'admin@parakh.demo',
  faculty: 'faculty.a@parakh.demo',
  student: 'student1@parakh.demo',
  head: 'head.org@parakh.demo',
}

export const homePathFor = (role: Role) => `/${role}`
