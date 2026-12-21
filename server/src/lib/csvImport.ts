/**
 * Round 10: student CSV import (People → Students → Import CSV). Pure: parsing, row checks and the skipped-rows
 * file. routes/people.ts reads the database state these need and saves the rows (one transaction per row).
 */
import { z } from 'zod';

export const MAX_IMPORT_ROWS = 2000;
export const CSV_TEMPLATE = 'name,email,batch,domain\nAsha Verma,asha.verma@example.com,IOI Data Analytics – Batch Jan 2026,DA\n';

/** RFC 4180-ish: quoted fields, "" inside quotes, CRLF or LF, a BOM at the start. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

export interface CsvRow {
  line: number;
  name: string;
  email: string;
  batch: string;
  domain: string;
}

/** Header names (any order, any case); name, email and batch are required, domain is optional. */
export function readRows(text: string): { rows: CsvRow[]; error?: string } {
  const all = parseCsv(text);
  if (!all.length) return { rows: [], error: 'The file is empty. Use the template: name, email, batch, domain.' };
  const head = all[0].map((h) => h.trim().toLowerCase());
  const col = (k: string) => head.indexOf(k);
  const missing = ['name', 'email', 'batch'].filter((k) => col(k) < 0);
  if (missing.length) return { rows: [], error: `The first row must name the columns. Missing: ${missing.join(', ')}. Use the template.` };
  const body = all.slice(1);
  if (body.length > MAX_IMPORT_ROWS) return { rows: [], error: `This file has ${body.length} rows; the most is ${MAX_IMPORT_ROWS}. Split it into smaller files.` };
  if (!body.length) return { rows: [], error: 'The file has a header row but no students.' };
  const get = (r: string[], k: string) => (col(k) >= 0 ? (r[col(k)] ?? '').trim() : '');
  return { rows: body.map((r, i) => ({ line: i + 2, name: get(r, 'name'), email: get(r, 'email').toLowerCase(), batch: get(r, 'batch'), domain: get(r, 'domain') })) };
}

export type RowStatus =
  | 'new'
  | 'add_to_batch'
  | 'already_enrolled'
  | 'error';

export interface CheckedRow extends CsvRow {
  status: RowStatus;
  /** Plain words for the preview: "New", "Already exists → will add to batch", "Error: invalid email" */
  label: string;
  batch_id: string | null;
  batch_name: string | null;
  /** Existing student to enrol (add_to_batch / already_enrolled) */
  person_id: string | null;
}

export interface Known {
  /** Batches the admin may import into (not archived) */
  batches: { id: string; name: string; domain: string }[];
  /** Existing profiles by lower-case email */
  people: Map<string, { id: string; role: string; deactivated: boolean; visible: boolean; batch_ids: string[] }>;
}

const emailOk = (e: string) => z.string().email().safeParse(e).success;

/** Checks every row against the database state. Nothing is saved here. */
export function checkRows(rows: CsvRow[], known: Known): CheckedRow[] {
  const seen = new Set<string>();
  /** Emails created by an earlier row of this file (a later row for another batch only adds to that batch) */
  const createdHere = new Set<string>();
  return rows.map((r) => {
    const out = (status: RowStatus, label: string, extra: Partial<CheckedRow> = {}): CheckedRow => ({ ...r, status, label, batch_id: null, batch_name: null, person_id: null, ...extra });
    if (!r.name) return out('error', 'Error: name is missing');
    if (!r.email || !emailOk(r.email)) return out('error', 'Error: invalid email');
    if (!r.batch) return out('error', 'Error: batch is missing');
    const candidates = known.batches.filter((b) => b.name.trim().toLowerCase() === r.batch.trim().toLowerCase() && (!r.domain || b.domain.toLowerCase() === r.domain.toLowerCase()));
    if (!candidates.length) return out('error', 'Error: unknown batch');
    if (candidates.length > 1) return out('error', 'Error: ambiguous batch — add domain');
    const batch = candidates[0];
    const key = `${r.email}|${batch.id}`;
    if (seen.has(key)) return out('error', 'Error: duplicate in file');
    seen.add(key);
    const at = { batch_id: batch.id, batch_name: batch.name };
    const p = known.people.get(r.email);
    if (p) {
      if (!p.visible) return out('error', 'Error: this email belongs to another account', at);
      if (p.role !== 'student') return out('error', `Error: this email belongs to ${p.role === 'faculty' ? 'a faculty' : 'an admin'} account`, at);
      if (p.deactivated) return out('error', 'Error: inactive — reactivate first', at);
      if (p.batch_ids.includes(batch.id)) return out('already_enrolled', 'Already enrolled → no change', { ...at, person_id: p.id });
      return out('add_to_batch', 'Already exists → will add to batch', { ...at, person_id: p.id });
    }
    if (createdHere.has(r.email)) return out('add_to_batch', 'New (earlier row) → will add to batch', at);
    createdHere.add(r.email);
    return out('new', 'New', at);
  });
}

/** A cell that a spreadsheet would run as a formula gets a leading quote (formula injection). */
export function safeCell(v: string): string {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function skippedCsv(rows: { line: number; name: string; email: string; batch: string; domain: string; reason: string }[]): string {
  const lines = ['line,name,email,batch,domain,reason', ...rows.map((r) => [String(r.line), r.name, r.email, r.batch, r.domain, r.reason].map(safeCell).join(','))];
  return lines.join('\n') + '\n';
}
