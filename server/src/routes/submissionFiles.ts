import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../lib/db.js';
import { HttpError, requireAuth } from '../middleware/auth.js';
import { SUBMISSION_BUCKET, signedUrl } from '../lib/storage.js';

/**
 * A submitted file as a short-lived signed link. Only the student who submitted it, or a faculty
 * member who teaches a cohort the assignment was given to, may open it.
 */
export const submissionFilesRouter = Router();

submissionFilesRouter.get('/submissions/:id/files/:index', requireAuth, async (req, res) => {
  const id = req.params.id;
  const index = Number(req.params.index);
  if (!z.string().uuid().safeParse(id).success || !Number.isInteger(index) || index < 0) throw new HttpError(404, 'File not found.');
  const user = req.user!;
  const { rows } = await pool.query(
    `select s.file_paths, s.student_id,
            exists (select 1 from public.assignment_cohorts ac
                      join public.cohort_faculty cf on cf.cohort_id = ac.cohort_id
                     where ac.assignment_id = s.assignment_id and cf.faculty_id = $2) as teaches
       from public.submissions s where s.id = $1`,
    [id, user.id],
  );
  const s = rows[0];
  const allowed = s && ((user.role === 'student' && s.student_id === user.id) || (user.role === 'faculty' && s.teaches));
  if (!allowed) throw new HttpError(404, 'File not found.');
  const file = (s.file_paths as { path: string; name: string }[])[index];
  if (!file) throw new HttpError(404, 'File not found.');
  try {
    // Two short-lived links: one opens the file in the browser, one downloads it under its own name.
    const [view, download] = await Promise.all([signedUrl(SUBMISSION_BUCKET, file.path), signedUrl(SUBMISSION_BUCKET, file.path, file.name)]);
    res.json({ url: download.url, view_url: view.url, download_url: download.url, expires_in: download.expires_in, name: file.name });
  } catch (e) {
    console.error('[files]', (e as Error).message);
    throw new HttpError(502, "Couldn't open the file. Try again.");
  }
});
