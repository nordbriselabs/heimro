/**
 * The names of the one-time copies of documents, and their removal (ADR-0060 §6, §8). A document is
 * shared, and a PDF opened, only as such a copy, never as the stored file:
 * `<cache>/document-out/<random 128-bit name>/<base name>.pdf` or `.jpg`, written under that name
 * plus `.partial` first. The rule for the folder, and why nothing is deleted through a link, is in
 * `cache-copies.ts`.
 */
import type { DocumentKind } from '@nordbrise/home-core';

import {
  cacheCopyKind,
  isCacheCopyPath,
  removeCacheCopies,
  type CacheCopyFiles,
} from '../backup/cache-copies';
import { reportingThatNeverThrows } from '../report-safely';

/**
 * Every base name a copy was ever written under. A fixed name that says only what kind of document
 * it is: never its title, vendor, contact, amount, date or ID, because the app that gets the copy
 * sees the name.
 *
 * Append-only: the clean-up finds copies by these names, so a removed name would leave its copies,
 * unencrypted documents of the user, in the cache. The native code of `modules/document-viewer`
 * holds the same list with `.pdf`; a new name goes there too.
 */
export const DOCUMENT_COPY_BASE_NAMES = Object.freeze([
  'Heimro-Angebot',
  'Heimro-Vertrag',
  'Heimro-Rechnung',
  'Heimro-Anleitung',
  'Heimro-Dokument',
] as const);

/** One of `DOCUMENT_COPY_BASE_NAMES`. */
export type DocumentCopyBaseName = (typeof DOCUMENT_COPY_BASE_NAMES)[number];

const BASE_NAME_OF_KIND: Readonly<Record<DocumentKind, DocumentCopyBaseName>> = {
  quote: 'Heimro-Angebot',
  contract: 'Heimro-Vertrag',
  invoice: 'Heimro-Rechnung',
  manual: 'Heimro-Anleitung',
  other: 'Heimro-Dokument',
};

/** A map, so a kind named like a property of every object (`constructor`) is unknown too. */
const BASE_NAMES: ReadonlyMap<string, DocumentCopyBaseName> = new Map(
  Object.entries(BASE_NAME_OF_KIND),
);

/** The folder of the copies, directly in the cache directory. */
export const DOCUMENT_OUT_FOLDER = 'document-out';

/** The copies in `<cache>/document-out/`: a PDF or a JPEG, finished or partial. */
const DOCUMENT_COPIES = cacheCopyKind(DOCUMENT_OUT_FOLDER, DOCUMENT_COPY_BASE_NAMES, [
  '.pdf',
  '.jpg',
]);

/** What `removeDocumentCopies` needs. */
export interface RemoveDocumentCopiesOptions {
  readonly files: CacheCopyFiles;
  /**
   * Android: takes back the read access of every app to every copy (ADR-0060 §5); elsewhere it does
   * nothing. May throw.
   */
  readonly revokeGrants: () => void;
  /** Receives a `DocumentGrantsRevokeFailedError` if `revokeGrants` threw. */
  readonly reportError: ReportDocumentCopiesError;
}

/** What the emptying of `document-out/` reports: fixed `name`, `code` and `step`, no path. */
export type DocumentCopiesError =
  DocumentCopiesCleanupFailedError | DocumentGrantsRevokeFailedError;

/** Receives what went wrong while `document-out/` was emptied. */
export type ReportDocumentCopiesError = (error: DocumentCopiesError) => void;

/**
 * Taking back the read access to the copies failed. Holds no `cause`: a native message can name a
 * path or URI.
 */
export class DocumentGrantsRevokeFailedError extends Error {
  override readonly name = 'DocumentGrantsRevokeFailedError';
  readonly code = 'documentGrantsRevokeFailed';
  readonly step = 'document-out-grants';

  constructor() {
    super('taking back the read access to the document copies failed');
  }
}

/** `<cache>/document-out` holds, or is, something the app never wrote; it was left as it is. */
export class DocumentOutFolderUnexpectedError extends Error {
  override readonly name = 'DocumentOutFolderUnexpectedError';
  readonly code = 'documentOutFolderUnexpected';

  constructor(readonly reason: 'not-a-folder' | 'unknown-entry') {
    super(`the folder of the document copies is unexpected: ${reason}`);
  }
}

/**
 * What a caller of `removeDocumentCopies` reports if that threw (ADR-0060 §8). `message` is fixed and
 * holds no path. A `cause` is optional and never logged (ADR-0025 §6), since a native message can name
 * a path: give one only to a reporter that logs nothing but fixed identifiers.
 */
export class DocumentCopiesCleanupFailedError extends Error {
  override readonly name = 'DocumentCopiesCleanupFailedError';
  readonly code = 'documentCopiesCleanupFailed';
  readonly step = 'document-out';

  constructor(options?: { readonly cause: unknown }) {
    super('deleting the document copies failed', options);
  }
}

/** Whether `error` is one of the emptying, whose `name`, `code` and `step` may be logged. */
export function isDocumentCopiesError(error: unknown): error is DocumentCopiesError {
  return (
    error instanceof DocumentCopiesCleanupFailedError ||
    error instanceof DocumentGrantsRevokeFailedError
  );
}

/** The base name of a copy of a document of `kind`; an unknown kind is `Heimro-Dokument`. */
export function documentCopyBaseName(kind: string): DocumentCopyBaseName {
  return BASE_NAMES.get(kind) ?? 'Heimro-Dokument';
}

/**
 * Whether `path` names a finished copy, `<cache>/document-out/<32 hex>/<known name>.pdf` or `.jpg`.
 * By its name only: it reads nothing.
 *
 * @throws {InvalidFileUriError} if `path` is no plain absolute path to an entry.
 */
export function isDocumentCopyPath(cacheDirectory: string, path: string): boolean {
  return isCacheCopyPath(DOCUMENT_COPIES, cacheDirectory, path);
}

/**
 * Takes back the read access to all copies, then deletes every copy in `<cache>/document-out/` and
 * the folder, never through a link (`removeCacheCopies`). The access is taken back first and also
 * without the folder, since on Android it outlives the file. If that fails, the failure is reported
 * and the copies are deleted all the same. Call it under the data lock.
 *
 * @throws {DocumentOutFolderUnexpectedError} `not-a-folder` (nothing deleted) or `unknown-entry`
 *   (every known entry deleted).
 * @throws whatever the file operations throw.
 */
export function removeDocumentCopies(options: RemoveDocumentCopiesOptions): void {
  try {
    options.revokeGrants();
  } catch {
    reportingThatNeverThrows(options.reportError)(new DocumentGrantsRevokeFailedError());
  }
  const removal = removeCacheCopies(options.files, DOCUMENT_COPIES);
  if (removal !== 'removed') throw new DocumentOutFolderUnexpectedError(removal);
}

/**
 * Runs `remove` (`removeDocumentCopies` on the device) inside a flow that must go on whatever happens
 * here: the purge and the restore (ADR-0060 §8). Never throws. A failure is reported as a
 * `DocumentCopiesCleanupFailedError` without its `cause`; step 1b of the next start empties the folder
 * then. Call it under the data lock.
 */
export function removeDocumentCopiesSafely(
  remove: (reportError: ReportDocumentCopiesError) => void,
  reportError: ReportDocumentCopiesError,
): void {
  const report = reportingThatNeverThrows(reportError);
  try {
    remove(report);
  } catch {
    report(new DocumentCopiesCleanupFailedError());
  }
}
