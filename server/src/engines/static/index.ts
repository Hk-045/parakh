import { checkNotebook, checkRepo, unnumber, type StaticReport } from './checks.js';

export * from './checks.js';

/** Static checks for a repo, code upload or notebook bundle; null for other types or an empty bundle. */
export function runStaticChecks(type: string, bundle: any, domain: string, task?: string): StaticReport | null {
  if (!bundle) return null;
  if (type === 'notebook') {
    if (!bundle.cells?.length) return null;
    return checkNotebook({ cells: bundle.cells, not_run: bundle.not_run ?? [], errors: bundle.errors ?? [], metrics: bundle.metrics ?? [] }, task);
  }
  if (type === 'github' || type === 'code') {
    const files = ((bundle.files ?? []) as { path: string; numbered: string }[]).map((f) => ({ path: f.path, lines: unnumber(f.numbered ?? '') }));
    if (!files.length) return null;
    const skippedSecrets = ((bundle.skipped?.sample ?? (Array.isArray(bundle.skipped) ? bundle.skipped : [])) as { path: string; reason: string }[])
      .filter((x) => x?.reason === 'secrets file')
      .map((x) => x.path);
    return checkRepo({
      kind: type === 'github' ? 'repo' : 'code',
      files,
      domain,
      hasReadme: bundle.facts?.has_readme ?? files.some((f) => /(^|\/)readme(\.\w+)?$/i.test(f.path)),
      envCommitted: bundle.facts?.env_files_committed ?? skippedSecrets,
      hasEnvExample: bundle.facts?.has_env_example ?? files.some((f) => /(^|\/)\.env\.(example|sample|template)$/.test(f.path)),
      clientServerSplit: bundle.facts?.client_server_split ?? false,
      genaiLibraries: bundle.genai?.libraries ?? [],
      task,
      knownPaths: knownPaths(bundle, files.map((f) => f.path)),
    });
  }
  return null;
}

/**
 * Round 14 A2: every path in the submission, or undefined when some are unknown (a truncated GitHub listing, or more
 * skipped files than the sample lists). Ignored folders (node_modules, build…) never hold the file a README runs.
 */
function knownPaths(bundle: any, read: string[]): string[] | undefined {
  if (bundle.tree?.truncated) return undefined;
  const counts = (bundle.skipped?.counts ?? {}) as Record<string, number>;
  const sample = ((bundle.skipped?.sample ?? []) as { path: string; reason: string }[]).filter((x) => x?.reason !== 'ignored folder');
  const skipped = Object.entries(counts).filter(([k]) => k !== 'ignored folder').reduce((n, [, v]) => n + Number(v || 0), 0);
  if (skipped > sample.length) return undefined;
  return [...read, ...sample.map((x) => x.path)];
}
