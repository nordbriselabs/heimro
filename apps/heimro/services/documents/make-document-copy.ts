/**
 * The checked one-time copy of a document (ADR-0060 §6, "The copy"): the only form in which the file
 * of a document ever leaves the app, to share it or to open a PDF. The stored file itself is only
 * read, and never through a link.
 *
 * `makeDocumentCopy` runs under the data lock, so neither a purge nor a restore runs meanwhile:
 * 1. delete every earlier copy (`document-copies.ts`), so at most one exists;
 * 2. find the stored file, only below `data/files/document/`; check the limit and the free storage;
 * 3. copy it in chunks to `<cache>/document-out/<random 128-bit name>/<base name>.<ext>.partial`,
 *    read the copy back, compare its size and SHA-256 with the source's, then check its content
 *    against the file type: a file from a restored backup may hold anything;
 * 4. rename it to its final name, so that name always means a checked copy.
 *
 * It never deletes the finished copy: ADR-0060 §8 says when. The file access is injected, so nothing
 * here loads a native module.
 */
import { STORAGE_RESERVE_BYTES, type Document, type DocumentFileType } from '@nordbrise/home-core';

import { isStrippedJpeg } from '../../domain/photos/verified-jpeg';
import { readingFile } from '../backup/backup-archive';
import { PARTIAL_SUFFIX } from '../backup/backup-layout';
import { nameOfError, type CancelSignal } from '../backup/backup-service';
import { randomFolderName, type CacheCopyFiles } from '../backup/cache-copies';
import type { DataLock } from '../backup/data-lock';
import { readFileChunks } from '../backup/file-digest';
import type { CreateSha256 } from '../backup/sha256';
import { checkedFreeStorage } from '../backup/snapshot-files';
import type { SupportDataFiles } from '../backup/support-data';
import { joinPath } from '../database/paths';
import { isInDocumentFolder } from '../files/stored-file-path';
import { locateStoredFile, type StoredFileLocateFailure } from '../files/stored-files';
import { reportingThatNeverThrows, type ReportError } from '../report-safely';
import {
  DOCUMENT_OUT_FOLDER,
  DocumentCopiesCleanupFailedError,
  documentCopyBaseName,
  DocumentOutFolderUnexpectedError,
  removeDocumentCopies,
} from './document-copies';
import { checkPdfHeadAndEnd, PDF_END_BYTES, PDF_HEADER_BYTES } from './pdf-head-and-end';
import { MAX_PDF_BYTES } from './verified-pdf';

declare const documentCopyBrand: unique symbol;

/**
 * A checked copy of one document. Only `makeDocumentCopy` creates one (the brand). It lives in memory
 * only: never put it into a state store, a navigation parameter or a log.
 */
export interface DocumentCopy {
  /** The copy in `<cache>/document-out/`, a plain absolute path that is never written again. */
  readonly path: string;
  /** What the content was checked as. */
  readonly fileType: DocumentFileType;
  /** The ID of the document it is a copy of. */
  readonly documentId: Document['id'];
  readonly [documentCopyBrand]: true;
}

/** Every copy `makeDocumentCopy` created, so the brand can be checked at runtime too. */
const madeCopies = new WeakSet<object>();

/**
 * Whether `value` is a copy that `makeDocumentCopy` created itself, not a path or a look-alike. It
 * says nothing about whether the file is still there.
 */
export function isDocumentCopy(value: unknown): value is DocumentCopy {
  return typeof value === 'object' && value !== null && madeCopies.has(value);
}

/** What the copy needs of the row of a document. The file path is checked again on every call. */
export type DocumentToCopy = Pick<Document, 'id' | 'kind' | 'filePath' | 'fileType'>;

/** The file access of the copy; the adapter of support data fits. */
export interface DocumentCopyFiles
  extends
    CacheCopyFiles,
    Pick<
      SupportDataFiles,
      'createDirectory' | 'availableDiskSpace' | 'openForReading' | 'createNew' | 'rename'
    > {}

