import { pool } from '../lib/db.js';
import { parseRepoUrl } from '../submissions/github.js';
import { describeTables } from '../submissions/schema.js';
import { ingestCode } from './code.js';
import { ingestDashboard } from './dashboard.js';
import { ingestExcel } from './excel.js';
import { ingestNotebook } from './notebook.js';
import { ingestRepo, repoEventLines, type SampleOutput } from './repo.js';
import { ingestSql } from './sql.js';
import { addEvent, downloadSubmissionFile, IngestError } from './util.js';

interface StoredFile {
  path: string;
  name: string;
  mime: string;
  size: number;
}

type Line = { text: string; level: 'info' | 'success' | 'warning' };

/** Runs one ingestion: submission -> evidence bundle (+ live pipeline events). Throws on failure. */
export async function runIngest(submissionId: string): Promise<{ type: string; size_bytes: number; ms: number }> {
  const started = Date.now();
  const {
    rows: [s],
  } = await pool.query(
    `select s.id, s.type, s.github_url, s.deployed_url, s.commit_sha, s.file_paths, s.text_answer, s.sql_answers, s.insights_text,
            s.sample_outputs, s.status, s.is_latest, s.assignment_id, a.sql_schema
       from public.submissions s join public.assignments a on a.id = s.assignment_id
      where s.id = $1`,
    [submissionId],
  );
  if (!s) throw new IngestError('The submission no longer exists.', true);
  await pool.query(`update public.submissions set status = 'processing' where id = $1 and status in ('submitted', 'processing')`, [s.id]);
  await addEvent(s.id, 'ingest_started', 'Reading your work');

  const files = (s.file_paths ?? []) as StoredFile[];
  const download = () => Promise.all(files.map(async (f) => ({ ...f, buffer: await downloadSubmissionFile(f.path) })));
  let bundle: unknown;
  let lines: Line[] = [];

  switch (s.type) {
    case 'sql': {
      const { rows: questions } = await pool.query(`select label, prompt from public.sql_questions where assignment_id = $1 order by position, label`, [s.assignment_id]);
      const tables = describeTables(s.sql_schema ?? '').map((t) => t.name);
      const ev = ingestSql(s.sql_answers ?? [], questions, tables);
      bundle = { kind: 'sql', ...ev };
      lines = [{ text: ev.summary, level: ev.answers.every((a) => a.parsed) ? 'success' : 'warning' }];
      break;
    }
    case 'excel': {
      const [f] = await download();
      if (!f) throw new IngestError('No Excel file was found.', true);
      const ev = await ingestExcel(f.buffer);
      bundle = { file: { name: f.name, path: f.path }, ...ev };
      lines = [{ text: ev.summary, level: 'info' }];
      if (ev.typed_numbers_in_formula_columns.length) {
        lines.push({ text: `${ev.typed_numbers_in_formula_columns.length} typed numbers where a formula is expected`, level: 'warning' });
      }
      break;
    }
    case 'notebook': {
      const [f] = await download();
      if (!f) throw new IngestError('No notebook file was found.', true);
      const ev = ingestNotebook(f.buffer);
      bundle = { file: { name: f.name, path: f.path }, ...ev };
      lines = [{ text: ev.summary, level: 'info' }];
      if (ev.errors.length) lines.push({ text: `${ev.errors.length} ${ev.errors.length === 1 ? 'cell ends' : 'cells end'} in an error (${ev.errors[0].ename})`, level: 'warning' });
      if (ev.not_run.length) lines.push({ text: `${ev.not_run.length} code cells were never run`, level: 'warning' });
      if (ev.out_of_order) lines.push({ text: 'Cells were run out of order', level: 'warning' });
      break;
    }
    case 'dashboard': {
      const ev = await ingestDashboard(await download(), s.insights_text ?? '');
      bundle = ev;
      lines = [{ text: `${ev.summary}; insights ${ev.insights_text.trim() ? 'added' : 'missing'}`, level: 'info' }];
      if ((ev.pages_sent ?? ev.pages) < ev.pages) lines.push({ text: `Only the first ${ev.pages_sent} of ${ev.pages} pages are read`, level: 'warning' });
      break;
    }
    case 'code': {
      const got = await download();
      const ev = await ingestCode(got.map((f) => ({ name: f.name, buffer: f.buffer })), s.text_answer);
      bundle = ev;
      lines = [{ text: ev.summary, level: 'info' }];
      if (ev.genai.libraries.length) lines.push({ text: `GenAI libraries: ${ev.genai.libraries.join(', ')}`, level: 'info' });
      break;
    }
    case 'github': {
      const ref = s.github_url ? parseRepoUrl(s.github_url) : null;
      if (!ref || !s.commit_sha) throw new IngestError('The repository link or locked commit is missing.', true);
      const ev = await ingestRepo(ref, s.commit_sha, { deployedUrl: s.deployed_url, sampleOutputs: (s.sample_outputs ?? []) as SampleOutput[] });
      bundle = ev;
      lines = repoEventLines(ev);
      break;
    }
    default:
      throw new IngestError(`Unknown submission type "${s.type}".`, true);
  }

  const json = JSON.stringify(bundle);
  const size = Buffer.byteLength(json, 'utf8');
  const ms = Date.now() - started;
  await pool.query(
    `insert into public.evidence_bundles (submission_id, type, bundle, size_bytes, ms) values ($1, $2, $3, $4, $5)
     on conflict (submission_id) do update set type = excluded.type, bundle = excluded.bundle, size_bytes = excluded.size_bytes, ms = excluded.ms, created_at = now()`,
    [s.id, s.type, json, size, ms],
  );
  for (const l of lines) await addEvent(s.id, 'ingest_detail', l.text, l.level);
  // The event and the status change land together, so a poll never sees one without the other.
  const db = await pool.connect();
  try {
    await db.query('begin');
    await db.query(`insert into public.evaluation_events (submission_id, stage, message, level) values ($1, 'ingest_done', $2, 'success')`, [s.id, 'Your work was read. Ready for evaluation.']);
    const upd = await db.query(`update public.submissions set status = 'ready_for_evaluation', manual_review_reason = null where id = $1 and status = 'processing'`, [s.id]);
    // Next step: the evaluate job, on the same queue as the ingest job (test servers use their own queue).
    if (upd.rowCount && s.is_latest) {
      await db.query(
        `insert into public.jobs (submission_id, kind, queue)
         select $1, 'evaluate', coalesce((select queue from public.jobs where submission_id = $1 and kind = 'ingest' order by created_at desc limit 1), 'main')
          where not exists (select 1 from public.jobs where submission_id = $1 and kind = 'evaluate' and status in ('queued', 'running'))`,
        [s.id],
      );
    }
    await db.query('commit');
  } catch (e) {
    await db.query('rollback');
    throw e;
  } finally {
    db.release();
  }
  return { type: s.type, size_bytes: size, ms };
}
