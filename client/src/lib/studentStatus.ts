import { formatIst } from './deadline'
import type { Tone } from '@/components/StatusBadge'

/**
 * Round 12D #1/#2: where one submission stands, as a student reads it. The ONE place that turns a stored status
 * into student words: home rows, the assignment page, the receipt and its progress, processing details, the results
 * list and notifications all call this, so two screens can never disagree (e.g. home "results open on 27 Dec" while
 * the submission page says "Waiting for faculty review").
 *
 *   replaced      an earlier attempt: the student submitted a newer version (historical, nothing runs)
 *   released      the result is out
 *   scheduled     reviewed by faculty; the result opens at release_at (the review is finished)
 *   manual        we could not finish checking it; the faculty marks it by hand
 *   paused        checking is paused (daily limit) and resumes by itself
 *   checking      our pipeline is reading / checking it
 *   with_faculty  checked; waiting for the faculty's review
 *
 * Nothing here reveals marks, feedback or expected answers: it only reads the status and the release time.
 */
export type StudentStatusKey = 'replaced' | 'released' | 'scheduled' | 'manual' | 'paused' | 'checking' | 'with_faculty'

export interface StatusInput {
  status: string
  /** false: an earlier attempt (a newer submission replaced it) */
  is_latest: boolean
  /** The faculty scheduled the release for this time (null/undefined when not scheduled) */
  release_at?: string | null
  /** A released result is attached (the receipt and the home row know this) */
  released?: boolean
  is_late?: boolean
  /** The pipeline wrote an eval_paused event (checking resumes by itself) */
  paused?: boolean
}

export interface StatusStep {
  key: 'received' | 'checking' | 'review' | 'scheduled' | 'result'
  label: string
  state: 'done' | 'current' | 'upcoming' | 'stopped'
  detail?: string
}

export interface StudentStatus {
  key: StudentStatusKey
  /** Short badge text ("Checking your work", "Reviewed · results open on 27 Dec, 23:59 IST") */
  label: string
  tone: Tone
  /** One sentence: where the work is and what happens next */
  line: string
  /** Simple progress (no percentage, no time estimate). Empty for an earlier submission. */
  steps: StatusStep[]
  /** Something may still change without a person acting (polling makes sense) */
  active: boolean
  /** We send a notification when the result is out (only promised where it is true) */
  notifies: boolean
}

export const CHECKING_STATUSES = ['submitted', 'processing', 'ready_for_evaluation', 'evaluating']
export const WITH_FACULTY_STATUSES = ['ai_draft_ready', 'under_review', 'reviewed']
export const MANUAL_STATUSES = ['needs_manual_review', 'manual_review']

export const REPLACED_TITLE = 'Earlier submission'
export const REPLACED_LINE = 'You submitted a newer version. Only your latest submission is used for marking.'
export const REPLACED_BADGE = 'Replaced by a newer submission'

/** "Your work has been reviewed. Your result will be available on 27 Dec, 23:59 IST." */
export const scheduledLine = (releaseAt: string) => `Your work has been reviewed. Your result will be available on ${formatIst(releaseAt)}.`

export function studentStatus(s: StatusInput): StudentStatus {
  const released = s.released || s.status === 'released'
  const late = s.is_late ? ' · Late' : ''
  if (!s.is_latest && !released) {
    return { key: 'replaced', label: REPLACED_BADGE, tone: 'neutral', line: REPLACED_LINE, steps: [], active: false, notifies: false }
  }
  const step = (key: StatusStep['key'], label: string, state: StatusStep['state'], detail?: string): StatusStep => ({ key, label, state, ...(detail ? { detail } : {}) })
  if (released) {
    return {
      key: 'released',
      label: 'Released',
      tone: 'success',
      line: 'Your result is available.',
      steps: [step('received', 'Received', 'done'), step('checking', 'Checking', 'done'), step('review', 'Faculty review', 'done'), step('result', 'Result available', 'done')],
      active: false,
      notifies: false,
    }
  }
  const manual = MANUAL_STATUSES.includes(s.status)
  const withFaculty = WITH_FACULTY_STATUSES.includes(s.status)
  // A release time only means "scheduled" once the review is done (never while we are still checking).
  if (s.release_at && (withFaculty || manual)) {
    return {
      key: 'scheduled',
      label: `Reviewed · results open on ${formatIst(s.release_at)}`,
      tone: 'neutral',
      line: scheduledLine(s.release_at),
      steps: [
        step('received', 'Received', 'done'),
        step('checking', 'Checking', 'done'),
        step('review', 'Faculty review', 'done'),
        step('scheduled', 'Result scheduled', 'current', `Opens ${formatIst(s.release_at)}`),
        step('result', 'Result available', 'upcoming'),
      ],
      active: false,
      notifies: true,
    }
  }
  if (manual) {
    return {
      key: 'manual',
      label: 'Needs manual review',
      tone: 'error',
      line: "We couldn't finish checking your work. Your faculty will mark it by hand.",
      steps: [
        step('received', 'Received', 'done'),
        step('checking', 'Checking', 'stopped', "We couldn't finish checking your work automatically."),
        step('review', 'Faculty review', 'current', 'Your faculty will mark it by hand.'),
        step('result', 'Result available', 'upcoming'),
      ],
      active: false,
      notifies: true,
    }
  }
  if (withFaculty) {
    return {
      key: 'with_faculty',
      label: `Waiting for faculty review${late}`,
      tone: s.is_late ? 'warning' : 'neutral',
      line: 'Your work has been checked. Your faculty will review it before publishing your marks.',
      steps: [step('received', 'Received', 'done'), step('checking', 'Checking', 'done'), step('review', 'Faculty review', 'current'), step('result', 'Result available', 'upcoming')],
      active: false,
      notifies: true,
    }
  }
  const paused = !!s.paused && s.status === 'ready_for_evaluation'
  return {
    key: paused ? 'paused' : 'checking',
    label: `Checking your work${late}`,
    tone: s.is_late ? 'warning' : 'neutral',
    line: paused ? 'Checking is paused for now and resumes automatically. Nothing is lost.' : "We're checking your work.",
    steps: [
      step('received', 'Received', 'done'),
      step('checking', 'Checking', 'current', paused ? 'Paused: the daily checking limit was reached. It resumes automatically.' : undefined),
      step('review', 'Faculty review', 'upcoming'),
      step('result', 'Result available', 'upcoming'),
    ],
    active: true,
    notifies: true,
  }
}

/**
 * Round 12D #3: a student's score as a percentage, from the raw marks shown next to it: at most one decimal, no
 * trailing zero (15/20 → "75%", 11.5/20 → "57.5%", 24.5/30 → "81.7%"). Null when there is no maximum to divide by.
 * Display only: stored marks and every average definition stay as they are.
 */
export function scorePct(marks: number | null | undefined, max: number | null | undefined): string | null {
  if (marks === null || marks === undefined || max === null || max === undefined) return null
  const m = Number(marks)
  const x = Number(max)
  if (!Number.isFinite(m) || !Number.isFinite(x) || x <= 0) return null
  // Round half up on the tenth (57.45 → 57.5), done on an integer to keep float noise out (81.666… → 81.7).
  const tenths = Math.round(Number(((m / x) * 1000).toFixed(6)))
  const v = tenths / 10
  return `${Number.isInteger(v) ? v.toFixed(0) : v.toFixed(1)}%`
}
