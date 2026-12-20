// Round 9 one-off: re-run the quote verifier (no AI) on stored drafts that were flagged "AI claim not in the
// submission" because a quote was cited at the wrong line. Before Round 9 the flagged quote was dropped when the
// draft was saved, so the quote is given here; code then checks it against the stored submission exactly as the
// evaluator saw it. Only drafts nobody has reviewed or released are changed; each row is backed up first.
//
//   npx tsx src/scripts/reverify-quotes.ts                       list flagged drafts (changes nothing)
//   npx tsx src/scripts/reverify-quotes.ts --eval <id> --criterion "<name>" --quote "<text>" [--backup <file>] [--go]
import { writeFileSync } from 'node:fs';
import { pool } from '../lib/db.js';
import { renderBundle } from '../engines/evaluate/render.js';
import { relocateQuote, HEAVY_CUT } from '../engines/evaluate/postprocess.js';
import { workFacts } from '../engines/evaluate/index.js';

type Conf = 'high' | 'medium' | 'low';
const RANK: Record<Conf, number> = { high: 2, medium: 1, low: 0 };
const lower = (a: Conf, b: Conf): Conf => (RANK[a] <= RANK[b] ? a : b);
const MISQUOTE = /the quote cited at (.+?):(\d+) is not on those lines/;
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
};

async function main() {
  const { rows } = await pool.query(
    `select e.id, e.ai_result, e.ingestion_report, e.reviewed_at, e.released_at, e.final_result, s.id as sid, s.type, s.sample_outputs, b.bundle, p.name, a.title
       from public.evaluations e join public.submissions s on s.id = e.submission_id
       join public.profiles p on p.id = s.student_id join public.assignments a on a.id = s.assignment_id
       left join public.evidence_bundles b on b.submission_id = s.id
      where e.flags::text like '%is not on those lines%' and s.is_latest`,
  );
  const id = arg('eval');
  if (!id) {
    for (const r of rows) console.log(`${r.id}  ${r.name} · ${r.title}  ${r.reviewed_at || r.released_at ? '(reviewed/released: not changed)' : '(draft)'}`);
    console.log(`${rows.length} flagged draft(s). Re-verify one with --eval <id> --criterion "<name>" --quote "<text>" [--go].`);
    return;
  }
  const r = rows.find((x) => x.id === id);
  if (!r) throw new Error(`No flagged draft ${id}.`);
  if (r.reviewed_at || r.released_at || r.final_result) throw new Error('Faculty already reviewed or released this one; it is not changed.');
  const criterion = arg('criterion');
  const quote = arg('quote');
  if (!criterion || !quote) throw new Error('Give --criterion and --quote.');

  const result = structuredClone(r.ai_result);
  const c = result.criteria.find((x: { name: string }) => x.name === criterion);
  if (!c) throw new Error(`No criterion "${criterion}".`);
  const note = (c.notes ?? []).find((n: string) => MISQUOTE.test(n));
  if (!note) throw new Error(`"${criterion}" has no misquote note.`);
  const [, file, line] = note.match(MISQUOTE)!;

  // The same verifier the evaluator now runs, on the submission exactly as the AI saw it.
  const index = renderBundle(r.type, r.bundle, { sampleOutputs: r.sample_outputs ?? undefined }).index;
  const moved = relocateQuote({ file, line_start: Number(line), quote }, index);
  if (!moved) {
    console.log(`Not found anywhere in the submission: "${quote}". The flag stays.`);
    return;
  }
  console.log(`Found: ${file}:${line} → ${moved.file}:${moved.line_start}${moved.line_end ? `-${moved.line_end}` : ''}`);

  // Undo only what the misquote added: the citation gets its real place and quote, the note and flag go.
  const i = c.evidence.findIndex((e: { file?: string; quote?: string }) => e.file === file && !e.quote);
  if (i === -1) c.evidence.push(moved);
  else c.evidence[i] = moved;
  c.notes = c.notes.filter((n: string) => n !== note);
  // The AI's own confidence for this criterion was overwritten with "low" and not stored: medium, never high.
  if (c.confidence === 'low' && !c.notes.length) c.confidence = 'medium';
  result.flags = result.flags.filter((f: { type: string; detail: string }) => !(f.type === 'ungrounded_claim' && f.detail.includes(`"${criterion}"`) && f.detail.includes(`${file}:${line}`)));

  // Overall confidence again, by postprocess's rules, from the AI's stored overall confidence and code facts.
  let conf: Conf = result.ai_confidence;
  const reasons: string[] = (result.confidence_reasons ?? []).filter((x: string) => x !== 'flagged for faculty' && !/criteri(on has|a have) low confidence$/.test(x));
  const cut = Number(r.ingestion_report?.cut_ratio ?? 0);
  if (cut > HEAVY_CUT) conf = 'low';
  if (reasons.length) conf = lower(conf, 'medium');
  if (result.flags.some((f: { type: string }) => f.type !== 'partial_match') && conf !== 'low') {
    conf = 'low';
    reasons.push('flagged for faculty');
  }
  const w = workFacts(r.type, r.bundle);
  if (w?.notebookNotRun && conf === 'high') (conf = 'medium'), reasons.push('the notebook was not run');
  if (w?.tracebacks && conf === 'high') (conf = 'medium'), reasons.push(`${w.tracebacks} ${w.tracebacks === 1 ? 'cell' : 'cells'} failed with an error`);
  if (w?.outOfOrder && conf === 'high') (conf = 'medium'), reasons.push('cells ran out of order, so the saved outputs may not come from the code as written');
  const low = result.criteria.filter((x: { confidence: Conf }) => x.confidence === 'low').length;
  if (low) (conf = lower(conf, 'medium')), reasons.push(`${low} ${low === 1 ? 'criterion has' : 'criteria have'} low confidence`);
  result.confidence = conf;
  result.confidence_reasons = reasons;
  result.auto_release_ok = conf === 'high' && result.flags.length === 0;
  console.log(`Flags: ${r.ai_result.flags.length} → ${result.flags.length}; confidence ${r.ai_result.confidence} → ${conf} (${reasons.join('; ') || 'no reasons'}); "${criterion}" ${r.ai_result.criteria.find((x: { name: string }) => x.name === criterion).confidence} → ${c.confidence}`);

  if (!process.argv.includes('--go')) {
    console.log('Dry run: nothing written. Add --go to save.');
    return;
  }
  const backup = arg('backup') ?? `reverify-backup-${id}.json`;
  writeFileSync(backup, JSON.stringify({ id, ai_result: r.ai_result }, null, 1));
  const upd = await pool.query(
    `update public.evaluations set ai_result = $2, confidence = $3, flags = $4, updated_at = now()
      where id = $1 and reviewed_at is null and released_at is null and final_result is null`,
    [id, JSON.stringify(result), conf, JSON.stringify(result.flags)],
  );
  console.log(upd.rowCount === 1 ? `Saved (backup: ${backup}).` : 'Not saved: the draft changed meanwhile (reviewed or released).');
}

main()
  .catch((e) => {
    console.error((e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
