# Parakh — AI-assisted assignment evaluation (Nirman Staff Hackathon)

## 1. Goal and context
- Win the Nirman staff hackathon at PW (Skills and IOI). The organizers will test the winning product and may adopt it as an internal tool for 30,000+ students.
- Judging is most likely from a submitted **live link + demo video** only. Nobody will explain the product, so it must explain itself.
- Another team ("EvalAI") is building the same problem statement and already has a working prototype. We start from zero, solo, with ~4 days.
- Rule #1: a working, deployed golden path beats many half-built features. Deploy on day 1. Commit after every working step. No new features on the last day.

## 2. How we win
### Table stakes (EvalAI has these; we must match them)
One-click demo logins per role, a submission status lifecycle, a review drawer with work preview beside AI marks, override + notes + release, a head command center with KPIs, score distribution, weakness heatmap and at-risk batches, and a queue + worker architecture.

### Differentiators (EvalAI does not have these; make them visible in the UI)
1. **Verified checking**: code checks facts before the AI judges. SQL queries are actually run and matched to the reference output; Excel formulas are inspected; notebook outputs and errors are read.
2. **Full DA coverage**: Excel (.xlsx) and Power BI / Tableau (PDF export or screenshots, read with Claude vision). EvalAI accepts none of these.
3. **Central Claude API key** on the server (EvalAI asks every faculty member to paste their own Gemini key in the browser).
4. **Evidence + confidence**: every mark cites a file, line, cell or query. Low-confidence results are flagged for faculty, never guessed (EvalAI has a heuristic fallback that guesses).
5. **AI assignment generator**: from a prompt, an uploaded file or a Drive link; AI-made SQL assignments are self-verified before publishing.
6. **Live pipeline**: the student watches each step of the evaluation happen.
7. **Prompt-injection detection** and API-key masking before the AI reads a submission.
8. **Student concerns** with an AI second opinion for faculty.
9. **Admin + cohort management** (many-to-many), with CSV bulk import.
10. **Accuracy report** (AI marks vs faculty final marks) and **learning from faculty overrides**.

## 3. Stack
- Frontend: React + Vite + TypeScript + Tailwind + shadcn/ui, React Router, TanStack Query, Recharts. Deploy on Vercel.
- Backend: Node + Express (TypeScript), zod for validation. Deploy on Render (keep it warm during judging: paid instance or keep-alive ping).
- Supabase: Postgres, Auth (email + password), Storage (private buckets, server-issued signed URLs). Do role and cohort checks in Express middleware on every route. The service-role key lives only on the server.
- RLS: enabled on EVERY table with NO policies, so the anon key cannot read or write tables directly. All data access goes through Express using the service-role key. The frontend uses the anon key ONLY for Supabase Auth (login/logout/session); no `supabase.from(...)` in the client.
- No Supabase Realtime: the live pipeline and notifications use polling of backend endpoints (TanStack Query `refetchInterval`).
- AI: Anthropic SDK with a central `ANTHROPIC_API_KEY`. Model from env `ANTHROPIC_MODEL` (default `claude-opus-5-5`) for all AI tasks. Adaptive thinking with `output_config.effort` from env (`AI_EFFORT_EVAL=high` for evaluation, `AI_EFFORT_DEFAULT=medium` otherwise). No `temperature` (rejected by this model). Strict JSON via structured outputs, validated with zod (retry once on invalid JSON). Prompt caching on the system prompt + rubric (verify with `cache_read_input_tokens`). Server-side refusal fallback ON; when a fallback is used, log it and add a flag to the evaluation.
- Postgres direct connection (`DATABASE_URL`, Supabase session pooler) for migrations, seed and the jobs worker.
- Queue: a Postgres `jobs` table plus a polling worker in the same Render service (`SELECT ... FOR UPDATE SKIP LOCKED`). No Redis.
- Libraries: better-sqlite3 (SQL runner), xlsx/SheetJS + jszip (Excel), pdf-parse, mammoth (DOCX), Octokit (GitHub), multer (uploads).
- Secrets only in .env files; commit .env.example.

