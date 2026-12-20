import { istHour } from './deadline'

/** "Good morning" / "Good afternoon" / "Good evening" by the time in India (Round 5 P3-20: never the browser's zone). */
export function greeting(date = new Date()): string {
  const h = istHour(date)
  if (h < 12) return 'Good morning'
  if (h < 17) return 'Good afternoon'
  return 'Good evening'
}

/** First name without a title like "Dr." or "Prof.". */
export const firstName = (name: string) => name.replace(/^(Dr|Prof)\.?\s+/i, '').split(' ')[0]

/** "IOI DA 2026 and IOI DS 2026" style list of cohort names. */
export function cohortList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}
