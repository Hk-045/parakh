// Demo data. All emails use the fake domain parakh.demo. Most names are invented; a few demo accounts
// carry names of real colleagues (see POSITIVE_ONLY_NAMES) and must only ever appear in positive roles.
export const DEMO_DOMAIN = 'parakh.demo';

export type Role = 'admin' | 'faculty' | 'student';
export type Domain = 'DA' | 'DS' | 'FSD' | 'GenAI' | 'Other';
export type CohortKey = 'ioi_da' | 'ioi_ds' | 'skills_fsd' | 'skills_genai' | 'skills_da';

export interface SeedUser {
  email: string;
  name: string;
  role: Role;
  head_scope?: 'domain' | 'org';
  head_domain?: Domain;
  /** true = one-click demo login (password = DEMO_PASSWORD); false = exists only as data */
  canLogin: boolean;
  cohorts: CohortKey[];
  /**
   * Round 10: joined their batches this many days before the reset (enrolled_at). Omitted = from the batch start.
   * Assignments whose deadline passed before they joined are not theirs (no submission, not counted as missed).
   */
  joinedDaysAgo?: number;
}

export const COHORTS: Record<CohortKey, { name: string; domain: Domain; program: 'skills' | 'ioi'; start_date: string }> = {
  ioi_da: { name: 'IOI Data Analytics – Batch Jan 2026', domain: 'DA', program: 'ioi', start_date: '2026-01-12' },
  ioi_ds: { name: 'IOI Data Science – Batch Feb 2026', domain: 'DS', program: 'ioi', start_date: '2026-02-09' },
  skills_fsd: { name: 'Skills Full Stack Dev – Batch Mar 2026', domain: 'FSD', program: 'skills', start_date: '2026-03-02' },
  skills_genai: { name: 'Skills GenAI – Batch Apr 2026', domain: 'GenAI', program: 'skills', start_date: '2026-04-06' },
  // Round 10: a batch that just started, with students and a faculty member but no assignment yet: its report says
  // "Not enough data yet" instead of 0% or "Needs attention".
  skills_da: { name: 'Skills Data Analytics – Batch Dec 2026', domain: 'DA', program: 'skills', start_date: '2026-12-08' },
};

// The one-click demo accounts (CLAUDE.md §11). Emails and passwords never change; only display names.
// Round 10: the two head accounts (Meera Krishnan, Himanshu Shekhar) are gone; the admin is the academic head.
// A reset removes them as extra demo users; scripts/deactivate-heads.ts deactivates them before that.
export const DEMO_ACCOUNTS: SeedUser[] = [
  { email: `admin@${DEMO_DOMAIN}`, name: 'Kaiful Wara', role: 'admin', canLogin: true, cohorts: [] },
  { email: `faculty.a@${DEMO_DOMAIN}`, name: 'Prof. Neha Rao', role: 'faculty', canLogin: true, cohorts: ['ioi_da', 'ioi_ds'] },
  { email: `faculty.b@${DEMO_DOMAIN}`, name: 'Adfar Rasheed', role: 'faculty', canLogin: true, cohorts: ['skills_fsd', 'skills_genai'] },
  { email: `student1@${DEMO_DOMAIN}`, name: 'Harish Kumar', role: 'student', canLogin: true, cohorts: ['ioi_da', 'ioi_ds'] },
  { email: `student2@${DEMO_DOMAIN}`, name: 'Arman', role: 'student', canLogin: true, cohorts: ['skills_fsd', 'skills_genai'] },
  { email: `student3@${DEMO_DOMAIN}`, name: 'Riya Sharma', role: 'student', canLogin: true, cohorts: ['ioi_da'] },
];

// Real colleagues' names. They must NEVER get a negative role in seed data: flagged / prompt injection,
// at-risk, missing or late submission, the lowest score, or a rejected concern. Harish and Arman score
// above average (about 7-9 out of 10). Negative roles go to fictional students (e.g. Kabir Sethi flagged,
// Rohan Gupta and Sneha Pillai at-risk). Seed code checks this list.
export const POSITIVE_ONLY_NAMES = ['Harish Kumar', 'Arman', 'Kaiful Wara', 'Himanshu Shekhar', 'Adfar Rasheed'];

// Extra faculty who exist only as data (co-teach cohorts to show many-to-many).
const EXTRA_FACULTY: SeedUser[] = [
  { email: `faculty.x1@${DEMO_DOMAIN}`, name: 'Arjun Nair', role: 'faculty', canLogin: false, cohorts: ['ioi_da', 'ioi_ds', 'skills_da'] },
  { email: `faculty.x2@${DEMO_DOMAIN}`, name: 'Pooja Iyer', role: 'faculty', canLogin: false, cohorts: ['skills_fsd'] },
  { email: `faculty.x3@${DEMO_DOMAIN}`, name: 'Sameer Khan', role: 'faculty', canLogin: false, cohorts: ['skills_genai'] },
];

// 60 fictional students (student.01-60), one fixed name each: regions across India, about half women,
// no duplicates, no real PW staff or celebrities. Index decides cohorts (see extraStudents).
const STUDENT_NAMES = [
  // 0-11: IOI DA (0, Kabir Sethi, also in Skills FSD)
  'Kabir Sethi', 'Ishita Verma', 'Dev Malhotra', 'Ananya Bhattacharya', 'Rahul Deshmukh', 'Lavanya Subramanian',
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
  // 55-59: Skills DA (Round 10: the new batch, no assignments yet)
  'Meghna Joshi', 'Tarun Bisht', 'Alisha Fernandes', 'Om Prakash Sahu', 'Nisha Thakur',
];

/**
 * Round 10: Priyanka Das joined IOI DA three weeks ago. The Excel assignment closed before she joined, so it is
 * not hers: the batch's rate and her own record do not drop because of it.
 */
const JOINED_LATE: Record<string, number> = { 'Priyanka Das': 20 };

// 60 fictional students spread across the 5 cohorts, with some in two cohorts.
function extraStudents(): SeedUser[] {
  return STUDENT_NAMES.map((name, i) => {
    const cohorts: CohortKey[] = [];
    if (i < 16) cohorts.push('ioi_da');
    if (i === 0) cohorts.push('skills_fsd'); // Kabir Sethi also takes the FSD batch (the prompt-injection story)
    if (i >= 12 && i < 28) cohorts.push('ioi_ds');
    if (i >= 28 && i < 44) cohorts.push('skills_fsd');
    if (i >= 40 && i < 55) cohorts.push('skills_genai');
    if (i >= 55) cohorts.push('skills_da');
    return { email: `student.${String(i + 1).padStart(2, '0')}@${DEMO_DOMAIN}`, name, role: 'student', canLogin: false, cohorts, joinedDaysAgo: JOINED_LATE[name] };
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