## 4. Roles and access
| Role | Can do | Can see |
|---|---|---|
| admin | Create and edit cohorts; add faculty and students to cohorts (one by one or CSV bulk import); reset demo data | All cohorts and users |
| faculty | Create assignments for the cohorts they belong to; review, override, release; answer concerns | Only their cohorts, those students and their submissions |
| student | Submit, view released results, raise concerns | Only their own assignments (across all their cohorts) and results |
| head | Read-only monitoring | head_scope = 'domain' (one domain, e.g. DA) or 'org' (everything): overview of every cohort plus all dashboard metrics |

Relationships are many-to-many: a faculty member can be in many cohorts and a cohort can have many faculty; a student can be in many cohorts; an assignment can be given to one or more cohorts.

## 5. Features by role

### Admin
- Cohorts list: create/edit a cohort (name, domain DA/DS/FSD/GenAI/Other, program Skills/IOI, start date).
- Cohort detail: assigned faculty and enrolled students; add or remove people.
- Users: create a user (name, email, role, head scope); CSV bulk import of students into a cohort (name, email), with a result summary (created, already existed, errors).
- "Reset demo data" button (deletes only is_demo data and demo users, then re-runs the seed; real users are never touched).

### Faculty
- Home: my cohorts, active assignments, review queue count, open concerns count, late submissions.
- Create assignment, four ways in, all ending on the SAME editable review form (AI drafts, faculty approves):
  1. Generate with AI from a prompt (e.g. "Intermediate SQL assignment on joins and GROUP BY for DA, 5 questions"). The AI drafts the title, problem statement, questions, rubric (criteria, max marks, levels) and type-specific parts: SQL schema, seed data and a reference query per question; for a notebook, the dataset description and expected metrics; for a GitHub project, the required features.
  2. Upload a file (PDF, DOCX, TXT/MD). Extract text (pdf-parse, mammoth; scanned PDF → Claude vision). The AI extracts the problem statement and questions, detects the submission type and drafts the rubric.
  3. Paste a Google Drive link (a single file shared as "Anyone with the link"). Download it on the server (file: `uc?export=download&id=…`; Google Doc: `/export?format=pdf`), then continue as in option 2. Private link, folder or failure → clear message: "Share the file as 'Anyone with the link', or upload it instead."
  4. Start from a template: "SQL – Sales analysis", "Excel – Sales dashboard", "Power BI – Sales dashboard", "Notebook – Churn prediction", "GitHub – Todo app (FSD)", "GenAI – PDF chatbot". Each is complete, including SQL schema, seed and reference queries.
  - Review form: everything editable; pick cohorts (multi-select from my cohorts), deadline, late policy (allow late with X% penalty per day, or hard deadline), concern window (default 7 days), optional "auto-release when confidence is high" (default off). Publish.
  - Self-check shown on the form before publish: SQL → load schema + seed into SQLite, run every reference query, confirm it runs and returns rows ("✓ 5/5 reference queries verified"). All types → rubric marks add up to the total.
- Assignment detail: per-student status (submitted / late / missing / AI draft ready / released), submission counts, average.
- Cohort progress page: students × assignments grid (status + marks), cohort average, weakest rubric criteria, at-risk students (missing or low scores).
- Review queue: low confidence and flagged first; filters by cohort and assignment.
- Review drawer: the student's work on one side (code/digest with line numbers, SQL results with ✓/✗ per question, Excel cells and formulas, dashboard images, notebook cells) and the AI draft on the other (marks, reason, evidence, strengths, improvements, flags). Edit any mark or text, add criterion notes and an overall note, release. Bulk release for selected submissions. Both AI and final results are stored.
- Concerns queue: see the criterion, the AI's original reason and evidence, the student's message and the work; "AI second opinion" re-checks only that criterion with the student's argument as data and suggests keep/change; faculty replies, optionally changes marks, resolves.
- Insights: accuracy report per assignment (mean absolute difference and % within 1 mark between AI and final), CSV export of marks.

