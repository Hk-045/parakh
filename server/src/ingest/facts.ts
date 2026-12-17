/**
 * A short, readable summary of an evidence bundle for the faculty side panel:
 * what was read (files, formulas, queries) and what stood out. No grading here.
 */
export interface Fact {
  label: string;
  value: string;
  tone?: 'warning';
}

type Any = any; // bundles are stored as jsonb; each ingester defines its own shape

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function bundleFacts(type: string, b: Any): { summary: string; facts: Fact[] } {
  const facts: Fact[] = [];
  switch (type) {
    case 'sql': {
      const answers = (b.answers ?? []) as Any[];
      const parsed = answers.filter((a) => a.parsed).length;
      facts.push({ label: 'Queries', value: `${parsed} of ${answers.length} parsed`, tone: parsed < answers.length ? 'warning' : undefined });
      for (const a of answers.filter((x) => !x.parsed)) facts.push({ label: a.label, value: a.problem ?? 'No answer', tone: 'warning' });
      break;
    }
    case 'excel': {
      const sheets = (b.sheets ?? []) as Any[];
      facts.push({ label: 'Sheets', value: sheets.map((s) => s.name).join(', ') || 'none' });
      facts.push({ label: 'Formulas', value: String(sheets.reduce((n, s) => n + (s.formula_count ?? 0), 0)) });
      const charts = (b.charts ?? []) as Any[];
      facts.push({ label: 'Charts', value: charts.length ? charts.map((c) => `${c.title ?? 'untitled'} (${(c.types ?? []).join('/') || 'chart'})`).join(', ') : 'none' });
      if (b.pivot_tables) facts.push({ label: 'Pivot tables', value: String(b.pivot_tables) });
      const typed = (b.typed_numbers_in_formula_columns ?? []) as Any[];
      if (typed.length) facts.push({ label: 'Typed numbers', value: typed.map((t) => `${t.sheet}!${t.cell}`).join(', ') + ' (formula expected)', tone: 'warning' });
      break;
    }
    case 'notebook': {
      facts.push({ label: 'Cells', value: `${plural(b.code_cells ?? 0, 'code cell')}, ${plural(b.markdown_cells ?? 0, 'markdown cell')}` });
      const errors = (b.errors ?? []) as Any[];
      if (errors.length) facts.push({ label: 'Errors', value: errors.map((e) => `cell ${e.cell}: ${e.ename}`).join(', '), tone: 'warning' });
      if (b.not_run?.length) facts.push({ label: 'Never run', value: plural(b.not_run.length, 'cell'), tone: 'warning' });
      if (b.out_of_order) facts.push({ label: 'Run order', value: 'Cells were run out of order', tone: 'warning' });
      if (b.metrics?.length) facts.push({ label: 'Metrics printed', value: String(b.metrics.length) });
      break;
    }
    case 'github': {
      facts.push({ label: 'Commit', value: String(b.repo?.commit_sha ?? '').slice(0, 7) + (b.repo?.subfolder ? ` · ${b.repo.subfolder}/` : '') });
      facts.push({ label: 'Files read', value: `${b.files?.length ?? 0} of ${b.tree?.total_files ?? 0}${b.tree?.truncated ? ' (repo listing cut by GitHub)' : ''}` });
      const skipped = Object.entries(b.skipped?.counts ?? {}) as [string, number][];
      if (skipped.length) facts.push({ label: 'Skipped', value: skipped.map(([k, n]) => `${n} ${k}`).join(', ') });
      facts.push({ label: 'README', value: b.facts?.has_readme ? 'Yes' : 'Missing', tone: b.facts?.has_readme ? undefined : 'warning' });
      if (b.facts?.env_files_committed?.length) facts.push({ label: '.env committed', value: b.facts.env_files_committed.join(', ') + ' (not read)', tone: 'warning' });
      if (b.genai?.libraries?.length) facts.push({ label: 'GenAI', value: `${b.genai.libraries.join(', ')} · ${plural(b.genai.prompt_snippets?.length ?? 0, 'prompt line')}` });
      if (b.deployed) facts.push({ label: 'Deployed link', value: b.deployed.ok ? `HTTP ${b.deployed.status} in ${b.deployed.ms} ms` : b.deployed.error, tone: b.deployed.ok ? undefined : 'warning' });
      if (b.sample_outputs?.length) facts.push({ label: 'Sample outputs', value: plural(b.sample_outputs.length, 'pair') });
      break;
    }
    case 'code': {
      facts.push({ label: 'Files read', value: String(b.files?.length ?? 0) });
      const skipped = Object.entries(b.skipped?.counts ?? {}) as [string, number][];
      if (skipped.length) facts.push({ label: 'Skipped', value: skipped.map(([k, n]) => `${n} ${k}`).join(', ') });
      if (b.genai?.libraries?.length) facts.push({ label: 'GenAI', value: b.genai.libraries.join(', ') });
      break;
    }
    case 'dashboard': {
      facts.push({ label: b.kind === 'pdf' ? 'PDF pages' : 'Screenshots', value: String(b.pages ?? 0) });
      facts.push({ label: 'Insights', value: b.insights_text?.trim() ? `${b.insights_text.trim().split(/\s+/).length} words` : 'Missing', tone: b.insights_text?.trim() ? undefined : 'warning' });
      break;
    }
  }
  return { summary: String(b.summary ?? ''), facts };
}
