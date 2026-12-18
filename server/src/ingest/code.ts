import JSZip from 'jszip';
import { unsafeZipPath, zipEntryName, ZIP_MAX_BYTES, ZIP_MAX_FILES } from '../submissions/checks.js';
import { collectFiles, genAiSignals, IngestError, numberLines, readEnvSecrets, type EnvSecret, type EvidenceFile, type GenAiSignals, type SkipReason } from './util.js';

/**
 * Code uploads (.py/.js files, a .zip, or pasted code) become the same kind of digest as a repo.
 * Zip safety: at most ZIP_MAX_FILES entries, ZIP_MAX_BYTES uncompressed (declared sizes AND the
 * bytes we actually inflate, so a lying header can't blow up memory), no path traversal.
 */
export interface CodeEvidence {
  kind: 'code';
  sources: { name: string; kind: 'file' | 'zip' | 'pasted'; entries?: number }[];
  files: EvidenceFile[];
  skipped: { counts: Partial<Record<SkipReason, number>>; sample: { path: string; reason: SkipReason }[] };
  env_secrets: EnvSecret[];
  genai: GenAiSignals;
  summary: string;
}

/** Inflate one entry, stopping as soon as it passes `cap` bytes. */
function readCapped(entry: JSZip.JSZipObject, cap: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    // internalStream is JSZip's streaming reader; typings don't list it.
    const stream = (entry as unknown as { internalStream(t: 'nodebuffer'): any }).internalStream('nodebuffer');
    stream
      .on('data', (chunk: Buffer) => {
        if (done) return;
        size += chunk.length;
        if (size > cap) {
          done = true;
          stream.pause();
          reject(new IngestError('The zip is too large once unzipped (limit 20 MB). Leave out node_modules, venv and data files.', true));
          return;
        }
        chunks.push(chunk);
      })
      .on('error', (e: Error) => {
        if (!done) {
          done = true;
          reject(new IngestError(`The zip is damaged (${e.message}). Zip the folder again.`, true));
        }
      })
      .on('end', () => {
        if (!done) {
          done = true;
          resolve(Buffer.concat(chunks));
        }
      })
      .resume();
  });
}

export async function openZipSafely(buf: Buffer, name: string) {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buf);
  } catch {
    throw new IngestError(`${name} can't be opened as a zip. Zip the folder again.`, true);
  }
  const entries = Object.values(zip.files).filter((e) => !e.dir);
  if (entries.some((e) => unsafeZipPath(zipEntryName(e)))) throw new IngestError(`${name} contains unsafe file paths (like "../"). It was not opened.`, true);
  if (entries.length > ZIP_MAX_FILES) throw new IngestError(`${name} has ${entries.length} files; the limit is ${ZIP_MAX_FILES}.`, true);
  const declared = entries.reduce((n, e) => n + ((e as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0), 0);
  if (declared > ZIP_MAX_BYTES) throw new IngestError(`${name} is ${Math.round(declared / 1024 / 1024)} MB once unzipped; the limit is 20 MB.`, true);
  // Drop one shared top folder ("project/src/a.js" -> "src/a.js") for readable paths.
  const tops = new Set(entries.map((e) => (e.name.includes('/') ? e.name.split('/')[0] : '')));
  const strip = tops.size === 1 && !tops.has('') ? `${[...tops][0]}/` : '';
  return { entries, strip };
}

export async function ingestCode(uploads: { name: string; buffer: Buffer }[], pasted: string | null): Promise<CodeEvidence> {
  const sources: CodeEvidence['sources'] = [];
  const direct: { path: string; text: string }[] = [];
  const zipped: { path: string; size: number }[] = [];
  const zipEntries = new Map<string, JSZip.JSZipObject>();
  let inflated = 0;

  for (const u of uploads) {
    if (/\.zip$/i.test(u.name)) {
      const { entries, strip } = await openZipSafely(u.buffer, u.name);
      sources.push({ name: u.name, kind: 'zip', entries: entries.length });
      const multi = uploads.filter((x) => /\.zip$/i.test(x.name)).length > 1;
      for (const e of entries) {
        const path = (multi ? `${u.name}/` : '') + e.name.slice(strip.length);
        zipEntries.set(path, e);
        zipped.push({ path, size: (e as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0 });
      }
    } else {
      sources.push({ name: u.name, kind: 'file' });
      direct.push({ path: u.name, text: u.buffer.toString('utf8') });
    }
  }
  if (pasted?.trim()) {
    sources.push({ name: 'pasted code', kind: 'pasted' });
    direct.push({ path: 'pasted-code.txt', text: pasted });
  }
  if (direct.length === 0 && zipped.length === 0) throw new IngestError('No code was found in this submission.', true);

  const fromZip = await collectFiles(zipped, async (path) => {
    const buf = await readCapped(zipEntries.get(path)!, ZIP_MAX_BYTES - inflated);
    inflated += buf.length;
    return buf;
  });
  const files = [...direct.map((d) => numberLines(d.path, d.text)), ...fromZip.files];
  if (files.length === 0) throw new IngestError('The zip has no readable code files (only ignored folders, images or binaries).', true);

  const counts: Partial<Record<SkipReason, number>> = {};
  for (const s of fromZip.skipped) counts[s.reason] = (counts[s.reason] ?? 0) + 1;
  const total = direct.length + zipped.length;
  return {
    kind: 'code',
    sources,
    files,
    skipped: { counts, sample: fromZip.skipped.filter((s) => s.reason !== 'ignored folder').slice(0, 30) },
    genai: genAiSignals([...direct, ...fromZip.texts]),
    env_secrets: await readEnvSecrets(fromZip.skipped, (path) => readCapped(zipEntries.get(path)!, 20_000)),
    summary: `${files.length} of ${total} files read` + (fromZip.skipped.length ? `, ${fromZip.skipped.length} skipped` : ''),
  };
}