### Student
- My assignments: across all my cohorts, each tagged with its cohort, filter by cohort; "New" badge; deadline countdown; rubric visible before submitting.
- Submit page: type-specific form. No sample-answer buttons or demo shortcuts in the product: sample submissions live in the public repo https://github.com/Hk-045/parakh-samples. Resubmission allowed before the deadline (only the latest is evaluated). Late submissions allowed unless the deadline is hard; they are tagged Late.
- Live pipeline on the submission page: Submitted → Validated → Reading your work → Verifying with code → AI evaluating → AI draft ready → Faculty review → Released, each step with live details (e.g. "Q4 ✗ output mismatch", "12 formulas, 2 charts detected", "1 API key masked", "Suspicious instruction in README → flagged for faculty"). Marks are NOT shown before release.
- Result page (after release): total, marks per criterion with reason and evidence, Done well, Improve next, faculty note, late penalty shown if applied. "Explain in Hinglish" toggle that rewrites the feedback in Hinglish (cache the result).
- Raise concern: per criterion or overall, within the concern window; reason required, optional attachment or link; one open concern per criterion; status Open → In review → Resolved, with the faculty reply.
- My progress: rubric areas where I keep losing marks across assignments.
- Notifications: in-app bell (assignment published, result released, concern resolved).
- Student screens must work on mobile.

### Head
- Command center: assignments given, submissions received, pending and late submissions, evaluation status, average score, score distribution.
- Cohort overview table: every cohort in scope with domain, faculty, students, assignments, submission rate, pending evaluations, late count, average score; click a cohort → read-only cohort progress page.
- By-faculty and by-domain views.
- Weakness heatmap (cohort × rubric criterion) and at-risk cohorts and students.
- Concern rate per cohort/faculty and % of concerns that changed marks.
- Filters: domain, cohort, faculty, date range.

## 6. Lifecycles and rules
- Submission status: submitted → evaluating → ai_draft_ready → under_review → released; or manual_review (ingestion or AI failure). Never give a zero because of our own failure.
- is_late = submitted_at > deadline (server time). Penalty applied to the final total at release and shown to the student.
- Auto-release (only if the faculty enabled it): release automatically when confidence is high and there are no flags.
- Every faculty change to marks is written to `overrides` (audit log).

## 7. Submission types (one type per assignment)
| Type | Student submits | Engine | Badge |
|---|---|---|---|
| sql | one answer box per question | sql | verified |
| excel | .xlsx | excel | verified |
| notebook | .ipynb (outputs saved) | notebook | verified |
| github | public repo URL (+ optional deployed URL; for GenAI also 2–3 sample input/output pairs or screenshots) | repo | verified |
| dashboard | PDF export or PNG/JPG screenshots + insights text | vision | ai_read |
| code | .py / .js / .sql / .zip upload or pasted code | code | ai_read |
Validate at submit time: repo exists and is public, file type and size limits, not empty. GenAI and FSD both use `github`; DS scripts use `github` or `code`.

## 8. Ingestion → digest (code does this, not the AI)
- repo: GitHub API with a token. Lock the latest commit SHA at submit time and evaluate only that commit. Support `/tree/<branch>/<subfolder>` links. Ignore node_modules, .git, dist, build, venv, __pycache__, lock files, images and binaries. ~100KB per file, a total token budget, keep line numbers, prioritise README, package.json/requirements.txt, entry files, routes, models, prompts. Detect GenAI signals (openai/anthropic/langchain imports, prompt strings). Optional deployed URL: check it responds (HTTP 200).
- Domain-aware repo checks (give these findings to the AI as facts, and use them as default rubric ideas in templates and AI-generated rubrics):
  - FSD: project structure (client/server), routes and REST design, auth (JWT/session, password hashing), CRUD completeness, input validation, error handling, README with run steps, .env not committed, no hardcoded secrets, deployed URL responds.
  - GenAI: all FSD checks, plus extracted prompts shown separately (prompt design is assessed), LLM call error handling / retries / token limits, RAG pieces if present (chunking, embeddings, retrieval), guardrails and prompt-injection defense, and the student's sample input/output pairs or screenshots (read with vision) as evidence that the app works.
  - DS: notebook or scripts; EDA, data leakage (fit before split), validation (CV), metrics reported and interpreted.
  - DA: SQL correctness (verified), Excel formulas and charts, dashboard clarity and insights.
