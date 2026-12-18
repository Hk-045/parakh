/**
 * Rubric criterion categories. Criteria names differ per assignment ("Query correctness", "Formulas", ...),
 * so the weak-areas heatmap groups them into these few categories.
 * New rubrics carry a category (AI generator, templates, editor dropdown). Older criteria without one
 * fall back to a keyword match on the name and description: categoryFor() is the only place for that rule.
 */
export const CATEGORIES = ['correctness', 'code_quality', 'documentation', 'edge_cases', 'visuals', 'insights', 'other'] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABEL: Record<Category, string> = {
  correctness: 'Correctness',
  code_quality: 'Code quality',
  documentation: 'Documentation',
  edge_cases: 'Edge cases',
  visuals: 'Visuals',
  insights: 'Insights',
  other: 'Other',
};

// First match wins; the order matters ("Layout and readability" is Visuals, not Code quality).
const RULES: [Category, RegExp][] = [
  ['correctness', /\bcorrect|accura/i],
  ['documentation', /readme|document|run steps|comment|explain|write-?up/i],
  ['visuals', /chart|visual|layout|dashboard|plot|graph|\bui\b|\bux\b|presentation/i],
  ['insights', /insight|conclusion|interpret|\beda\b|story|recommend|finding/i],
  ['edge_cases', /edge|error|valid|guardrail|reliab|robust|exception|security|injection|\btest/i],
  ['code_quality', /readab|structure|quality|modular|style|naming|prompt design|secret|config|best practice|maintain/i],
  ['correctness', /logic|query|formula|join|aggregat|crud|auth|model|feature|retriev|working|function|clean|evaluat|metric|output|evidence|summar|api|filter/i],
];

/** The criterion's category: the stored one, else the keyword fallback on its name (then its description). */
export function categoryFor(name: string, description = '', stored?: string | null): Category {
  if (stored && (CATEGORIES as readonly string[]).includes(stored)) return stored as Category;
  for (const text of [name, description]) {
    for (const [cat, re] of RULES) if (re.test(text)) return cat;
  }
  return 'other';
}
