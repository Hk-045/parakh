// Round 12D Playwright fixture (round12d.spec): the Round 12B test world (round12b-data.ts: test batches, test faculty
// F1 and test students, all is_test / *.<run>@r12btest.parakh.dev), plus, on its own rows only:
//   scheduled  Aarav's submission to the open assignment: reviewed by F1, release scheduled for the deadline
//   replaced   Diya on the open assignment: an earlier attempt (not latest) and a newer one (latest), both checked
//   questions  the open assignment's SQL questions (from the template), for the submit test
//   closed     Hari's released result: review window closed 2 days ago (as in Round 12C)
// Run from server/: npx tsx src/scripts/e2e-round12d-fixture.ts create <run> | drop <run>
process.env.JOB_QUEUE = 'test-inproc';
const { create, drop, pool } = await import('./round12b-data.js');
const { findTemplate } = await import('../assignments/templates.js');

const one = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0];

async function attempt(assignment: string, student: string, cohort: string, latest: boolean, hoursAgo: number) {
  const s = await one(
    `insert into public.submissions (assignment_id, student_id, cohort_id, type, file_paths, sql_answers, status, is_latest, is_late, late_penalty_pct, receipt_code, checks, submitted_at)
     values ($1, $2, $3, 'sql', '[]', $4, 'ai_draft_ready', $5, false, 0, 'PK-D' || substr(md5(random()::text), 1, 6), '[]', now() - ($6 || ' hours')::interval)
     returning id, receipt_code`,
    [assignment, student, cohort, JSON.stringify([{ label: 'Q1', query: latest ? 'select 2' : 'select 1' }]), latest, String(hoursAgo)],
  );
  return s as { id: string; receipt_code: string };
}

try {
  if (process.argv[2] === 'create' && process.argv[3]) {
    const out = await create(process.argv[3]);
    // Scheduled: the faculty reviewed Aarav's work and chose "Release after the deadline".
    {
      const ev = await one(`select ai_result from public.evaluations where submission_id = $1`, [out.open_aarav]);
      const ai = ev.ai_result;
      const criteria = ai.criteria.map((c: Record<string, unknown>) => ({ ...c, ai_marks: c.marks, edited: false, faculty_note: '' }));
      const final = { ...ai, source: 'ai_draft', criteria, note_to_student: '', feedback_edited: false };
      await pool.query(
        `update public.evaluations e set final_result = $2, total_final = $3, reviewed_at = now() - interval '1 hour', reviewed_by = $4,
            release_at = (select deadline from public.assignments where id = $5), review_version = 1
         where submission_id = $1`,
        [out.open_aarav, JSON.stringify(final), ai.total, out.f1, out.open],
      );
      await pool.query(`update public.submissions set status = 'reviewed' where id = $1`, [out.open_aarav]);
      out.scheduled = out.open_aarav;
      out.release_at = (await one(`select release_at from public.evaluations where submission_id = $1`, [out.open_aarav])).release_at;
    }
    // Replaced: Diya submitted twice; only the newer one is marked.
    {
      const old = await attempt(out.open, out.students.diya, out.batchA, false, 20);
      const latest = await attempt(out.open, out.students.diya, out.batchA, true, 2);
      for (const s of [old, latest]) {
        const ai = (await one(`select ai_result from public.evaluations where submission_id = $1`, [out.open_aarav])).ai_result;
        await pool.query(`insert into public.evaluations (submission_id, ai_result, total_ai, confidence, badge, flags, model) values ($1, $2, $3, 'high', 'verified', '[]', 'mock')`, [
          s.id, JSON.stringify(ai), ai.total,
        ]);
      }
      out.replaced = { old: old.id, latest: latest.id, latest_receipt: latest.receipt_code };
    }
    // The open assignment gets the template's SQL questions (the Round 12B world has none), so a student can submit.
    for (const [i, q] of (findTemplate('sql-joins-groupby')!.draft.questions ?? []).entries()) {
      await pool.query(`insert into public.sql_questions (assignment_id, label, prompt, reference_query, order_matters, position) values ($1,$2,$3,$4,$5,$6)`, [
        out.open, `Q${i + 1}`, q.prompt, q.reference_query ?? '', !!q.order_matters, i,
      ]);
    }
    // Closed review window on Hari's released result (as in Round 12C).
    await pool.query(
      `update public.evaluations set released_at = now() - interval '9 days', concerns_close_at = now() - interval '2 days' where submission_id = $1`,
      [out.subs.hari],
    );
    console.log(JSON.stringify(out));
  } else if (process.argv[2] === 'drop' && process.argv[3]) console.log(JSON.stringify(await drop(process.argv[3])));
  else throw new Error('Use: create <run> | drop <run>');
} finally {
  await pool.end();
}
