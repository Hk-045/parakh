/**
 * Round 14.2 #1 (client words; the server names the questions in sql_check.typed_in / sql.typed_in).
 * "5 of 5 outputs match the expected result", and "Q2 and Q5 match, but the answers look typed in, so they earned no credit."
 */
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

export const outputsMatchText = (matched: number, total: number) => `${matched} of ${total} ${total === 1 ? 'output matches' : 'outputs match'} the expected result`

export function typedInLine(qs: string[]): string {
  return `${list(qs)} ${qs.length === 1 ? 'matches' : 'match'}, but the ${qs.length === 1 ? 'answer looks' : 'answers look'} typed in, so ${qs.length === 1 ? 'it' : 'they'} earned no credit.`
}

/** The queue reason from the flag: "Outputs match, but Q2 and Q5 look typed in". */
export const TYPED_IN_PREFIX = 'Outputs match, but'
export const typedInReason = (detail: string) => detail.split(/, so /)[0].replace(/[.\s]+$/, '')
