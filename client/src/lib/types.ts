import type { Role } from './demo'

export type Domain = 'DA' | 'DS' | 'FSD' | 'GenAI' | 'Other'
export const DOMAINS: Domain[] = ['DA', 'DS', 'FSD', 'GenAI', 'Other']
export const PROGRAM_LABEL = { skills: 'Skills', ioi: 'IOI' } as const
export const ROLE_LABEL: Record<Role, string> = { admin: 'Admin', faculty: 'Faculty', student: 'Student', head: 'Head' }

export interface AdminCohort {
  id: string
  name: string
  domain: Domain
  program: 'skills' | 'ioi'
  start_date: string | null
  is_demo: boolean
  student_count: number
  faculty_count: number
  faculty_names: string
}

export interface Person {
  id: string
  name: string
  email: string
}

export interface AdminUser extends Person {
  role: Role
  head_scope: 'domain' | 'org' | null
  head_domain: Domain | null
  is_demo: boolean
  created_at: string
  cohorts: { id: string; name: string; domain: Domain }[]
}

export interface Overview {
  cohorts: number
  faculty: number
  students: number
  heads: number
  students_without_cohort: number
}

export interface ResetSummary {
  usersCreated: number
  usersReused: number
  extraDemoUsersRemoved: number
  cohorts: number
  students: number
  memberships: number
  story: { submissions: number; released: number; waiting: number }
  ms: number
}
