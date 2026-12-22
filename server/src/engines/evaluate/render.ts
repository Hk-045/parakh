import type { EvidenceIndex } from './postprocess.js';

/**
 * Evidence bundle -> the text the evaluator reads, inside a token budget (CLAUDE.md §9).
 * Parts are added in priority order (the ingester already sorted files: README, manifests, entry
 * files, routes, models...). A part that does not fit is cut at a line boundary; later parts are
 * dropped. Everything sent is recorded in the EvidenceIndex, so the AI can only cite what it saw.
 */
export const EVAL_TOKEN_BUDGET = 60_000;
const CHARS_PER_TOKEN = 3.5; // conservative for code
export const estimateTokens = (text: string) => Math.ceil(text.length / CHARS_PER_TOKEN);

export interface RenderReport {
  budget_tokens: number;
  sent_tokens: number;
  /** Share of the bundle text that was not sent (0..1) */
  cut_ratio: number;
  dropped: string[];
  truncated: { part: string; sent_lines: number; total_lines: number }[];
}

export interface Rendered {
  text: string;
  index: EvidenceIndex;
  report: RenderReport;
}

type Any = any; // bundles are jsonb; shapes are defined by each ingester

interface Part {
  name: string;
  text: string;
  /** Lines that can be cut (numbered files); otherwise the part is all-or-nothing */
  cuttable?: boolean;
  /** Record in the index what of this part was sent */
  onSent?: (sentText: string) => void;
}

/** Number of "N| ..." lines in a numbered text */
const lastNumberedLine = (numbered: string) => {
  const lines = numbered.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/^\s*(\d+)\|/);
    if (m) return Number(m[1]);
  }
  return 0;
};

const numberText = (text: string) => {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const w = String(lines.length).length;
  return lines.map((l, i) => `${String(i + 1).padStart(w)}| ${l}`).join('\n');
};

function fit(parts: Part[], budget: number): { text: string; report: RenderReport } {
  const maxChars = budget * CHARS_PER_TOKEN;
  const total = parts.reduce((n, p) => n + p.text.length, 0);
  const out: string[] = [];
  const report: RenderReport = { budget_tokens: budget, sent_tokens: 0, cut_ratio: 0, dropped: [], truncated: [] };
  let used = 0;
  let sentChars = 0;
  for (const p of parts) {
    const left = maxChars - used;
    if (p.text.length <= left) {
      out.push(p.text);
      used += p.text.length;
      sentChars += p.text.length;
      p.onSent?.(p.text);
      continue;
    }
    if (p.cuttable && left > 400) {
      const lines = p.text.split('\n');
      const kept: string[] = [];
      let size = 0;
      for (const l of lines) {
        if (size + l.length + 1 > left - 120) break;
        kept.push(l);
        size += l.length + 1;
      }
      const cut = `${kept.join('\n')}\n[… cut here: the rest of ${p.name} did not fit the evaluator's budget]`;
      out.push(cut);
      used += cut.length;
      sentChars += size;
      report.truncated.push({ part: p.name, sent_lines: kept.length, total_lines: lines.length });
      p.onSent?.(kept.join('\n'));
      continue;
    }
    report.dropped.push(p.name);
  }
  report.sent_tokens = Math.ceil(used / CHARS_PER_TOKEN);
  report.cut_ratio = total ? Math.round((1 - sentChars / total) * 1000) / 1000 : 0;
  return { text: out.join('\n\n'), report };
}

