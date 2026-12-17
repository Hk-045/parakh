// Fictional demo data. All names are invented; all emails use the fake domain parakh.demo.
export const DEMO_DOMAIN = 'parakh.demo';

export type Role = 'admin' | 'faculty' | 'student' | 'head';
export type Domain = 'DA' | 'DS' | 'FSD' | 'GenAI' | 'Other';
export type CohortKey = 'ioi_da' | 'ioi_ds' | 'skills_fsd' | 'skills_genai';

export interface SeedUser {
  email: string;
  name: string;
  role: Role;
  head_scope?: 'domain' | 'org';
  head_domain?: Domain;
  /** true = one-click demo login (password = DEMO_PASSWORD); false = exists only as data */
  canLogin: boolean;
  /** Short label for the persona switcher */
  persona?: string;
  cohorts: CohortKey[];
}

export const COHORTS: Record<CohortKey, { name: string; domain: Domain; program: 'skills' | 'ioi'; start_date: string }> = {
  ioi_da: { name: 'IOI Data Analytics – Batch Jan 2026', domain: 'DA', program: 'ioi', start_date: '2026-01-12' },
  ioi_ds: { name: 'IOI Data Science – Batch Feb 2026', domain: 'DS', program: 'ioi', start_date: '2026-02-09' },
  skills_fsd: { name: 'Skills Full Stack Dev – Batch Mar 2026', domain: 'FSD', program: 'skills', start_date: '2026-03-02' },
  skills_genai: { name: 'Skills GenAI – Batch Apr 2026', domain: 'GenAI', program: 'skills', start_date: '2026-04-06' },
};

// The 8 one-click demo accounts (CLAUDE.md §11).
export const DEMO_ACCOUNTS: SeedUser[] = [
  { email: `admin@${DEMO_DOMAIN}`, name: 'Neha Kapoor', role: 'admin', canLogin: true, persona: 'Admin', cohorts: [] },
  { email: `faculty.a@${DEMO_DOMAIN}`, name: 'Dr. Kavya Iyer', role: 'faculty', canLogin: true, persona: 'Faculty A (DA + DS)', cohorts: ['ioi_da', 'ioi_ds'] },
  { email: `faculty.b@${DEMO_DOMAIN}`, name: 'Rohan Mehta', role: 'faculty', canLogin: true, persona: 'Faculty B (FSD + GenAI)', cohorts: ['skills_fsd', 'skills_genai'] },
  { email: `student1@${DEMO_DOMAIN}`, name: 'Aditi Verma', role: 'student', canLogin: true, persona: 'Student 1 (DA + DS)', cohorts: ['ioi_da', 'ioi_ds'] },
  { email: `student2@${DEMO_DOMAIN}`, name: 'Arjun Nair', role: 'student', canLogin: true, persona: 'Student 2 (FSD + GenAI)', cohorts: ['skills_fsd', 'skills_genai'] },
  { email: `student3@${DEMO_DOMAIN}`, name: 'Sneha Kulkarni', role: 'student', canLogin: true, persona: 'Student 3 (DA)', cohorts: ['ioi_da'] },
  { email: `head.da@${DEMO_DOMAIN}`, name: 'Meera Joshi', role: 'head', head_scope: 'domain', head_domain: 'DA', canLogin: true, persona: 'Head – DA domain', cohorts: [] },
  { email: `head.org@${DEMO_DOMAIN}`, name: 'Vikram Rao', role: 'head', head_scope: 'org', canLogin: true, persona: 'Academic Head (org)', cohorts: [] },
];

// Extra faculty who exist only as data (co-teach cohorts to show many-to-many).
const EXTRA_FACULTY: SeedUser[] = [
  { email: `faculty.x1@${DEMO_DOMAIN}`, name: 'Farhan Qureshi', role: 'faculty', canLogin: false, cohorts: ['ioi_da', 'ioi_ds'] },
  { email: `faculty.x2@${DEMO_DOMAIN}`, name: 'Pooja Menon', role: 'faculty', canLogin: false, cohorts: ['skills_fsd'] },
  { email: `faculty.x3@${DEMO_DOMAIN}`, name: 'Siddharth Bose', role: 'faculty', canLogin: false, cohorts: ['skills_genai'] },
];

const FIRST = [
  'Aarav', 'Ananya', 'Vihaan', 'Diya', 'Ishaan', 'Saanvi', 'Reyansh', 'Myra', 'Kabir', 'Anika',
  'Dhruv', 'Kiara', 'Advait', 'Navya', 'Yash', 'Tanvi', 'Aryan', 'Ira', 'Rudra', 'Prisha',
  'Atharv', 'Riya', 'Shaurya', 'Meher', 'Vivaan', 'Aadhya', 'Krish', 'Pihu', 'Arnav', 'Siya',
  'Ayaan', 'Jiya', 'Parth', 'Nitya', 'Rohit', 'Tara', 'Laksh', 'Zoya', 'Om', 'Mahika',
];
const LAST = [
  'Sharma', 'Patel', 'Reddy', 'Gupta', 'Das', 'Pillai', 'Chauhan', 'Banerjee', 'Shetty', 'Saxena',
  'Bhatt', 'Mishra', 'Ghosh', 'Rathore', 'Kaur', 'Desai', 'Naidu', 'Agarwal', 'Sinha', 'Hegde',
  'Pandey', 'Thakur', 'Jain', 'Mukherjee', 'Yadav', 'Chopra', 'Kamath', 'Tiwari', 'Dutta', 'Bhosale',
];

// 55 fictional students spread across the 4 cohorts, with some in two cohorts.
function extraStudents(): SeedUser[] {
  const out: SeedUser[] = [];
  for (let i = 0; i < 55; i++) {
    const name = `${FIRST[i % FIRST.length]} ${LAST[(i * 7 + Math.floor(i / FIRST.length)) % LAST.length]}`;
    const cohorts: CohortKey[] = [];
    if (i < 16) cohorts.push('ioi_da');
    if (i >= 12 && i < 28) cohorts.push('ioi_ds');
    if (i >= 28 && i < 44) cohorts.push('skills_fsd');
    if (i >= 40) cohorts.push('skills_genai');
    out.push({ email: `student.${String(i + 1).padStart(2, '0')}@${DEMO_DOMAIN}`, name, role: 'student', canLogin: false, cohorts });
  }
  return out;
}

export const ALL_SEED_USERS: SeedUser[] = [...DEMO_ACCOUNTS, ...EXTRA_FACULTY, ...extraStudents()];
