/**
 * Round 14 B8/B9: what to upload, in one short line per assignment type, and what to do about a file that is too
 * big. Formats and counts come from the assignment's own `accepts` (the server's validation config); nothing here
 * invents a format or a limit. The size words match server/src/submissions/checks.ts tooBigText. No imports.
 */
export interface Accepts {
  exts: string[]
  maxFiles: number
}

const dotList = (exts: string[]) => {
  const xs = exts.map((e) => `.${e}`)
  return xs.length < 2 ? xs[0] ?? '' : `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}`
}

/** The guidance line above the file picker or link box (null when the type has none). */
export function uploadGuidance(type: string, accepts: Accepts, opts: { genai?: boolean; asksFormulas?: boolean; samplePairs?: number } = {}): string | null {
  const exts = accepts.exts.filter((e) => e !== 'jpeg')
  switch (type) {
    case 'code': {
      const single = exts.filter((e) => e !== 'zip')
      return `Upload your ${dotList(single)} file.${exts.includes('zip') ? ' If your project has more than one file (README, prompt file, config), upload a ZIP.' : ''}`
    }
    case 'notebook':
      return `Upload ${accepts.maxFiles === 1 ? 'one' : `up to ${accepts.maxFiles}`} ${dotList(exts)} notebook. Run all cells and save it first, so the outputs are included.`
    case 'excel':
      return `Upload ${accepts.maxFiles === 1 ? 'one' : `up to ${accepts.maxFiles}`} ${dotList(exts)} workbook.${opts.asksFormulas ? " Keep your formulas; don't paste values over them." : ''}`
    case 'dashboard':
      return `Upload one PDF, or up to ${accepts.maxFiles} PNG/JPG screenshots.`
    case 'github': {
      const base = 'Paste a public GitHub repository link. We check the latest commit at the time you submit.'
      if (!opts.genai) return base
      const n = opts.samplePairs ?? 3
      return `${base} Add ${n} questions and answers from your app. Attaching the PDF you tested with is optional, but it lets us check your answers.`
    }
    case 'sql':
      return 'Write one query per question. You can leave a question blank, but it gets no marks.'
    default:
      return null
  }
}

/** The task asks for formulas (then "Keep your formulas" is worth saying). */
export const asksForFormulas = (text: string) => /\bformulas?\b|\bfunctions?\b|=\s*[A-Z]{2,}\(|\b(?:SUMIFS?|COUNTIFS?|AVERAGEIFS?|[VX]LOOKUP|IF|INDEX|MATCH|SUMPRODUCT)\b/i.test(text)

const mb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${Math.round((n / 1024 / 1024) * 10) / 10} MB`)

/** "This ZIP is 32 MB. The limit is 10 MB. Remove node_modules, build files or datasets and upload again." */
export function tooBigText(name: string, size: number, max: number): string {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? ''
  const head = (what: string) => `This ${what} is ${mb(size)}. The limit is ${mb(max)}.`
  if (ext === 'zip') return `${head('ZIP')} Remove node_modules, build files or datasets and upload again.`
  if (ext === 'ipynb') return `${head('notebook')} Clear very large outputs, but keep the ones your answers need.`
  if (ext === 'pdf') return `${head('PDF')} Export a smaller PDF or smaller screenshots.`
  if (['png', 'jpg', 'jpeg'].includes(ext)) return `${head('image')} Export a smaller PDF or smaller screenshots.`
  if (ext === 'xlsx') return `${head('workbook')} Remove extra sheets or pasted data you don't need, then upload again.`
  return `${name} is ${mb(size)}. The limit is ${mb(max)}.`
}

/** Faculty create page: what students will upload for each type, so the right type is picked. */
export const STUDENT_UPLOADS: Record<string, string> = {
  code: 'Code files: students upload .py, .js or .zip',
  notebook: 'Notebook: students upload one .ipynb with saved outputs',
  excel: 'Excel: students upload one .xlsx workbook',
  dashboard: 'Dashboard: students upload one PDF or up to 5 PNG/JPG screenshots',
  github: 'GitHub: students paste a public repository link',
  sql: 'SQL: students write one query per question',
}
