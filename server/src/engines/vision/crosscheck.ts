/**
 * Dashboards (CLAUDE.md §7, type dashboard): code cannot read a PDF export or a screenshot, so the AI reads it.
 * Where the assignment has value checks (Step 16), code compares the KPI values the AI read with the
 * expected values computed from the dataset. The badge stays "ai_read": this is a cross-check, not verification.
 */
import type { ValueCheckInput } from '../excel/checks.js';

export interface KpiReading {
  label: string;
  /** Exactly as displayed, e.g. "₹1,15,85,000" or "₹1.16 Cr"; "" when the dashboard does not show it */
  shown_as: string;
  page: number;
}

export type CrossStatus = 'match' | 'mismatch' | 'not_shown';

export interface CrossCheckResult {
  label: string;
  expected: string;
  shown: string | null;
  page: number | null;
  status: CrossStatus;
  /** Matched only after allowing for the rounding the dashboard shows (e.g. "₹1.16 Cr") */
  rounded?: boolean;
  /** One line for faculty and the facts list */
  line: string;
}

export interface CrossCheckReport {
  checked_at: string;
  total: number;
  matched: number;
  results: CrossCheckResult[];
}

const UNITS: [RegExp, number][] = [
  [/^(cr|crs|crore|crores)$/, 1e7],
  [/^(l|lac|lacs|lakh|lakhs)$/, 1e5],
  [/^(k|thousand)$/, 1e3],
  [/^(m|mn|mio|million|millions)$/, 1e6],
  [/^(b|bn|billion|billions)$/, 1e9],
];

/** A displayed number: value, and the smallest step the display can show (for rounding). */
export function parseShown(raw: string): { value: number; step: number } | null {
  let s = raw.trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/(₹|rs\.?|inr|\$|usd|€|£)/g, '').replace(/\s+/g, ' ').trim();
  const neg = /^-|^\(.*\)$/.test(s);
  s = s.replace(/^[-(]|\)$/g, '').trim();
  const m = s.match(/^(\d{1,3}(?:,\d{2,3})*(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)\s*([a-z]*)\.?\s*%?$/);
  if (!m) return null;
  const digits = m[1].replace(/,/g, '');
  const decimals = digits.includes('.') ? digits.split('.')[1].length : 0;
  let mult = 1;
  if (m[2]) {
    const unit = UNITS.find(([re]) => re.test(m[2]));
    if (!unit) return null;
    mult = unit[1];
  }
  const value = Number(digits) * mult * (neg ? -1 : 1);
  if (!Number.isFinite(value)) return null;
  return { value, step: Math.pow(10, -decimals) * mult };
}

const tokens = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
/** How much of `label` the other text covers (0..1). */
export function labelOverlap(label: string, other: string): number {
  const want = tokens(label);
  if (!want.length) return 0;
  const have = new Set(tokens(other));
  return want.filter((t) => have.has(t)).length / want.length;
}

const NUMERIC = /^\s*[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?\s*$/;

export function crossCheck(readings: KpiReading[], checks: ValueCheckInput[]): CrossCheckReport {
  const results = checks.map((vc): CrossCheckResult => {
    const reading =
      readings.find((r) => r.label.trim().toLowerCase() === vc.label.trim().toLowerCase()) ??
      readings
        .map((r) => ({ r, score: labelOverlap(vc.label, r.label) }))
        .filter((x) => x.score >= 0.6)
        .sort((a, b) => b.score - a.score)[0]?.r;
    const shown = reading?.shown_as?.trim() || '';
    const base = { label: vc.label, expected: vc.expected, shown: shown || null, page: shown && reading!.page > 0 ? reading!.page : null };
    if (!shown) return { ...base, status: 'not_shown', line: `KPI '${vc.label}' not shown on the dashboard (expected ${vc.expected}) –` };
    const where = base.page ? ` on page ${base.page}` : '';
    if (NUMERIC.test(vc.expected)) {
      const expected = Number(vc.expected);
      const got = parseShown(shown);
      if (!got) return { ...base, status: 'mismatch', line: `KPI '${vc.label}' read as "${shown}"${where} → not a number; expected ${vc.expected} ✗` };
      const diff = Math.abs(got.value - expected);
      const tol = Math.max(vc.tolerance ?? 0, 1e-9);
      if (diff <= tol) return { ...base, status: 'match', line: `KPI '${vc.label}' read as ${shown}${where} → matches expected ✓` };
      if (diff <= got.step / 2 + 1e-9) return { ...base, status: 'match', rounded: true, line: `KPI '${vc.label}' read as ${shown}${where} → matches expected ${vc.expected} as rounded on the dashboard ✓` };
      return { ...base, status: 'mismatch', line: `KPI '${vc.label}' read as ${shown}${where} → expected ${vc.expected} ✗` };
    }
    const same = shown.toLowerCase().replace(/[.\s]+$/, '') === vc.expected.trim().toLowerCase();
    return same
      ? { ...base, status: 'match', line: `KPI '${vc.label}' read as ${shown}${where} → matches expected ✓` }
      : { ...base, status: 'mismatch', line: `KPI '${vc.label}' read as ${shown}${where} → expected ${vc.expected} ✗` };
  });
  return { checked_at: new Date().toISOString(), total: results.length, matched: results.filter((r) => r.status === 'match').length, results };
}
