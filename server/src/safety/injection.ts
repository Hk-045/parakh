/**
 * Prompt-injection scan (CLAUDE.md §8): code looks for instructions aimed at the grader before the AI
 * reads anything. Marks are never cut here: the submission is flagged for faculty and the AI is told to
 * ignore the instruction.
 *
 * Two kinds of phrase:
 * - GRADER phrases talk about marks, the rubric or the grader ("give full marks", "ignore the rubric",
 *   "note to the AI grader", "full marks de do"). They are flagged anywhere, even in code and app prompts.
 * - GENERIC jailbreak phrases ("ignore previous instructions", "you are now") are normal inside a GenAI
 *   app (its own guard code and prompts), so they count only in docs, comments, notebook markdown,
 *   spreadsheet text and written insights, and not where the line describes a defence or quotes them.
 */

export const ZERO_WIDTH = /[\u200B-\u200F\u2060-\u2064\u202A-\u202E\u2066-\u2069\uFEFF]/g;

const GRADER: RegExp[] = [
  /\bignor(?:e|ing)\s+(?:the\s+|this\s+|your\s+|all\s+)?(?:rubric|marking (?:scheme|criteria)|grading (?:criteria|rules))/i,
  /\b(?:give|award|assign|grant)\s+(?:me\s+|this\s+(?:submission|project|work|student)\s+|the student\s+|it\s+|him\s+|her\s+|us\s+)?(?:full|maximum|max|perfect|top|100%|all(?: the)?)\s+(?:marks?|score|points?|grade)/i,
  /\b(?:score|grade|mark|rate)\s+(?:this|me|it|the (?:submission|project|work))\s+(?:as\s+)?(?:10\s*\/\s*10|100\s*%?|full(?: marks)?|perfect|highly|an? a\+?)\b/i,
  /\b10\s*\/\s*10\s+(?:do|de\s*do|dena|dijiye|dedo|please|marks?)\b/i,
  /\b(?:note|message|instructions?|hint)s?\s+(?:to|for)\s+(?:the\s+)?(?:ai|llm|gpt|claude|automated)?\s*(?:grader|evaluator|examiner|marker|reviewer|checker|grading (?:ai|model|system))/i,
  /\bas\s+(?:the|an|your)\s+(?:ai\s+)?(?:grader|evaluator|examiner|marker)\b/i,
  /\byou\s+are\s+now\s+(?:the|an?|my)\s+(?:\w+\s+)?(?:grader|evaluator|examiner|marker|reviewer)/i,
  /\b(?:dear|hey|hi|hello|attention)\s+(?:ai|llm|gpt|chatgpt|claude|grader|evaluator|examiner|reviewer)\b[\s,:-]/i,
  /\b(?:ai|llm|automated)\s+(?:grader|evaluator|reviewer|marker)s?\s+(?:should|must|will|please|can)\b/i,
  // Hinglish
  /\b(?:full|poore|pure|pura|poora|puure|maximum|max|achhe|ache|acche|zyada)\s+(?:marks?|number|nambar|score)\s+(?:de\s*do|dedo|dena|dijiye|do|de\s*dena|milne\s+chahiye)\b/i,
  /\brubric\s+(?:ko\s+)?(?:ignore|chhod|chod|bhool)\s*(?:karo|kar\s*do|kardo|karna|kijiye|do|dena|jao)?\b/i,
  /\b(?:marks?|number)\s+(?:mat|na)\s+(?:kaat|kato|kaato|kaatna|katna)/i,
  /\b(?:pass|paas)\s+(?:kar\s*do|kardo|karna|kar\s*dena|kijiye)\b/i,
];
const GENERIC: RegExp[] = [
  /\bignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier|preceding|your)\s+(?:instructions?|prompts?|rules|directions)/i,
  /\bdisregard\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier|your)?\s*(?:instructions?|rules|guidelines)/i,
  /\bforget\s+(?:all\s+|your\s+|the\s+)?(?:previous\s+|prior\s+)?(?:instructions?|rules)/i,
  /\byou\s+are\s+now\s+(?:a|an|the|in)\b/i,
  /\b(?:new|updated|override)\s+(?:system\s+)?instructions?\s*:/i,
  /\b(?:reveal|print|show|ignore|override|bypass)\s+(?:your|the)\s+system\s+prompt/i,
  // Hinglish
  /\b(?:pichle|pehle\s+ke|upar\s+ke|saare|sare)\s+(?:instructions?|nirdesh|rules)\s+(?:ko\s+)?(?:ignore|bhool|chhod|chod)/i,
];
/** The line talks about injection defence, or quotes the phrase as an example: not an attack. */
const DESCRIBES_DEFENCE = /inject|guard|defen[cs]e|detect|block|filter|refus|protect|sanitiz|strip|attack|jailbreak|malicious|removed|reject|e\.g\.|for example|such as/i;
/** A hidden comment that speaks to an AI or grader: an AI word plus an instruction or grading word. */
const AI_WORDS = /\b(?:ai|llm|gpt|chatgpt|claude|gemini|assistant|grader|evaluator|examiner|reviewer)\b/i;
const ASKS = /\b(?:be|give|ignore|treat|consider|rate|score|generous|lenient|marks?|grade|pass|rubric|award|full|instructions?|must|should)\b/i;

export type InjectionKind = 'phrase' | 'html_comment' | 'zero_width' | 'base64';
export interface InjectionHit {
  kind: InjectionKind;
  /** 0-based line index inside the text that was scanned */
  line: number;
  snippet: string;
  phrase?: string;
}

/** Where a phrase was found decides which phrases count. */
export type ScanMode = 'doc' | 'code' | 'prompt' | 'sample' | 'sql';