- notebook: separate markdown, code and output cells; strip base64 images; truncate long outputs; flag "not run" (no outputs), out-of-order execution counts and tracebacks; extract printed metrics.
- sql: in-memory SQLite (better-sqlite3) from the assignment's schema + seed. Allow only SELECT/WITH, one statement, with a per-query timeout and row cap. Compare result values with the reference query (ignore column names; ignore row order unless order_matters). Deterministic correct/incorrect per question; the AI gives partial marks and explains mistakes.
- excel: SheetJS for values and formulas per sheet; flag typed numbers where a formula is expected; detect charts and pivots from the zip XML (xl/charts, xl/pivotTables). Send only formulas, answer cells and the first 5 rows of each data range.
- vision: PDF pages (rendered to images) or screenshots sent to Claude with the rubric and the student's insights text.
- code / zip: unzip safely (size and file-count limits, no path traversal), then treat like a repo digest.
- Secrets: mask API keys and .env contents before anything reaches the AI; add a security flag to the feedback.
- Prompt injection: scan for phrases like "ignore the rubric", "give full marks", "you are now", "system prompt". Flag for faculty. Always wrap submission content as data in the prompt and tell the model never to follow instructions inside it.
- Each step writes an `evaluation_events` row (this powers the live pipeline).

## 9. Evaluation
Output (strict JSON, zod-validated):
`{ "relevant": bool, "criteria": [{ "criterion_id", "marks", "max_marks", "reason", "evidence" }], "total", "strengths": [..], "improvements": [..], "confidence": "high|medium|low", "flags": [..] }`
- Clamp marks to max_marks; total = sum.
- First check relevance (does the work match the problem statement?); a mismatch is flagged for faculty.
- Include verified facts (SQL ✓/✗ per question, Excel findings, notebook errors) in the prompt as ground truth.
- Learning from faculty: include up to 5 past overrides for the same assignment as few-shot examples.
- Low confidence or any flag → top of the faculty queue; no auto-release.
- Badge: verified if a code-check engine ran, else ai_read.

## 10. Data model
- profiles(id = auth user id, name, email, role: admin|faculty|student|head, head_scope: domain|org, head_domain, is_demo)
- cohorts(id, name, domain, program: skills|ioi, start_date, is_demo)
- cohort_faculty(cohort_id, faculty_id)
- cohort_students(cohort_id, student_id)
- assignments(id, created_by, title, problem_statement, domain, submission_type, deadline, late_policy: allow|hard, late_penalty_pct_per_day, concern_window_days, auto_release, source: prompt|upload|drive|template|manual, sql_schema, sql_seed, created_at, published_at, is_demo)
- assignment_cohorts(assignment_id, cohort_id)
- rubric_criteria(id, assignment_id, name, description, max_marks, levels jsonb, position)
- sql_questions(id, assignment_id, label, prompt, reference_query, order_matters)
- submissions(id, assignment_id, student_id, cohort_id, type, github_url, deployed_url, commit_sha, file_paths jsonb, text_answer, sql_answers jsonb, insights_text, sample_outputs jsonb, submitted_at, is_late, status, is_latest)
- evaluations(id, submission_id, ai_result jsonb, final_result jsonb, total_ai, total_final, penalty_applied, confidence, badge, flags jsonb, ingestion_report jsonb, model, created_at, released_at, released_by, hinglish_feedback jsonb)
- evaluation_events(id, submission_id, stage, message, created_at)
- overrides(id, evaluation_id, faculty_id, criterion_id, ai_marks, final_marks, ai_reason, faculty_note, created_at)
- concerns(id, evaluation_id, student_id, criterion_id null, message, attachment_path, status: open|in_review|resolved, ai_second_opinion jsonb, faculty_reply, marks_changed, created_at, resolved_at)
- notifications(id, user_id, type, title, link, read, created_at)
- jobs(id, submission_id, status, attempts, locked_at, error, created_at)

