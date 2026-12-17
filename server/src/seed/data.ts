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
  cohorts: CohortKey[];
}

export const COHORTS: Record<CohortKey, { name: string; domain: Domain; program: 'skills' | 'ioi'; start_date: string }> = {
  ioi_da: { name: 'IOI Data Analytics – Batch Jan 2026', domain: 'DA', program: 'ioi', start_date: '2026-01-12' },
  ioi_ds: { name: 'IOI Data Science – Batch Feb 2026', domain: 'DS', program: 'ioi', start_date: '2026-02-09' },
  skills_fsd: { name: 'Skills Full Stack Dev – Batch Mar 2026', domain: 'FSD', program: 'skills', start_date: '2026-03-02' },
  skills_genai: { name: 'Skills GenAI – Batch Apr 2026', domain: 'GenAI', program: 'skills', start_date: '2026-04-06' },
};

// The 8 one-click demo accounts (CLAUDE.md §11). Emails and passwords never change; only display names.
// Names match the screens in design/ (Prof. Neha Rao, Aarav Mehta, Riya Sharma, ...).
export const DEMO_ACCOUNTS: SeedUser[] = [
  { email: `admin@${DEMO_DOMAIN}`, name: 'Farah Siddiqui', role: 'admin', canLogin: true, cohorts: [] },
  { email: `faculty.a@${DEMO_DOMAIN}`, name: 'Prof. Neha Rao', role: 'faculty', canLogin: true, cohorts: ['ioi_da', 'ioi_ds'] },
  { email: `faculty.b@${DEMO_DOMAIN}`, name: 'Vikram Joshi', role: 'faculty', canLogin: true, cohorts: ['skills_fsd', 'skills_genai'] },
  { email: `student1@${DEMO_DOMAIN}`, name: 'Aarav Mehta', role: 'student', canLogin: true, cohorts: ['ioi_da', 'ioi_ds'] },
  { email: `student2@${DEMO_DOMAIN}`, name: 'Meghna Barua', role: 'student', canLogin: true, cohorts: ['skills_fsd', 'skills_genai'] },
  { email: `student3@${DEMO_DOMAIN}`, name: 'Riya Sharma', role: 'student', canLogin: true, cohorts: ['ioi_da'] },
  { email: `head.da@${DEMO_DOMAIN}`, name: 'Meera Krishnan', role: 'head', head_scope: 'domain', head_domain: 'DA', canLogin: true, cohorts: [] },
  { email: `head.org@${DEMO_DOMAIN}`, name: 'Anil Deshpande', role: 'head', head_scope: 'org', canLogin: true, cohorts: [] },
];

// Extra faculty who exist only as data (co-teach cohorts to show many-to-many).
const EXTRA_FACULTY: SeedUser[] = [
  { email: `faculty.x1@${DEMO_DOMAIN}`, name: 'Arjun Nair', role: 'faculty', canLogin: false, cohorts: ['ioi_da', 'ioi_ds'] },
  { email: `faculty.x2@${DEMO_DOMAIN}`, name: 'Pooja Iyer', role: 'faculty', canLogin: false, cohorts: ['skills_fsd'] },
  { email: `faculty.x3@${DEMO_DOMAIN}`, name: 'Sameer Khan', role: 'faculty', canLogin: false, cohorts: ['skills_genai'] },
];

// 55 fictional students (student.01-55), one fixed name each: regions across India, about half women,
// no duplicates, no real PW staff or celebrities. Index decides cohorts (see extraStudents).
const STUDENT_NAMES = [
  // 0-11: IOI DA
  'Kabir Singh', 'Ishita Verma', 'Dev Malhotra', 'Ananya Bhattacharya', 'Rahul Deshmukh', 'Lavanya Subramanian',
  'Harpreet Kaur', 'Nikhil Reddy', 'Sana Shaikh', 'Aditya Hegde', 'Priyanka Das', 'Manish Yadav',
  // 12-15: IOI DA + DS
  'Shreya Kulkarni', 'Faizan Ahmed', 'Divya Nambiar', 'Tenzin Norbu',
  // 16-27: IOI DS
  'Kavita Rathore', 'Siddharth Menon', 'Neelam Choudhary', 'Gaurav Tiwari', 'Sneha Pillai', 'Abhishek Mohanty',
  'Ritu Agarwal', 'Varun Shetty', 'Pallavi Bora', 'Imran Qureshi', 'Snehal Patil', 'Karthik Iyengar',
  // 28-39: Skills FSD
  'Rohan Gupta', 'Aishwarya Naidu', 'Mohit Saxena', 'Nandini Chatterjee', 'Vivek Pandian', 'Simran Gill',
  'Akash Jadhav', 'Fatima Khan', 'Arvind Bhat', 'Rashmi Mishra', 'Yusuf Merchant', 'Bhavna Solanki',
  // 40-43: Skills FSD + GenAI
  'Sandeep Rawat', 'Megha Sen', 'Joseph Thomas', 'Lakshmi Venkatesh',
  // 44-54: Skills GenAI
  'Pranav Goswami', 'Anjali Dubey', 'Rakesh Pradhan', 'Zainab Ansari', 'Kunal Bhatia', 'Deepa Raghavan',
  'Amandeep Sandhu', 'Tanya Kapoor', 'Vinay Kamath', 'Roshni Lal', 'Ajay Chauhan',
];

// 55 fictional students spread across the 4 cohorts, with some in two cohorts.
function extraStudents(): SeedUser[] {
  return STUDENT_NAMES.map((name, i) => {
    const cohorts: CohortKey[] = [];
    if (i < 16) cohorts.push('ioi_da');
    if (i >= 12 && i < 28) cohorts.push('ioi_ds');
    if (i >= 28 && i < 44) cohorts.push('skills_fsd');
    if (i >= 40) cohorts.push('skills_genai');
    return { email: `student.${String(i + 1).padStart(2, '0')}@${DEMO_DOMAIN}`, name, role: 'student', canLogin: false, cohorts };
  });
}

export const ALL_SEED_USERS: SeedUser[] = [...DEMO_ACCOUNTS, ...EXTRA_FACULTY, ...extraStudents()];

// Guard: every seeded name is unique.
{
  const seen = new Set<string>();
  for (const u of ALL_SEED_USERS) {
    if (seen.has(u.name)) throw new Error(`Duplicate seed name: ${u.name}`);
    seen.add(u.name);
  }
}