/** Whether the copy waits for another data operation, such as a backup, or is being made. */
export type DocumentCopyPhase = 'waiting' | 'working';

/** What the page passes with a tap. */
export interface DocumentCopyRequest {
  /**
   * Aborted when the user leaves the page. Read once the copy has the data lock: nothing is copied
   * then, so attempts given up while they waited cost nothing.
   */
  readonly signal: CancelSignal;
  readonly onPhase: (phase: DocumentCopyPhase) => void;
}

/** What `makeDocumentCopy` needs. */
export interface MakeDocumentCopyOptions extends Partial<DocumentCopyRequest> {
  readonly document: DocumentToCopy;
  /** `<document>/data`, a plain absolute path without trailing `/`. */
  readonly dataDirectory: string;
  readonly files: DocumentCopyFiles;
  /** The app-wide data lock. */
  readonly lock: DataLock;
  /** Fills the array with cryptographically random bytes in place. */
  readonly randomValues: (array: Uint8Array) => void;
  readonly createSha256: CreateSha256;
  /** As in `RemoveDocumentCopiesOptions`. */
  readonly revokeGrants: () => void;
  /** For logs in development builds. No error it gets holds a path or a `cause`. */
  readonly reportError: ReportError;
}

/**
 * Why there is no copy. A closed set that holds no path.
 * - `file-missing`: the stored file is gone, or no regular file inside `data/files/document/`.
 * - `content-mismatch`: its content does not fit the file type of the document.
 * - `copy-differs`: the copy is not the stored file, or that one changed while it was read.
 * - `io-failed`: something could not be read, written or deleted.
 * - `too-large`: more than `maxBytes`, the limit; only a file the app never stored itself.
 * - `insufficient-storage`: the page offers "Speicher verwalten".
 * - `cancelled`: `signal` was aborted before the copy began; there is nothing to say about it.
 */
export type DocumentCopyFailure =
  | { readonly code: 'cancelled' }
  | { readonly code: 'file-missing' | 'content-mismatch' | 'copy-differs' | 'io-failed' }
  | { readonly code: 'too-large'; readonly maxBytes: number }
  | {
      readonly code: 'insufficient-storage';
      readonly bytesNeeded: number;
      readonly bytesAvailable: number;
    };

/** The outcome of `makeDocumentCopy`. */
export type DocumentCopyResult =
  | { readonly ok: true; readonly copy: DocumentCopy }
  | { readonly ok: false; readonly failure: DocumentCopyFailure };

/**
 * Reading or writing failed. `reason` is the name of the error behind it; its message, which can hold
 * a path, is dropped.
 */
export class DocumentCopyFailedError extends Error {
  override readonly name = 'DocumentCopyFailedError';
  readonly code = 'documentCopyFailed';

  constructor(readonly reason: string) {
    super('the copy of the document could not be made');
  }
}

/** Neither the copy nor deleting it touches what a write changes. */
const LETS_WRITES_THROUGH = { blocksWrites: false } as const;

/** A stored file that could not be looked at; everything else means there is no such file. */
const LOOKUP_FAILURES: ReadonlySet<StoredFileLocateFailure> = new Set([
  'module-unavailable',
  'read-failed',
]);

/**
 * Makes a checked copy of the file of `document` in a new random folder; the previous copy is
 * deleted. Never rejects. After a failure no new file with a final name is left; an earlier copy that
 * could not be deleted can stay. That one, or a partial file whose deletion failed too, is deleted
 * by the next emptying of the folder.
 */
export function makeDocumentCopy(options: MakeDocumentCopyOptions): Promise<DocumentCopyResult> {
  const { lock, onPhase, signal } = options;
  if (lock.isBusy()) onPhase?.('waiting');
  return lock.runExclusive(async () => {
    if (signal?.aborted === true) return refused({ code: 'cancelled' });
    onPhase?.('working');
    if (!removeEarlierCopies(options)) return refused({ code: 'io-failed' });
    try {
      return await copyStoredFile(options);
    } catch (error) {
      report(options, new DocumentCopyFailedError(nameOfError(error)));
      return refused({ code: 'io-failed' });
    }
  }, LETS_WRITES_THROUGH);
}

