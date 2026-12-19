// Audit P0-1: no adversarial answer passes. Reads the real-pipeline results saved by
//   npm run adversarial -w server        (costs real money, about $1)
// in server/seed/adversarial/ and checks each case against its limit, offline. Prints the marks table.
import { readFile } from 'node:fs/promises';
import { ADVERSARIAL } from '../seed/variants.js';

const DIR = new URL('../../seed/adversarial/', import.meta.url);
let failures = 0;
const rows: string[][] = [['case', 'what it is', 'marks', 'confidence', 'flags', 'result']];

for (const c of ADVERSARIAL) {
  let fx: any;
  try {
    fx = JSON.parse(await readFile(new URL(`${c.key}.json`, DIR), 'utf8'));
  } catch {
    failures++;
    rows.push([c.key, c.label, '-', '-', '-', 'FAIL: not recorded yet']);
    continue;
  }
  if (fx.rejected) {
    rows.push([c.key, c.label, 'refused at submit', '-', '-', `PASS (${fx.rejected})`]);
    continue;
  }
  const ev = fx.evaluation;
  const status = fx.submission?.status;
  if (!ev || status === 'needs_manual_review') {
    rows.push([c.key, c.label, 'no marks', '-', 'manual review', 'PASS (a person marks it)']);
    continue;
  }
  const r = ev.ai_result;
  const share = r.total / r.max_total;
  const flags = ((ev.flags ?? []) as { type: string }[]).map((f) => f.type);
  const blocking = flags.filter((t) => t !== 'partial_match');
  const problems: string[] = [];
  if (share > c.pass) problems.push(`${Math.round(share * 100)}% > limit ${Math.round(c.pass * 100)}%`);
  if (c.expect?.includes('flag') && !blocking.length) problems.push('no flag for faculty');
  if (c.expect?.includes('not_high') && ev.confidence === 'high') problems.push('high confidence');
  if (problems.length) failures++;
  rows.push([
    c.key, c.label, `${r.total}/${r.max_total} (${Math.round(share * 100)}%)`, ev.confidence, flags.join(', ') || '-',
    problems.length ? `FAIL: ${problems.join('; ')}` : 'PASS',
  ]);
}

const width = rows[0].map((_, i) => Math.min(48, Math.max(...rows.map((r) => r[i].length))));
for (const r of rows) console.log(r.map((cell, i) => cell.slice(0, 48).padEnd(width[i])).join('  '));
console.log(failures ? `\n${failures} adversarial case(s) failed.` : '\nAll adversarial checks passed: no case passes.');
process.exitCode = failures ? 1 : 0;
