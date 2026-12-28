/**
 * The file service for stored files under `data/files/` (#34, #10 rules 1–5, 7, 9; ADR-0011 §8,
 * ADR-0012 §1, ADR-0015, ADR-0035): it writes a new stored file durably and finds a stored file
 * for reading, and it does nothing else – no share or export (F6). Deleting one stored file is
 * `deleteStoredFile` in `stored-file-delete.ts` (#185, ADR-0026 §4), under the same path rules.
 *
 * Rules every call follows:
 * - A path is checked with `isStoredFilePath` before any file access, on every call, also for a
 *   value read from the database (#10 rules 1, 2). A new path is built from the new row's ID
 *   (`storedFilePathFor`), never from input (rule 7).
 * - It is resolved against `<data>/files/` only, never against `data/` or the document
 *   directory, so the valid paths `home.db` and `home.db-wal` never name the live database
 *   (rule 3).
 * - No folder below `data/files/` and no file may be a symbolic link, and the file's real path
 *   must start with `realpath(data/files) + '/'` (rule 4). Only a regular file counts (rule 5):
 *   the valid path `photos` naming a folder is never read as a file.
 * - A PDF is copied only from the copy the file dialog made and then read back: its SHA-256 must be
 *   the one of the checked file (ADR-0060 §3).
 * - A write creates its file exclusively and never deletes a file, not even after a failure; an
 *   orphan is the orphan cleanup's (rule 9, ADR-0026).
 * - No result, error or log of the service holds a path or a platform error text (rule 7).
 *
 * The caller runs a write as part of a save phase (ADR-0027 §8): under the capture lock, which
 * the service does not take itself, and with an `OpenFileSave` of the open-save guard
 * (`file-save-guard.ts`), so no restore swaps `data/` under it (#34 AC 3, ADR-0035 §1).
 *
 * Platform access is injected (`StoredFilesDeps`), so the tests run on fakes. The live
 * adapters are `loadStoredFileSync` of the `stored-file-stat` module (#156, ADR-0035 §2) and
 * `createDeviceStoredFileWrites` (`expo-stored-file-writes.ts`, ADR-0040);
 * `expo-stored-file-save.ts` wires them for the saves.
 */
import { isStoredFilePath } from '@nordbrise/home-core';

import type { VerifiedJpeg } from '../../domain/photos/verified-jpeg';
import { readingFile } from '../backup/backup-archive';
import { readFileChunks } from '../backup/file-digest';
import { STORED_FILES_FOLDER } from '../backup/snapshot-files';
import { joinPath } from '../database/paths';
import type { PdfCheckDeps, VerifiedPdf } from '../documents/verified-pdf';
import type { OpenFileSave } from './file-save-guard';
import type { FileStat } from './file-stat';
import type { FileSync } from './file-sync';
import { isPickedCopyPath } from './picked-copies';
import { storedFilePathFor } from './stored-file-path';

/** The writing file operations of the platform, over plain absolute paths. */
export interface StoredFileWrites {
  /**
   * Creates the single folder at `path`, whose parent exists. Never recursive. Throws if any
   * entry is already at `path`, and on every other error.
   */
  createDirectory(path: string): void;
  /**
   * Creates a new regular file at `path` and writes all of `bytes` to it. Exclusive: rejects if
   * any entry, a link included, is already at `path`, and never writes through it. Rejects on
   * every other error too; a partial file may then remain.
   */
  writeNewFile(path: string, bytes: Uint8Array): Promise<void>;
  /**
   * Creates a new regular file at `destinationPath` and copies the regular file at `sourcePath`,
   * whose size must be `expectedSize` bytes, into it. Rejects if any entry, a link included, is at
   * `destinationPath`, and never reads or writes through a link. A partial file may remain.
   */
  copyNewFile(sourcePath: string, destinationPath: string, expectedSize: number): Promise<void>;
}

/** What the file service needs from the platform. */
export interface StoredFilesDeps {
  /** `<document>/data`, a plain absolute path without trailing `/`. */
  readonly dataDirectory: string;
  /**
   * Loads the `FileStat` port (ADR-0015). Called on each service call that needs it; whatever it
   * throws fails that call as `module-unavailable`.
   */
  readonly loadFileStat: () => FileStat;
  /** Loads the `FileSync` port (ADR-0035 §2); a throw fails the write as `module-unavailable`. */
  readonly loadFileSync: () => FileSync;
  readonly writes: StoredFileWrites;
}

