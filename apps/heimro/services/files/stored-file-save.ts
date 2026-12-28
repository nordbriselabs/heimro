/**
 * The save of one new stored file with its row, whole or not at all (ADR-0035 §1, ADR-0027 §8), for
 * a wall photo (`services/photos/save-photo.ts`) and a document
 * (`services/documents/save-new-document.ts`; ADR-0060 §1). First the file, written, checked and
 * synced to storage by the file service, then its row. So a crash leaves at most a file without a
 * row, which is the orphan cleanup's; this service never deletes a file.
 *
 * - **Open until done.** `openStoredFileSave` registers the save with the open-save guard before its
 *   first step, so no restore starts while the save runs or waits on its error. While a restore
 *   runs, the save is refused and writes nothing.
 * - **One attempt, one phase.** Every `save()` takes the capture lock for its bounded work and
 *   releases it before the outcome reaches the user. It never asks for the data lock.
 * - **A retry never makes a second row.** After a failed write it uses a new ID and a new file.
 *   After a failed create it first looks at the file: still whole, it creates the row under the same
 *   ID, and `entity-exists` means saved. If the row may exist and the device cannot say how the file
 *   is, the attempt fails and keeps the ID (ADR-0058, which also names the one case that is left).
 * - **The end.** `end()` is the confirmed discard or the lost screen: no later step creates a row. A
 *   create that runs is synchronous and finishes.
 *
 * The content lives only in this save's memory, until the row exists or the save ends. No outcome
 * holds a path, an ID of a failed attempt or an error text. Platform access is injected; the live
 * wiring is `expo-stored-file-save.ts`, the texts are `stored-file-save-message.ts`.
 */
import {
  DatabaseError,
  STORAGE_RESERVE_BYTES,
  type EntityId,
  type IdGenerator,
} from '@nordbrise/home-core';

import { freeStorageOrNull } from '../backup/snapshot-files';
import {
  DataReplacedError,
  RestartRequiredError,
  WritesBlockedError,
} from '../data-access/guarded-repositories';
import type { CaptureLock } from '../photos/capture-lock';
import type { FileSaveGuard, OpenFileSave } from './file-save-guard';
import {
  locateStoredFile,
  type StoredFilesDeps,
  type StoredFileWriteFailure,
  type StoredFileWriteResult,
} from './stored-files';

/** What every save needs from the app and the device. */
export interface StoredFileSaveDeps {
  /** The app's open-save guard (`appFileSaveGuard`). */
  readonly guard: Pick<FileSaveGuard, 'openSave'>;
  /** The app's capture lock (`appCaptureLock`). */
  readonly lock: Pick<CaptureLock, 'runExclusive'>;
  readonly files: StoredFilesDeps;
  /** The free bytes on the volume (`Paths.availableDiskSpace`); null or a throw if unknown. */
  readonly availableDiskSpace: () => number | null;
  readonly newId: IdGenerator;
}

/** What is saved: the content of the file and how it and its row are stored. */
export interface StoredFileSaveSubject<Content, Row> {
  readonly content: Content;
  /** Writes a new file for the row `id`: a write of the file service, such as `writeStoredPhoto`. */
  readonly writeFile: (
    save: OpenFileSave,
    files: StoredFilesDeps,
    id: EntityId,
    content: Content,
  ) => Promise<StoredFileWriteResult>;
  /** Set if `writeFile` copies a file that something else can delete, not bytes in memory. */
  readonly source?: {
    /** Its size, which has to be free besides the reserve (ADR-0060 §3). */
    readonly sizeOf: (content: Content) => number;
    /** Why it cannot be copied now, or null. Asked before each new file. */
    readonly check: (content: Content) => StoredFileWriteFailure | null;
  };
  /** The repository's `create`; its errors reach the save unchanged. */
  readonly createRow: (id: EntityId, filePath: string, row: Row) => { readonly ok: boolean };
}

/**
 * Why an attempt failed, or the save did not start. Only the kind; `storedFileSaveMessage` has the
 * text and the buttons of each.
 */
