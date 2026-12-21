/** Round 12D #19: "1 student", "2 students" (one helper, so a count never reads "1 students"). */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

/** Round 12D #19: a raw status key ("ready_for_evaluation") as words ("Ready for evaluation"), never the enum itself. */
export function humanize(key: string): string {
  const t = String(key ?? '').replace(/[_-]+/g, ' ').trim()
  return t ? t[0].toUpperCase() + t.slice(1).toLowerCase() : ''
}
