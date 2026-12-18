import { gh, type RepoRef } from '../submissions/github.js';
import { checkDeployedUrl, type DeployedCheck } from './deployed.js';
import { collectFiles, genAiSignals, IngestError, readEnvSecrets, type EnvSecret, type EvidenceFile, type GenAiSignals, type SkipReason } from './util.js';

/**
 * Repo ingestion (CLAUDE.md §8): read ONLY the commit locked at submit time, through the GitHub
 * API (git trees + blobs by SHA, so later pushes never change what is evaluated).
 */
export type GitHubApi = (path: string) => Promise<{ status: number; body: any }>;

export interface SampleOutput {
  input: string;
  output?: string;
  /** index into the submission's files when the output is a screenshot */
  image_index?: number;
}

export interface RepoEvidence {
  kind: 'repo';
  repo: { url: string; owner: string; name: string; branch: string | null; subfolder: string | null; commit_sha: string };
  tree: { total_files: number; truncated: boolean; top_level: string[]; languages: Record<string, number> };
  facts: {
    has_readme: boolean;
    manifests: string[];
    env_files_committed: string[];
    has_env_example: boolean;
    has_tests: boolean;
    client_server_split: boolean;
  };
  files: EvidenceFile[];
  skipped: { counts: Partial<Record<SkipReason, number>>; sample: { path: string; reason: SkipReason }[] };
  genai: GenAiSignals;
  deployed: DeployedCheck | null;
  sample_outputs: SampleOutput[];
  /** Secret-looking values in committed .env files, masked (the files are never read into the bundle) */
  env_secrets: EnvSecret[];
  summary: string;
}

const MANIFESTS = /(^|\/)(package\.json|requirements\.txt|pyproject\.toml|setup\.py|pipfile|environment\.yml|dockerfile|docker-compose\.ya?ml)$/i;
const LANG: Record<string, string> = {
  js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript', py: 'Python',
  ipynb: 'Notebook', java: 'Java', go: 'Go', rb: 'Ruby', php: 'PHP', cs: 'C#', html: 'HTML', css: 'CSS', scss: 'CSS', sql: 'SQL',
};

