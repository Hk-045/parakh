import { supabaseAdmin } from './supabase.js';

/**
 * Private Supabase Storage, used only through the server (service-role key).
 * The browser never gets a bucket path, only a short-lived signed URL.
 */
export const SOURCE_BUCKET = 'assignment-sources';
const SIGNED_URL_SECONDS = 300;

let bucketReady: Promise<void> | undefined;

/** Creates the private bucket once per process if it doesn't exist yet. */
function ensureSourceBucket(): Promise<void> {
  bucketReady ??= (async () => {
    const { data } = await supabaseAdmin.storage.getBucket(SOURCE_BUCKET);
    if (data) {
      if (data.public) throw new Error(`Storage bucket ${SOURCE_BUCKET} is public; make it private.`);
      return;
    }
    const { error } = await supabaseAdmin.storage.createBucket(SOURCE_BUCKET, { public: false, fileSizeLimit: 10 * 1024 * 1024 });
    if (error && !/already exists/i.test(error.message)) throw new Error(`Could not create bucket ${SOURCE_BUCKET}: ${error.message}`);
  })().catch((e) => {
    bucketReady = undefined; // retry next time
    throw e;
  });
  return bucketReady;
}

export async function uploadSource(path: string, body: Buffer, contentType: string): Promise<void> {
  await ensureSourceBucket();
  const { error } = await supabaseAdmin.storage.from(SOURCE_BUCKET).upload(path, body, { contentType, upsert: false });
  if (error) throw new Error(`Upload to ${SOURCE_BUCKET} failed: ${error.message}`);
}

export async function signedSourceUrl(path: string): Promise<{ url: string; expires_in: number }> {
  const { data, error } = await supabaseAdmin.storage.from(SOURCE_BUCKET).createSignedUrl(path, SIGNED_URL_SECONDS);
  if (error || !data) throw new Error(`Could not sign ${SOURCE_BUCKET} URL: ${error?.message}`);
  return { url: data.signedUrl, expires_in: SIGNED_URL_SECONDS };
}

/** Best effort: a leftover file is harmless, so failures are only logged. */
export async function removeSources(paths: string[]): Promise<void> {
  const list = paths.filter(Boolean);
  if (list.length === 0) return;
  const { error } = await supabaseAdmin.storage.from(SOURCE_BUCKET).remove(list);
  if (error) console.warn(`[storage] could not remove ${list.length} file(s): ${error.message}`);
}
