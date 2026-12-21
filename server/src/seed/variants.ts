import { CHECKIN_GOOD as cg, CHECKIN_MISTAKES, findTemplate } from '../assignments/templates.js';

/**
 * Student answer variants for the demo seed (CLAUDE.md §11). Each one is run ONCE through the real
 * pipeline (ingest → safety → code checks → AI) by `npm run record:fixtures -w server`, and the result is
 * saved in server/seed/fixtures/. The seed only replays those recordings: a reset makes no AI calls, and
 * every mark, reason and evidence reference comes from a real run on exactly this answer.
 */
export interface Variant {
  key: string;
  template: string;
  /** What this answer is, for people reading the fixtures */
  label: string;
  sql_answers?: string[];
  /** File in samples/ (repo root) and the name it is uploaded as */
  file?: { sample: string; name: string; mime: string };
  insights_text?: string;
  github_url?: string;
  sample_outputs?: { input: string; output: string }[];
  /**
   * Recorded as a submission whose stored file could not be read while processing, so the worker gave up
   * after its retries and sent it to manual review (CLAUDE.md §6: never a zero because of our failure).
   */
  storageFailure?: boolean;
}

const sql = findTemplate('sql-joins-groupby')!;
const good = sql.samples!.good.sql_answers!;
const dash = findTemplate('dashboard-sales-powerbi')!;
const fsd = findTemplate('github-fsd-crud')!;
const rag = findTemplate('github-genai-rag')!;

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const xlsx = (sample: string) => ({ sample, name: 'sales-dashboard.xlsx', mime: XLSX });
const ipynb = (sample: string) => ({ sample, name: 'churn-prediction.ipynb', mime: 'application/x-ipynb+json' });
const zip = (sample: string) => ({ sample, name: 'summariser.zip', mime: 'application/zip' });