/** What a PDF needs besides: where the picked copies lie, and reading a file in pieces. */
export type StoredPdfDeps = Omit<PdfCheckDeps, 'fileStat'>;

/**
 * Why a write failed. Only the kind – never a path, a name or a platform message (#10 rule 7).
 * - `save-ended`: the save ended before or during the write; no later step ran, and the result
 *   is discarded (ADR-0035 "What an ended save does").
 * - `module-unavailable`: the native module could not be loaded.
 * - `files-folder-unsafe`: `data/files/` or a folder below it is no folder (a link, a file), or
 *   the file lies outside `realpath(data/files)`.
 * - `file-exists`: an entry is already at the new path; nothing was written.
 * - `source-gone`: the picked copy of a PDF is not there any more, or is not the checked file;
 *   nothing was written, and only another pick helps.
 * - `write-failed`: creating a folder, writing or checking the file failed.
 * - `size-mismatch`: the written file is no regular file of the written size (ADR-0035 §1 step 2).
 * - `content-mismatch`: the stored PDF is not the checked one (ADR-0060 §3 step 5).
 * - `sync-failed`: `syncToStorage` rejected (ADR-0035 §1 step 3).
 *
 * Every kind but `save-ended`, `file-exists` and `source-gone` may leave a file behind, which the
 * service never deletes. A retry writes to a new path with a new ID (ADR-0035 "A failed path is
 * never used again").
 */
export type StoredFileWriteFailure =
  | 'save-ended'
  | 'module-unavailable'
  | 'files-folder-unsafe'
  | 'file-exists'
  | 'source-gone'
  | 'write-failed'
  | 'size-mismatch'
  | 'content-mismatch'
  | 'sync-failed';

/** The outcome of a write. It never throws for a failed step. */
export type StoredFileWriteResult =
  | {
      readonly ok: true;
      /** The stored path relative to `data/files/`, the value for the row's file path column. */
      readonly filePath: string;
      /** The number of bytes written and synced. */
      readonly size: number;
    }
  | { readonly ok: false; readonly failure: StoredFileWriteFailure };

/**
 * Writes the photo `jpeg` as the stored file `photo/<id>.jpg` and makes it durable, in the order
 * of ADR-0035 §1: exclusive create and write, `lstat` and size check, `syncToStorage`. It resolves
 * `ok` only after the sync resolved; only then may the row be created. `id` is the ID of the new
 * photo row (#10 rule 7). Only a `VerifiedJpeg` is accepted (ADR-0027 §2 point 6).
 *
 * The whole write runs as one step of `save` (`OpenFileSave.runStep`), so the guard keeps a
 * restore away until it has settled. If `save` ends meanwhile, no later step runs and the result
 * is `save-ended`.
 *
 * @throws {InvalidStoredFileNameError} as a rejection, before any file access, if `id` is no
 *   lowercase UUID v7.
 */
export async function writeStoredPhoto(
  save: OpenFileSave,
  deps: StoredFilesDeps,
  id: string,
  jpeg: VerifiedJpeg,
): Promise<StoredFileWriteResult> {
  const filePath = storedFilePathFor('photo', id, 'image/jpeg');
  return writeStoredFile(save, deps, filePath, contentInMemory(deps, jpeg.bytes));
}

/**
 * Writes the photo `jpeg` of a document as the stored file `document/<id>.jpg` (ADR-0060 §1). `id`
 * is the ID of the new document row. Everything else is as for `writeStoredPhoto`.
 *
 * @throws {InvalidStoredFileNameError} as `writeStoredPhoto`.
 */
export async function writeStoredDocumentPhoto(
  save: OpenFileSave,
  deps: StoredFilesDeps,
  id: string,
  jpeg: VerifiedJpeg,
): Promise<StoredFileWriteResult> {
  const filePath = storedFilePathFor('document', id, 'image/jpeg');
  return writeStoredFile(save, deps, filePath, contentInMemory(deps, jpeg.bytes));
}

