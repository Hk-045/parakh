/**
 * Round 13 #1 (P0): SQL answers typed but not submitted are saved on this device, one draft per student AND
 * assignment. Before this round the key was `parakh:sql-answers:<assignmentId>`, so on a shared browser the next
 * student who opened the same assignment got the previous student's queries. The key now starts with the signed-in
 * student's stable id (never a name, email or role). Old unscoped drafts have no known owner: they are never read,
 * and never deleted either (they belong to nobody we can name).
 */

const PREFIX = 'parakh:sql-answers:'

/** The device key of one student's draft for one assignment. */
export function sqlDraftKey(studentId: string, assignmentId: string): string {
  return `${PREFIX}${studentId}:${assignmentId}`
}

/** Old, unscoped key (before Round 13). Only used by tests to prove it is ignored. */
export function legacySqlDraftKey(assignmentId: string): string {
  return `${PREFIX}${assignmentId}`
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** The saved answers (n boxes), or n empty strings. Never reads another student's or an unscoped draft. */
export function readSqlDraft(studentId: string, assignmentId: string, n: number): string[] {
  const empty = Array<string>(n).fill('')
  if (!studentId || !assignmentId) return empty
  try {
    const saved = JSON.parse(storage()?.getItem(sqlDraftKey(studentId, assignmentId)) ?? '[]')
    return Array.isArray(saved) ? Array.from({ length: n }, (_, i) => (typeof saved[i] === 'string' ? saved[i] : '')) : empty
  } catch {
    return empty
  }
}

/** Saves the answers; an all-blank draft is removed instead (so "Draft saved" never shows for nothing). */
export function writeSqlDraft(studentId: string, assignmentId: string, answers: string[]): void {
  if (!studentId || !assignmentId) return
  const s = storage()
  if (!s) return
  try {
    if (answers.some((x) => x.trim() !== '')) s.setItem(sqlDraftKey(studentId, assignmentId), JSON.stringify(answers))
    else s.removeItem(sqlDraftKey(studentId, assignmentId))
  } catch {
    /* storage full or blocked: the answers still live in memory */
  }
}

/** True when this student has a non-blank SQL draft for this assignment on this device. */
export function hasSqlDraft(studentId: string | undefined, assignmentId: string): boolean {
  if (!studentId || !assignmentId) return false
  try {
    const saved = JSON.parse(storage()?.getItem(sqlDraftKey(studentId, assignmentId)) ?? '[]')
    return Array.isArray(saved) && saved.some((x) => typeof x === 'string' && x.trim() !== '')
  } catch {
    return false
  }
}

/**
 * After a successful submit: remove the draft only if it is still exactly what was submitted. A draft typed after
 * the submit (another tab, or keystrokes during the request) is newer work and stays.
 */
export function clearSubmittedSqlDraft(studentId: string, assignmentId: string, submitted: string[]): boolean {
  const s = storage()
  if (!s || !studentId) return false
  const key = sqlDraftKey(studentId, assignmentId)
  try {
    const raw = s.getItem(key)
    if (raw === null) return true
    const saved = JSON.parse(raw)
    if (Array.isArray(saved) && sameAnswers(saved, submitted)) {
      s.removeItem(key)
      return true
    }
  } catch {
    /* unreadable draft: leave it */
  }
  return false
}

export function sameAnswers(a: unknown[], b: string[]): boolean {
  const n = Math.max(a.length, b.length)
  for (let i = 0; i < n; i++) if (String(a[i] ?? '').trim() !== String(b[i] ?? '').trim()) return false
  return true
}
