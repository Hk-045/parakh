import { supabaseAdmin } from './supabase.js';

/**
 * Private Supabase Storage, used only through the server (service-role key).
 * The browser never gets a bucket path, only a short-lived signed URL.
 */
export const SOURCE_BUCKET = 'assignment-sources';
export const SUBMISSION_BUCKET = 'submissions';
const SIGNED_URL_SECONDS = 300;
const LIMITS: Record<string, number> = { [SOURCE_BUCKET]: 10 * 1024 * 1024, [SUBMISSION_BUCKET]: 10 * 1024 * 1024 };

const ready = new Map<string, Promise<void>>();

/** Creates a private bucket once per process if it doesn't exist yet. */
function ensureBucket(bucket: string): Promise<void> {
  let p = ready.get(bucket);
  if (!p) {
    p = (async () => {
      const { data } = await supabaseAdmin.storage.getBucket(bucket);
      if (data) {
        if (data.public) throw new Error(`Storage bucket ${bucket} is public; make it private.`);
        return;
      }
      const { error } = await supabaseAdmin.storage.createBucket(bucket, { public: false, fileSizeLimit: LIMITS[bucket] });
      if (error && !/already exists/i.test(error.message)) throw new Error(`Could not create bucket ${bucket}: ${error.message}`);
    })().catch((e) => {
      ready.delete(bucket); // retry next time
      throw e;
    });
    ready.set(bucket, p);
  }
  return p;
}

export async function uploadTo(bucket: string, path: string, body: Buffer, contentType: string, upsert = false): Promise<void> {
  await ensureBucket(bucket);
  const { error } = await supabaseAdmin.storage.from(bucket).upload(path, body, { contentType, upsert });
  if (error) throw new Error(`Upload to ${bucket} failed: ${error.message}`);
}

/** download: a file name makes the browser save the file instead of showing it. */
export async function signedUrl(bucket: string, path: string, download?: string): Promise<{ url: string; expires_in: number }> {
  const { data, error } = await supabaseAdmin.storage
    .from(bucket)
    .createSignedUrl(path, SIGNED_URL_SECONDS, download ? { download } : undefined);
  if (error || !data) throw new Error(`Could not sign ${bucket} URL: ${error?.message}`);
  return { url: data.signedUrl, expires_in: SIGNED_URL_SECONDS };
}

/** Best effort: a leftover file is harmless, so failures are only logged. */
export async function removeFrom(bucket: string, paths: string[]): Promise<void> {
  const list = paths.filter(Boolean);
  for (let i = 0; i < list.length; i += 500) {
    const { error } = await supabaseAdmin.storage.from(bucket).remove(list.slice(i, i + 500));
    if (error) console.warn(`[storage] could not remove ${list.length} file(s) from ${bucket}: ${error.message}`);
  }
}

/** Every file path under a folder (recursive). Folders come back from Storage with id = null. */
export async function listUnder(bucket: string, prefix: string): Promise<string[]> {
  await ensureBucket(bucket);
  const out: string[] = [];
  const walk = async (dir: string) => {
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await supabaseAdmin.storage.from(bucket).list(dir, { limit: 1000, offset });
      if (error) throw new Error(`Could not list ${bucket}/${dir}: ${error.message}`);
      for (const item of data ?? []) {
        const path = `${dir}/${item.name}`;
        if (item.id === null) await walk(path);
        else out.push(path);
      }
      if (!data || data.length < 1000) return;
    }
  };
  await walk(prefix.replace(/\/$/, ''));
  return out;
}

// Assignment source documents (Step 10).
export const uploadSource = (path: string, body: Buffer, contentType: string) => uploadTo(SOURCE_BUCKET, path, body, contentType);
export const signedSourceUrl = (path: string, download?: string) => signedUrl(SOURCE_BUCKET, path, download);
export const removeSources = (paths: string[]) => removeFrom(SOURCE_BUCKET, paths);