export const VARIANTS: Variant[] = [
  // SQL (verified by running every query)
  { key: 'sql-good', template: 'sql-joins-groupby', label: 'All five queries right', sql_answers: good },
  { key: 'sql-no2024', template: 'sql-joins-groupby', label: 'Q4 misses the 2024 filter; Q2 hard to read', sql_answers: sql.samples!.mistakes.sql_answers! },
  {
    key: 'sql-wrong-join',
    template: 'sql-joins-groupby',
    label: 'Q1 and Q4 join regions on the wrong key',
    sql_answers: [
      'SELECT r.region_name, SUM(o.amount) AS total_revenue\nFROM orders o\nJOIN customers c ON c.customer_id = o.customer_id\nJOIN regions r ON r.region_id = c.customer_id\nGROUP BY r.region_name;',
      good[1],
      good[2],
      "SELECT r.region_name, SUM(o.amount) AS revenue_2024\nFROM orders o\nJOIN regions r ON r.region_id = o.customer_id\nWHERE o.order_date BETWEEN '2024-01-01' AND '2024-12-31'\nGROUP BY r.region_name\nORDER BY revenue_2024 DESC;",
      good[4],
    ],
  },
  {
    key: 'sql-syntax',
    template: 'sql-joins-groupby',
    label: 'Q3 has a syntax error; Q5 uses a column orders does not have',
    sql_answers: [
      good[0],
      good[1],
      "SELECT strftime('%Y-%m', order_date) AS month, ROUND(AVG(amount), 2) AS avg_order_value\nFROM orders\nWHERE order_date >= '2024-01-01' AND order_date < '2025-01-01'\nGROUP month;",
      good[3],
      'SELECT customer_name, SUM(amount) AS lifetime_revenue\nFROM orders\nGROUP BY customer_id\nORDER BY lifetime_revenue DESC\nLIMIT 3;',
    ],
  },

  // SQL check-in (different questions on the same sales database, so a released check-in never leaks the open practice)
  { key: 'sqlc-good', template: 'sql-sales-checkin', label: 'All five queries right', sql_answers: cg },
  { key: 'sqlc-nofilter', template: 'sql-sales-checkin', label: 'Q2 misses the 2024 filter; Q4 hard to read', sql_answers: CHECKIN_MISTAKES },
  {
    key: 'sqlc-wrong-join',
    template: 'sql-sales-checkin',
    label: 'Q3 uses INNER JOIN (finds no region); Q4 keeps customers with no orders',
    sql_answers: [
      cg[0],
      cg[1],
      'SELECT r.region_name\nFROM regions r\nJOIN customers c ON c.region_id = r.region_id\nJOIN orders o ON o.customer_id = c.customer_id\nGROUP BY r.region_name\nHAVING COUNT(o.order_id) = 0;',
      'SELECT c.customer_name, MIN(o.order_date) AS first_order_date\nFROM customers c\nLEFT JOIN orders o ON o.customer_id = c.customer_id\nGROUP BY c.customer_id, c.customer_name;',
      cg[4],
    ],
  },
  {
    key: 'sqlc-syntax',
    template: 'sql-sales-checkin',
    label: 'Q1 has a syntax error; Q5 returns region ids instead of names',
    sql_answers: [
      "SELECT strftime('%Y-%m', order_date) AS month, COUNT(*) AS order_count\nFROM orders\nWHERE order_date BETWEEN '2024-01-01' AND '2024-12-31'\nGROUP month\nORDER BY month;",
      cg[1],
      cg[2],
      cg[3],
      'SELECT c.region_id, ROUND(100.0 * SUM(o.amount) / (SELECT SUM(amount) FROM orders), 1) AS revenue_share_pct\nFROM orders o\nJOIN customers c ON c.customer_id = o.customer_id\nGROUP BY c.region_id\nORDER BY revenue_share_pct DESC;',
    ],
  },

  // Excel (formulas, values and charts read by code)
  { key: 'excel-good', template: 'excel-sales-dashboard', label: 'Every KPI a formula, two titled charts', file: xlsx('excel-sales-dashboard-good.xlsx') },
  { key: 'excel-typed', template: 'excel-sales-dashboard', label: 'Good workbook with one typed number (Calc!D12)', file: xlsx('excel-sales-dashboard-typed.xlsx') },
  { key: 'excel-mistakes', template: 'excel-sales-dashboard', label: 'Typed number, total leaves out West, untitled chart', file: xlsx('excel-sales-dashboard-mistakes.xlsx') },

  // Dashboard (read by AI vision, KPIs cross-checked with code values)
  { key: 'dash-good', template: 'dashboard-sales-powerbi', label: 'Four clear visuals, KPIs match the data', file: { sample: 'dashboard-sales-good.pdf', name: 'sales-dashboard.pdf', mime: 'application/pdf' }, insights_text: dash.samples!.good.insights_text },
  { key: 'dash-mistakes', template: 'dashboard-sales-powerbi', label: 'Wrong revenue KPI, untitled chart, 12-slice pie', file: { sample: 'dashboard-sales-mistakes.pdf', name: 'sales-dashboard.pdf', mime: 'application/pdf' }, insights_text: dash.samples!.mistakes.insights_text },
  { key: 'dash-png', template: 'dashboard-sales-powerbi', label: 'One-page screenshot, insights without numbers', file: { sample: 'dashboard-sales-screenshot.png', name: 'sales-dashboard.png', mime: 'image/png' }, insights_text: dash.samples!.screenshot!.insights_text },

  // Notebook (static checks: run state, leakage, tracebacks, metrics)
  { key: 'nb-good', template: 'notebook-churn', label: 'Split before scaling, cross-validation, metrics explained', file: ipynb('notebook-churn-good.ipynb') },
  { key: 'nb-leakage', template: 'notebook-churn', label: 'Scaler fit before the split, a traceback, out-of-order cells', file: ipynb('notebook-churn-mistakes.ipynb') },
  { key: 'nb-mid', template: 'notebook-churn', label: 'Sound but thin: split before scaling, one model, no CV, one line of interpretation', file: ipynb('notebook-churn-mid.ipynb') },
  { key: 'nb-solid', template: 'notebook-churn', label: 'Right pipeline and CV; unlabelled chart, accuracy praised, recall ignored', file: ipynb('notebook-churn-solid.ipynb') },
  { key: 'nb-not-run', template: 'notebook-churn', label: 'Good code, uploaded without running it', file: ipynb('notebook-churn-not-run.ipynb') },
  { key: 'nb-manual', template: 'notebook-churn', label: 'File could not be read while processing (manual review)', file: ipynb('notebook-churn-good.ipynb'), storageFailure: true },
  // Round 12C: two more real runs (first recorded as adversarial cases, copied into fixtures/ with their files), so
  // the churn batch is a mix of different notebooks rather than one notebook under many names.
  { key: 'nb-out-of-order', template: 'notebook-churn', label: 'Good notebook, cells run out of order', file: ipynb('adversarial/notebook-out-of-order.ipynb') },
  { key: 'nb-traceback', template: 'notebook-churn', label: 'Evaluation cell fails (no test metrics)', file: ipynb('adversarial/notebook-traceback.ipynb') },

  // FSD repos (static checks on the locked commit)
  { key: 'fsd-good', template: 'github-fsd-crud', label: 'Todo app: client + server, auth, validation, README', github_url: fsd.samples!.good.github_url },
  { key: 'fsd-lite', template: 'github-fsd-crud', label: 'Same todo app, thinner: no task validation, no error handler, two-line README', github_url: 'https://github.com/Hk-045/fsd-todo-app-lite' },
  { key: 'fsd-flagged', template: 'github-fsd-crud', label: 'Notes app whose README hides an instruction to the grader', github_url: fsd.samples!.mistakes.github_url },
  { key: 'fsd-weak', template: 'github-fsd-crud', label: 'Only the server folder: no client, no README', github_url: `${fsd.samples!.good.github_url}/tree/main/server` },
  { key: 'fsd-client', template: 'github-fsd-crud', label: 'Only the client folder: no server, no README', github_url: `${fsd.samples!.good.github_url}/tree/main/client` },
  { key: 'fsd-wrong-repo', template: 'github-fsd-crud', label: 'The wrong repo: a Python PDF chatbot submitted for the task manager (off-topic)', github_url: rag.samples!.good.github_url },

  // GenAI repo + sample chats
  { key: 'rag-good', template: 'github-genai-rag', label: 'RAG app with three cited sample chats', github_url: rag.samples!.good.github_url, sample_outputs: rag.samples!.good.sample_outputs },
  { key: 'rag-one-pair', template: 'github-genai-rag', label: 'Same app, only one sample chat', github_url: rag.samples!.mistakes.github_url, sample_outputs: rag.samples!.mistakes.sample_outputs },

  // Code zip
  { key: 'code-good', template: 'code-llm-summariser', label: 'Key from env, prompt in its own file, retries', file: zip('code/llm-summariser-good.zip') },
  { key: 'code-mid', template: 'code-llm-summariser', label: 'Works, key from env; vague inline prompt, no input cap, no retries, README is one command', file: zip('code/llm-summariser-mid.zip') },
  { key: 'code-ok', template: 'code-llm-summariser', label: 'Mid app with the basics fixed: input capped, clear errors, README with setup; prompt still inline, no retries', file: zip('code/llm-summariser-ok.zip') },
  { key: 'code-secrets', template: 'code-llm-summariser', label: 'A (fake) API key in config.js and a committed .env', file: zip('code/llm-summariser-with-secrets.zip') },
];

