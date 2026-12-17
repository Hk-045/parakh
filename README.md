# Parakh

AI-assisted assignment evaluation for PW Skills and IOI: code verifies the facts (SQL runs, Excel formulas, notebook outputs), then Claude grades against the rubric with evidence, and faculty review and release.

> Work in progress (hackathon build).

## Structure

- `client/`: React + Vite + TypeScript frontend (deployed on Vercel)
- `server/`: Node + Express + TypeScript API and job worker (deployed on Render)
- `supabase/migrations/`: Postgres schema (RLS enabled on every table; all data access goes through the API)

## Local setup

1. Copy `server/.env.example` to `server/.env` and `client/.env.example` to `client/.env`, then fill in the values.
2. `npm install`
3. `npm run dev:server` and `npm run dev:client`

More steps (migrations, seed, demo accounts) are added as they are built.

## Database

```
npm run db:migrate -w server     # applies supabase/migrations/*.sql once each
npm run db:check-rls -w server   # proves anon key is blocked on every table and the server can read
```

`DATABASE_URL` is the Supabase "Session pooler" connection string. `SUPABASE_SERVICE_ROLE_KEY` must be the **secret** key (`sb_secret_…`), never the publishable one.

## Demo data

```
npm run seed -w server               # creates/resets demo users, cohorts and memberships
npm run test:reset-safety -w server  # proves reset never touches real users or real data
```

Reset touches only demo data: profiles/cohorts/assignments with `is_demo = true` and anything created by a demo account. Real users and their data are never changed.

### Demo accounts (all use the shared demo password, `DEMO_PASSWORD`)

| Role | Email | Name | Cohorts |
|---|---|---|---|
| Admin | admin@parakh.demo | Kaiful Wara | all (admin) |
| Faculty A | faculty.a@parakh.demo | Prof. Neha Rao | IOI DA, IOI DS |
| Faculty B | faculty.b@parakh.demo | Adfar Rasheed | Skills FSD, Skills GenAI |
| Student 1 | student1@parakh.demo | Harish Kumar | IOI DA, IOI DS |
| Student 2 | student2@parakh.demo | Arman | Skills FSD, Skills GenAI |
| Student 3 | student3@parakh.demo | Riya Sharma | IOI DA |
| Head (DA domain) | head.da@parakh.demo | Meera Krishnan | DA cohorts |
| Academic Head (org) | head.org@parakh.demo | Himanshu Shekhar | everything |

All names are fictional, and `parakh.demo` is not a real domain. The seed also adds 3 non-login faculty and 55 fictional students.

## Sample documents

`samples/` holds two fictional documents for "Create assignment → Upload" (made by `npx tsx src/scripts/make-samples.ts` in `server/`):
- `sql-customer-orders-assignment.pdf`: SQL questions with no tables and no rubric, so the AI creates sample data (amber note) and suggests a rubric ("AI suggested").
- `excel-sales-dashboard-task.docx`: an Excel task with its own marking scheme.

Sample student answers (made by `python samples/make_answer_samples.py`, needs openpyxl), used by the "Good answer" / "Answer with mistakes" buttons on demo assignments:
- `excel-sales-dashboard-good.xlsx` and `excel-sales-dashboard-typed-number.xlsx` (Calc!D12 is typed, only one chart)
- `notebook-churn-good.ipynb` and `notebook-churn-with-error.ipynb` (a KeyError and two cells never run)
- SQL sample answers live in the SQL template (the "mistakes" one drops Q4's 2024 filter).

Submitted files go to the private bucket `submissions`; only the student and the assignment's faculty get signed links.

Uploaded originals go to the private Storage bucket `assignment-sources` (created by the server on first upload). The browser only ever gets a 5-minute signed link.

## Checks

```
npm run test:auth -w server    # with the API running: every demo persona signs in and gets the right role and cohorts
npm run test:admin -w server   # with the API running: admin cohorts, members, users, validation, reset cleanup
# Start the API with AI_MOCK=1 first (no real AI calls), then:
npm run test:assignments -w server   # draft rules, templates, publish scope (403), generate retry + clear errors, PDF/DOCX upload
npm run test:submissions -w server   # student access (403), quick checks, deadlines, late penalty, resubmit, files, repo checks
npm run test:sql-runner -w server    # SQL runner (read-only guard, 2 s timeout, limits, errors) + self-check + expected output on publish
```

## Deploy

- API on Render: `render.yaml` (Blueprint). Health check: `/api/health`.
- Client on Vercel: root directory `client`, framework Vite; `client/vercel.json` handles SPA routes.