export async function ingestRepo(
  ref: RepoRef,
  commitSha: string,
  opts: { api?: GitHubApi; deployedUrl?: string | null; sampleOutputs?: SampleOutput[]; checkDeployed?: typeof checkDeployedUrl } = {},
): Promise<RepoEvidence> {
  const api = opts.api ?? gh;
  const base = `/repos/${ref.owner}/${ref.repo}`;

  const tree = await api(`${base}/git/trees/${commitSha}?recursive=1`);
  if (tree.status === 404 || tree.status === 422) {
    throw new IngestError(`The commit ${commitSha.slice(0, 7)} can no longer be read. The repository may have been deleted or made private.`, true);
  }
  if (tree.status !== 200 || !Array.isArray(tree.body?.tree)) throw new IngestError(`GitHub answered ${tree.status} while reading the files.`);

  const prefix = ref.path ? `${ref.path.replace(/\/+$/, '')}/` : '';
  const blobs: { path: string; size: number; sha: string }[] = [];
  for (const e of tree.body.tree as { path: string; type: string; size?: number; sha: string }[]) {
    if (e.type !== 'blob' || !e.path.startsWith(prefix)) continue;
    blobs.push({ path: e.path.slice(prefix.length), size: e.size ?? 0, sha: e.sha });
  }
  if (blobs.length === 0) throw new IngestError(prefix ? `The folder "${ref.path}" has no files in this commit.` : 'The repository has no files in this commit.', true);
  const shaOf = new Map(blobs.map((b) => [b.path, b.sha]));

  const read = async (path: string) => {
    const r = await api(`${base}/git/blobs/${shaOf.get(path)}`);
    if (r.status !== 200 || typeof r.body?.content !== 'string') throw new IngestError(`GitHub answered ${r.status} while reading ${path}.`);
    return Buffer.from(r.body.content, r.body.encoding === 'base64' ? 'base64' : 'utf8');
  };
  const { files, texts, skipped } = await collectFiles(blobs, read);

  const languages: Record<string, number> = {};
  for (const b of blobs) {
    const lang = LANG[b.path.split('.').pop()!.toLowerCase()];
    if (lang && !skipped.some((s) => s.path === b.path && s.reason === 'ignored folder')) languages[lang] = (languages[lang] ?? 0) + 1;
  }
  const counts: Partial<Record<SkipReason, number>> = {};
  for (const s of skipped) counts[s.reason] = (counts[s.reason] ?? 0) + 1;
  const topLevel = [...new Set(blobs.map((b) => (b.path.includes('/') ? `${b.path.split('/')[0]}/` : b.path)))].sort().slice(0, 40);
  const names = blobs.map((b) => b.path.toLowerCase());

  const deployedUrl = opts.deployedUrl?.trim();
  const deployed = deployedUrl ? await (opts.checkDeployed ?? checkDeployedUrl)(deployedUrl) : null;

  const ev: RepoEvidence = {
    kind: 'repo',
    repo: { url: ref.url, owner: ref.owner, name: ref.repo, branch: ref.branch ?? null, subfolder: ref.path ?? null, commit_sha: commitSha },
    tree: { total_files: blobs.length, truncated: Boolean(tree.body.truncated), top_level: topLevel, languages },
    facts: {
      has_readme: names.some((n) => /^readme(\.|$)/.test(n)),
      manifests: blobs.filter((b) => MANIFESTS.test(b.path) && !skipped.some((s) => s.path === b.path && s.reason === 'ignored folder')).map((b) => b.path),
      env_files_committed: skipped.filter((s) => s.reason === 'secrets file').map((s) => s.path),
      has_env_example: names.some((n) => /(^|\/)\.env\.(example|sample|template)$/.test(n)),
      has_tests: names.some((n) => /(^|\/)(tests?|__tests__|spec)\//.test(n) || /\.(test|spec)\.[jt]sx?$/.test(n) || /(^|\/)test_[^/]+\.py$/.test(n)),
      client_server_split: names.some((n) => /^(client|frontend|web)\//.test(n)) && names.some((n) => /^(server|backend|api)\//.test(n)),
    },
    files,
    skipped: { counts, sample: skipped.filter((s) => s.reason !== 'ignored folder').slice(0, 30) },
    genai: genAiSignals(texts),
    deployed,
    sample_outputs: opts.sampleOutputs ?? [],
    env_secrets: await readEnvSecrets(skipped, read),
    summary: '',
  };
  const ignored = skipped.length;
  ev.summary =
    `Commit ${commitSha.slice(0, 7)}: ${files.length} of ${blobs.length} files read` +
    (ignored ? `, ${ignored} skipped (${Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ')})` : '');
  return ev;
}

/** Short facts for the live pipeline. */
export function repoEventLines(ev: RepoEvidence): { text: string; level: 'info' | 'success' | 'warning' }[] {
  const out: { text: string; level: 'info' | 'success' | 'warning' }[] = [{ text: ev.summary, level: 'info' }];
  if (ev.tree.truncated) out.push({ text: 'Very large repository: GitHub listed only part of it.', level: 'warning' });
  if (ev.facts.env_files_committed.length) out.push({ text: `.env file committed (${ev.facts.env_files_committed.join(', ')}); it was not read.`, level: 'warning' });
  if (!ev.facts.has_readme) out.push({ text: 'No README found.', level: 'warning' });
  if (ev.genai.libraries.length) out.push({ text: `GenAI libraries: ${ev.genai.libraries.join(', ')}; ${ev.genai.prompt_snippets.length} prompt lines found`, level: 'info' });
  if (ev.deployed) {
    out.push(
      ev.deployed.ok
        ? { text: `Deployed link responds (HTTP ${ev.deployed.status}, ${ev.deployed.ms} ms)`, level: 'success' }
        : { text: `Deployed link: ${ev.deployed.error}`, level: 'warning' },
    );
  }
  if (ev.sample_outputs.length) out.push({ text: `${ev.sample_outputs.length} sample input/output pairs attached`, level: 'info' });
  return out;
}