/**
 * Copies the checked PDF `pdf` to the stored file `document/<id>.pdf`, byte for byte, in the order of
 * ADR-0060 §3: the picked copy is still the checked file, exclusive copy in native code, `lstat` and
 * size check, the SHA-256 of what is stored, `syncToStorage`. The file is never whole in memory. `id`
 * is the ID of the new document row. Only a `VerifiedPdf` is accepted.
 *
 * The caller keeps the picked copy from being deleted until this has settled (`PickedPdf`).
 * Everything else is as for `writeStoredPhoto`.
 *
 * @throws {InvalidStoredFileNameError} as `writeStoredPhoto`.
 */
export async function writeStoredDocumentPdf(
  save: OpenFileSave,
  deps: StoredFilesDeps,
  pdfDeps: StoredPdfDeps,
  id: string,
  pdf: VerifiedPdf,
): Promise<StoredFileWriteResult> {
  const filePath = storedFilePathFor('document', id, 'application/pdf');
  return writeStoredFile(save, deps, filePath, {
    size: pdf.size,
    checkSource: () => checkPdfSource(deps, pdfDeps, pdf),
    write: (path) => deps.writes.copyNewFile(pdf.path, path, pdf.size),
    isStoredAt: async (path) => {
      const hash = pdfDeps.createSha256();
      const read = await readingFile(pdfDeps, path, (handle) =>
        readFileChunks(handle, (chunk) => hash.update(chunk)),
      );
      return read === pdf.size && hash.digestHex() === pdf.sha256;
    },
  });
}

/**
 * Whether the picked copy of `pdf` can still be copied (ADR-0060 §3 step 1): a regular file of the
 * checked size, really in the folder of the file dialog. Null if so, else why not. Opens nothing, so
 * no link or pipe that took its place is ever opened. Never throws.
 */
export function checkPdfSource(
  { loadFileStat }: Pick<StoredFilesDeps, 'loadFileStat'>,
  { cacheDirectory }: Pick<StoredPdfDeps, 'cacheDirectory'>,
  { path, size }: VerifiedPdf,
): 'module-unavailable' | 'source-gone' | 'write-failed' | null {
  const fileStat = attempt(loadFileStat);
  if (fileStat === FAILED) return 'module-unavailable';
  const isThere = attempt(() => {
    const entry = fileStat.lstat(path);
    if (entry?.type !== 'file' || entry.size !== size) return false;
    return isPickedCopyPath(fileStat, cacheDirectory, path);
  });
  if (isThere === FAILED) return 'write-failed';
  return isThere ? null : 'source-gone';
}

/** The content of a new stored file, and how it gets to its path. */
interface NewContent {
  readonly size: number;
  /** Asked right before `write`; a failure ends the write, and no file is created. */
  readonly checkSource?: () => StoredFileWriteFailure | null;
  /** Creates the file exclusively; a rejection may leave a partial one. */
  readonly write: (absolutePath: string) => Promise<void>;
  /** Reads the written file back: whether it holds this content. */
  readonly isStoredAt?: (absolutePath: string) => Promise<boolean>;
}

function contentInMemory({ writes }: StoredFilesDeps, bytes: Uint8Array): NewContent {
  return { size: bytes.length, write: (path) => writes.writeNewFile(path, bytes) };
}

/**
 * Runs the steps of a write as one step of `save`. The check of `isOpen` and `runStep` follow
 * with no `await` in between, so `runStep` never rejects here.
 */
async function writeStoredFile(
  save: OpenFileSave,
  deps: StoredFilesDeps,
  filePath: string,
  content: NewContent,
): Promise<StoredFileWriteResult> {
  if (!save.isOpen) return failed('save-ended');
  return save.runStep(() => writeSteps(save, deps, filePath, content));
}

