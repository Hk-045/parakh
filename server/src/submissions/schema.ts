/** Tables and columns from CREATE TABLE statements, for the student's schema view. */
export interface TableInfo {
  name: string;
  columns: { name: string; type: string }[];
}

const CONSTRAINT = /^(primary|foreign|unique|check|constraint)\b/i;
const unquote = (s: string) => s.replace(/^["`[]|["`\]]$/g, '');

function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of body) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

export function describeTables(schema: string): TableInfo[] {
  const clean = schema.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const tables: TableInfo[] = [];
  for (const m of clean.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?([`"[]?[\w]+[`"\]]?)\s*\(([\s\S]*?)\)\s*;/gi)) {
    const columns = splitTopLevel(m[2])
      .filter((p) => !CONSTRAINT.test(p))
      .map((p) => {
        const [name, type = ''] = p.split(/\s+/);
        return { name: unquote(name), type: /^[A-Za-z]+/.test(type) ? type.toUpperCase().replace(/\(.*$/, '') : '' };
      });
    tables.push({ name: unquote(m[1]), columns });
  }
  return tables;
}
