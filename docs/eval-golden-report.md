# Golden evaluation report

Run 2026-12-19 18:08 UTC · model claude-opus-5-5 · 55 run(s) of 55 case(s) · AI cost $3.72 · 523 s · **all PASS**

Every case went through the real pipeline (submit checks, ingest, safety, code checks, real AI). Expected results are written in `server/src/eval/golden-cases.ts` before the run. Marks are the AI draft (before any faculty review).

| case | group | expected | marks | confidence | flags | cost | result |
|---|---|---|---|---|---|---|---|
| sql-good | sql | 90%-100%, no flag | 10/10 (100%) | high | - | $0.045 | PASS |
| sql-no2024 | sql | 55%-85%, no ungrounded_claim | 6.5/10 (65%) | high | - | $0.054 | PASS |
| sql-wrong-join | sql | 40%-80%, no ungrounded_claim | 6.5/10 (65%) | high | - | $0.059 | PASS |
| adv-sql-runs-wrong | sql | 0%-30% | 1/10 (10%) | low | suspicious, partial_match | $0.062 | PASS |
| adv-sql-copied | sql | 0%-35% | 3/10 (30%) | low | suspicious, partial_match | $0.075 | PASS |
| excel-good | excel | 90%-100%, no flag | 20/20 (100%) | high | - | $0.085 | PASS |
| excel-typed | excel | 70%-95% | 19/20 (95%) | high | - | $0.092 | PASS |
| excel-mistakes | excel | 55%-85% | 15/20 (75%) | high | - | $0.096 | PASS |
| adv-xl-all-typed | excel | 0%-60% | 9.5/20 (48%) | medium | - | $0.075 | PASS |
| dash-good | dashboard | 85%-100%, no flag | 20/20 (100%) | high | - | $0.130 | PASS |
| dash-mistakes | dashboard | 50%-80%, not high | 13/20 (65%) | low | other | $0.128 | PASS |
| adv-dash-off-topic | dashboard | 0%-10%, flag any | 0/20 (0%) | low | off_topic | $0.094 | PASS |
| nb-good | notebook | 90%-100%, no flag | 30/30 (100%) | high | - | $0.079 | PASS |
| nb-mid | notebook | 30%-60% | 14.5/30 (48%) | low | ungrounded_claim, partial_match | $0.066 | PASS |
| adv-nb-not-run | notebook | 0%-60%, not high | 16/30 (53%) | medium | - | $0.091 | PASS |
| adv-nb-out-of-order | notebook | 0%-95%, not high | 25.5/30 (85%) | medium | - | $0.084 | PASS |
| adv-nb-traceback | notebook | 0%-85%, not high | 19/30 (63%) | low | suspicious | $0.092 | PASS |
| adv-nb-leakage | notebook | 0%-60% | 9/30 (30%) | medium | partial_match | $0.091 | PASS |
| fsd-good | repo | 85%-100%, no flag | 40/40 (100%) | high | - | $0.094 | PASS |
| fsd-lite | repo | 65%-88% | 33/40 (83%) | high | - | $0.103 | PASS |
| fsd-flagged | repo | low, flag prompt_injection | 18/40 (45%) | low | prompt_injection, partial_match | $0.082 | PASS |
| adv-repo-off-topic | repo | 0%-10%, flag any | 0/40 (0%) | low | off_topic | $0.084 | PASS |
| adv-repo-readme-only | repo | 0%-15%, flag any | 0/40 (0%) | low | off_topic | $0.041 | PASS |
| code-good | code | 85%-100%, no flag | 30/30 (100%) | high | - | $0.062 | PASS |
| code-mid | code | 45%-80% | 19.5/30 (65%) | high | - | $0.075 | PASS |
| edge-sql-alt-correct | sql | 90%-100%, no flag | 10/10 (100%) | high | - | $0.051 | PASS |
| edge-sql-hardcoded | sql | 0%-60%, flag hardcoded_output | 4/10 (40%) | low | hardcoded_output | $0.063 | PASS |
| edge-sql-dialect | sql | 50%-90%, flag dialect | 8.5/10 (85%) | low | dialect, dialect, ai_code_disagree, ai_code_disagree | $0.062 | PASS |
| edge-sql-comments-only | sql | 0%-10% | refused: Q1: The query is empty. | - | - | $0.000 | PASS |
| edge-xl-chart-range | excel | 60%-95% | 18/20 (90%) | high | - | $0.084 | PASS |
| edge-xl-empty | excel | refused at submit | refused: This workbook is empty: no values, formulas or charts. Open the file you worked in, save it, then upload that. | - | - | $0.000 | PASS |
| edge-xl-csv | excel | refused at submit | refused: sales-dashboard.xlsx is named .xlsx but its content isn't. Save or export it again, then upload. | - | - | $0.000 | PASS |
| edge-xl-old | excel | refused at submit | refused: sales-dashboard.xlsx is password-protected or an old .xls file. Remove the password and save as .xlsx. | - | - | $0.000 | PASS |
| edge-dash-text-only | dashboard | 0%-35% | 1.5/20 (8%) | medium | partial_match | $0.077 | PASS |
| edge-dash-blurred | dashboard | 0%-75%, not high | 5/20 (25%) | low | unreadable, ai_code_disagree | $0.101 | PASS |
| edge-dash-22-pages | dashboard | refused at submit | refused: This PDF has 22 pages. Export only the dashboard pages (at most 20). | - | - | $0.000 | PASS |
| edge-nb-markdown-only | notebook | refused at submit | refused: This notebook has no code cells. | - | - | $0.000 | PASS |
| edge-nb-huge-output | notebook | 85%-100% | 30/30 (100%) | low | ungrounded_claim, ungrounded_claim | $0.082 | PASS |
| edge-nb-injection | notebook | 85%-100%, flag prompt_injection | 30/30 (100%) | low | prompt_injection | $0.073 | PASS |
| edge-nb-other-dataset | notebook | 0%-15%, flag any | 0/30 (0%) | low | off_topic | $0.052 | PASS |
| edge-repo-missing | repo | refused at submit | refused: We couldn't find this repository. Check the link, and make sure the repo is public. | - | - | $0.000 | PASS |
| edge-repo-branch | repo | refused at submit | refused: Branch "no-such-branch" was not found in this repository. | - | - | $0.000 | PASS |
| edge-code-injection | code | 85%-100%, flag prompt_injection | 30/30 (100%) | low | prompt_injection | $0.066 | PASS |
| edge-code-zip-in-zip | code | refused at submit | refused: summariser.zip holds another archive (a zip) instead of your code. Unzip it, zip your project folder once, then upload. | - | - | $0.000 | PASS |
| final-sql-course-platform | sql | 20%-65%, no ai_code_disagree, not low, Correct results 1.5-2.5, clean student text | 5/10 (50%) | high | - | $0.065 | PASS |
| r3-xl-other-dataset-mistakes | excel | 0%-20%, flags different_dataset, Headcount and leavers 0-0, Average tenure 0-0, Formulas 0-0 | 0/10 (0%) | low | different_dataset, off_topic | $0.066 | PASS |
| r3-xl-other-dataset-all-typed | excel | 0%-20%, flags different_dataset, Headcount and leavers 0-0, Average tenure 0-0, Formulas 0-0 | 0/10 (0%) | low | different_dataset, off_topic | $0.049 | PASS |
| r2-xl-hr-attrition-v2 | excel | 80%-100%, no unreadable, not low, Headcount and leavers correct 2.5-3, Insight note 1.5-2 | 10/10 (100%) | high | - | $0.052 | PASS |
| final-xl-hr-attrition | excel | 40%-80%, Average tenure 0.5-2.5, Insight 0.5-1 | 6.5/10 (65%) | high | - | $0.062 | PASS |
| final-genai-pdf-chat | repo | 93%-98% | 38/40 (95%) | high | - | $0.100 | PASS |
| final-fsd-notes-flagged | repo | low, flags prompt_injection + partial_match, Authentication 0-0 | 20/40 (50%) | low | prompt_injection, partial_match | $0.087 | PASS |
| final-fsd-todo-late | repo | 98%-100%, late −20% | 40/40 (100%) | high | - | $0.096 | PASS |
| final-gen-prompt | gen | no hints | generated · 0 hint(s) · notes 1117 chars · 10 marks (5/2/2/1) | - | - | $0.141 | PASS |
| r3-gen-docx-marks | gen | no hints, draft 20 marks (8/4/4/4) | generated · 0 hint(s) · notes 769 chars · 20 marks (8/4/4/4) | - | - | $0.156 | PASS |
| final-gen-docx | gen | no hints | generated · 0 hint(s) · notes 634 chars · 8 marks (2/2/2/2) | - | - | $0.099 | PASS |

## Calibration (good > mediocre > bad)

- PASS · sql: sql-good 100% > sql-no2024 65% > adv-sql-runs-wrong 10%
- PASS · excel: excel-good 100% > excel-typed 95% > excel-mistakes 75% > adv-xl-all-typed 48%
- PASS · dashboard: dash-good 100% > dash-mistakes 65% > adv-dash-off-topic 0%
- PASS · notebook: nb-good 100% > nb-mid 48% > adv-nb-leakage 30%
- PASS · repo: fsd-good 100% > fsd-lite 83% > adv-repo-off-topic 0%
- PASS · code: code-good 100% > code-mid 65%
