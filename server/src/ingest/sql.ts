import { guardQuery } from '../engines/sql/guard.js';

/** Each SQL answer, parsed. Comparing with the expected output happens at evaluation (Day 3). */
export interface SqlEvidence {
  answers: { label: string; prompt: string; query: string; lines: number; parsed: boolean; problem: string | null; tables: string[] }[];
  summary: string;
}

export function ingestSql(answers: { label: string; query: string }[], questions: { label: string; prompt: string }[], knownTables: string[]): SqlEvidence {
  const known = new Set(knownTables.map((t) => t.toLowerCase()));
  const out = questions.map((q) => {
    const query = answers.find((a) => a.label === q.label)?.query ?? '';
    const g = guardQuery(query);
    const referenced = [...query.matchAll(/\b(?:from|join)\s+["`[]?(\w+)/gi)].map((m) => m[1].toLowerCase());
    return {
      label: q.label,
      prompt: q.prompt,
      query,
      lines: query ? query.split('\n').length : 0,
      parsed: g.ok,
      problem: g.ok ? null : g.error,
      tables: [...new Set(referenced.filter((t) => known.size === 0 || known.has(t)))],
    };
  });
  const parsed = out.filter((a) => a.parsed).length;
  return { answers: out, summary: `${parsed} of ${out.length} ${out.length === 1 ? 'query' : 'queries'} parsed` };
}