/**
 * Step 1, and the clean-up after a failure. A failure is reported.
 *
 * @returns whether every copy is gone and the folder is, or can be, one of the app. An entry the app
 *   never wrote does not matter: the folder of a new copy has a random name.
 */
function removeEarlierCopies(options: MakeDocumentCopyOptions): boolean {
  try {
    removeDocumentCopies(options);
    return true;
  } catch (error) {
    report(options, new DocumentCopiesCleanupFailedError());
    return error instanceof DocumentOutFolderUnexpectedError && error.reason === 'unknown-entry';
  }
}

function report({ reportError }: MakeDocumentCopyOptions, error: Error): void {
  reportingThatNeverThrows(reportError)(error);
}

/** Step 2, then steps 3 and 4, after whose failure nothing of the copy stays. */
async function copyStoredFile(options: MakeDocumentCopyOptions): Promise<DocumentCopyResult> {
  const { dataDirectory, document, files } = options;
  // A row of a crafted backup could name a wall photo, which never leaves the app (ADR-0060 §6).
  if (!isInDocumentFolder(document.filePath)) return refused({ code: 'file-missing' });
  const rule = CONTENT_RULES.get(document.fileType);
  const source = locateStoredFile(
    { dataDirectory, loadFileStat: () => files.fileStat },
    document.filePath,
  );
  if (!source.ok) {
    return refused({ code: LOOKUP_FAILURES.has(source.failure) ? 'io-failed' : 'file-missing' });
  }
  if (rule === undefined) return refused({ code: 'content-mismatch' });
  // Before the storage: freeing some would not help a file over the limit.
  if (source.size > MAX_PDF_BYTES) return refused({ code: 'too-large', maxBytes: MAX_PDF_BYTES });
  const bytesNeeded = source.size + STORAGE_RESERVE_BYTES;
  const bytesAvailable = checkedFreeStorage(files.availableDiskSpace());
  if (bytesAvailable < bytesNeeded) {
    return refused({ code: 'insufficient-storage', bytesNeeded, bytesAvailable });
  }

  let isFinished = false;
  try {
    const result = await writeCheckedCopy(options, source, rule);
    isFinished = result.ok;
    return result;
  } finally {
    if (!isFinished) removeEarlierCopies(options);
  }
}

/** Steps 3 and 4. */
async function writeCheckedCopy(
  options: MakeDocumentCopyOptions,
  source: { readonly path: string; readonly size: number },
  rule: ContentRule,
): Promise<DocumentCopyResult> {
  const { document, files } = options;
  const finalPath = joinPath(
    createCopyFolder(options),
    `${documentCopyBaseName(document.kind)}${rule.suffix}`,
  );
  const partialPath = `${finalPath}${PARTIAL_SUFFIX}`;

  const read = await copyChunks(options, source.path, partialPath);
  // The content is checked in the bytes that are hashed, so what passes is what was compared.
  const content = rule.collect(source.size);
  const written = await digestOf(options, partialPath, (chunk, offset) =>
    content.add(chunk, offset),
  );
  const isEqual =
    read.size === source.size && written.size === read.size && written.sha256 === read.sha256;
  if (!isEqual) return refused({ code: 'copy-differs' });
  if (!content.fits()) return refused({ code: 'content-mismatch' });

  files.rename(partialPath, finalPath);
  // The only place that creates a `DocumentCopy`. Frozen, so its path stays the checked one.
  const copy = Object.freeze({
    path: finalPath,
    fileType: document.fileType,
    documentId: document.id,
  }) as DocumentCopy;
  madeCopies.add(copy);
  return { ok: true, copy };
}