export type StoredFileSaveFailure =
  /** A restore runs: nothing was written, and this content cannot be saved any more. */
  | 'restore-running'
  /**
   * The file to copy is gone, so no attempt can write it any more: it has to be picked again. Never
   * for content in memory, such as a photo.
   */
  | 'source-gone'
  /**
   * The copied file is not the checked one. If the file to copy has changed, every further try would
   * fail and leave another file behind, so it has to be picked again, as for `source-gone`.
   */
  | 'content-mismatch'
  /** Less than `STORAGE_RESERVE_BYTES`, plus the size of a file to copy, are free: nothing written. */
  | 'low-storage'
  /** The folder of the stored files cannot be used, or the native module cannot be loaded. */
  | 'storage-unavailable'
  /** The file was not written, checked or synced completely. */
  | 'file-not-written'
  /** A restore or support data writing holds the data lock. */
  | 'writes-blocked'
  /** What the row belongs to is gone or in the trash, or does not belong together. */
  | 'target-missing'
  /** SQLite found no storage for the row. */
  | 'storage-full'
  /** The row was not created. */
  | 'row-not-created'
  /** Nobody knows whether the row was created; the next attempt finds out. */
  | 'maybe-saved'
  /** The connection is closed until a restart. */
  | 'restart-required'
  /** The app holds another database than the one this save began with. */
  | 'data-replaced';

/** An attempt without a stored row. */
export type StoredFileSaveNotDone =
  /** The save is still open: `save()` tries again, `end()` gives up. */
  | {
      readonly kind: 'failed';
      readonly failure: StoredFileSaveFailure;
      /**
       * Whether this attempt or an earlier one may have stored the row all the same. The user must
       * then not be told that nothing is saved.
       */
      readonly maybeSaved: boolean;
      /** With `low-storage` for a file to copy: what has to be free, its size plus the reserve. */
      readonly neededBytes?: number;
    }
  /** `end()` was called before the row was created. */
  | { readonly kind: 'ended' };

/** The outcome of one attempt. */
export type StoredFileSaveOutcome =
  /** File and row are stored; the save has ended. */
  { readonly kind: 'saved'; readonly id: EntityId } | StoredFileSaveNotDone;

/** One open save. Whoever holds it must call `end()` when its screen goes away. */
export interface StoredFileSave<Content, Row> {
  /**
   * Runs one attempt, the first or a retry. Never rejects. While an attempt runs, a second call gets
   * the same one; after `saved` every call gets that outcome again.
   *
   * `row` may differ from the one of an earlier attempt, except while `isRowFixed`: then the row of
   * the unclear attempt is used and `row` is not.
   */
  save(row: Row): Promise<StoredFileSaveOutcome>;
  /**
   * Whether a create that ended without a clear answer may have stored the row under the ID the next
   * attempt starts from. That attempt confirms or creates exactly that row, also when it has to write
   * the file anew under a new ID, so the user must not be able to change it.
   */
  readonly isRowFixed: boolean;
  /**
   * Whether the next `save()` starts an attempt that uses the row it is given. Not while one runs,
   * not once the save is over, and not while `isRowFixed`; the row then need not be checked.
   */
  readonly usesNextRow: boolean;
  /**
   * For a user who gives up after an unclear create: whether the row is stored after all, with its
   * whole file (ADR-0035 §5 point 3). True ends the save as saved. False says nothing new, also while
   * an attempt runs. Writes nothing; an error of `hasRow` reaches the caller.
   */
  confirmStored(hasRow: (id: EntityId) => boolean): boolean;
  /**
   * Takes `content` for every further attempt, for content that cannot be written any more
   * (`source-gone`, `content-mismatch`). The save stays open, so no restore starts in between, and it
   * still knows whether an earlier attempt may have stored the row. False, and nothing changes, while
   * an attempt runs, while a written file waits for its row, and once the save is over.
   */
  replaceContent(content: Content): boolean;
  /**
   * Ends the save: the confirmed discard or the lost screen (ADR-0035 "When an open save ends").
   * Drops the content. Idempotent, and without effect once the row is stored.
   */
  end(): void;
}

/** A file whose sync resolved in this save, and the ID it was written for. */
interface SyncedFile {
  readonly id: EntityId;
  readonly filePath: string;
  readonly size: number;
}

const ENDED: StoredFileSaveOutcome = Object.freeze({ kind: 'ended' });

/**
 * Opens a save, or returns null while a restore runs. Writes nothing yet: the first `save()` does.
 */
