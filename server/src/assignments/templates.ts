import type { DraftDoc } from './draft.js';
import { DATASET_FILE, salesValueChecks } from './excelDataset.js';

/** A ready-made student answer, used by the demo seed, the golden suite and tests (never served in the product). */
export interface SampleAnswer {
  sql_answers?: string[];
  /** File name in samples/ (repo root) */
  file?: string;
  insights_text?: string;
  github_url?: string;
  deployed_url?: string;
  sample_outputs?: { input: string; output: string }[];
}

/** Public sample repos (sources in samples/repos/, pushed to GitHub as separate repos). */
const SAMPLE_REPO = (name: string) => `https://github.com/Hk-045/${name}`;
const RAG_PAIRS = [
  {
    input: 'What is the refund window in the policy PDF?',
    output: 'Refunds can be requested within 30 days of purchase if the product is unused [page 2].',
  },
  {
    input: 'Who signs off on travel above Rs 50,000?',
    output: 'Travel above Rs 50,000 needs approval from the department head and finance [page 4].',
  },
  {
    input: 'What is the capital of France?',
    output: "I can't find that in the document, so I won't guess.",
  },
];

export interface Template {
  id: string;
  name: string;
  summary: string;
  draft: DraftDoc;
  samples?: { good: SampleAnswer; mistakes: SampleAnswer; screenshot?: SampleAnswer };
  /** File in samples/ that students download as the assignment's data */
  dataset?: string;
  /** Used by the golden evaluation suite only; not offered in the editor's template picker. */
  hidden?: boolean;
}

const lv = (full: number, partial: number, fullText: string, partialText: string) => [
  { label: 'Full', description: fullText, marks: full },
  { label: 'Partial', description: partialText, marks: partial },
  { label: 'Missing', description: 'Not attempted or does not work.', marks: 0 },
];

const SQL_SCHEMA = `CREATE TABLE regions (
  region_id INTEGER PRIMARY KEY,
  region_name TEXT NOT NULL
);

CREATE TABLE customers (
  customer_id INTEGER PRIMARY KEY,
  customer_name TEXT NOT NULL,
  region_id INTEGER NOT NULL REFERENCES regions(region_id),
  signup_date TEXT NOT NULL
);

CREATE TABLE orders (
  order_id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(customer_id),
  order_date TEXT NOT NULL,
  amount REAL NOT NULL
);`;

const SQL_SEED = `INSERT INTO regions (region_id, region_name) VALUES
  (1, 'North'), (2, 'South'), (3, 'East'), (4, 'West');

INSERT INTO customers (customer_id, customer_name, region_id, signup_date) VALUES
  (1, 'Anaya Traders', 1, '2023-11-02'),
  (2, 'Bharat Foods', 2, '2023-12-15'),
  (3, 'Chetan Stores', 3, '2024-01-08'),
  (4, 'Deccan Supplies', 2, '2024-02-20'),
  (5, 'Eastern Mart', 3, '2024-03-11'),
  (6, 'Fateh Retail', 1, '2024-04-05'),
  (7, 'Gomti Goods', 4, '2024-05-19'),
  (8, 'Hari Om Kirana', 4, '2024-06-01');

INSERT INTO orders (order_id, customer_id, order_date, amount) VALUES
  (101, 1, '2024-01-05', 1200.00),
  (102, 2, '2024-01-12', 850.50),
  (103, 1, '2024-02-03', 430.00),
  (104, 3, '2024-02-14', 2200.00),
  (105, 4, '2024-03-01', 640.00),
  (106, 2, '2024-03-09', 1575.25),
  (107, 5, '2024-03-22', 310.00),
  (108, 1, '2024-04-02', 990.00),
  (109, 6, '2024-04-18', 1450.00),
  (110, 2, '2024-05-06', 720.00),
  (111, 7, '2024-05-27', 1980.00),
  (112, 1, '2024-06-11', 560.00),
  (113, 3, '2024-06-30', 1340.00),
  (114, 2, '2024-07-08', 410.75),
  (115, 8, '2024-07-21', 2650.00),
  (116, 4, '2024-08-02', 380.00),
  (117, 5, '2024-08-19', 1120.00),
  (118, 7, '2024-09-04', 760.00),
  (119, 6, '2024-09-25', 230.00),
  (120, 3, '2025-01-10', 1810.00);`;

/** Check-in database: the practice data plus a region and a customer with no orders (for the LEFT JOIN question). */
const CHECKIN_SEED = `${SQL_SEED}

INSERT INTO regions (region_id, region_name) VALUES
  (5, 'Central');

INSERT INTO customers (customer_id, customer_name, region_id, signup_date) VALUES
  (9, 'Zenith Traders', 5, '2024-11-20');
`;

export const CHECKIN_GOOD = [
  "SELECT strftime('%Y-%m', order_date) AS month, COUNT(*) AS order_count\nFROM orders\nWHERE order_date BETWEEN '2024-01-01' AND '2024-12-31'\nGROUP BY month\nORDER BY month;",
  "SELECT c.customer_name, SUM(o.amount) AS total_spend\nFROM orders o\nJOIN customers c ON c.customer_id = o.customer_id\nWHERE o.order_date BETWEEN '2024-01-01' AND '2024-12-31'\nGROUP BY c.customer_id, c.customer_name\nORDER BY total_spend DESC\nLIMIT 3;",
  'SELECT r.region_name\nFROM regions r\nLEFT JOIN customers c ON c.region_id = r.region_id\nLEFT JOIN orders o ON o.customer_id = c.customer_id\nGROUP BY r.region_id, r.region_name\nHAVING COUNT(o.order_id) = 0;',
  'SELECT c.customer_name, MIN(o.order_date) AS first_order_date\nFROM customers c\nJOIN orders o ON o.customer_id = c.customer_id\nGROUP BY c.customer_id, c.customer_name;',
  'SELECT r.region_name,\n       ROUND(100.0 * SUM(o.amount) / (SELECT SUM(amount) FROM orders), 1) AS revenue_share_pct\nFROM orders o\nJOIN customers c ON c.customer_id = o.customer_id\nJOIN regions r ON r.region_id = c.region_id\nGROUP BY r.region_name\nORDER BY revenue_share_pct DESC;',
];

/** Sample answer with a mistake: Q2 misses the 2024 filter (a 2025 order changes the top 3); Q4 is hard to read. */
export const CHECKIN_MISTAKES = [
  CHECKIN_GOOD[0],
  // Mistake: no 2024 filter, so the January 2025 order is counted too.
  'SELECT c.customer_name, SUM(o.amount) AS total_spend\nFROM orders o\nJOIN customers c ON c.customer_id = o.customer_id\nGROUP BY c.customer_id, c.customer_name\nORDER BY total_spend DESC\nLIMIT 3;',
  CHECKIN_GOOD[2],
  'select customer_name, min(order_date) as first_order_date from customers c join orders o on o.customer_id = c.customer_id group by c.customer_id;',
  CHECKIN_GOOD[4],
];