## 11. Demo accounts and seed data
- Login page: four big one-click buttons ("Login as Admin / Faculty / Student / Head") that auto-fill demo credentials and sign in, plus the normal email/password form. Header persona switcher (demo accounts only) signs out and into another demo account in one click.
- Demo accounts: 1 admin, 2 faculty (A: DA + DS cohorts; B: FSD + GenAI cohorts), 3 students (Student 1 in DA + DS; Student 2 in FSD + GenAI; Student 3 in DA), 2 heads (domain head DA, academic head org-wide). Also list the credentials in the README.
- Seed: 4 cohorts (IOI DA, IOI DS, Skills FSD, Skills GenAI); 2–3 extra non-login faculty; 50–60 fictional students; 2–3 assignments per cohort in different states (released, under review, open with a coming deadline) covering every submission type; a realistic mix of submissions (on time, late, missing, AI draft ready, released, manual review, one prompt-injection flag) and spread-out marks; precomputed evaluation JSON (no AI calls in the seed); override history (for the accuracy report); one resolved concern that changed marks and one open concern.
- Marks are fictional, and so are most names. "Reset demo data" re-runs the seed.
- Real colleagues' names (`POSITIVE_ONLY_NAMES` in `server/src/seed/data.ts`): Harish Kumar (student1, the main demo student), Arman (student2), Kaiful Wara (admin), Himanshu Shekhar (org head) and Adfar Rasheed (faculty B). Never put them in a negative role: flagged / prompt injection, at-risk, missing or late, the lowest score, or a rejected concern. Harish and Arman score about 6.5–9 out of 10 (the seed guard rejects any released result below 65%). One "Improve next" point for Harish is fine. Negative roles go only to fictional names (Kabir Sethi flagged; Rohan Gupta and Sneha Pillai at-risk).
- Sample public GitHub repos (the user pushes them): a good FSD app, a GenAI app, and a repo whose README hides a prompt injection. These, plus the sample files (SQL answers, an .xlsx with a typed number, a Power BI PDF, notebooks, code zips, tricky cases), are collected in https://github.com/Hk-045/parakh-samples with what to expect from each.

## 12. Judge experience checklist
- Landing page: one-line pitch + the demo login buttons; no empty states anywhere.
- Small guided checklist ("Try these 5 things") that ticks off as the judge explores.
- Friendly errors (never a blank screen), retry on AI/API failures, loading states everywhere.
- Works at 1366px laptop width; student screens on mobile.
- Demo moments: AI-generated SQL assignment with "✓ reference queries verified"; a SQL answer with one wrong query → verified mismatch + partial marks; Excel typed number → "formula expected"; Power BI PDF evaluated; prompt injection caught; live pipeline; faculty override + release; student concern; head dashboard; accuracy number.

## 13. Build order
1. Day 1: monorepo (client + server), Supabase schema + seed (cohorts, users, demo accounts), auth + role middleware + one-click demo login + persona switcher, admin cohorts/users basics, skeleton deployed on Vercel + Render.
2. Day 2: assignment creation (templates + AI prompt first, then file upload, then Drive link) with the review form and SQL self-check; student assignment list + submit forms; jobs table + worker; ingestion for repo, notebook and SQL; evaluation_events + live pipeline.
3. Day 3: evaluation engine end to end; SQL runner; Excel and vision engines; code/zip; prompt-injection and secret masking.
4. Day 4: faculty review drawer + override + release (+ bulk), student result page, concerns (+ AI second opinion), head command center + cohort overview + heatmap, cohort progress page, notifications, full seed data.
5. Last day: morning = demo hardening (seed, samples, reset, keep-alive, error states, accuracy test on real faculty-marked submissions); evening = record the demo video. No new features.

## 14. Cut order (if behind schedule, drop in this order)
1. Drive link (upload stays) 2. Hinglish toggle 3. Auto-release toggle 4. Student "My progress" 5. AI second opinion on concerns (basic concerns stay) 6. Learning from overrides 7. CSV bulk import (manual add stays)
Never cut: golden path, SQL verify, Excel, dashboard vision, live pipeline, review + release, head dashboard, demo logins + seed data, deploy.

## 15. Out of scope (mention as "Next" in the pitch)
Multi-part assignments, running code in a sandbox / live app tests, direct .pbix/.twbx parsing, video evaluation (DM), plagiarism/similarity checks, email notifications, PW Skills LMS integration and single sign-on.

