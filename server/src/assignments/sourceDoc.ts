import JSZip from 'jszip';
import mammoth from 'mammoth';
import { PDFParse, PasswordException, InvalidPDFException, FormatError } from 'pdf-parse';
import { HttpError } from '../middleware/auth.js';

/**
 * Reads an uploaded assignment document (PDF or DOCX) before the AI sees it.
 * Code checks the file; the AI only gets documents we could open. Every failure has a message
 * that tells the faculty member what to do now.
 */
export const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
export const MAX_PDF_PAGES = 100;
const MAX_DOCX_CHARS = 300_000;
const MIN_TEXT_CHARS = 20;

export type SourceKind = 'pdf' | 'docx';

const MIME: Record<SourceKind, string[]> = {
  pdf: ['application/pdf', 'application/x-pdf'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
};
export const SOURCE_MIME: Record<SourceKind, string> = { pdf: MIME.pdf[0], docx: MIME.docx[0] };

export interface UploadedFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export interface SourceDoc {
  kind: SourceKind;
  name: string;
  size: number;
  buffer: Buffer;
  /** PDF: text layer (may be empty for scans; Claude reads the pages itself). DOCX: HTML from mammoth. */
  content: string;
  /** Plain text, used for the empty check and the test mock. */
  text: string;
  pages?: number;
}

const WRONG_TYPE = 'Upload a PDF or a Word (.docx) file.';

/** Extension + MIME + the file's first bytes must all agree. */
export function detectKind(file: UploadedFile): SourceKind {
  const ext = file.originalname.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  if (ext === 'doc') throw new HttpError(415, 'Old .doc files are not supported. Save it as .docx or PDF, then upload.');
  const kind: SourceKind | undefined = ext === 'pdf' ? 'pdf' : ext === 'docx' ? 'docx' : undefined;
  if (!kind) throw new HttpError(415, WRONG_TYPE);
  if (!MIME[kind].includes(file.mimetype)) throw new HttpError(415, `${WRONG_TYPE} This file's type (${file.mimetype || 'unknown'}) doesn't match.`);
  const head = file.buffer.subarray(0, 1024);
  if (kind === 'pdf' && !head.includes('%PDF-')) throw new HttpError(415, "This file is named .pdf but isn't a PDF. Export it as PDF again, then upload.");
  if (kind === 'docx') {
    // Password-protected Word files are stored in the old OLE container, not a zip.
    if (head.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) {
      throw new HttpError(422, 'This Word file is password-protected (or an old .doc renamed). Remove the password and save as .docx, then upload.');
    }
    if (!head.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
      throw new HttpError(415, "This file is named .docx but isn't a Word document. Save it as .docx again, then upload.");
    }
  }
  return kind;
}

const EMPTY = "This document looks empty, so there's nothing to convert. Check you picked the right file.";

async function readPdf(buf: Buffer): Promise<{ text: string; pages: number }> {
  const parser = new PDFParse({ data: new Uint8Array(buf) });
  try {
    const info = await parser.getInfo();
    if (info.total > MAX_PDF_PAGES) {
      throw new HttpError(422, `This PDF has ${info.total} pages. Upload at most ${MAX_PDF_PAGES} pages (split it, or upload only the assignment part).`);
    }
    const result = await parser.getText();
    // pdf-parse adds "-- 1 of 3 --" after each page; drop it so blank pages really look empty.
    const text = result.text.replace(/^-- \d+ of \d+ --$/gm, '').trim();
    return { text, pages: info.total };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (e instanceof PasswordException || (e as Error)?.name === 'PasswordException') {
      throw new HttpError(422, 'This PDF is password-protected. Remove the password, then upload it again.');
    }
    if (e instanceof InvalidPDFException || e instanceof FormatError || ['InvalidPDFException', 'FormatError'].includes((e as Error)?.name)) {
      throw new HttpError(422, "This PDF can't be opened. It may be damaged. Export it again, then upload.");
    }
    console.error('[upload] pdf read failed:', (e as Error)?.message);
    throw new HttpError(422, "This PDF can't be opened. Export it again, then upload.");
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}

async function readDocx(buf: Buffer): Promise<{ html: string; text: string }> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buf);
  } catch {
    throw new HttpError(422, "This Word file can't be opened. It may be damaged. Save it again as .docx, then upload.");
  }
  if (!zip.file('word/document.xml')) throw new HttpError(415, "This file isn't a Word document. Save it as .docx, then upload.");
  // HTML keeps headings, lists and tables (sample data often sits in a table). Images are dropped.
  const { value } = await mammoth.convertToHtml(
    { buffer: buf },
    { convertImage: mammoth.images.imgElement(async () => ({ src: '' })) },
  );
  const html = value.replace(/<img[^>]*>/g, '');
  const text = html
    .replace(/<\/(p|h\d|li|tr)>/g, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (html.length > MAX_DOCX_CHARS) throw new HttpError(422, 'This document is too long. Upload only the assignment part (at most about 100 pages).');
  return { html, text };
}

export async function readSourceDoc(file: UploadedFile): Promise<SourceDoc> {
  if (file.size === 0) throw new HttpError(422, EMPTY);
  if (file.size > MAX_SOURCE_BYTES) throw new HttpError(413, 'The file is larger than 10 MB. Compress it or upload only the assignment pages.');
  const kind = detectKind(file);
  const name = file.originalname.slice(0, 200);

  if (kind === 'pdf') {
    const { text, pages } = await readPdf(file.buffer);
    // No text layer is fine for a scan (Claude reads the page images), but no text AND no images = blank.
    const hasImages = /\/Subtype\s*\/Image/.test(file.buffer.toString('latin1'));
    if (text.replace(/\s+/g, '').length < MIN_TEXT_CHARS && !hasImages) throw new HttpError(422, EMPTY);
    return { kind, name, size: file.size, buffer: file.buffer, content: text, text, pages };
  }

  const { html, text } = await readDocx(file.buffer);
  if (text.replace(/\s+/g, '').length < MIN_TEXT_CHARS) throw new HttpError(422, EMPTY);
  return { kind, name, size: file.size, buffer: file.buffer, content: html, text };
}