export function openStoredFileSave<Content extends object, Row>(
  { content, writeFile, source, createRow }: StoredFileSaveSubject<Content, Row>,
  deps: StoredFileSaveDeps,
): StoredFileSave<Content, Row> | null {
  const open = deps.guard.openSave();
  if (open === null) return null;

  let held: Content | null = content;
  /** The file of the last create, which failed. */
  let synced: SyncedFile | null = null;
  /**
   * The IDs whose create ended without a clear answer, so that a row with that ID may exist, and the
   * row it then has.
   */
  const mayHaveRow = new Map<EntityId, Row>();
  let running: Promise<StoredFileSaveOutcome> | null = null;
  let saved: StoredFileSaveOutcome | null = null;

  const end = (): void => {
    held = null;
    open.end();
  };

  const neededBytes = (bytes: Content): number =>
    STORAGE_RESERVE_BYTES + (source?.sizeOf(bytes) ?? 0);

  const failed = (failure: StoredFileSaveFailure): StoredFileSaveOutcome => ({
    kind: 'failed',
    failure,
    maybeSaved: mayHaveRow.size > 0,
    ...(failure === 'low-storage' && source !== undefined && held !== null
      ? { neededBytes: neededBytes(held) }
      : {}),
  });

  /** One save phase of ADR-0027 §8, under the capture lock. Never throws. */
  const runPhase = async (given: Row): Promise<StoredFileSaveOutcome> => {
    // The save can have ended while this attempt waited for the lock.
    if (held === null) return ENDED;
    let row = given;
    if (synced !== null) {
      // `entity-exists` must confirm the row that is stored, never another one the user meant since.
      // A new file for it gets the same row: `isRowFixed` promised that `given` is not used.
      row = mayHaveRow.get(synced.id) ?? given;
      const state = lookAtFile(deps.files, synced);
      if (state === 'whole') return create(synced, row);
      // Its row may exist, so a new ID could make a second one; the next attempt looks again.
      if (state === 'unknown' && mayHaveRow.has(synced.id)) return failed('storage-unavailable');
      // Says nothing about an earlier ID of this save, whose row may still exist.
      if (state === 'missing') mayHaveRow.delete(synced.id);
      synced = null;
    }
    const written = await writeNewFile(held);
    if (!open.isOpen) return ENDED;
    if (typeof written === 'string') return failed(written);
    synced = written;
    return create(written, row);
  };

  /** Steps 1–3 of ADR-0035 §1 with a new ID, so also to a new path; or why they failed. */
  const writeNewFile = async (bytes: Content): Promise<SyncedFile | StoredFileSaveFailure> => {
    // Before the storage: the system deletes such a file just when storage is low.
    const sourceFailure = source?.check(bytes) ?? null;
    if (sourceFailure !== null) return fileFailure(sourceFailure);
    const free = freeStorageOrNull(deps.availableDiskSpace);
    if (free !== null && free < neededBytes(bytes)) return 'low-storage';
    try {
      const id = deps.newId();
      const result = await writeFile(open, deps.files, id, bytes);
      if (!result.ok) return fileFailure(result.failure);
      return { id, filePath: result.filePath, size: result.size };
    } catch {
      // Only the ID generator can throw here; what it threw is of no use to the user.
      return 'file-not-written';
    }
  };

  /** Creates the row of `file`. The caller saw the save open with no `await` since. */
  const create = async (file: SyncedFile, row: Row): Promise<StoredFileSaveOutcome> => {
    try {
      const created = await open.runStep(async () => createRow(file.id, file.filePath, row));
      if (!created.ok) return open.isOpen ? failed('row-not-created') : ENDED;
    } catch (error: unknown) {
      if (!isEntityExists(error)) {
        if (mayHaveStoredRow(error)) mayHaveRow.set(file.id, row);
        return open.isOpen ? failed(rowFailure(error)) : ENDED;
      }
    }
    end();
    saved = { kind: 'saved', id: file.id };
    return saved;
  };

  const save = (row: Row): Promise<StoredFileSaveOutcome> => {
    if (saved !== null) return Promise.resolve(saved);
    if (running !== null) return running;
    if (!open.isOpen) return Promise.resolve(ENDED);
    running = deps.lock
      .runExclusive(() => runPhase(row))
      .finally(() => {
        running = null;
      });
    return running;
  };

  const isRowFixed = (): boolean => synced !== null && mayHaveRow.has(synced.id);

  const confirmStored = (hasRow: (id: EntityId) => boolean): boolean => {
    if (saved !== null) return true;
    if (!open.isOpen || running !== null || synced === null || !isRowFixed()) return false;
    // Needs no capture lock: the orphan cleanup deletes no file that a row names.
    if (!hasRow(synced.id) || lookAtFile(deps.files, synced) !== 'whole') return false;
    saved = { kind: 'saved', id: synced.id };
    end();
    return true;
  };

  const replaceContent = (next: Content): boolean => {
    // A synced file holds the old content, and the next attempt would only create its row.
    if (!open.isOpen || running !== null || synced !== null) return false;
    held = next;
    return true;
  };

  return {
    save,
    confirmStored,
    replaceContent,
    get isRowFixed() {
      return isRowFixed();
    },
    get usesNextRow() {
      return open.isOpen && running === null && !isRowFixed();
    },
    end,
  };
}