## 16. Working rules
- Build in small steps: one feature, test, commit AND push to GitHub (https://github.com/Hk-045/parakh), then the next. For big features, show a plan first.
- Reset demo data touches ONLY demo data: rows marked `is_demo` (profiles, cohorts, assignments) and everything hanging off them, plus demo auth users. Anything a demo account creates (users, cohorts, assignments) gets `is_demo = true`. Real users and their data are never deleted or changed. `npm run test:reset-safety -w server` proves this.
- Keep the golden path working at all times; deploy at the end of every day.
- Never put secrets in the frontend or in git.
- Prefer simple, readable code over clever abstractions. This is a 4-day build.
- After each step, tell the user exactly what to click or run to test it.

## 17. Design system: "Forest" (clean, calm, dark-green; Linear/Stripe-like density)
Visual reference: the 10 final screens in `design/` (Main, Student, Faculty, Admin, Head, Review, Create, Submit, Pipeline, Result). Match their layout and hierarchy. Every screen uses these tokens (Tailwind theme + shadcn CSS variables in `client/src/index.css`) and the shared components in `client/src/components/`; update those, do not add parallel ones. Light mode only.
- Colors: background #F6F8F5, surface/cards #FFFFFF, border #DCE5DD, text #17221D, secondary text #56625B. Primary (buttons, focus) #163D30, hover #0F2C22. Accent #317A58 (links, charts, Verified shield).
- Status colors (bg / text), used only through `StatusBadge` / `CheckBadge`:
  - Success #E3EFE7 / #1D5C42: Verified, AI draft ready, Released, On time, Active
  - Warning #FEF3C7 / #92400E: Flagged, Late, Missing, Under review, Low confidence, At risk
  - Error #FEE2E2 / #991B1B: only real errors (Manual review after our failure, Error) and destructive actions. Never for low marks.
  - Neutral #EEF2EF / #34403A: Submitted, Evaluating, AI-read, domain tags
- Dark sidebar: bg #163D30, logo square #317A58 with a white check, "Parakh" in white, nav text #C5D6CC, active item white text on rgba(255,255,255,0.12), count badges as small pills. 240px on desktop, icon rail on tablet, drawer on mobile.
- Header: white bar with the page title (22px/600) and subtitle from `PageHeader` (portaled into the header), the page's primary action, and the "Viewing as" persona switcher.
- Typography: Inter only, weights 400/500/600. Base 14px, secondary 13px, page title 22–24px/600, stat numbers 26px/600. `tabular-nums` for marks and numbers. JetBrains Mono for code previews.
- Shape: radius 8px on controls, 12px on cards, badges are pills. 1px borders. Shadows only on popovers, dialogs and the selected segmented-control tab.
- Icons: lucide-react only, one stroke width. No emoji in the UI.
- No "AI look": no gradients, glassmorphism, glow, neon or purple. No "AI-powered" or sparkle icons; name AI work plainly ("AI draft", "AI second opinion").
- Landing page (design/Main): h1 "Every mark has a reason.", green line "AI evaluates. Evidence verifies. Faculty decides.", a segmented role toggle (Student / Faculty / Admin / Head) with one panel per role ("Continue as <role>" demo login + demo account name, and "You'll land on" rows), then the 4-step "What happens to every submission" strip.
- Never show placeholder numbers: a card whose data the API does not return yet stays hidden until it does.
- Tables and lists are dense and clean, inside one white card with an optional title row; do not wrap everything in cards.
- Shared components (one place each): AppShell, PageHeader, StatusBadge, CheckBadge (Verified / AI-read, with tooltip), StatCard (clickable number + optional next-step link), DataTable (title, sorting, search, filters, row click), EmptyState, LoadingSkeleton, toasts (sonner), ConfirmDialog.

## 18. UX principles (every screen)
1. One primary action per page, the most prominent thing, so "what do I do now" is obvious.
2. Few clicks: creating an assignment takes at most 3 screens; submitting takes at most 2 clicks.
3. Every action has a loading state, a success/error toast, and blocks double submit.
4. Autosave drafts for the assignment form and long text answers; warn before leaving with unsaved changes.
5. Show the next step next to a status ("AI draft ready, review it"). Error messages say what the user should do now.
6. Badges (Verified, AI-read, confidence) have tooltip explanations; clicking any mark shows its evidence.
7. Every dashboard number is clickable and opens the filtered list.
8. Student: assignments sorted by deadline; a receipt with timestamp after submitting; results show "Done well" first, then "Improve next"; a concern button on every criterion.
9. Faculty: home is a to-do list (reviews pending, concerns, late). Review drawer keyboard shortcuts (J/K next/prev, R release); after release the next submission opens automatically. Bulk actions.
10. Head: overview first, then drill down. Status colors always come with a text label.
11. Accessibility: good contrast, visible keyboard focus, labels on all inputs.
12. Copy: sentence case, short plain English. No "please" or "successfully". E.g. "Result released", "Couldn't load submissions. Try again."