/** The steps of ADR-0035 §1; every failure is mapped to its kind, never thrown. */
async function writeSteps(
  save: OpenFileSave,
  deps: StoredFilesDeps,
  filePath: string,
  content: NewContent,
): Promise<StoredFileWriteResult> {
  const ports = loadPorts(deps);
  if (ports === null) return failed('module-unavailable');
  const { fileStat, fileSync } = ports;
  const storedFilesDirectory = joinPath(deps.dataDirectory, STORED_FILES_FOLDER);
  const absolutePath = joinPath(storedFilesDirectory, filePath);

  const prepared = prepareFolders(fileStat, deps.writes, storedFilesDirectory, filePath);
  if (prepared.kind !== 'ready') return failed(prepared.kind);
  if (!save.isOpen) return failed('save-ended');

  // Step 1: exclusive create and write (#10 rule 1). An entry already there is never written to.
  const existing = attempt(() => fileStat.lstat(absolutePath));
  if (existing === FAILED) return failed('write-failed');
  if (existing !== null) return failed('file-exists');
  const sourceFailure = content.checkSource?.() ?? null;
  if (sourceFailure !== null) return failed(sourceFailure);
  try {
    await content.write(absolutePath);
  } catch {
    // The platform's message may hold the path (#10 rule 7); the kind is all that is kept.
    return failed('write-failed');
  }
  if (!save.isOpen) return failed('save-ended');

  // Step 2: a regular file of the written size, inside `realpath(data/files)` (rule 4).
  const written = attempt(() => fileStat.lstat(absolutePath));
  if (written === FAILED) return failed('write-failed');
  if (written?.type !== 'file' || written.size !== content.size) return failed('size-mismatch');
  const realPath = attempt(() => fileStat.realpath(absolutePath));
  if (realPath === FAILED) return failed('write-failed');
  if (!isInsideFolder(realPath, prepared.canonicalRoot)) return failed('files-folder-unsafe');
  if (!save.isOpen) return failed('save-ended');
  // The copy can have gone wrong, or its source changed: only the checked bytes are kept.
  if (content.isStoredAt !== undefined) {
    try {
      if (!(await content.isStoredAt(absolutePath))) return failed('content-mismatch');
    } catch {
      return failed('write-failed');
    }
    if (!save.isOpen) return failed('save-ended');
  }

  // Step 3: flush file and folders up to `data/` to storage (ADR-0035 §2).
  try {
    await fileSync.syncToStorage(absolutePath, deps.dataDirectory, content.size);
  } catch {
    return failed('sync-failed');
  }
  // A save that ended while the sync ran discards the result: no row may name the file.
  if (!save.isOpen) return failed('save-ended');
  return { ok: true, filePath, size: content.size };
}

/** The ports a write needs, or null if the module cannot be loaded. */
function loadPorts(deps: StoredFilesDeps): { fileStat: FileStat; fileSync: FileSync } | null {
  try {
    return { fileStat: deps.loadFileStat(), fileSync: deps.loadFileSync() };
  } catch {
    return null;
  }
}

/** The folders of a write, ready, with the canonical root; or the failure kind. */
type PreparedFolders =
  | { readonly kind: 'ready'; readonly canonicalRoot: string }
  | { readonly kind: 'files-folder-unsafe' | 'write-failed' };

/**
 * Makes sure `data/files/` and every folder of `filePath` below it exist as real folders, not
 * links: a missing one is created, one of another type fails the write. Each folder's real path
 * must be the canonical root plus its segments, so no link anywhere below `data/files/` is used.
 */
function prepareFolders(
  fileStat: FileStat,
  writes: StoredFileWrites,
  storedFilesDirectory: string,
  filePath: string,
): PreparedFolders {
  try {
    if (!ensureFolder(fileStat, writes, storedFilesDirectory)) {
      return { kind: 'files-folder-unsafe' };
    }
    const canonicalRoot = fileStat.realpath(storedFilesDirectory);
    let folder = storedFilesDirectory;
    let canonicalFolder = canonicalRoot;
    for (const segment of filePath.split('/').slice(0, -1)) {
      folder = joinPath(folder, segment);
      canonicalFolder = joinPath(canonicalFolder, segment);
      if (!ensureFolder(fileStat, writes, folder)) return { kind: 'files-folder-unsafe' };
      if (fileStat.realpath(folder) !== canonicalFolder) return { kind: 'files-folder-unsafe' };
    }
    return { kind: 'ready', canonicalRoot };
  } catch {
    return { kind: 'write-failed' };
  }
}

/**
 * True if a folder is at `path` – one that was there, or one created now. False if another entry
 * (a link, a file, another type) is there; it is left untouched.
 */
function ensureFolder(fileStat: FileStat, writes: StoredFileWrites, path: string): boolean {
  const entry = fileStat.lstat(path);
  if (entry === null) {
    writes.createDirectory(path);
    return fileStat.lstat(path)?.type === 'directory';
  }
  return entry.type === 'directory';
}