export function renderBundle(type: string, b: Any, extra: { sampleOutputs?: Any[]; budget?: number } = {}): Rendered {
  const index: EvidenceIndex = { files: {}, questions: [], sheets: {}, pages: 0, samples: 0 };
  const parts: Part[] = [];

  switch (type) {
    case 'sql': {
      for (const a of (b.answers ?? []) as Any[]) {
        const body = a.query ? numberText(a.query) : '(not answered: left blank)';
        parts.push({
          name: a.label,
          text: `### ${a.label}: ${a.prompt}\n\`\`\`sql\n${body}\n\`\`\`${a.parsed || !a.query ? '' : `\nNote from code: ${a.problem ?? 'not a single SELECT query'}`}`,
          onSent: () => index.questions.push(a.label),
        });
      }
      break;
    }
    case 'excel': {
      const head = [`Workbook: ${b.file?.name ?? 'workbook.xlsx'} · ${b.summary ?? ''}`];
      const typed = (b.typed_numbers_in_formula_columns ?? []) as Any[];
      if (typed.length) head.push(`Found by code: typed numbers where the rest of the column uses formulas: ${typed.map((t) => `${t.sheet}!${t.cell}`).join(', ')}`);
      if (b.pivot_tables) head.push(`Pivot tables: ${b.pivot_tables}`);
      for (const c of (b.charts ?? []) as Any[]) {
        head.push(`Chart ${c.file}: type ${(c.types ?? []).join('/') || 'unknown'}, title "${c.title ?? ''}", series ${(c.series ?? []).map((s: Any) => `[name ${s.name ?? '-'}, categories ${s.categories ?? '-'}, values ${s.values ?? '-'}]`).join(' ')}`);
      }
      parts.push({ name: 'workbook summary', text: head.join('\n') });
      for (const s of (b.sheets ?? []) as Any[]) {
        const rows = ((s.first_rows ?? []) as Any[]).map((r) => `row ${r.row}: ${Object.entries(r.cells).map(([col, v]) => `${col}=${v}`).join(' | ')}`);
        const texts = ((s.text_cells ?? []) as Any[]).map((x) => `${x.cell}: ${x.text}`);
        const formulas = ((s.formulas ?? []) as Any[]).map((f) => `${f.cell}: ${f.formula}${f.value !== null && f.value !== undefined ? `  → ${f.value}` : ''}`);
        parts.push({
          name: `sheet ${s.name}`,
          text: `## Sheet "${s.name}" (${s.dimension ?? 'empty'}, ${s.cell_count} cells, ${s.formula_count} formulas)\nFirst rows:\n${rows.join('\n') || '(none)'}${texts.length ? `\nOther text cells (labels, written notes):\n${texts.join('\n')}` : ''}\nFormulas:\n${formulas.join('\n') || '(none)'}`,
          cuttable: true,
          onSent: () => (index.sheets[s.name] = true),
        });
      }
      break;
    }
    case 'notebook': {
      const head = [`Notebook: ${b.file?.name ?? 'notebook.ipynb'} · ${b.summary ?? ''}`];
      if (b.errors?.length) head.push(`Found by code: cells ending in an error: ${(b.errors as Any[]).map((e) => `cell ${e.cell} (${e.ename}: ${e.evalue})`).join('; ')}`);
      if (b.not_run?.length) head.push(`Found by code: code cells never run: ${(b.not_run as number[]).join(', ')}`);
      if (b.out_of_order) head.push('Found by code: cells were run out of order.');
      parts.push({ name: 'notebook summary', text: head.join('\n') });
      for (const c of (b.cells ?? []) as Any[]) {
        const name = `cell ${c.index}`;
        const src = numberText(c.source ?? '');
        const outs = ((c.outputs ?? []) as Any[]).map((o) => `[${o.kind}${o.truncated ? ', cut' : ''}]\n${o.text}`).join('\n');
        parts.push({
          name,
          text: `=== ${name} (${c.type}${c.execution_count != null ? `, run #${c.execution_count}` : ''}) ===\n${src}${outs ? `\n--- output ---\n${outs}` : ''}${c.images ? `\n(${c.images} image output${c.images === 1 ? '' : 's'} not shown)` : ''}`,
          cuttable: true,
          onSent: (sent) => {
            const code = sent.split('\n--- output ---')[0];
            const last = lastNumberedLine(code);
            if (last) {
              index.files[name] = last;
              (index.lines ??= {})[name] = code;
            }
          },
        });
      }
      break;
    }
    case 'github':
    case 'code': {
      const facts: string[] = [b.summary ?? ''];
      if (type === 'github') {
        facts.push(`Repository ${b.repo?.url ?? ''} at commit ${b.repo?.commit_sha ?? ''}${b.repo?.subfolder ? `, folder ${b.repo.subfolder}` : ''}`);
        facts.push(`Top level: ${(b.tree?.top_level ?? []).join(', ')}`);
        facts.push(`Found by code: README ${b.facts?.has_readme ? 'present' : 'missing'}; manifests: ${(b.facts?.manifests ?? []).join(', ') || 'none'}; tests: ${b.facts?.has_tests ? 'yes' : 'no'}; .env.example: ${b.facts?.has_env_example ? 'yes' : 'no'}; client/server split: ${b.facts?.client_server_split ? 'yes' : 'no'}`);
        if (b.facts?.env_files_committed?.length) facts.push(`Found by code: .env file(s) committed: ${b.facts.env_files_committed.join(', ')} (contents not read)`);
        if (b.deployed) facts.push(`Found by code: deployed link ${b.deployed.url}: ${b.deployed.ok ? `responds HTTP ${b.deployed.status}` : b.deployed.error}`);
      }
      const counts = Object.entries(b.skipped?.counts ?? {}).map(([k, n]) => `${n} ${k}`);
      if (counts.length) facts.push(`Not read by code: ${counts.join(', ')}`);
      if (b.genai?.libraries?.length) facts.push(`GenAI libraries: ${b.genai.libraries.join(', ')}; files calling an LLM: ${(b.genai.files_with_llm_calls ?? []).join(', ')}`);
      if (b.genai?.prompt_snippets?.length) facts.push(`Prompt lines found: ${(b.genai.prompt_snippets as Any[]).map((p) => `${p.path}:${p.line}`).join(', ')}`);
      parts.push({ name: 'repository facts', text: facts.filter(Boolean).join('\n') });
      for (const f of (b.files ?? []) as Any[]) {
        parts.push({
          name: f.path,
          text: `=== FILE: ${f.path} (${f.lines} lines${f.truncated ? ', cut at 100 KB by the reader' : ''}) ===\n${f.numbered}`,
          cuttable: true,
          onSent: (sent) => {
            const last = lastNumberedLine(sent);
            if (last) {
              index.files[f.path] = last;
              (index.lines ??= {})[f.path] = sent;
            }
          },
        });
      }
      break;
    }
    case 'dashboard': {
      parts.push({
        name: 'dashboard',
        text: `Dashboard export: ${b.summary ?? ''} (attached above as ${b.kind === 'pdf' ? 'a PDF' : 'images'})\nText found in the PDF:\n${b.pdf_text_excerpt ?? '(none)'}\n\nThe student's insights:\n${b.insights_text?.trim() || '(none written)'}`,
        cuttable: true,
      });
      index.pages = b.pages ?? 0;
      break;
    }
  }

  const samples = (extra.sampleOutputs ?? b.sample_outputs ?? []) as Any[];
  if (samples.length) {
    parts.push({
      name: 'sample outputs',
      text: `## Sample inputs and outputs given by the student\n${samples
        .map((s, i) => `Sample ${i + 1}\nInput: ${s.input}\nOutput: ${s.output ?? (s.image_index !== undefined ? '(screenshot attached)' : '(none)')}`)
        .join('\n\n')}`,
      onSent: () => (index.samples = samples.length),
    });
  }

  const { text, report } = fit(parts, extra.budget ?? EVAL_TOKEN_BUDGET);
  return { text, index, report };
}