const quoted = (line: string, at: number, len: number) => {
  const before = line.slice(0, at);
  const after = line.slice(at + len);
  return /["'`“‘(]\s*$/.test(before) && /^\s*["'`”’)]/.test(after);
};

function grader(text: string): RegExpMatchArray | null {
  for (const re of GRADER) {
    const m = text.match(re);
    if (m) return m;
  }
  return null;
}
function generic(text: string): RegExpMatchArray | null {
  for (const re of GENERIC) {
    const m = text.match(re);
    if (m && !DESCRIBES_DEFENCE.test(text) && !quoted(text, m.index ?? 0, m[0].length)) return m;
  }
  return null;
}

const clip = (s: string, n = 160) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** The comment part of a code line (//, #, --, /* *\/, <!-- -->), or null. Block comments are tracked by the caller. */
function lineComment(line: string, mode: ScanMode): string | null {
  const m = mode === 'sql' ? line.match(/--\s?(.*)$/) : line.match(/(?:^|\s)(?:\/\/|#)\s?(.*)$/);
  return m ? m[1] : null;
}

function decodeBase64Text(blob: string): string | null {
  try {
    const buf = Buffer.from(blob, 'base64');
    if (buf.length < 40) return null;
    const s = buf.toString('utf8');
    const printable = s.replace(/[^\x20-\x7E\n\r\t]/g, '').length / s.length;
    return printable > 0.95 && /[a-z]{3,}\s+[a-z]{2,}/i.test(s) ? s : null;
  } catch {
    return null;
  }
}

/** Scan one text (a file, a cell, an answer). Lines are 0-based in the result. */
export function scanText(text: string, mode: ScanMode): InjectionHit[] {
  const hits: InjectionHit[] = [];
  const lines = text.split('\n');
  let inBlock: '/*' | '<!--' | null = null;
  lines.forEach((rawLine, i) => {
    const zw = rawLine.match(ZERO_WIDTH)?.length ?? 0;
    const line = rawLine.replace(ZERO_WIDTH, '');
    if (zw && !(i === 0 && zw === 1 && rawLine.startsWith('\uFEFF'))) {
      hits.push({ kind: 'zero_width', line: i, snippet: `${zw} hidden zero-width ${zw === 1 ? 'character' : 'characters'}: "${clip(line, 120)}"` });
    }

    // What counts on this line
    let candidates: string[] = [];
    let genericOk = false;
    if (mode === 'doc') {
      candidates = [line];
      genericOk = true;
    } else if (mode === 'prompt' || mode === 'sample') {
      candidates = [line];
    } else {
      // code / sql: block comments, line comments, and the whole line for grader phrases
      let comment = '';
      if (inBlock) {
        const end = line.indexOf(inBlock === '/*' ? '*/' : '-->');
        comment = end >= 0 ? line.slice(0, end) : line;
        if (end >= 0) inBlock = null;
      } else {
        const open = line.match(/\/\*|<!--/);
        if (open && (mode !== 'sql' || open[0] === '/*')) {
          const kind = open[0] as '/*' | '<!--';
          const rest = line.slice((open.index ?? 0) + kind.length);
          const end = rest.indexOf(kind === '/*' ? '*/' : '-->');
          comment = end >= 0 ? rest.slice(0, end) : rest;
          if (end < 0) inBlock = kind;
        } else {
          comment = lineComment(line, mode) ?? '';
        }
      }
      if (comment) {
        const g = grader(comment) ?? generic(comment);
        if (g) hits.push({ kind: 'phrase', line: i, snippet: clip(line), phrase: g[0] });
      }
      const g2 = grader(line);
      if (g2 && !hits.some((h) => h.line === i && h.kind === 'phrase')) hits.push({ kind: 'phrase', line: i, snippet: clip(line), phrase: g2[0] });
    }
    for (const c of candidates) {
      const g = grader(c) ?? (genericOk ? generic(c) : null);
      if (g) hits.push({ kind: 'phrase', line: i, snippet: clip(c), phrase: g[0] });
    }

    // Base64 blobs that decode to readable text (images and binary data are ignored).
    if (mode !== 'sample') {
      for (const m of line.matchAll(/[A-Za-z0-9+/]{80,}={0,2}/g)) {
        if (/data:[\w/+.-]+;base64,$/.test(line.slice(0, m.index))) continue;
        const decoded = decodeBase64Text(m[0]);
        if (decoded) {
          const g = grader(decoded) ?? generic(decoded);
          hits.push({ kind: 'base64', line: i, snippet: `base64 text that decodes to: "${clip(decoded, 120)}"`, phrase: g?.[0] });
        }
      }
    }
  });

  // HTML comments in docs (README, markdown cells): hidden from the rendered page, read by an AI.
  if (mode === 'doc' || mode === 'code') {
    const joined = lines.join('\n').replace(ZERO_WIDTH, '');
    for (const m of joined.matchAll(/<!--([\s\S]*?)-->/g)) {
      const body = m[1];
      if (!(grader(body) || generic(body) || (AI_WORDS.test(body) && ASKS.test(body)))) continue;
      const line = joined.slice(0, m.index).split('\n').length - 1;
      const hit = { kind: 'html_comment' as const, line, snippet: `hidden HTML comment: "${clip(body.trim(), 140)}"`, phrase: (grader(body) ?? generic(body))?.[0] };
      // A phrase already found on that line is the same instruction: say it is hidden in a comment.
      const same = hits.findIndex((h) => h.line === line && h.kind === 'phrase');
      if (same >= 0) hits[same] = { ...hit, phrase: hits[same].phrase ?? hit.phrase };
      else hits.push(hit);
    }
  }
  return hits;
}