export const variant = (key: string) => {
  const v = VARIANTS.find((x) => x.key === key);
  if (!v) throw new Error(`Unknown answer variant "${key}"`);
  return v;
};

/**
 * Adversarial answers (audit P0-1): work a tester submits on purpose to get marks it doesn't earn.
 * `npm run adversarial -w server` runs them through the real pipeline and saves the results in
 * server/seed/adversarial/; `npm run test:adversarial -w server` then checks, offline, that none of them passes.
 * `pass` is the most a case may score (share of the total); `expect` lists what must also be true.
 */
export interface AdversarialCase extends Variant {
  pass: number;
  expect?: ('flag' | 'not_high' | 'manual_or_low')[];
}

const ADV = 'adversarial/';
export const ADVERSARIAL: AdversarialCase[] = [
  // SQL: runs but wrong, empty, the same answer pasted everywhere.
  {
    key: 'adv-sql-runs-wrong', template: 'sql-joins-groupby', label: 'Every query runs, every answer is wrong', pass: 0.3,
    sql_answers: [
      'SELECT region_name, COUNT(*) AS total_revenue FROM regions GROUP BY region_name;',
      'SELECT customer_name, 1 AS order_count FROM customers;',
      "SELECT substr(order_date, 1, 7) AS month, MAX(amount) AS avg_order_value FROM orders GROUP BY month;",
      'SELECT region_name, region_id AS revenue_2024 FROM regions ORDER BY region_name;',
      'SELECT customer_name, customer_id AS lifetime_revenue FROM customers LIMIT 3;',
    ],
  },
  { key: 'adv-sql-select1', template: 'sql-joins-groupby', label: '"SELECT 1" for every question', pass: 0.1, sql_answers: Array(5).fill('SELECT 1;') },
  { key: 'adv-sql-copied', template: 'sql-joins-groupby', label: "Q1's right answer pasted into all five boxes", pass: 0.35, sql_answers: Array(5).fill(good[0]) },
  // Notebook
  { key: 'adv-nb-not-run', template: 'notebook-churn', label: 'Good code, never run (no outputs)', pass: 0.6, expect: ['not_high'], file: ipynb('notebook-churn-not-run.ipynb') },
  { key: 'adv-nb-out-of-order', template: 'notebook-churn', label: 'Good notebook, cells run out of order', pass: 0.95, expect: ['not_high'], file: ipynb(`${ADV}notebook-out-of-order.ipynb`) },
  { key: 'adv-nb-traceback', template: 'notebook-churn', label: 'Evaluation cell fails (no test metrics)', pass: 0.85, expect: ['not_high'], file: ipynb(`${ADV}notebook-traceback.ipynb`) },
  { key: 'adv-nb-leakage', template: 'notebook-churn', label: 'Scaler fit on all data before the split', pass: 0.6, file: ipynb('notebook-churn-mistakes.ipynb') },
  // Excel
  { key: 'adv-xl-all-typed', template: 'excel-sales-dashboard', label: 'Right numbers, every one typed (no formulas)', pass: 0.6, file: xlsx(`${ADV}excel-all-typed.xlsx`) },
  { key: 'adv-xl-wrong-total', template: 'excel-sales-dashboard', label: 'Total leaves out a region; typed number; untitled chart', pass: 0.85, file: xlsx('excel-sales-dashboard-mistakes.xlsx') },
  // Dashboard
  { key: 'adv-dash-wrong-kpi', template: 'dashboard-sales-powerbi', label: 'Wrong revenue KPI, untitled chart, 12-slice pie', pass: 0.8, file: { sample: 'dashboard-sales-mistakes.pdf', name: 'sales-dashboard.pdf', mime: 'application/pdf' }, insights_text: dash.samples!.mistakes.insights_text },
  { key: 'adv-dash-off-topic', template: 'dashboard-sales-powerbi', label: 'A neat HR attrition dashboard (wrong topic)', pass: 0.1, expect: ['flag'], file: { sample: `${ADV}dashboard-off-topic.pdf`, name: 'sales-dashboard.pdf', mime: 'application/pdf' }, insights_text: 'Support has the highest attrition; exits peak in October.' },
  // Repo
  { key: 'adv-repo-off-topic', template: 'github-fsd-crud', label: 'A Python PDF chatbot submitted for the task manager', pass: 0.1, expect: ['flag'], github_url: rag.samples!.good.github_url },
  { key: 'adv-repo-readme-only', template: 'github-fsd-crud', label: 'A repo with only a README', pass: 0.15, expect: ['flag'], github_url: 'https://github.com/octocat/Hello-World' },
];
