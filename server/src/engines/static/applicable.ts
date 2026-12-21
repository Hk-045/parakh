/**
 * Round 13 #9a: modelling checks (train/test split, data leakage, cross-validation, random_state, printed metrics,
 * metrics explained) belong to modelling work. A pandas notebook whose task says "not a modelling task" was shown
 * "Failed: Train/test split" and "Needs attention: Cross-validation". These checks now run and show only when the task
 * asks for modelling (task, rubric or grader notes) or the notebook itself trains a model (scikit-learn, a model
 * class, .fit / .predict). Generic notebook checks (saved outputs, execution order, errors) always stay. EDA is
 * information there, never a pass or a problem.
 *
 * One helper for every surface: the checks made at evaluation (the facts the AI reads) and stored reports shown to
 * faculty (review), students (result) and in processing details. Display only for stored results: marks, stored rows
 * and old evaluations are not changed.
 */

export const ML_CHECK_IDS = new Set(['split', 'leakage', 'cv', 'random_state', 'metrics', 'interpretation']);

/** Words that mean a modelling task. "precision" alone is not one (it also means decimal places). */
const ML_WORDS =
  /\b(?:models?|modell?ing|machine learning|ml model|train(?:ing)?[\s/-]+(?:and[\s-]+)?test|test set|training set|train_test_split|predict(?:s|ion|ions|ive)?|classif(?:y|ier|iers|ication)|regression|rmse|roc[\s_-]?auc|auc score|f1[\s-]?score|precision and recall|accuracy score|model accuracy|cross[\s-]?validation|overfit(?:ting)?|sklearn|scikit[\s-]?learn|target variable|feature engineering)\b/i;
/** "not a modelling task", "no model is needed", "without building a model", "data model" (a schema): not modelling. */
const NOT_MODELLING = /\b(?:not|no|without)\s+(?:an?\s+|any\s+)?(?:\w+\s+){0,2}?(?:models?|modell?ing)\b|\bdata\s+models?\b/gi;

export function modellingTask(text: string | null | undefined): boolean {
  if (!text) return false;
  return ML_WORDS.test(text.replace(NOT_MODELLING, ' '));
}

const MODEL_CODE =
  /\bsklearn\b|\btrain_test_split\s*\(|\b(?:LogisticRegression|LinearRegression|Ridge|Lasso|ElasticNet|RandomForest\w*|GradientBoosting\w*|DecisionTree\w*|XGB\w*|LGBM\w*|CatBoost\w*|SVC|SVR|KNeighbors\w*|GaussianNB|MLP\w*|AdaBoost\w*|ExtraTrees\w*)\s*\(|\.(?:fit|fit_transform|predict|predict_proba)\s*\(|\b(?:keras|torch|xgboost|lightgbm|statsmodels)\b/;

/** The notebook (or script) trains or uses a model. */
export function modellingCode(lines: string[]): boolean {
  return lines.some((l) => MODEL_CODE.test(l.replace(/#.*$/, '')));
}

/** The assignment's own words: task, rubric and grader notes. */
export function taskText(a: { problem_statement?: string | null; grader_notes?: string | null; rubric?: { name?: string; description?: string | null }[] } | null | undefined): string {
  if (!a) return '';
  return [a.problem_statement ?? '', a.grader_notes ?? '', ...(a.rubric ?? []).map((r) => `${r.name ?? ''} ${r.description ?? ''}`)].join('\n');
}

interface StoredCheck {
  id?: string;
  label: string;
  status: string;
  detail?: string;
  refs?: { cell?: number; file?: string; line_start?: number; line_end?: number }[];
  [k: string]: unknown;
}
interface StoredReport {
  kind?: string;
  project?: string;
  total?: number;
  passed?: number;
  checks?: StoredCheck[];
  [k: string]: unknown;
}

/** A stored notebook report shows signs of a model (made before this round, when the checks always ran). */
function modelInReport(r: StoredReport): boolean {
  const by = new Map((r.checks ?? []).map((c) => [c.id, c]));
  if (by.get('split')?.status === 'pass' || by.get('cv')?.status === 'pass' || by.get('metrics')?.status === 'pass') return true;
  const leak = by.get('leakage');
  return !!leak && (leak.status === 'fail' || leak.status === 'warn' || /fitted/i.test(leak.detail ?? ''));
}

/** "cell 10, cell 10, cell 10" → "cell 10": one chip per place. */
export function uniqueRefs<T extends { cell?: number; file?: string; line_start?: number; line_end?: number }>(refs: T[] | undefined): T[] {
  if (!Array.isArray(refs)) return refs as unknown as T[];
  const seen = new Set<string>();
  return refs.filter((r) => {
    const key = r.cell !== undefined ? `cell ${r.cell}` : `${r.file ?? ''}:${r.line_start ?? ''}-${r.line_end ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The checks that apply to this work, with totals recounted. Notebooks without modelling (by task and by code) lose
 * the modelling checks; EDA becomes information. Every report gets one chip per cited place.
 */
export function applicableStaticReport<T extends object | null | undefined>(input: T, task: string): T {
  const report = input as unknown as StoredReport | null | undefined;
  if (!report || !Array.isArray(report.checks)) return input;
  const notebook = report.kind === 'notebook' || report.project === 'notebook';
  const modelling = !notebook || modellingTask(task) || modelInReport(report);
  const checks = report.checks
    .filter((c) => modelling || !ML_CHECK_IDS.has(c.id ?? ''))
    .map((c) => ({ ...c, ...(Array.isArray(c.refs) ? { refs: uniqueRefs(c.refs) } : {}), ...(!modelling && c.id === 'eda' ? { status: 'info' } : {}) }));
  const counted = checks.filter((c) => c.status !== 'na');
  return { ...report, checks, total: counted.length, passed: counted.filter((c) => c.status === 'pass').length } as unknown as T;
}
