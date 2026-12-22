/**
 * Round 14 A6: an Excel task that names a sheet the downloaded workbook does not have ("On the Sales sheet, enter
 * formulas in E2 and F2" while the workbook's only sheet is "Data"). Shown before publish as a warning; the
 * faculty's text is never changed. A sheet the student is told to create ("Add a sheet called Summary") is fine.
 * Pure, unit-tested (test:round14).
 */

/** Every dataset workbook Parakh stores has one sheet, "Data" (excelDataset.ts datasetTableXlsx). */
export const DATASET_SHEETS = ['Data'];

const NAMED_BEFORE = /\b(?:on|in|from|to|into|of|open|use|using|the)\s+(?:the\s+|a\s+|your\s+)?["'“‘]?([A-Z][A-Za-z0-9_]*(?:\s[A-Z][A-Za-z0-9_]*){0,2})["'”’]?\s+(?:sheet|tab|worksheet)\b/g;
const NAMED_AFTER = /\b(?:[Ss]heet|[Tt]ab|[Ww]orksheet)\s+(?:called|named|titled)\s+["'“‘]?([A-Za-z][A-Za-z0-9_]*(?:\s[A-Z][A-Za-z0-9_]*){0,2})["'”’]?/g;
/** The sentence tells the student to make the sheet: no warning for it. */
const CREATES = /\b(?:create|add|make|insert|build|set up|new)\b/i;
const NOT_NAMES = new Set(['the', 'a', 'an', 'this', 'that', 'same', 'each', 'every', 'one', 'another', 'separate', 'your', 'new', 'first', 'second', 'excel', 'workbook', 'data sheet']);

const sentences = (t: string) => t.split(/\n+/).flatMap((l) => l.split(/(?<=[.!?])\s+/)).map((x) => x.trim()).filter(Boolean);

/** Sheet names the task text uses that the workbook does not have (first spelling kept). */
export function missingSheets(texts: string[], workbookSheets: string[]): string[] {
  const have = new Set(workbookSheets.map((s) => s.toLowerCase()));
  const out: string[] = [];
  for (const s of sentences(texts.filter(Boolean).join('\n'))) {
    if (CREATES.test(s)) continue;
    for (const re of [NAMED_BEFORE, NAMED_AFTER]) {
      for (const m of s.matchAll(re)) {
        const name = m[1].trim();
        const low = name.toLowerCase();
        if (NOT_NAMES.has(low) || have.has(low) || out.some((o) => o.toLowerCase() === low)) continue;
        out.push(name);
      }
    }
  }
  return out;
}

export const SHEET_WARNING_PREFIX = 'Your instructions mention a sheet called';

/** "Your instructions mention a sheet called Sales, but the workbook has Data." */
export function sheetWarnings(texts: string[], workbookSheets: string[]): string[] {
  const has = workbookSheets.length === 1 ? workbookSheets[0] : workbookSheets.join(', ');
  return missingSheets(texts, workbookSheets).map((n) => `${SHEET_WARNING_PREFIX} ${n}, but the workbook has ${has}.`);
}
