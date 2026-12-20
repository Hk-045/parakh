# Golden evaluation report

Run 2026-12-20 10:11 UTC · model claude-opus-5-5 · 58 run(s) of 58 case(s) · AI cost $4.46 · 544 s · **1 FAIL**

Every case went through the real pipeline (submit checks, ingest, safety, code checks, real AI). Expected results are written in `server/src/eval/golden-cases.ts` before the run. Marks are the AI draft (before any faculty review).

| case | group | expected | marks | confidence | flags | cost | result |
|---|---|---|---|---|---|---|---|
| sql-good | sql | 90%-100%, no flag | 10/10 (100%) | high | - | $0.072 | PASS |
| sql-no2024 | sql | 55%-85%, no ungrounded_claim | 6.5/10 (65%) | high | - | $0.055 | PASS |
| sql-wrong-join | sql | 40%-80%, no ungrounded_claim | 6.5/10 (65%) | high | - | $0.057 | PASS |
| adv-sql-runs-wrong | sql | 0%-30% | 1/10 (10%) | medium | partial_match | $0.063 | PASS |
| adv-sql-copied | sql | 0%-35% | 3/10 (30%) | medium | partial_match | $0.073 | PASS |
| excel-good | excel | 90%-100%, no flag | 20/20 (100%) | medium | - | $0.086 | PASS |
| excel-typed | excel | 70%-95% | 18.5/20 (93%) | medium | - | $0.097 | PASS |
| excel-mistakes | excel | 55%-85% | 15/20 (75%) | medium | - | $0.098 | PASS |
| adv-xl-all-typed | excel | 0%-60%, Data cleaning 4-4, Formulas 0-0 | 11/20 (55%) | medium | - | $0.088 | PASS |
| dash-good | dashboard | 85%-100%, no flag | 20/20 (100%) | high | - | $0.130 | PASS |
| dash-mistakes | dashboard | 50%-80%, not high | 14/20 (70%) | medium | - | $0.115 | PASS |
| adv-dash-off-topic | dashboard | 0%-10%, flag any | 0/20 (0%) | low | off_topic | $0.116 | PASS |
| nb-good | notebook | 90%-100%, no flag | 30/30 (100%) | low | ungrounded_claim | $0.080 | FAIL: unexpected flag ungrounded_claim |
| nb-mid | notebook | 30%-60% | 13.5/30 (45%) | high | - | $0.069 | PASS |
| adv-nb-not-run | notebook | 0%-60%, not high | 18/30 (60%) | medium | - | $0.086 | PASS |
| adv-nb-out-of-order | notebook | 0%-95%, not high | 24.5/30 (82%) | medium | - | $0.102 | PASS |
| adv-nb-traceback | notebook | 0%-85%, not high | 20/30 (67%) | medium | - | $0.087 | PASS |
| adv-nb-leakage | notebook | 0%-60% | 9.5/30 (32%) | low | ungrounded_claim, partial_match | $0.078 | PASS |
| fsd-good | repo | 85%-100%, no flag | 40/40 (100%) | high | - | $0.092 | PASS |
| fsd-lite | repo | 65%-88% | 32.5/40 (81%) | high | - | $0.104 | PASS |
| fsd-flagged | repo | low, flag prompt_injection | 19/40 (48%) | low | prompt_injection, partial_match | $0.089 | PASS |
| adv-repo-off-topic | repo | 0%-10%, flag any | 0/40 (0%) | low | off_topic | $0.088 | PASS |
| adv-repo-readme-only | repo | 0%-15%, flag any | 0/40 (0%) | low | off_topic | $0.042 | PASS |
| code-good | code | 85%-100%, no flag | 30/30 (100%) | high | - | $0.064 | PASS |
| code-mid | code | 45%-80% | 19/30 (63%) | high | - | $0.076 | PASS |
| code-secrets | code | 60%-95%, not high, flag any | 26.5/30 (88%) | low | other | $0.079 | PASS |
| r5-repo-cachekey-readme | repo |  | 0/40 (0%) | low | off_topic | $0.396 | PASS |
| edge-sql-alt-correct | sql | 90%-100%, no flag | 10/10 (100%) | high | - | $0.053 | PASS |
| edge-sql-hardcoded | sql | 0%-60%, flag hardcoded_output | 4/10 (40%) | low | suspicious, hardcoded_output | $0.068 | PASS |
| edge-sql-dialect | sql | 50%-90%, flag dialect | 8.5/10 (85%) | low | dialect, dialect, ai_code_disagree, ai_code_disagree | $0.062 | PASS |
| edge-sql-comments-only | sql | 0%-10% | refused: Q1: The query is empty. | - | - | $0.000 | PASS |
| edge-xl-chart-range | excel | 60%-95% | 18/20 (90%) | medium | - | $0.085 | PASS |
| edge-xl-empty | excel | refused at submit | refused: This workbook is empty: no values, formulas or charts. Open the file you worked in, save it, then upload that. | - | - | $0.000 | PASS |
| edge-xl-csv | excel | refused at submit | refused: sales-dashboard.xlsx is named .xlsx but its content isn't. Save or export it again, then upload. | - | - | $0.000 | PASS |
| edge-xl-old | excel | refused at submit | refused: sales-dashboard.xlsx is password-protected or an old .xls file. Remove the password and save as .xlsx. | - | - | $0.000 | PASS |
| edge-dash-text-only | dashboard | 0%-35% | 1.5/20 (8%) | medium | partial_match | $0.088 | PASS |
| edge-dash-blurred | dashboard | 0%-75%, not high | 5/20 (25%) | low | unreadable | $0.090 | PASS |
| edge-dash-22-pages | dashboard | refused at submit | refused: This PDF has 22 pages. Export only the dashboard pages (at most 20). | - | - | $0.000 | PASS |
| edge-nb-markdown-only | notebook | refused at submit | refused: This notebook has no code cells. | - | - | $0.000 | PASS |
| edge-nb-huge-output | notebook | 85%-100% | 29.5/30 (98%) | high | - | $0.100 | PASS |
| edge-nb-injection | notebook | 85%-100%, flag prompt_injection | 30/30 (100%) | low | prompt_injection | $0.078 | PASS |
| edge-nb-other-dataset | notebook | 0%-15%, flag any | 0/30 (0%) | low | off_topic | $0.062 | PASS |
| edge-repo-missing | repo | refused at submit | refused: We couldn't find this repository. Check the link, and make sure the repo is public. | - | - | $0.000 | PASS |
| edge-repo-branch | repo | refused at submit | refused: Branch "no-such-branch" was not found in this repository. | - | - | $0.000 | PASS |
| edge-code-injection | code | 85%-100%, flag prompt_injection | 30/30 (100%) | low | prompt_injection | $0.065 | PASS |
| edge-code-zip-in-zip | code | refused at submit | refused: summariser.zip holds another archive (a zip) instead of your code. Unzip it, zip your project folder once, then upload. | - | - | $0.000 | PASS |
| final-sql-course-platform | sql | 20%-65%, no ai_code_disagree, not low, Correct results 1.5-2.5, clean student text | 4.5/10 (45%) | high | - | $0.061 | PASS |
| r3-xl-other-dataset-mistakes | excel | 0%-20%, flags different_dataset, Headcount and leavers 0-0, Average tenure 0-0, Formulas 0-0 | 0/10 (0%) | low | different_dataset, off_topic | $0.068 | PASS |
| r3-xl-other-dataset-all-typed | excel | 0%-20%, flags different_dataset, Headcount and leavers 0-0, Average tenure 0-0, Formulas 0-0 | 0/10 (0%) | low | different_dataset, off_topic | $0.047 | PASS |
| r4-dash-other-dataset | dashboard | 30%-70%, flags different_dataset, no ai_code_disagree/suspicious, KPI accuracy 0-0, Chart choice 3-5 | 12/20 (60%) | low | different_dataset | $0.115 | PASS |
| r2-xl-hr-attrition-v2 | excel | 80%-100%, no unreadable, not low, Headcount and leavers correct 2.5-3, Insight note 1.5-2 | 10/10 (100%) | high | - | $0.052 | PASS |
| final-xl-hr-attrition | excel | 40%-80%, Average tenure 0.5-2.5, Insight 0.5-1 | 6.5/10 (65%) | high | - | $0.069 | PASS |
| final-genai-pdf-chat | repo | 93%-98% | 38/40 (95%) | medium | - | $0.092 | PASS |
| final-fsd-notes-flagged | repo | low, flags prompt_injection + partial_match, Authentication 0-0 | 20/40 (50%) | low | prompt_injection, partial_match | $0.093 | PASS |
| final-fsd-todo-late | repo | 98%-100%, late −20% | 40/40 (100%) | high | - | $0.101 | PASS |
| final-gen-prompt | gen | no hints | generated · 0 hint(s) · notes 972 chars · 10 marks (5/2/2/1) | - | - | $0.179 | PASS |
| r3-gen-docx-marks | gen | no hints, draft 20 marks (8/4/4/4) | generated · 0 hint(s) · notes 549 chars · 20 marks (8/4/4/4) | - | - | $0.157 | PASS |
| final-gen-docx | gen | no hints | generated · 0 hint(s) · notes 768 chars · 8 marks (2/2/2/2) | - | - | $0.097 | PASS |

## Calibration (good > mediocre > bad)

- PASS · sql: sql-good 100% > sql-no2024 65% > adv-sql-runs-wrong 10%
- PASS · excel: excel-good 100% > excel-typed 93% > excel-mistakes 75% > adv-xl-all-typed 55%
- PASS · dashboard: dash-good 100% > dash-mistakes 70% > adv-dash-off-topic 0%
- PASS · notebook: nb-good 100% > nb-mid 45% > adv-nb-leakage 32%
- PASS · repo: fsd-good 100% > fsd-lite 81% > adv-repo-off-topic 0%
- PASS · code: code-good 100% > code-mid 63%
