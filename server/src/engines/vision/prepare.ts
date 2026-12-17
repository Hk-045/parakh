import type Anthropic from '@anthropic-ai/sdk';
import { PDFDocument } from 'pdf-lib';
import { PDFParse } from 'pdf-parse';
import { createCanvas, loadImage } from '@napi-rs/canvas';

/** At most this many PDF pages / screenshots go to the AI (cost control). */
export const VISION_MAX_PAGES = 10;
/** Longest image side sent to the AI: larger images cost more and are downscaled by the API anyway. */
export const VISION_MAX_SIDE = 1568;
/** Width of the page pictures shown to faculty */
export const THUMB_WIDTH = 1100;

export interface VisionFile {
  name: string;
  mime: string;
  buffer: Buffer;
}

export interface VisionPrepared {
  blocks: Anthropic.Beta.BetaContentBlockParam[];
  pages_total: number;
  pages_sent: number;
  images_resized: number;
  /** For the ingestion report, e.g. "Only the first 10 of 14 pages were sent to the AI." */
  note: string | null;
}

/** Scales an image so its longest side is at most `max`. Returns null when it already fits. */
export async function shrinkImage(buf: Buffer, max: number): Promise<{ data: Buffer; width: number; height: number } | null> {
  const img = await loadImage(buf);
  const long = Math.max(img.width, img.height);
  if (long <= max) return null;
  const k = max / long;
  const w = Math.max(1, Math.round(img.width * k));
  const h = Math.max(1, Math.round(img.height * k));
  const canvas = createCanvas(w, h);
  canvas.getContext('2d').drawImage(img, 0, 0, w, h);
  return { data: canvas.toBuffer('image/png'), width: w, height: h };
}

/** Keeps only the first `n` pages of a PDF. */
export async function firstPages(buf: Buffer, n: number): Promise<{ data: Buffer; total: number }> {
  const src = await PDFDocument.load(buf, { ignoreEncryption: true });
  const total = src.getPageCount();
  if (total <= n) return { data: buf, total };
  const out = await PDFDocument.create();
  const pages = await out.copyPages(src, Array.from({ length: n }, (_, i) => i));
  for (const p of pages) out.addPage(p);
  return { data: Buffer.from(await out.save()), total };
}

/** The content blocks the evaluator sees: one PDF (first 10 pages) or up to 10 screenshots, numbered as pages. */
export async function visionBlocks(files: VisionFile[]): Promise<VisionPrepared> {
  const blocks: Anthropic.Beta.BetaContentBlockParam[] = [];
  const pdf = files.find((f) => f.mime === 'application/pdf');
  if (pdf) {
    const { data, total } = await firstPages(pdf.buffer, VISION_MAX_PAGES);
    const sent = Math.min(total, VISION_MAX_PAGES);
    blocks.push({ type: 'text', text: `Dashboard export ${pdf.name}: ${sent === total ? `${total} ${total === 1 ? 'page' : 'pages'}` : `the first ${sent} of ${total} pages`}. Cite pages by their number in this PDF.` });
    blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: data.toString('base64') }, title: pdf.name });
    return { blocks, pages_total: total, pages_sent: sent, images_resized: 0, note: sent < total ? `Only the first ${sent} of ${total} pages were sent to the AI.` : null };
  }
  const images = files.filter((f) => /^image\/(png|jpeg)$/.test(f.mime));
  let resized = 0;
  for (const [i, f] of images.slice(0, VISION_MAX_PAGES).entries()) {
    const small = await shrinkImage(f.buffer, VISION_MAX_SIDE).catch(() => null);
    if (small) resized++;
    blocks.push({ type: 'text', text: `Page ${i + 1} (screenshot ${f.name}):` });
    blocks.push({ type: 'image', source: { type: 'base64', media_type: small ? 'image/png' : (f.mime as 'image/png' | 'image/jpeg'), data: (small?.data ?? f.buffer).toString('base64') } });
  }
  const sent = Math.min(images.length, VISION_MAX_PAGES);
  return {
    blocks,
    pages_total: images.length,
    pages_sent: sent,
    images_resized: resized,
    note: sent < images.length ? `Only the first ${sent} of ${images.length} screenshots were sent to the AI.` : null,
  };
}

/** PNG pictures of the first pages (PDF rendered, screenshots scaled), for the faculty panel. */
export async function pagePictures(files: VisionFile[]): Promise<{ page: number; data: Buffer; width: number; height: number }[]> {
  const pdf = files.find((f) => f.mime === 'application/pdf');
  if (pdf) {
    const parser = new PDFParse({ data: new Uint8Array(pdf.buffer) });
    try {
      const shots = await parser.getScreenshot({ desiredWidth: THUMB_WIDTH, first: VISION_MAX_PAGES, imageDataUrl: false, imageBuffer: true });
      return shots.pages.map((p) => ({ page: p.pageNumber, data: Buffer.from(p.data), width: Math.round(p.width), height: Math.round(p.height) }));
    } finally {
      await parser.destroy().catch(() => undefined);
    }
  }
  const out: { page: number; data: Buffer; width: number; height: number }[] = [];
  for (const [i, f] of files.slice(0, VISION_MAX_PAGES).entries()) {
    const img = await loadImage(f.buffer);
    const small = await shrinkImage(f.buffer, THUMB_WIDTH);
    out.push(small ? { page: i + 1, ...small } : { page: i + 1, data: f.buffer, width: img.width, height: img.height });
  }
  return out;
}

/** Image facts for the submit checks: size and whether it is one flat colour (empty). */
export async function imageStats(buf: Buffer): Promise<{ width: number; height: number; flat: boolean }> {
  const img = await loadImage(buf);
  const w = 64;
  const h = 64;
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  let lo = [255, 255, 255];
  let hi = [0, 0, 0];
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] === 0) continue; // transparent
    for (let c = 0; c < 3; c++) {
      lo[c] = Math.min(lo[c], px[i + c]);
      hi[c] = Math.max(hi[c], px[i + c]);
    }
  }
  lo = lo.map((v, c) => Math.min(v, hi[c]));
  const range = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  return { width: img.width, height: img.height, flat: range < 12 };
}
