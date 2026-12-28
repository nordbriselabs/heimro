/**
 * Recognises a picked file as a PDF by its bytes alone (ADR-0060 §2): the only way to get a
 * `VerifiedPdf`, the type the PDF write of the file service will accept.
 *
 * The copy the file dialog made is treated as a crafted file and only read. What the dialog reports
 * about it (name, type, size, date) and the extension of the copy come from another app: they decide
 * nothing, and no result, error or log holds them. The file access is injected, so the tests run on
 * fakes.
 */
import { readingFile, type ReadableFile } from '../backup/backup-archive';
import { FileTruncatedError, readFileChunks } from '../backup/file-digest';
import { createFileHandleByteSource } from '../backup/file-handle-byte-source';
import type { CreateSha256 } from '../backup/sha256';
import { joinPath } from '../database/paths';
import type { FileStat } from '../files/file-stat';
import {
  checkPdfHeadAndEnd,
  PDF_END_BYTES,
  PDF_HEADER_BYTES,
  type PdfHeadOrEndFailure,
} from './pdf-head-and-end';

/**
 * The largest PDF the app takes in: 50 MiB. **Never lower it** (ADR-0060 §3): the same constant
 * bounds what is copied for opening and sharing, so a lower value would lock the user out of a
 * document an earlier version stored. Raising it needs no migration.
 */
export const MAX_PDF_BYTES = 52_428_800;

/** The folder in the cache directory where the module `document-picker` puts its copies. */
const PICKER_FOLDER = 'DocumentPicker';

/** The UUID the picker puts in front of a copy's name. What follows it is not checked. */
const STARTS_WITH_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

declare const verifiedPdfBrand: unique symbol;

/**
 * A picked copy that passed the check. Only `verifyPickedPdf` creates one (the brand). It lives in
 * memory with the form: never put it into a state store, a navigation parameter or a log.
 */
export interface VerifiedPdf {
  /** The copy in the cache, a plain absolute path. The system may delete the file at any time. */
  readonly path: string;
  /** Its size in bytes, 1 to `MAX_PDF_BYTES`. */
  readonly size: number;
  /** The SHA-256 of its bytes as 64 lower-case hex characters. */
  readonly sha256: string;
  readonly [verifiedPdfBrand]: true;
}

/**
 * Why a file was refused. A closed set that holds no data from the file.
 * - `not-a-pdf`: no regular file directly in the picker's folder under a name of the picker, or no
 *   PDF header.
 * - `incomplete`: no `%%EOF` near the end; the file seems to be cut off.
 * - `too-large`: more than `maxBytes`, the limit.
 * - `empty`: 0 bytes.
 * - `read-failed`: the file is gone, cannot be read, or changed while it was read.
 */
export type PdfCheckFailure =
  | { readonly kind: PdfHeadOrEndFailure | 'empty' | 'read-failed' }
  | { readonly kind: 'too-large'; readonly maxBytes: number };

/** The outcome of `verifyPickedPdf`. */
export type PdfCheckResult =
  | { readonly ok: true; readonly pdf: VerifiedPdf }
  | { readonly ok: false; readonly failure: PdfCheckFailure };

/** The copy the file dialog made. Nothing else the dialog reports is read. */
export interface PickedCopy {
  /** A plain absolute path, not a URI. */
  readonly path: string;
}

/** What the check needs from the platform. */
export interface PdfCheckDeps {
  /** The app's cache directory, a plain absolute path without trailing `/`. */
  readonly cacheDirectory: string;
  /** File facts without following links (ADR-0015); may load the native module on first use. */
  readonly fileStat: FileStat;
  /** Opens the file at `path`, a plain absolute path, read-only. */
  openForReading(path: string): ReadableFile;
  readonly createSha256: CreateSha256;
}

/**
 * Checks the picked copy in the order of ADR-0060 §2: where it is, its size, its header, its end,
 * then one pass in chunks for the SHA-256. Never throws and never rejects: whatever the file access
 * throws can hold a path, so it becomes `read-failed` and is dropped.
 */
export async function verifyPickedPdf(
  deps: PdfCheckDeps,
  { path }: PickedCopy,
): Promise<PdfCheckResult> {
  try {
    const entry = deps.fileStat.lstat(path);
    if (entry === null) return refused('read-failed');
    if (entry.type !== 'file' || !isPickerCopy(deps, path)) return refused('not-a-pdf');
    const { size } = entry;
    if (size === 0) return refused('empty');
    if (size > MAX_PDF_BYTES) {
      return { ok: false, failure: { kind: 'too-large', maxBytes: MAX_PDF_BYTES } };
    }
    return await readingFile(deps, path, (handle) => checkContent(deps, handle, { path, size }));
  } catch {
    return refused('read-failed');
  }
}

/** Whether the real path of `path` is `realpath(<cache>)/DocumentPicker/<uuid>…`, no deeper. */
function isPickerCopy({ fileStat, cacheDirectory }: PdfCheckDeps, path: string): boolean {
  const folder = `${joinPath(fileStat.realpath(cacheDirectory), PICKER_FOLDER)}/`;
  const realPath = fileStat.realpath(path);
  if (!realPath.startsWith(folder)) return false;
  const name = realPath.slice(folder.length);
  return !name.includes('/') && STARTS_WITH_UUID.test(name);
}

/** Points 3 to 5 on the opened file, whose size must stay the one `lstat` reported. */
async function checkContent(
  { createSha256 }: PdfCheckDeps,
  handle: ReadableFile,
  { path, size }: { readonly path: string; readonly size: number },
): Promise<PdfCheckResult> {
  const source = createFileHandleByteSource(handle);
  if (source.size !== size) return refused('read-failed');

  const head = await readRange(source, 0, Math.min(PDF_HEADER_BYTES, size));
  const tailLength = Math.min(PDF_END_BYTES, size);
  const tail = await readRange(source, size - tailLength, tailLength);
  const failure = checkPdfHeadAndEnd(head, tail);
  if (failure !== null) return refused(failure);

  const hash = createSha256();
  const read = await readFileChunks(handle, (chunk) => hash.update(chunk));
  if (read !== size) return refused('read-failed');
  // The only place that creates a `VerifiedPdf`.
  return { ok: true, pdf: { path, size, sha256: hash.digestHex() } as VerifiedPdf };
}

/**
 * Exactly `length` bytes from `offset`, however short the single reads are.
 *
 * @throws {FileTruncatedError} if the file ends before that.
 * @throws {RangeError} if a read returns more than asked for, a broken handle.
 */
async function readRange(
  source: Pick<ReturnType<typeof createFileHandleByteSource>, 'read'>,
  offset: number,
  length: number,
): Promise<Uint8Array> {
  const bytes = new Uint8Array(length);
  let filled = 0;
  while (filled < length) {
    const chunk = await source.read(offset + filled, length - filled);
    if (chunk.length === 0) throw new FileTruncatedError();
    bytes.set(chunk, filled);
    filled += chunk.length;
  }
  return bytes;
}

function refused(kind: Exclude<PdfCheckFailure['kind'], 'too-large'>): PdfCheckResult {
  return { ok: false, failure: { kind } };
}
