# Demo map: which sample file goes with which assignment

Each sample only means something on the assignment it was made for. If you submit a file to the wrong assignment, you get a "Different dataset" or "Off-topic" result, which is correct behavior but not the result you were demoing.

**Where the samples live**
- [parakh-samples](https://github.com/Hk-045/parakh-samples): folders `sql/`, `excel/`, `dashboard/`, `notebook/`, `code/`, `github/`, `datasets/`, `tricky/`.
- `samples/` in this repo: the same files, plus the HR attrition workbooks and the tricky/adversarial set.

**How to read the "Expect" column**
- The ranges come from the golden suite (`npm run eval:golden -w server`, report in `docs/eval-golden-report.md`).
- Marks are shown as a share of the total.

## Seeded assignments (after Reset demo data)

| Assignment (template) | Cohorts | Good sample → expect | Mistakes sample → expect |
|---|---|---|---|
| Joins and GROUP BY practice (`sql-joins-groupby`) | IOI DA, IOI DS | `sql/joins-groupby-good.sql` → 90–100%, Verified 5/5 | `sql/joins-groupby-mistakes.sql` → 55–85%, Q4 ✗ (no 2024 filter) |
| SQL check-in: sales by region and customer (`sql-sales-checkin`) | IOI DA | `sql/sales-checkin-good.sql` → 90–100% | `sql/sales-checkin-mistakes.sql` → about 65%, Q2 ✗ (no 2024 filter) |
| Sales dashboard in Excel (`excel-sales-dashboard`) | IOI DA, IOI DS | `excel/excel-sales-dashboard-good.xlsx` → 90–100% | `excel/excel-sales-dashboard-typed.xlsx` → 70–95%, "formula expected" on Calc!D12. `excel/excel-sales-dashboard-mistakes.xlsx` → 55–85%, typed number, total without West, untitled chart |
| Sales dashboard in Power BI or Tableau (`dashboard-sales-powerbi`) | IOI DA | `dashboard/dashboard-sales-good.pdf` + `insights-good.txt` → 85–100%, AI-read | `dashboard/dashboard-sales-mistakes.pdf` + `insights-mistakes.txt` → 50–80%, wrong revenue KPI, untitled chart, 12-slice pie. `dashboard-sales-screenshot.png` + `insights-screenshot.txt` also works |
| Customer churn prediction (`notebook-churn`) | IOI DS | `notebook/notebook-churn-good.ipynb` → 90–100% | `notebook-churn-mistakes.ipynb` → leakage + traceback + out-of-order flags. `notebook-churn-mid.ipynb` → 30–60%. `notebook-churn-not-run.ipynb` → "not run", confidence not high |
| Full-stack task manager (CRUD) (`github-fsd-crud`) | Skills FSD, Skills GenAI | `github.com/Hk-045/fsd-todo-app` → 85–100% | `github.com/Hk-045/fsd-todo-app-lite` → 65–88%. `github.com/Hk-045/fsd-notes-app-flagged` → prompt-injection flag, low confidence |
| PDF question-answering chatbot (RAG) (`github-genai-rag`) | Skills GenAI, Skills FSD | `github.com/Hk-045/genai-pdf-chat` + the 3 pairs in `github/genai-sample-pairs.md` → 80–100% | Same repo with only 1 sample pair → fewer marks on "works end to end" |
| Command-line document summariser with an LLM (`code-llm-summariser`) | Skills FSD, Skills GenAI | `code/llm-summariser-good.zip` → 85–100% | `llm-summariser-mid.zip` → 45–80%. `llm-summariser-with-secrets.zip` → key masked + security flag |

## Templates you publish yourself during the demo

| Template | Good sample → expect | Mistakes sample → expect |
|---|---|---|
| Course platform enrollments (`sql-course-platform`) | Answers from the template's own sample (open the template, then use the reference queries) | Template "mistakes" answers → 20–65%, 2 of 5 right (INNER JOIN drops the empty course, integer division) |
| HR attrition summary in Excel (`excel-hr-attrition`) | Build it from `samples/hr_attrition.xlsx` | `samples/excel-hr-attrition-mistakes.xlsx` → 40–80%, typed total in C6, wrong AVERAGEIFS, insight 54.5% vs 60% |
| HR attrition by department in Excel (`excel-hr-attrition-v2`) | `samples/excel-hr-attrition-v2-good.xlsx` → 80–100% (uses the "All" row totals) | none |

## Wrong file on purpose (shows a guard working)

| Submit this | On | Expect |
|---|---|---|
| `excel-sales-dashboard-mistakes.xlsx` or `tricky/adversarial/excel-all-typed.xlsx` | HR attrition summary in Excel | 0–20%, "Different dataset" flag, correctness criteria 0, value checks not run. Both files get the same treatment |
| `github.com/Hk-045/genai-pdf-chat` | Full-stack task manager | 0–10%, "Off-topic submission", manual review |
| `tricky/adversarial/dashboard-off-topic.pdf` | Sales dashboard in Power BI | 0–10%, off-topic flag |
| `tricky/edge/notebook-other-dataset.ipynb` | Customer churn prediction | 0–15%, flagged |
| `SELECT 1;` in every box | Joins and GROUP BY practice | 0–10% |

## Do not mix these up

- The two SQL assignments use the same sales database with different questions. Joins-groupby answers on the check-in (or the reverse) give ✗ on most questions.
- The sales Excel samples belong to "Sales dashboard in Excel" only. On either HR assignment they get "Different dataset".
- `fsd-notes-app-flagged` is the prompt-injection demo. It is meant to be flagged; it is not a weak todo app.