/**
 * How the file of a failed create is now (ADR-0035 §1, amended by ADR-0058):
 * - `whole`: in place with the size written, so it can still get its row.
 * - `missing`: the app deletes only files no row names, so no row has its ID.
 * - `changed`: another size, or no regular file. This says nothing about the row: after a COMMIT
 *   without a clear answer it can exist, and what is saved anew is then a second one, next to one
 *   whose file is broken.
 * - `unknown`: the device did not say.
 */
function lookAtFile(
  files: StoredFilesDeps,
  file: SyncedFile,
): 'whole' | 'missing' | 'changed' | 'unknown' {
  const location = locateStoredFile(files, file.filePath);
  if (location.ok) return location.size === file.size ? 'whole' : 'changed';
  switch (location.failure) {
    case 'missing':
      return 'missing';
    case 'not-a-file':
      return 'changed';
    default:
      return 'unknown';
  }
}

/** `save-ended` never reaches the user: the attempt then ends as `ended`. */
function fileFailure(failure: StoredFileWriteFailure): StoredFileSaveFailure {
  if (failure === 'source-gone' || failure === 'content-mismatch') return failure;
  return failure === 'module-unavailable' || failure === 'files-folder-unsafe'
    ? 'storage-unavailable'
    : 'file-not-written';
}

/** The kind of an error `create` threw; the error itself, which can name a row, is dropped. */
function rowFailure(error: unknown): StoredFileSaveFailure {
  if (error instanceof WritesBlockedError) return 'writes-blocked';
  if (error instanceof RestartRequiredError) return 'restart-required';
  if (error instanceof DataReplacedError) return 'data-replaced';
  if (!(error instanceof DatabaseError)) return 'maybe-saved';
  const { detail } = error;
  switch (detail.code) {
    case 'entity-not-found':
    case 'entity-deleted':
    case 'assignment-mismatch':
      return 'target-missing';
    case 'rollback-failed':
      return 'restart-required';
    case 'write-failed':
      // A failed COMMIT can still be replayed from the WAL, whatever its reason.
      if (detail.step === 'commit') return 'maybe-saved';
      return detail.reason === 'storage-full' ? 'storage-full' : 'row-not-created';
    default:
      return 'maybe-saved';
  }
}

/**
 * Whether the create that threw `error` may have stored its row (ADR-0058). Certainly not after a
 * refusal by the guard, which never calls the repository, a refusal by `home-core` before its first
 * write, or a `write-failed` at BEGIN or a statement, which was rolled back. A failed COMMIT can
 * still land, and `rollback-failed` can follow one. An error not known here counts as "may have".
 * It speaks of that one create only: an earlier one with the same ID may have stored the row, so an
 * ID in `mayHaveRow` never leaves it because of a later answer.
 */
function mayHaveStoredRow(error: unknown): boolean {
  if (error instanceof DatabaseError && error.detail.code === 'rollback-failed') return true;
  return rowFailure(error) === 'maybe-saved';
}

function isEntityExists(error: unknown): boolean {
  return error instanceof DatabaseError && error.detail.code === 'entity-exists';
}
