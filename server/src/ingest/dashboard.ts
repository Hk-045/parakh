import { PDFParse, PasswordException } from 'pdf-parse';
import { DASHBOARD_MAX_PAGES } from '../submissions/checks.js';
import { IngestError } from './util.js';
import { SUBMISSION_BUCKET, uploadTo } from '../lib/storage.js';
import { VISION_MAX_PAGES, pagePictures } from '../engines/vision/prepare.js';

/** Dashboards are read by the AI with vision; here we validate the files and save page pictures for faculty. */
export interface DashboardEvidence {
  kind: 'pdf' | 'images';
  files: { index: number; name: string; path: string; mime: string; size: number; pages?: number; width?: number; height?: number }[];
  pages: number;
  pdf_text_excerpt: string | null;
  insights_text: string;
  summary: string;
  /** Pages the AI reads (the first VISION_MAX_PAGES) */
  pages_sent?: number;
  /** PNG pictures of those pages in the submissions bucket, for the faculty panel */
  page_images?: { page: number; path: string; width: number; height: number }[];
}

export const MAX_DASHBOARD_PAGES = DASHBOARD_MAX_PAGES;

function imageSize(buf: Buffer): { width: number; height: number } | undefined {
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return undefined;
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      i += 2 + len;
    }
  }
  return undefined;
}

export async function ingestDashboard(
  files: { name: string; path: string; mime: string; size: number; buffer: Buffer }[],
  insights: string,
): Promise<DashboardEvidence> {
  if (files.length === 0) throw new IngestError('No dashboard files were found.', true);
  const isPdf = files[0].mime === 'application/pdf';
  const ev: DashboardEvidence = { kind: isPdf ? 'pdf' : 'images', files: [], pages: 0, pdf_text_excerpt: null, insights_text: insights, summary: '' };
  for (const [index, f] of files.entries()) {
    if (isPdf) {
      const parser = new PDFParse({ data: new Uint8Array(f.buffer) });
      try {
        const info = await parser.getInfo();
        if (info.total > MAX_DASHBOARD_PAGES) throw new IngestError(`The PDF has ${info.total} pages; at most ${MAX_DASHBOARD_PAGES} can be read.`, true);
        const text = (await parser.getText()).text.replace(/^-- \d+ of \d+ --$/gm, '').trim();
        ev.pdf_text_excerpt = text ? text.slice(0, 4000) : null;
        ev.pages += info.total;
        ev.files.push({ index, name: f.name, path: f.path, mime: f.mime, size: f.size, pages: info.total });
      } catch (e) {
        if (e instanceof IngestError) throw e;
        if (e instanceof PasswordException || (e as Error)?.name === 'PasswordException') throw new IngestError('The PDF is password-protected.', true);
        throw new IngestError("The PDF couldn't be opened.", true);
      } finally {
        await parser.destroy().catch(() => undefined);
      }
    } else {
      const dims = imageSize(f.buffer);
      if (!dims) throw new IngestError(`${f.name} isn't a readable PNG or JPG.`, true);
      ev.pages++;
      ev.files.push({ index, name: f.name, path: f.path, mime: f.mime, size: f.size, ...dims });
    }
  }
  if (ev.pages > MAX_DASHBOARD_PAGES) throw new IngestError(`At most ${MAX_DASHBOARD_PAGES} pages or images can be read.`, true);
  ev.summary = isPdf ? `PDF with ${ev.pages} ${ev.pages === 1 ? 'page' : 'pages'}` : `${ev.pages} ${ev.pages === 1 ? 'screenshot' : 'screenshots'}`;
  ev.pages_sent = Math.min(ev.pages, VISION_MAX_PAGES);

  // Page pictures for faculty (not needed by the AI, so a failure here only costs the thumbnails).
  try {
    const pics = await pagePictures(files.map((f) => ({ name: f.name, mime: f.mime, buffer: f.buffer })));
    ev.page_images = [];
    for (const p of pics) {
      const path = `${files[0].path}.pages/p${p.page}.png`;
      await uploadTo(SUBMISSION_BUCKET, path, p.data, 'image/png', true);
      ev.page_images.push({ page: p.page, path, width: p.width, height: p.height });
    }
  } catch (e) {
    console.warn('[ingest] dashboard page pictures failed:', (e as Error).message);
    ev.page_images = [];
  }
  return ev;
}
