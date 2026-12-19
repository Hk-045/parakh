import JSZip from 'jszip';

/**
 * The Excel template's dataset (sales_data.xlsx), built deterministically so the expected
 * answers (value checks) are computed by code from the same rows the students download.
 * Raw data has a few duplicate orders on purpose (the cleaning task); answers use the cleaned rows.
 */
export interface Order {
  order_id: number;
  order_date: string; // ISO text, YYYY-MM-DD
  region: string;
  product: string;
  quantity: number;
  amount: number;
}

export interface ValueCheck {
  label: string;
  /** A number ("482300") or text ("Laptop") */
  expected: string;
  /** Numbers only: allowed absolute difference */
  tolerance: number;
  /** The question that asks for this value ("Q2"). AI-made checks always have one (final audit P1). */
  question?: string;
  /** The expected value is a fraction shown as a percentage (0.6 = 60%); a student's 60 or 60% also counts. */
  percent?: boolean;
}

export const DATASET_FILE = 'sales_data.xlsx';
const REGIONS = ['North', 'South', 'East', 'West'];
const PRODUCTS: [string, number, number][] = [
  ['Laptop', 45000, 80000],
  ['Phone', 15000, 40000],
  ['Tablet', 20000, 35000],
  ['Monitor', 9000, 18000],
  ['Headphones', 1500, 6000],
];

/** mulberry32: tiny seeded PRNG, same output on every machine */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Raw rows as students download them: 213 orders in 2024, plus 6 exact duplicates. */
export function rawOrders(): Order[] {
  const rnd = prng(2024);
  const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const clean: Order[] = [];
  for (let i = 0; i < 213; i++) {
    const month = 1 + (i % 12);
    const day = 1 + Math.floor(rnd() * 28);
    const [product, lo, hi] = pick(PRODUCTS);
    const quantity = 1 + Math.floor(rnd() * 3);
    const unit = Math.round((lo + rnd() * (hi - lo)) / 50) * 50;
    clean.push({
      order_id: 5001 + i,
      order_date: `2024-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      region: pick(REGIONS),
      product,
      quantity,
      amount: unit * quantity,
    });
  }
  clean.sort((a, b) => a.order_date.localeCompare(b.order_date) || a.order_id - b.order_id);
  const raw = [...clean];
  for (const k of [7, 41, 88, 120, 150, 199]) raw.splice(k + 3, 0, { ...clean[k] });
  return raw;
}

/** Duplicates (same order_id) removed: the data every expected answer is computed from. */
export function cleanOrders(rows = rawOrders()): Order[] {
  const seen = new Set<number>();
  return rows.filter((r) => (seen.has(r.order_id) ? false : (seen.add(r.order_id), true)));
}

const top = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1])[0][0];

/** The template's value checks, computed from the cleaned data (never by the AI). */
export function salesValueChecks(): ValueCheck[] {
  const rows = cleanOrders();
  const total = rows.reduce((n, r) => n + r.amount, 0);
  const byProduct = new Map<string, number>();
  const byRegion = new Map<string, number>();
  for (const r of rows) {
    byProduct.set(r.product, (byProduct.get(r.product) ?? 0) + r.amount);
    byRegion.set(r.region, (byRegion.get(r.region) ?? 0) + r.amount);
  }
  return [
    { label: 'Total revenue 2024', expected: String(total), tolerance: 1 },
    { label: 'Number of orders', expected: String(rows.length), tolerance: 0 },
    { label: 'Average order value', expected: (Math.round((total / rows.length) * 100) / 100).toFixed(2), tolerance: 0.01 },
    { label: 'Top product by revenue', expected: top(byProduct), tolerance: 0 },
    { label: 'Top region by revenue', expected: top(byRegion), tolerance: 0 },
  ];
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A minimal one-sheet .xlsx ("Data") with the raw rows. */
export async function datasetXlsx(rows = rawOrders()): Promise<Buffer> {
  const header = ['order_id', 'order_date', 'region', 'product', 'quantity', 'amount'];
  return datasetTableXlsx(header, rows.map((o) => [o.order_id, o.order_date, o.region, o.product, o.quantity, o.amount]));
}

/** Column letters past Z too (AA, AB, ...). */
const colName = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : colName(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)));

/** A minimal one-sheet .xlsx ("Data") from a header and rows (any table; used for AI-made datasets too). */
export async function datasetTableXlsx(header: string[], rows: (string | number | null)[][]): Promise<Buffer> {
  const cell = (r: number, c: number, v: string | number | null) =>
    v === null ? '' : typeof v === 'number' ? `<c r="${colName(c)}${r}"><v>${v}</v></c>` : `<c r="${colName(c)}${r}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
  const lines = [header, ...rows];
  const sheet =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<dimension ref="A1:${colName(Math.max(header.length - 1, 0))}${lines.length}"/><sheetData>` +
    lines.map((l, i) => `<row r="${i + 1}">${l.map((v, c) => cell(i + 1, c, v)).join('')}</row>`).join('') +
    `</sheetData></worksheet>`;
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
  );
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
  zip.file('xl/worksheets/sheet1.xml', sheet);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
