import { createHash } from 'node:crypto';
import { parseRepoUrl } from '../submissions/github.js';

/**
 * Round 14 A4: what identifies the student's work itself, so two students handing in the same file (or the same
 * repo at the same commit) can be told apart from a student's own resubmission. File names are ignored (a renamed
 * copy is still the same file). Null when there is no file or repo: SQL answers and pasted text are short and often
 * legitimately alike, so they never count as "the same file".
 */
export function workHash(type: string, s: { github_url?: string | null; commit_sha?: string | null }, files: { buffer: Buffer }[]): string | null {
  const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
  if (type === 'github') {
    const ref = s.github_url ? parseRepoUrl(s.github_url) : null;
    if (!ref || !s.commit_sha) return null;
    // Owner and repo names are case-insensitive on GitHub; the subfolder is part of what was submitted.
    return sha(`repo:${ref.owner.toLowerCase()}/${ref.repo.toLowerCase()}:${ref.path ?? ''}@${s.commit_sha.toLowerCase()}`);
  }
  if (type === 'sql' || !files.length) return null;
  return sha(`files:${files.map((f) => sha(f.buffer)).sort().join(',')}`);
}