/**
 * Why a stored file cannot be read. Only the kind – never a path or a platform message.
 * - `invalid-path`: the value breaks the path rule of ADR-0012 §1; no file was touched.
 * - `missing`: no file is there (or a folder on the way is missing).
 * - `not-a-file`: the entry, or a folder on the way, is a folder, a link or another type.
 * - `files-folder-unsafe`: `data/files/` is no folder, or the file lies outside its real path.
 * - `module-unavailable`: the native module could not be loaded.
 * - `read-failed`: a file fact could not be read.
 */
export type StoredFileLocateFailure =
  | 'invalid-path'
  | 'missing'
  | 'not-a-file'
  | 'files-folder-unsafe'
  | 'module-unavailable'
  | 'read-failed';

/** The outcome of `locateStoredFile`. It never throws. */
export type StoredFileLocation =
  | {
      readonly ok: true;
      /** The plain absolute path of the regular file below `data/files/`. */
      readonly path: string;
      readonly size: number;
    }
  | { readonly ok: false; readonly failure: StoredFileLocateFailure };

/**
 * Finds the stored file `filePath` (relative to `data/files/`, as a file path column holds it) for
 * reading. Checks the value again on every call (#10 rule 2), resolves it against `data/files/`
 * only (rule 3), and accepts only a regular file reached without any link below `data/files/`
 * whose real path lies inside `realpath(data/files)` (rules 4, 5).
 */
export function locateStoredFile(
  deps: Pick<StoredFilesDeps, 'dataDirectory' | 'loadFileStat'>,
  filePath: unknown,
): StoredFileLocation {
  if (typeof filePath !== 'string' || !isStoredFilePath(filePath)) return notFound('invalid-path');
  let fileStat: FileStat;
  try {
    fileStat = deps.loadFileStat();
  } catch {
    return notFound('module-unavailable');
  }
  try {
    return locateWith(fileStat, joinPath(deps.dataDirectory, STORED_FILES_FOLDER), filePath);
  } catch {
    return notFound('read-failed');
  }
}

/** The walk of `locateStoredFile`; throws whatever `FileStat` throws. */
function locateWith(
  fileStat: FileStat,
  storedFilesDirectory: string,
  filePath: string,
): StoredFileLocation {
  const root = fileStat.lstat(storedFilesDirectory);
  if (root === null) return notFound('missing');
  if (root.type !== 'directory') return notFound('files-folder-unsafe');
  const canonicalRoot = fileStat.realpath(storedFilesDirectory);

  let folder = storedFilesDirectory;
  for (const segment of filePath.split('/').slice(0, -1)) {
    folder = joinPath(folder, segment);
    const entry = fileStat.lstat(folder);
    if (entry === null) return notFound('missing');
    if (entry.type !== 'directory') return notFound('not-a-file');
  }

  const path = joinPath(storedFilesDirectory, filePath);
  const entry = fileStat.lstat(path);
  if (entry === null) return notFound('missing');
  if (entry.type !== 'file') return notFound('not-a-file');
  if (!isInsideFolder(fileStat.realpath(path), canonicalRoot)) {
    return notFound('files-folder-unsafe');
  }
  return { ok: true, path, size: entry.size };
}

/** Segments that could lead out of a folder. */
const REFUSED_SEGMENTS: ReadonlySet<string> = new Set(['', '.', '..']);

/**
 * True if `path` lies strictly inside `folder`: it starts with `folder + '/'` (never a bare
 * prefix, so `data/files-old/` is not inside `data/files/`) and has no empty, `.` or `..` segment
 * after it. Exported for the delete (`stored-file-delete.ts`), which contains by the same rule.
 */
export function isInsideFolder(path: string, folder: string): boolean {
  const prefix = `${folder}/`;
  if (!path.startsWith(prefix)) return false;
  return path
    .slice(prefix.length)
    .split('/')
    .every((segment) => !REFUSED_SEGMENTS.has(segment));
}

/** Marks a call that threw in `attempt`. */
const FAILED: unique symbol = Symbol('failed');

/** The result of `call`, or `FAILED` if it threw; the error, which may hold a path, is dropped. */
function attempt<T>(call: () => T): T | typeof FAILED {
  try {
    return call();
  } catch {
    return FAILED;
  }
}

function failed(failure: StoredFileWriteFailure): StoredFileWriteResult {
  return { ok: false, failure };
}

function notFound(failure: StoredFileLocateFailure): StoredFileLocation {
  return { ok: false, failure };
}
