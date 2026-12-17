import { env } from '../env.js';

/**
 * GitHub checks at submit time (CLAUDE.md §8): the repo must exist and be public; we lock the
 * latest commit SHA so later pushes don't change what gets evaluated.
 * Supports https://github.com/owner/repo, .git, and /tree/<branch>/<subfolder> links.
 */
export interface RepoRef {
  owner: string;
  repo: string;
  branch?: string;
  path?: string;
  url: string;
}

export function parseRepoUrl(input: string): RepoRef | null {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return null;
  }
  if (!/^(www\.)?github\.com$/i.test(u.hostname) || !/^https?:$/.test(u.protocol)) return null;
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const [owner, rawRepo, kind, branch, ...rest] = parts;
  const repo = rawRepo.replace(/\.git$/i, '');
  const ok = /^[A-Za-z0-9-]{1,39}$/.test(owner) && /^[A-Za-z0-9._-]{1,100}$/.test(repo);
  if (!ok) return null;
  const ref: RepoRef = { owner, repo, url: `https://github.com/${owner}/${repo}` };
  if (kind === 'tree' && branch) {
    ref.branch = decodeURIComponent(branch);
    if (rest.length) ref.path = rest.map(decodeURIComponent).join('/');
    ref.url += `/tree/${branch}${rest.length ? `/${rest.join('/')}` : ''}`;
  }
  return ref;
}

export type RepoVerdict =
  | { ok: true; commitSha: string; branch: string; hasReadme: boolean; description: string }
  | { ok: false; error: string };

export async function gh(path: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'parakh-evaluator',
    },
    signal: AbortSignal.timeout(10_000),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const NOT_FOUND = "We couldn't find this repository. Check the link, and make sure the repo is public.";

/** Pure decision on the repo lookup, so it can be unit-tested. */
export function repoLookupError(status: number, body: { private?: boolean } | null): string | null {
  if (status === 404) return NOT_FOUND;
  if (status === 401 || status === 403 || status === 429) return "GitHub didn't answer right now. Try again in a minute.";
  if (status !== 200 || !body) return "Couldn't reach GitHub. Try again in a minute.";
  // The server's token may see private repos; faculty and the evaluator need public ones.
  if (body.private) return 'This repository is private. Make it public on GitHub (Settings → General → Danger zone), then submit again.';
  return null;
}

export async function checkRepo(ref: RepoRef): Promise<RepoVerdict> {
  try {
    const repo = await gh(`/repos/${ref.owner}/${ref.repo}`);
    const err = repoLookupError(repo.status, repo.body);
    if (err) return { ok: false, error: err };
    const branch = ref.branch ?? repo.body.default_branch;
    const commit = await gh(`/repos/${ref.owner}/${ref.repo}/commits/${encodeURIComponent(branch)}`);
    if (commit.status !== 200 || !commit.body?.sha) {
      return { ok: false, error: commit.status === 409 ? 'This repository is empty. Push your code, then submit again.' : `Branch "${branch}" was not found in this repository.` };
    }
    // README in the subfolder (if given) or at the root.
    const dir = await gh(`/repos/${ref.owner}/${ref.repo}/contents/${ref.path ? encodeURIComponent(ref.path).replace(/%2F/g, '/') : ''}?ref=${encodeURIComponent(branch)}`);
    if (ref.path && dir.status === 404) return { ok: false, error: `The folder "${ref.path}" was not found on branch ${branch}.` };
    const hasReadme = Array.isArray(dir.body) && dir.body.some((f: { name: string }) => /^readme(\.|$)/i.test(f.name));
    return { ok: true, commitSha: commit.body.sha, branch, hasReadme, description: repo.body.description ?? '' };
  } catch (e) {
    console.warn('[github] lookup failed:', (e as Error).message);
    return { ok: false, error: "Couldn't reach GitHub. Try again in a minute." };
  }
}