/** Creates `<cache>/document-out/<random 128-bit name>/`; throws if that folder exists. */
function createCopyFolder({ files, randomValues }: MakeDocumentCopyOptions): string {
  const root = joinPath(files.cacheDirectory, DOCUMENT_OUT_FOLDER);
  if (files.fileStat.lstat(root) === null) files.createDirectory(root);
  const folder = joinPath(root, randomFolderName(randomValues));
  files.createDirectory(folder);
  return folder;
}

/** What one pass over a file yields. */
interface Digest {
  readonly size: number;
  readonly sha256: string;
}

/** Copies the file at `from` to `to`, a new file, and returns the digest of what was read. */
async function copyChunks(
  options: MakeDocumentCopyOptions,
  from: string,
  to: string,
): Promise<Digest> {
  const target = options.files.createNew(to);
  try {
    return await digestOf(options, from, (chunk) => target.writeBytes(chunk));
  } finally {
    target.close();
  }
}

/** Reads the file at `path` once and hands each chunk, with its offset, to `onChunk`. */
function digestOf(
  { files, createSha256 }: MakeDocumentCopyOptions,
  path: string,
  onChunk: (chunk: Uint8Array, offset: number) => void | Promise<void>,
): Promise<Digest> {
  return readingFile(files, path, async (handle) => {
    const hash = createSha256();
    let offset = 0;
    const size = await readFileChunks(handle, async (chunk) => {
      hash.update(chunk);
      await onChunk(chunk, offset);
      offset += chunk.length;
    });
    return { size, sha256: hash.digestHex() };
  });
}

/** The content check of one file, fed while the file is read. */
interface ContentCheck {
  /** Takes the bytes `chunk` that start at `offset` of the file. */
  add(chunk: Uint8Array, offset: number): void;
  /** Whether the content is right; call it after the last chunk. */
  fits(): boolean;
}

/** How the content of one file type is checked, and the extension it gives. */
interface ContentRule {
  readonly suffix: '.pdf' | '.jpg';
  /** A new check of a file of `size` bytes. */
  collect(size: number): ContentCheck;
}

/** A map, so a type of a later version, or one named like a property of every object, is unknown. */
const CONTENT_RULES: ReadonlyMap<string, ContentRule> = new Map(
  Object.entries({
    pdf: { suffix: '.pdf', collect: collectPdf },
    image: { suffix: '.jpg', collect: collectImage },
  } satisfies Record<DocumentFileType, ContentRule>),
);

/** The header and end rule of ADR-0060 §2; keeps only the bytes that rule looks at. */
function collectPdf(size: number): ContentCheck {
  const head = byteWindow(0, Math.min(PDF_HEADER_BYTES, size));
  const tail = byteWindow(Math.max(0, size - PDF_END_BYTES), size);
  return {
    add: (chunk, offset) => {
      head.add(chunk, offset);
      tail.add(chunk, offset);
    },
    fits: () => checkPdfHeadAndEnd(head.bytes, tail.bytes) === null,
  };
}

/**
 * The verification pass of ADR-0027 §3 without a target size, so nothing with EXIF or GPS goes out.
 * It keeps the whole photo in memory, at most `MAX_PDF_BYTES`.
 */
function collectImage(size: number): ContentCheck {
  const whole = byteWindow(0, size);
  return { add: whole.add, fits: () => isStrippedJpeg(whole.bytes) };
}

/** The bytes from `start` up to `end` of a file that is read in chunks. */
function byteWindow(start: number, end: number) {
  const bytes = new Uint8Array(end - start);
  return {
    bytes,
    add: (chunk: Uint8Array, offset: number): void => {
      const from = Math.max(start, offset);
      const to = Math.min(end, offset + chunk.length);
      if (from < to) bytes.set(chunk.subarray(from - offset, to - offset), from - start);
    },
  };
}

function refused(failure: DocumentCopyFailure): DocumentCopyResult {
  return { ok: false, failure };
}