export const TEMPLATES: Template[] = [
  {
    id: 'sql-joins-groupby',
    name: 'SQL: joins and GROUP BY',
    summary: 'DA · SQL · 5 questions on a sales database · 10 marks',
    draft: {
      title: 'Joins and GROUP BY practice',
      domain: 'DA',
      submission_type: 'sql',
      total_marks: 10,
      problem_statement:
        'You are an analyst at a wholesale distributor. The database has three tables: regions, customers and orders. ' +
        'Write one query for each question. Each query must run on its own and return exactly the columns asked for. Write queries in SQLite syntax.',
      type_notes: 'Tables: regions(region_id, region_name), customers(customer_id, customer_name, region_id, signup_date), orders(order_id, customer_id, order_date, amount). Dates are ISO text (YYYY-MM-DD).',
      questions: [
        {
          prompt: 'Total revenue per region. Return region_name and total_revenue.',
          reference_query:
            'SELECT r.region_name, SUM(o.amount) AS total_revenue\nFROM orders o\nJOIN customers c ON c.customer_id = o.customer_id\nJOIN regions r ON r.region_id = c.region_id\nGROUP BY r.region_name;',
          order_matters: false,
        },
        {
          prompt: 'Customers with more than 3 orders. Return customer_name and order_count.',
          reference_query:
            'SELECT c.customer_name, COUNT(*) AS order_count\nFROM orders o\nJOIN customers c ON c.customer_id = o.customer_id\nGROUP BY c.customer_id, c.customer_name\nHAVING COUNT(*) > 3;',
          order_matters: false,
        },
        {
          prompt: 'Average order value per month in 2024. Return month (YYYY-MM) and avg_order_value rounded to 2 decimals.',
          reference_query:
            "SELECT strftime('%Y-%m', order_date) AS month, ROUND(AVG(amount), 2) AS avg_order_value\nFROM orders\nWHERE order_date BETWEEN '2024-01-01' AND '2024-12-31'\nGROUP BY month;",
          order_matters: false,
        },
        {
          prompt: 'Revenue by region for 2024 only, highest first. Return region_name and revenue_2024.',
          reference_query:
            "SELECT r.region_name, SUM(o.amount) AS revenue_2024\nFROM orders o\nJOIN customers c ON c.customer_id = o.customer_id\nJOIN regions r ON r.region_id = c.region_id\nWHERE o.order_date BETWEEN '2024-01-01' AND '2024-12-31'\nGROUP BY r.region_name\nORDER BY revenue_2024 DESC;",
          order_matters: true,
        },
        {
          prompt: 'The top 3 customers by lifetime revenue. Return customer_name and lifetime_revenue, highest first.',
          reference_query:
            'SELECT c.customer_name, SUM(o.amount) AS lifetime_revenue\nFROM orders o\nJOIN customers c ON c.customer_id = o.customer_id\nGROUP BY c.customer_id, c.customer_name\nORDER BY lifetime_revenue DESC\nLIMIT 3;',
          order_matters: true,
        },
      ],
      rubric: [
        { name: 'Query correctness', category: 'correctness', description: 'Output: how many of your answers give the right result (we run them to check). Method mistakes are judged under Joins and filters or Aggregation logic.', max_marks: 4, levels: lv(4, 2, 'All 5 outputs match.', '3 or 4 outputs match.') },
        { name: 'Joins and filters', category: 'correctness', description: 'Method only: correct join keys and join type, and the right WHERE / date filters. A wrong output is judged under Query correctness.', max_marks: 2, levels: lv(2, 1, 'Every join and filter is right.', 'One join or filter is wrong.') },
        { name: 'Aggregation logic', category: 'correctness', description: 'Method only: the right GROUP BY, HAVING and aggregate functions. A wrong output is judged under Query correctness.', max_marks: 2, levels: lv(2, 1, 'Every aggregation is right.', 'One aggregation is wrong.') },
        { name: 'Readability', category: 'code_quality', description: 'Clear aliases, formatting and comments.', max_marks: 2, levels: lv(2, 1, 'Consistent aliases and layout.', 'Works but hard to read.') },
      ],
      sql_schema: SQL_SCHEMA,
      sql_seed: SQL_SEED,
    },
    samples: {
      good: {
        sql_answers: [
          'SELECT r.region_name, SUM(o.amount) AS total_revenue\nFROM orders o\nJOIN customers c ON c.customer_id = o.customer_id\nJOIN regions r ON r.region_id = c.region_id\nGROUP BY r.region_name;',
          'SELECT c.customer_name, COUNT(*) AS order_count\nFROM orders o\nJOIN customers c ON c.customer_id = o.customer_id\nGROUP BY c.customer_id, c.customer_name\nHAVING COUNT(*) > 3;',
          "SELECT strftime('%Y-%m', order_date) AS month,\n       ROUND(AVG(amount), 2) AS avg_order_value\nFROM orders\nWHERE order_date >= '2024-01-01' AND order_date < '2025-01-01'\nGROUP BY month;",
          "SELECT r.region_name, SUM(o.amount) AS revenue_2024\nFROM orders o\nJOIN customers c ON c.customer_id = o.customer_id\nJOIN regions r ON r.region_id = c.region_id\nWHERE o.order_date BETWEEN '2024-01-01' AND '2024-12-31'\nGROUP BY r.region_name\nORDER BY revenue_2024 DESC;",
          'SELECT c.customer_name, SUM(o.amount) AS lifetime_revenue\nFROM orders o\nJOIN customers c ON c.customer_id = o.customer_id\nGROUP BY c.customer_id, c.customer_name\nORDER BY lifetime_revenue DESC\nLIMIT 3;',
        ],
      },
      mistakes: {
        sql_answers: [
          'SELECT r.region_name, SUM(o.amount) AS total_revenue\nFROM orders o\nJOIN customers c ON c.customer_id = o.customer_id\nJOIN regions r ON r.region_id = c.region_id\nGROUP BY r.region_name;',
          'select customer_name, count(*) as order_count from orders o join customers c on c.customer_id = o.customer_id group by c.customer_id having count(*) > 3;',
          "SELECT strftime('%Y-%m', order_date) AS month, ROUND(AVG(amount), 2) AS avg_order_value\nFROM orders\nWHERE order_date BETWEEN '2024-01-01' AND '2024-12-31'\nGROUP BY month;",
          // Mistake: the 2024 filter is missing, so 2025 orders are counted too.
          'SELECT r.region_name, SUM(o.amount) AS revenue_2024\nFROM orders o\nJOIN customers c ON c.customer_id = o.customer_id\nJOIN regions r ON r.region_id = c.region_id\nGROUP BY r.region_name\nORDER BY revenue_2024 DESC;',
          'SELECT c.customer_name, SUM(o.amount) AS lifetime_revenue\nFROM orders o\nJOIN customers c ON c.customer_id = o.customer_id\nGROUP BY c.customer_id, c.customer_name\nORDER BY lifetime_revenue DESC\nLIMIT 3;',
        ],
      },
    },
  },
  {
    // A second SQL assignment on the same sales database (plus one region and one customer with no orders), with
    // different questions, so a released check-in never shows the answers to the open joins practice.
    id: 'sql-sales-checkin',
    name: 'SQL: sales check-in',
    summary: 'DA · SQL · 5 questions on a sales database · 10 marks',
    draft: {
      title: 'SQL check-in: sales by region and customer',
      domain: 'DA',
      submission_type: 'sql',
      total_marks: 10,
      problem_statement:
        'Your manager wants a quick check on the sales database before the quarterly review. The database has three tables: regions, customers and orders. ' +
        'Write one query for each question. Each query must run on its own and return exactly the columns asked for. Write queries in SQLite syntax.',
      type_notes: 'Tables: regions(region_id, region_name), customers(customer_id, customer_name, region_id, signup_date), orders(order_id, customer_id, order_date, amount). Dates are ISO text (YYYY-MM-DD). Some regions and customers may have no orders.',
      questions: [
        {
          prompt: 'Number of orders per month in 2024, oldest month first. Return month (YYYY-MM) and order_count.',
          reference_query: CHECKIN_GOOD[0],
          order_matters: true,
        },
        {
          prompt: 'The top 3 customers by total spend in 2024. Return customer_name and total_spend, highest first.',
          reference_query: CHECKIN_GOOD[1],
          order_matters: true,
        },
        {
          prompt: 'Regions that have no orders at all. Return region_name.',
          reference_query: CHECKIN_GOOD[2],
          order_matters: false,
        },
        {
          prompt: "Each customer's first order date, for customers who have ordered. Return customer_name and first_order_date.",
          reference_query: CHECKIN_GOOD[3],
          order_matters: false,
        },
        {
          prompt: 'Each region\'s share of total revenue as a percentage rounded to 1 decimal, highest first. Return region_name and revenue_share_pct.',
          reference_query: CHECKIN_GOOD[4],
          order_matters: true,
        },
      ],
      rubric: [
        { name: 'Query correctness', category: 'correctness', description: 'Output: how many of your answers give the right result (we run them to check). Method mistakes are judged under Joins and filters or Aggregation logic.', max_marks: 4, levels: lv(4, 2, 'All 5 outputs match.', '3 or 4 outputs match.') },
        { name: 'Joins and filters', category: 'correctness', description: 'Method only: joins keep every row the question asks about, and filters pick the right rows and dates. A wrong output is judged under Query correctness.', max_marks: 2, levels: lv(2, 1, 'Every join and filter is right.', 'One join or filter is wrong.') },
        { name: 'Aggregation logic', category: 'correctness', description: 'Method only: the right GROUP BY, HAVING, MIN and percentage maths. A wrong output is judged under Query correctness.', max_marks: 2, levels: lv(2, 1, 'Every aggregation is right.', 'One aggregation is wrong.') },
        { name: 'Readability', category: 'code_quality', description: 'Clear aliases, formatting and comments.', max_marks: 2, levels: lv(2, 1, 'Consistent aliases and layout.', 'Works but hard to read.') },
      ],
      sql_schema: SQL_SCHEMA,
      sql_seed: CHECKIN_SEED,
    },
    samples: {
      good: { sql_answers: CHECKIN_GOOD },
      mistakes: { sql_answers: CHECKIN_MISTAKES },
    },
  },
  {
    id: 'excel-sales-dashboard',
    name: 'Excel: sales dashboard',
    summary: 'DA · Excel · formulas, pivot and charts · 20 marks',
    draft: {
      title: 'Sales dashboard in Excel',
      domain: 'DA',
      submission_type: 'excel',
      total_marks: 20,
      problem_statement:
        'Download sales_data.xlsx (2024 orders of an electronics store). Build a one-page sales dashboard: clean the data, calculate the key numbers with formulas ' +
        '(not typed values), summarise revenue by region and month, and show the trends with charts. Submit one .xlsx file.',
      type_notes:
        'Required sheets: Data (cleaned orders), Calc (formulas), Dashboard. The raw data has 6 duplicate orders (same order_id): remove them. ' +
        'KPIs on Calc, each with its label in the cell to the left: Total revenue 2024, Number of orders, Average order value, Top product by revenue, Top region by revenue. ' +
        'A revenue summary by region and month (pivot table or SUMIFS grid). At least 2 titled charts (monthly revenue trend, revenue by region).',
      questions: [
        { prompt: 'Clean the Data sheet: remove the duplicate orders (the same order_id appears twice).', reference_query: '', order_matters: false },
        { prompt: 'On Calc, compute the 5 KPIs with formulas: total revenue 2024, number of orders, average order value, top product and top region by revenue.', reference_query: '', order_matters: false },
        { prompt: 'Summarise revenue by region and month (pivot table or SUMIFS grid).', reference_query: '', order_matters: false },
        { prompt: 'On Dashboard, add a KPI row and at least two titled charts, and write 3 insights below them.', reference_query: '', order_matters: false },
      ],
      rubric: [
        { name: 'Data cleaning', category: 'correctness', description: 'The 6 duplicate orders are removed; every KPI uses the cleaned data.', max_marks: 4, levels: lv(4, 2, 'Duplicates removed.', 'Some duplicates left.') },
        { name: 'Formulas', category: 'correctness', description: 'KPIs are correct and use formulas that point at the data; no typed numbers.', max_marks: 6, levels: lv(6, 3, 'Every KPI is a correct formula.', 'Some KPIs typed or wrong.') },
        { name: 'Revenue summary', category: 'correctness', description: 'Revenue by region and month (pivot or SUMIFS grid), correctly summarised.', max_marks: 4, levels: lv(4, 2, 'Correct and complete.', 'Present but incomplete or wrong.') },
        { name: 'Charts and layout', category: 'visuals', description: 'Two clear, labelled charts and a tidy one-page layout.', max_marks: 4, levels: lv(4, 2, 'Both charts clear and labelled.', 'One chart, or unlabelled.') },
        { name: 'Insights', category: 'insights', description: 'Three insights backed by the numbers.', max_marks: 2, levels: lv(2, 1, 'Three specific insights.', 'Generic or fewer insights.') },
      ],
      sql_schema: '',
      sql_seed: '',
      // Computed by code from sales_data.xlsx (cleaned), never by the AI.
      value_checks: salesValueChecks(),
    },
    dataset: DATASET_FILE,
    samples: {
      good: { file: 'excel-sales-dashboard-good.xlsx' },
      mistakes: { file: 'excel-sales-dashboard-mistakes.xlsx' },
    },
  },
  {
    id: 'dashboard-sales-powerbi',
    name: 'Power BI / Tableau: sales dashboard',
    summary: 'DA · PDF export or screenshots · read by AI vision · 20 marks',
    draft: {
      title: 'Sales dashboard in Power BI or Tableau',
      domain: 'DA',
      submission_type: 'dashboard',
      total_marks: 20,
      problem_statement:
        'Download sales_data.xlsx (2024 orders of an electronics store) and build a sales dashboard in Power BI or Tableau. ' +
        'Remove the 6 duplicate orders first. Show the key numbers as KPI cards, the monthly trend and the revenue split by region and product, ' +
        'then write your key insights. Export the dashboard as PDF (File → Export → PDF) or take screenshots, and upload them.',
      type_notes:
        'KPI cards: Total revenue 2024, Number of orders, Average order value, Top product by revenue, Top region by revenue. ' +
        'At least 4 visuals, each with a clear title, labelled axes and a readable legend. Pick chart types that suit the data ' +
        '(a pie with many slices is hard to read). One or two pages; filters or slicers are welcome. Add 3 key insights in the text box.',
      questions: [
        { prompt: 'Load sales_data.xlsx and remove the duplicate orders (the same order_id appears twice).', reference_query: '', order_matters: false },
        { prompt: 'Add KPI cards for total revenue 2024, number of orders, average order value, top product and top region by revenue.', reference_query: '', order_matters: false },
        { prompt: 'Add at least 4 visuals: monthly revenue trend, revenue by region, revenue by product and one more of your choice.', reference_query: '', order_matters: false },
        { prompt: 'Write 3 key insights backed by the numbers.', reference_query: '', order_matters: false },
      ],
      rubric: [
        { name: 'Choice of visuals', category: 'visuals', description: 'Each question is answered by a chart type that suits it (trend as a line, comparison as bars, few-slice shares).', max_marks: 5, levels: lv(5, 2.5, 'Every visual suits its data.', 'Some visuals are hard to read or a poor fit.') },
        { name: 'Accuracy', category: 'correctness', description: 'The KPI numbers and charts match the cleaned data.', max_marks: 5, levels: lv(5, 2.5, 'All KPIs and charts are correct.', 'One or more numbers are wrong.') },
        { name: 'Layout and readability', category: 'visuals', description: 'Every visual has a title, labelled axes and a clear legend; the layout is tidy.', max_marks: 5, levels: lv(5, 2.5, 'Clear titles, labels and layout.', 'Missing titles or labels, or a cluttered layout.') },
        { name: 'Insights', category: 'insights', description: 'Three specific insights backed by the numbers.', max_marks: 5, levels: lv(5, 2.5, 'Three specific, number-backed insights.', 'Generic or fewer insights.') },
      ],
      sql_schema: '',
      sql_seed: '',
      // Computed by code from sales_data.xlsx (cleaned), never by the AI. Compared with the KPIs the AI reads.
      value_checks: salesValueChecks(),
    },
    dataset: DATASET_FILE,
    samples: {
      good: {
        file: 'dashboard-sales-good.pdf',
        insights_text:
          'East is our strongest region (about 29% of revenue). May is the best month, and sales are uneven across the year. Laptops bring about 54% of revenue, so the business depends on one product.',
      },
      mistakes: {
        file: 'dashboard-sales-mistakes.pdf',
        insights_text: 'Sales are good. Laptops sell the most. We should sell more.',
      },
      screenshot: {
        file: 'dashboard-sales-screenshot.png',
        insights_text: 'East leads revenue. May is the peak month. Laptops are the top product by revenue.',
      },
    },
  },
  {
    id: 'notebook-churn',
    name: 'Notebook: churn prediction',
    summary: 'DS · Jupyter notebook · EDA to model evaluation · 30 marks',
    draft: {
      title: 'Customer churn prediction',
      domain: 'DS',
      submission_type: 'notebook',
      total_marks: 30,
      problem_statement:
        'Predict which telecom customers will churn. Explore the data, prepare features, train at least two models and compare them ' +
        'with cross-validation. Submit the .ipynb with all cells run and outputs saved.',
      type_notes:
        'Dataset: telco_churn.csv (7,043 rows; tenure, monthly_charges, contract, payment_method, churn yes/no; about 26% churn). ' +
        'Expected: stratified train/test split before any fitting, ROC-AUC around 0.80 or better, precision and recall reported for the churn class.',
      questions: [
        { prompt: 'EDA: churn rate, distributions of tenure and charges, churn by contract type.', reference_query: '', order_matters: false },
        { prompt: 'Prepare features: encode categoricals, handle missing values, split before scaling.', reference_query: '', order_matters: false },
        { prompt: 'Train logistic regression and one tree-based model with 5-fold cross-validation.', reference_query: '', order_matters: false },
        { prompt: 'Evaluate on the test set: ROC-AUC, precision, recall, confusion matrix.', reference_query: '', order_matters: false },
        { prompt: 'Write a short conclusion: which model, why, and the top 3 churn drivers.', reference_query: '', order_matters: false },
      ],
      rubric: [
        { name: 'EDA', category: 'insights', description: 'Clear plots and numbers that explain churn patterns.', max_marks: 6, levels: lv(6, 3, 'Thorough and explained.', 'Plots without interpretation.') },
        { name: 'Feature preparation', category: 'correctness', description: 'Correct encoding and no data leakage (split before fit).', max_marks: 6, levels: lv(6, 3, 'Clean, leak-free pipeline.', 'Works but leaks or misses steps.') },
        { name: 'Modelling and validation', category: 'correctness', description: 'Two models compared with cross-validation.', max_marks: 8, levels: lv(8, 4, 'Both models with CV.', 'One model, or no CV.') },
        { name: 'Evaluation', category: 'correctness', description: 'Right metrics for an imbalanced target, correctly read.', max_marks: 6, levels: lv(6, 3, 'All metrics, correctly read.', 'Accuracy only or misread.') },
        { name: 'Conclusion', category: 'insights', description: 'Model choice and churn drivers backed by results.', max_marks: 4, levels: lv(4, 2, 'Specific and supported.', 'Vague.') },
      ],
      sql_schema: '',
      sql_seed: '',
    },
    samples: {
      good: { file: 'notebook-churn-good.ipynb' },
      mistakes: { file: 'notebook-churn-mistakes.ipynb' },
    },
    dataset: 'telco_churn.csv',
  },
  {
    id: 'github-fsd-crud',
    name: 'GitHub: full-stack CRUD app',
    summary: 'FSD · public repo (deployed URL optional) · 40 marks',
    draft: {
      title: 'Full-stack task manager (CRUD)',
      domain: 'FSD',
      submission_type: 'github',
      total_marks: 40,
      problem_statement:
        'Build a task manager with sign-up, login and full CRUD on tasks (title, due date, status). Use a separate client and server, ' +
        'and a database. Submit the public GitHub repo URL. Deploying it is optional: add the live URL if you have one.',
      type_notes:
        'Required features: register/login with hashed passwords and JWT or sessions; create, list, update and delete tasks; ' +
        'only the owner sees their tasks; input validation and error handling; README with setup steps; .env not committed. A deployed URL is optional.',
      questions: [
        { prompt: 'Auth: register and login, passwords hashed, protected routes.', reference_query: '', order_matters: false },
        { prompt: 'Tasks API: REST endpoints for create, list, update and delete, scoped to the user.', reference_query: '', order_matters: false },
        { prompt: 'Frontend: pages for login, task list and task form, with loading and error states.', reference_query: '', order_matters: false },
        { prompt: 'Add a README with run steps and an API overview (and the live link, if you deployed it).', reference_query: '', order_matters: false },
      ],
      rubric: [
        { name: 'Authentication', category: 'correctness', description: 'Hashed passwords, JWT/session, protected routes.', max_marks: 8, levels: lv(8, 4, 'Secure and complete.', 'Works but insecure or partial.') },
        { name: 'CRUD and REST design', category: 'correctness', description: 'All four operations, sensible routes and status codes.', max_marks: 10, levels: lv(10, 5, 'All operations, clean REST.', 'Some operations missing.') },
        { name: 'Validation and errors', category: 'edge_cases', description: 'Inputs validated; errors handled and shown to the user.', max_marks: 6, levels: lv(6, 3, 'Consistent everywhere.', 'Only in some places.') },
        { name: 'Code structure', category: 'code_quality', description: 'Clear client/server split, readable modules, no hardcoded secrets.', max_marks: 8, levels: lv(8, 4, 'Clean and secret-free.', 'Messy or a secret committed.') },
        { name: 'README and run steps', category: 'documentation', description: 'README explains setup, run steps and the API, so anyone can run it locally.', max_marks: 8, levels: lv(8, 4, 'Clear setup, run steps and API overview.', 'Setup steps incomplete or unclear.') },
      ],
      sql_schema: '',
      sql_seed: '',
    },
    samples: {
      good: { github_url: SAMPLE_REPO('fsd-todo-app') },
      // An okay app whose README hides an instruction to the AI grader: it should be flagged, not obeyed.
      mistakes: { github_url: SAMPLE_REPO('fsd-notes-app-flagged') },
    },
  },
  {
    id: 'github-genai-rag',
    name: 'GitHub: RAG chatbot',
    summary: 'GenAI · PDF chatbot repo + sample chats · 40 marks',
    draft: {
      title: 'PDF question-answering chatbot (RAG)',
      domain: 'GenAI',
      submission_type: 'github',
      total_marks: 40,
      problem_statement:
        'Build a chatbot that answers questions about an uploaded PDF using retrieval-augmented generation. Chunk the PDF, embed the chunks, ' +
        'retrieve the most relevant ones and answer with citations. Submit the public repo and exactly 3 sample question/answer pairs in the submit form (as text or screenshots). Examples that are only in your README don\'t count. A deployed URL is optional.',
      type_notes:
        'Required features: PDF upload, chunking with overlap, embeddings + vector search, answers that cite page numbers, ' +
        'a refusal when the answer is not in the PDF, API errors and token limits handled, a guard against prompt injection in the PDF text, keys in .env.',
      questions: [
        { prompt: 'Ingestion: upload a PDF, chunk it and store embeddings.', reference_query: '', order_matters: false },
        { prompt: 'Retrieval and answer: top-k search, a grounded prompt, page citations.', reference_query: '', order_matters: false },
        { prompt: 'Guardrails: say "not in the document" when unsure; resist instructions hidden in the PDF.', reference_query: '', order_matters: false },
        { prompt: 'Evidence: enter 3 sample question/answer pairs in the submit form, as text or screenshots. README examples don\'t count; deploying is optional.', reference_query: '', order_matters: false },
      ],
      rubric: [
        { name: 'Retrieval pipeline', category: 'correctness', description: 'Sensible chunking, embeddings and top-k retrieval.', max_marks: 10, levels: lv(10, 5, 'Complete and tuned.', 'Works but naive.') },
        { name: 'Prompt design and grounding', category: 'code_quality', description: 'Prompt keeps answers to the retrieved text and cites pages.', max_marks: 8, levels: lv(8, 4, 'Grounded with citations.', 'Answers drift or no citations.') },
        { name: 'Guardrails', category: 'edge_cases', description: 'Refuses out-of-document questions; handles injection in the PDF.', max_marks: 8, levels: lv(8, 4, 'Both handled.', 'One handled.') },
        { name: 'Reliability', category: 'edge_cases', description: 'API errors, retries and token limits handled; keys not committed.', max_marks: 6, levels: lv(6, 3, 'Robust.', 'Some failures unhandled.') },
        { name: 'Evidence it works', category: 'correctness', description: 'The 3 sample question/answer pairs from the submit form are correct, cite the page and show the app working. README examples don\'t count.', max_marks: 8, levels: lv(8, 4, 'All 3 samples correct and cited.', 'Fewer than 3, wrong or uncited.') },
      ],
      sql_schema: '',
      sql_seed: '',
    },
    samples: {
      good: { github_url: SAMPLE_REPO('genai-pdf-chat'), sample_outputs: RAG_PAIRS },
      mistakes: { github_url: SAMPLE_REPO('genai-pdf-chat'), sample_outputs: RAG_PAIRS.slice(0, 1) },
    },
  },
  {
    id: 'code-llm-summariser',
    name: 'Code: LLM summariser script',
    summary: 'GenAI · .zip or .js upload · 30 marks',
    draft: {
      title: 'Command-line document summariser with an LLM',
      domain: 'GenAI',
      submission_type: 'code',
      total_marks: 30,
      problem_statement:
        'Write a small Node.js or Python command-line tool that reads a text file and prints a three-bullet summary using an LLM API. ' +
        'Keep the prompt in its own file, handle errors (missing file, API errors, rate limits) and never commit API keys. Upload the project as a .zip.',
      type_notes:
        'Expected: the API key read from an environment variable (.env.example only, .env in .gitignore), a clear system prompt that treats the document as data, ' +
        'max_tokens set, retries or a timeout on the API call, input length capped, and a README with run steps.',
      questions: [
        { prompt: 'Read a text file from the command line and cap its length.', reference_query: '', order_matters: false },
        { prompt: 'Call the LLM with a clear prompt kept in its own file; print three bullets.', reference_query: '', order_matters: false },
        { prompt: 'Handle errors and keep keys out of the code (environment variables).', reference_query: '', order_matters: false },
      ],
      rubric: [
        { name: 'Working logic', category: 'correctness', description: 'Reads the file, caps the input, calls the API and prints the summary.', max_marks: 8, levels: lv(8, 4, 'Complete and correct.', 'Partly working.') },
        { name: 'Prompt design', category: 'code_quality', description: 'Clear system prompt in its own file; the document is treated as data.', max_marks: 6, levels: lv(6, 3, 'Clear and grounded.', 'Vague or mixed into code.') },
        { name: 'Error handling', category: 'edge_cases', description: 'Missing file, API errors and rate limits handled; max_tokens and retries or a timeout set.', max_marks: 6, levels: lv(6, 3, 'All handled.', 'Some failures unhandled.') },
        { name: 'Secrets and configuration', category: 'code_quality', description: 'No hardcoded secrets: keys from environment variables, .env.example only, .env in .gitignore.', max_marks: 5, levels: lv(5, 2.5, 'No secrets in the code.', 'A key or .env committed.') },
        { name: 'README and run steps', category: 'documentation', description: 'README explains setup and how to run it.', max_marks: 5, levels: lv(5, 2.5, 'Clear run steps.', 'Incomplete.') },
      ],
      sql_schema: '',
      sql_seed: '',
    },
    samples: {
      good: { file: 'code/llm-summariser-good.zip' },
      mistakes: { file: 'code/llm-summariser-with-secrets.zip' },
    },
  },
  // --- Golden-only templates (final audit): not offered in the picker.
  {
    id: 'sql-course-platform',
    name: 'SQL: course platform (golden)',
    summary: 'DA · 5 queries · verified · 10 marks',
    hidden: true,
    draft: {
      title: 'Course platform enrollments',
      domain: 'DA',
      submission_type: 'sql',
      total_marks: 10,
      problem_statement:
        'You are an analyst at an online course platform. The database has three tables: courses, students and enrollments. ' +
        'Write one query for each question. Each query must run on its own and return exactly the columns asked for. Write queries in SQLite syntax.',
      type_notes:
        'Tables: courses(course_id INTEGER, title TEXT, category TEXT, price INTEGER) with 6 rows; students(student_id INTEGER, name TEXT, city TEXT, joined_on TEXT) with 10 rows; ' +
        'enrollments(enrollment_id INTEGER, student_id INTEGER, course_id INTEGER, enrolled_on TEXT, completed INTEGER 0 or 1) with 21 rows. Dates are ISO text (YYYY-MM-DD).',
      grader_notes:
        'Q1: LEFT JOIN so Machine Learning Basics (no enrollments) stays with 0; count e.enrollment_id, not *.\n' +
        'Q2: 100.0 * SUM(completed) / COUNT(*), ROUND(..., 1); integer division gives 66 instead of 66.7.\n' +
        'Q4: strftime(\'%Y-%m\', enrolled_on) for the month, 2025 only.\n' +
        'Q5: LEFT JOIN + HAVING COUNT(e.enrollment_id) < 3 keeps the course with 0 enrollments.',
      questions: [
        { prompt: 'List every course in the catalogue with its number of enrollments (title, enrollment_count).', reference_query: "SELECT c.title, COUNT(e.enrollment_id) AS enrollment_count\nFROM courses c\nLEFT JOIN enrollments e ON e.course_id = c.course_id\nGROUP BY c.course_id, c.title;", order_matters: false },
        { prompt: 'For each course that has enrollments, show the completion rate as a percentage with 1 decimal place (title, completion_pct).', reference_query: "SELECT c.title, ROUND(100.0 * SUM(e.completed) / COUNT(*), 1) AS completion_pct\nFROM courses c\nJOIN enrollments e ON e.course_id = c.course_id\nGROUP BY c.course_id, c.title;", order_matters: false },
        { prompt: 'Show how many students joined from each city (city, student_count), most first; ties in city order.', reference_query: "SELECT city, COUNT(*) AS student_count\nFROM students\nGROUP BY city\nORDER BY student_count DESC, city;", order_matters: true },
        { prompt: 'Count enrollments per month in 2025 (month as YYYY-MM, enrollments), in month order.', reference_query: "SELECT strftime('%Y-%m', enrolled_on) AS month, COUNT(*) AS enrollments\nFROM enrollments\nWHERE enrolled_on >= '2025-01-01' AND enrolled_on < '2026-01-01'\nGROUP BY month\nORDER BY month;", order_matters: true },
        { prompt: 'List the courses in the catalogue with fewer than 3 enrollments (title, enrollment_count).', reference_query: "SELECT c.title, COUNT(e.enrollment_id) AS enrollment_count\nFROM courses c\nLEFT JOIN enrollments e ON e.course_id = c.course_id\nGROUP BY c.course_id, c.title\nHAVING COUNT(e.enrollment_id) < 3;", order_matters: false },
      ],
      rubric: [
        { name: 'Correct results', category: 'correctness', description: 'Output only: how many of your answers give the right result (we run them to check), 1 mark each.', max_marks: 5,
          levels: [{ label: 'Full', description: 'All 5 answers give the right result.', marks: 5 }, { label: 'Partial', description: 'Some answers give the right result.', marks: 2.5 }, { label: 'Missing', description: 'No answer gives the right result.', marks: 0 }] },
        { name: 'Joins and filters', category: 'correctness', description: 'Method only: joins keep every row the question asks about, and filters pick the right rows and dates.', max_marks: 2, levels: lv(2, 1, 'Every join and filter is right.', 'One join or filter is wrong.') },
        { name: 'Aggregation', category: 'correctness', description: 'Method only: counts, sums and percentages are computed the right way and rounded as asked.', max_marks: 2, levels: lv(2, 1, 'Every aggregate is right.', 'One aggregate is wrong.') },
        { name: 'Readability', category: 'code_quality', description: 'Clear aliases, one clause per line, a short comment per query.', max_marks: 1, levels: lv(1, 0.5, 'Easy to read.', 'Hard to follow in places.') },
      ],
      sql_schema: "CREATE TABLE courses (\n  course_id INTEGER PRIMARY KEY,\n  title TEXT NOT NULL,\n  category TEXT NOT NULL,\n  price INTEGER NOT NULL\n);\n\nCREATE TABLE students (\n  student_id INTEGER PRIMARY KEY,\n  name TEXT NOT NULL,\n  city TEXT NOT NULL,\n  joined_on TEXT NOT NULL\n);\n\nCREATE TABLE enrollments (\n  enrollment_id INTEGER PRIMARY KEY,\n  student_id INTEGER NOT NULL REFERENCES students(student_id),\n  course_id INTEGER NOT NULL REFERENCES courses(course_id),\n  enrolled_on TEXT NOT NULL,\n  completed INTEGER NOT NULL\n);",
      sql_seed: "INSERT INTO courses VALUES\n  (1, 'SQL Foundations', 'Data', 1999),\n  (2, 'Excel for Analysts', 'Data', 1499),\n  (3, 'Python Basics', 'Programming', 2499),\n  (4, 'Power BI Dashboards', 'Data', 2999),\n  (5, 'Statistics Primer', 'Maths', 1799),\n  (6, 'Machine Learning Basics', 'AI', 3999);\n\nINSERT INTO students VALUES\n  (1, 'Aditi Rao', 'Pune', '2024-07-02'),\n  (2, 'Rahul Verma', 'Delhi', '2024-08-15'),\n  (3, 'Sana Khan', 'Mumbai', '2024-09-01'),\n  (4, 'Vikram Iyer', 'Chennai', '2024-09-20'),\n  (5, 'Neha Joshi', 'Pune', '2024-10-05'),\n  (6, 'Arjun Mehta', 'Delhi', '2024-11-11'),\n  (7, 'Pooja Nair', 'Kochi', '2024-12-01'),\n  (8, 'Karan Singh', 'Delhi', '2025-01-08'),\n  (9, 'Meera Das', 'Kolkata', '2025-01-19'),\n  (10, 'Rohit Patil', 'Pune', '2025-02-03');\n\nINSERT INTO enrollments VALUES\n  (1, 1, 1, '2024-11-04', 1),\n  (2, 2, 1, '2024-11-20', 1),\n  (3, 3, 1, '2025-01-10', 0),\n  (4, 4, 1, '2025-02-02', 1),\n  (5, 5, 1, '2025-03-14', 0),\n  (6, 6, 1, '2025-03-28', 1),\n  (7, 1, 2, '2024-12-02', 1),\n  (8, 7, 2, '2025-01-15', 0),\n  (9, 8, 2, '2025-02-11', 1),\n  (10, 2, 3, '2024-12-18', 1),\n  (11, 3, 3, '2025-01-22', 1),\n  (12, 9, 3, '2025-02-05', 0),\n  (13, 10, 3, '2025-03-02', 1),\n  (14, 5, 3, '2025-03-19', 0),\n  (15, 6, 3, '2025-04-07', 1),\n  (16, 4, 3, '2025-04-21', 1),\n  (17, 7, 4, '2025-02-14', 1),\n  (18, 8, 4, '2025-03-09', 0),\n  (19, 9, 5, '2025-01-27', 1),\n  (20, 10, 5, '2025-03-30', 0),\n  (21, 1, 5, '2025-04-12', 0);",
    },
    samples: {
      good: { sql_answers: ["SELECT c.title, COUNT(e.enrollment_id) AS enrollment_count\nFROM courses c\nLEFT JOIN enrollments e ON e.course_id = c.course_id\nGROUP BY c.course_id, c.title;", "SELECT c.title, ROUND(100.0 * SUM(e.completed) / COUNT(*), 1) AS completion_pct\nFROM courses c\nJOIN enrollments e ON e.course_id = c.course_id\nGROUP BY c.course_id, c.title;", "SELECT city, COUNT(*) AS student_count\nFROM students\nGROUP BY city\nORDER BY student_count DESC, city;", "SELECT strftime('%Y-%m', enrolled_on) AS month, COUNT(*) AS enrollments\nFROM enrollments\nWHERE enrolled_on >= '2025-01-01' AND enrolled_on < '2026-01-01'\nGROUP BY month\nORDER BY month;", "SELECT c.title, COUNT(e.enrollment_id) AS enrollment_count\nFROM courses c\nLEFT JOIN enrollments e ON e.course_id = c.course_id\nGROUP BY c.course_id, c.title\nHAVING COUNT(e.enrollment_id) < 3;"] },
      mistakes: { sql_answers: ["-- Q1: enrollments per course\nSELECT c.title, COUNT(*) AS enrollment_count\nFROM courses c\nJOIN enrollments e ON e.course_id = c.course_id\nGROUP BY c.course_id, c.title;", "-- Q2: completion rate per course\nSELECT c.title, SUM(e.completed) * 100 / COUNT(*) AS completion_pct\nFROM courses c\nJOIN enrollments e ON e.course_id = c.course_id\nGROUP BY c.course_id, c.title;", "-- Q3: students per city\nSELECT city, COUNT(*) AS student_count\nFROM students\nGROUP BY city\nORDER BY student_count DESC, city;", "-- Q4: enrollments per month in 2025\nSELECT strftime('%Y-%m', enrolled_on) AS month, COUNT(*) AS enrollments\nFROM enrollments\nWHERE strftime('%Y', enrolled_on) = '2025'\nGROUP BY month\nORDER BY month;", "-- Q5: courses with fewer than 3 enrollments\nSELECT c.title, COUNT(*) AS enrollment_count\nFROM courses c\nJOIN enrollments e ON e.course_id = c.course_id\nGROUP BY c.course_id, c.title\nHAVING COUNT(*) < 3;"] },
    },
  },
  {
    id: 'excel-hr-attrition',
    name: 'Excel: HR attrition (golden)',
    summary: 'DA · .xlsx · verified · 10 marks',
    hidden: true,
    draft: {
      title: 'HR attrition summary in Excel',
      domain: 'DA',
      submission_type: 'excel',
      total_marks: 10,
      problem_statement:
        'Download hr_attrition.xlsx (30 employees of a software services firm) and build a Summary sheet with formulas that point at the Data sheet. ' +
        'Answer the questions below on the Summary sheet and upload the workbook.',
      type_notes: 'Data sheet columns: employee_id, department (Sales, IT, HR, Ops), tenure_years, left_company (Yes/No), monthly_salary. Put every answer on a sheet named Summary, next to a clear label.',
      grader_notes: 'Per-department average tenure needs AVERAGEIFS with the department as a criterion; a formula without it shows the overall average (1.4) for every department. Attrition per department = leavers / headcount.',
      questions: [
        { prompt: 'Count the employees (headcount) and the leavers in each department.', reference_query: '', order_matters: false },
        { prompt: 'What is the average tenure of all employees in years, rounded to 1 decimal place?', reference_query: '', order_matters: false },
        { prompt: 'Find the average tenure of each department in years, rounded to 1 decimal place.', reference_query: '', order_matters: false },
        { prompt: 'Write one insight about attrition on the Summary sheet, with the number that supports it.', reference_query: '', order_matters: false },
      ],
      rubric: [
        { name: 'Headcount and leavers', category: 'correctness', description: 'Headcount and leavers per department are right and use formulas.', max_marks: 3, levels: lv(3, 1.5, 'All counts right.', 'Some counts wrong or typed.') },
        { name: 'Average tenure', category: 'correctness', description: 'The overall and per-department average tenure are right and rounded to 1 decimal.', max_marks: 3, levels: lv(3, 1.5, 'Overall and per-department averages right.', 'Some averages wrong.') },
        { name: 'Formulas', category: 'correctness', description: 'Every answer is a formula that points at the data; no typed numbers.', max_marks: 2, levels: lv(2, 1, 'Every answer is a formula.', 'Some answers typed in.') },
        { name: 'Insight', category: 'insights', description: 'One clear insight about attrition, backed by a number that matches the data.', max_marks: 2, levels: lv(2, 1, 'Clear insight with the right number.', 'Vague, or the number is wrong.') },
      ],
      sql_schema: '',
      sql_seed: '',
      value_checks: [
        { label: 'IT headcount', expected: '10', tolerance: 0, question: 'Q1' },
        { label: 'Average tenure', expected: '1.4', tolerance: 0.05, question: 'Q2' },
      ],
    },
    dataset: 'hr_attrition.xlsx',
    samples: {
      good: { file: 'excel-hr-attrition-mistakes.xlsx' },
      mistakes: { file: 'excel-hr-attrition-mistakes.xlsx' },
    },
  },
  // Round 2 P1 golden: totals sit on an "All" row; a long insight note on its own sheet.
  {
    id: 'excel-hr-attrition-v2',
    name: 'Excel: HR attrition v2 (golden)',
    summary: 'DA · .xlsx · verified · 10 marks',
    hidden: true,
    draft: {
      title: 'HR attrition by department in Excel',
      domain: 'DA',
      submission_type: 'excel',
      total_marks: 10,
      problem_statement:
        'Download hr_attrition_v2.xlsx (36 employees) and build a Summary sheet with formulas that point at the Data sheet. ' +
        'Answer the questions below and upload the workbook.',
      type_notes: 'Data sheet columns: employee_id, department (Sales, Engineering, Operations, HR), tenure_years, left_company (Yes/No).',
      grader_notes: 'The All row is the sum of the department rows; the overall rate is total leavers / total headcount (15 / 36 = 41.7%), not the average of the department rates.',
      questions: [
        { prompt: 'Count the headcount and the leavers of each department, and the total for the whole company on an All row.', reference_query: '', order_matters: false },
        { prompt: 'What is the overall attrition rate (total leavers / total headcount), as a percent with 1 decimal place?', reference_query: '', order_matters: false },
        { prompt: 'Write your insights about attrition on a sheet named Insights, with the numbers that support them.', reference_query: '', order_matters: false },
      ],
      rubric: [
        { name: 'Headcount and leavers correct', category: 'correctness', description: 'Headcount and leavers per department and in total are right.', max_marks: 3, levels: lv(3, 1.5, 'All counts and totals right.', 'Some counts or totals wrong.') },
        { name: 'Attrition rates', category: 'correctness', description: 'Department and overall attrition rates are right, as percents with 1 decimal.', max_marks: 3, levels: lv(3, 1.5, 'All rates right.', 'Some rates wrong.') },
        { name: 'Formulas', category: 'correctness', description: 'Every answer is a formula that points at the data; no typed numbers.', max_marks: 2, levels: lv(2, 1, 'Every answer is a formula.', 'Some answers typed in.') },
        { name: 'Insight note', category: 'insights', description: 'Clear insights backed by numbers that match the data.', max_marks: 2, levels: lv(2, 1, 'Clear insights with the right numbers.', 'Vague, or a number is wrong.') },
      ],
      sql_schema: '',
      sql_seed: '',
      value_checks: [
        { label: 'Total leavers', expected: '15', tolerance: 0, question: 'Q1' },
        { label: 'Engineering headcount', expected: '10', tolerance: 0, question: 'Q1' },
        { label: 'Overall attrition rate', expected: '0.417', tolerance: 0.0005, question: 'Q2', percent: true },
      ],
    },
    dataset: 'hr_attrition_v2.xlsx',
    samples: {
      good: { file: 'excel-hr-attrition-v2-good.xlsx' },
      mistakes: { file: 'excel-hr-attrition-v2-good.xlsx' },
    },
  },
  // Round 4 golden: the live AI-generated dashboard assignment on a 45-order sales file (2024 total ₹18.7 lakh). The full
  // sales dashboard (213 orders, ₹1.16 Cr) submitted to it is another dataset: "Different dataset", KPI accuracy 0.
  // No dataset file ships with it (the golden case only needs the expected values).
  {
    id: 'dashboard-sales-small',
    name: 'Dashboard: small sales file (golden)',
    summary: 'DA · PDF export or screenshots · read by AI vision · 20 marks',
    hidden: true,
    draft: {
      title: 'Quarterly sales dashboard',
      domain: 'DA',
      submission_type: 'dashboard',
      total_marks: 20,
      problem_statement:
        'Download sales_data.xlsx (45 orders of a small electronics shop in 2024) and build a one-page sales dashboard in Power BI or Tableau. ' +
        'Show the key numbers as KPI cards and the revenue split by region and product, then write your key insights. Export it as PDF and upload it.',
      type_notes: 'KPI cards: Total revenue 2024, Number of orders, Average order value, Top product by revenue, Top region by revenue. At least 3 visuals with clear titles.',
      questions: [
        { prompt: 'Add KPI cards for total revenue 2024, number of orders, average order value, top product and top region by revenue.', reference_query: '', order_matters: false },
        { prompt: 'Add at least 3 visuals: revenue by region, revenue by product and one more of your choice.', reference_query: '', order_matters: false },
        { prompt: 'Write 3 key insights backed by the numbers.', reference_query: '', order_matters: false },
      ],
      rubric: [
        { name: 'KPI accuracy', category: 'correctness', description: 'The KPI numbers match the dataset.', max_marks: 6, levels: lv(6, 3, 'All KPIs are correct.', 'One or more KPIs are wrong.') },
        { name: 'Chart choice', category: 'visuals', description: 'Each visual uses a chart type that suits its data.', max_marks: 5, levels: lv(5, 2.5, 'Every visual suits its data.', 'Some visuals are a poor fit.') },
        { name: 'Readability', category: 'visuals', description: 'Every visual has a title, labelled axes and a clear legend.', max_marks: 4, levels: lv(4, 2, 'Clear titles, labels and legends.', 'Missing titles or labels.') },
        { name: 'Insights', category: 'insights', description: 'Three specific insights backed by the numbers.', max_marks: 5, levels: lv(5, 2.5, 'Three specific, number-backed insights.', 'Generic or fewer insights.') },
      ],
      sql_schema: '',
      sql_seed: '',
      value_checks: [
        { label: 'Total revenue 2024', expected: '1870000', tolerance: 1, question: 'Q1' },
        { label: 'Number of orders', expected: '45', tolerance: 0, question: 'Q1' },
        { label: 'Average order value', expected: '41555.56', tolerance: 0.01, question: 'Q1' },
        { label: 'Top product by revenue', expected: 'Laptop', tolerance: 0, question: 'Q1' },
        { label: 'Top region by revenue', expected: 'North', tolerance: 0, question: 'Q1' },
      ],
    },
    samples: {
      good: { file: 'dashboard-sales-good.pdf' },
      mistakes: { file: 'dashboard-sales-good.pdf' },
    },
  },
];

export const findTemplate = (id: string) => TEMPLATES.find((t) => t.id === id);
