// Writes the demo documents for "Upload PDF or DOCX" into samples/ (run: npx tsx src/scripts/make-samples.ts).
// Fictional content. The PDF has no tables and no rubric, so the AI must create sample data and suggest a rubric.
import { mkdirSync, writeFileSync } from 'node:fs';
import { makeDocx, makePdf } from './fixtures.js';
import { DATASET_FILE, cleanOrders, datasetXlsx, salesValueChecks } from '../assignments/excelDataset.js';

const sqlLines = [
  'IOI Data Analytics - Assignment 4',
  'SQL: Customer orders analysis',
  '',
  'Kirana Mart is a grocery chain with stores in four regions of India. The analytics team',
  'keeps customers, orders and regions in a database. Answer the questions below by writing',
  'one SQL query per question. Submit only the queries.',
  '',
  'Questions',
  'Q1. List every customer from the North region with their city, sorted by customer name.',
  'Q2. Show the total order amount for each region. Include regions with no orders as 0.',
  'Q3. Find the three customers who spent the most in total. Show name and total spent,',
  '    highest first.',
  'Q4. For each month of 2025, show the number of orders and the average order amount',
  '    (rounded to 2 decimals).',
  'Q5. List customers who have placed more than two orders but never an order above',
  '    Rs 5,000.',
  '',
  'Submission: one query per question. Deadline as announced in class.',
];

const excelLines = [
  'Skills Data Analytics - Excel task',
  'Monthly sales dashboard',
  'You get a sheet of 2025 sales for 5 stores. Build a dashboard workbook.',
  'Task 1. Add a Summary sheet with total sales per store using SUMIFS.',
  'Task 2. Add the month-on-month growth % for each store.',
  'Task 3. Make a pivot table of sales by region and month.',
  'Task 4. Add one line chart of monthly total sales.',
  'Marking scheme: formulas 8, pivot 4, chart 4, layout 4 (total 20).',
];

const out = new URL('../../../samples/', import.meta.url);
mkdirSync(out, { recursive: true });
writeFileSync(new URL('sql-customer-orders-assignment.pdf', out), makePdf(sqlLines));
writeFileSync(new URL('excel-sales-dashboard-task.docx', out), await makeDocx(excelLines));
// Excel template dataset (students download it) + the same rows as JSON for make_answer_samples.py.
writeFileSync(new URL(DATASET_FILE, out), await datasetXlsx());
writeFileSync(new URL('sales_data.json', out), JSON.stringify({ orders: cleanOrders(), value_checks: salesValueChecks() }, null, 1));
console.log('samples written to', out.pathname);
