/**
 * The save phase of a capture (#293; ADR-0035 §1, ADR-0027 §8): a processed photo is stored whole or
 * not at all. First its file, written, checked and synced to storage by `writeStoredPhoto`, then its
 * row with `PhotoRepository.create`. So a crash leaves at most a file without a row, which is the
 * orphan cleanup's; this service never deletes a file.
 *
 * - **Open until done.** `openPhotoSave` registers the save with the open-save guard before its first
 *   step, so no restore starts while the save runs or waits on its error. While a restore runs, the
 *   save is refused and writes nothing.
 * - **One attempt, one phase.** Every `save()` takes the capture lock for its bounded work and
 *   releases it before the outcome reaches the user. It never asks for the data lock.
 * - **A retry never makes a second photo.** After a failed write it uses a new ID and a new file.
 *   After a failed create it first looks at the file: still whole, it creates the row under the same
 *   ID, and `entity-exists` means saved. If the row may exist and the device cannot say how the file
 *   is, the attempt fails and keeps the ID (ADR-0058, which also names the one case that is left).
 * - **The end.** `end()` is the confirmed discard or the lost screen: no later step creates a row. A
 *   create that runs is synchronous and finishes.
 *
 * The bytes live only in this save's memory, until the row exists or the save ends. No outcome holds
 * a path, an ID of a failed attempt or an error text. Platform access is injected; the live wiring
 * is `expo-save-photo.ts`, the texts are `photo-save-message.ts`.
 */
import {
  checkPhotoPatch,
  DatabaseError,
  STORAGE_RESERVE_BYTES,
  type EntityId,
  type IdGenerator,
  type PhotoPatch,
  type PhotoRepository,
  type PhotoStage,
  type ValidationIssue,
} from '@nordbrise/home-core';

import type { VerifiedJpeg } from '../../domain/photos/verified-jpeg';
import { freeStorageOrNull } from '../backup/snapshot-files';
import {
  DataReplacedError,
  RestartRequiredError,
  WritesBlockedError,
} from '../data-access/guarded-repositories';
import type { FileSaveGuard } from '../files/file-save-guard';
import {
  locateStoredFile,
  writeStoredPhoto,
  type StoredFilesDeps,
  type StoredFileWriteFailure,
} from '../files/stored-files';
import type { CaptureLock } from './capture-lock';
import type { ProcessedPhoto } from './photo-pipeline';

/**
 * What the user confirmed. Fixed for the whole save: a create that failed without a clear answer may
 * have stored exactly this.
 */
export interface PhotoSaveRequest {
  readonly photo: ProcessedPhoto;
  readonly propertyId: EntityId;
  /** Set for a room or wall photo; for a wall photo the room of that wall. */
  readonly roomId: EntityId | null;
  readonly wallId: EntityId | null;
  readonly stage: PhotoStage;
  /** The note as typed; `home-core` cleans it, a blank one is stored as null. */
  readonly note: string | null;
}

/** What a save needs. */
export interface PhotoSaveDeps {
  /** The app's open-save guard (`appFileSaveGuard`). */
  readonly guard: Pick<FileSaveGuard, 'openSave'>;
  /** The app's capture lock (`appCaptureLock`). */
  readonly lock: Pick<CaptureLock, 'runExclusive'>;
  readonly files: StoredFilesDeps;
  /** The free bytes on the volume (`Paths.availableDiskSpace`); null or a throw if unknown. */
  readonly availableDiskSpace: () => number | null;
  readonly photos: Pick<PhotoRepository, 'create'>;
  readonly newId: IdGenerator;
}

/**
 * Why an attempt failed, or the save did not start. Only the kind; `photoSaveFailureMessage` has the
 * text and the buttons of each.
 */
export type PhotoSaveFailure =
  /** A restore runs: nothing was written, and this photo cannot be saved any more. */
  | 'restore-running'
  /** Less than `STORAGE_RESERVE_BYTES` are free: nothing was written. */
  | 'low-storage'
  /** The folder of the photos cannot be used, or the native module cannot be loaded. */
  | 'storage-unavailable'
  /** The file was not written, checked or synced completely. */
  | 'file-not-written'
  /** A restore or support data writing holds the data lock. */
  | 'writes-blocked'
  /** The wall, room, floor or property is gone or in the trash, or they do not belong together. */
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

/** The outcome of one attempt. */
export type PhotoSaveOutcome =
  /** The photo is stored; the save has ended. */
  | { readonly kind: 'saved'; readonly photoId: EntityId }
  /** The save is still open: `save()` tries again, `end()` gives up. */
  | {
      readonly kind: 'failed';
      readonly failure: PhotoSaveFailure;
      /**
       * Whether this attempt or an earlier one may have stored the photo all the same. The user must
       * then not be told that it is not saved.
       */
      readonly maybeSaved: boolean;
    }
  /** `end()` was called before the row was created. */
  | { readonly kind: 'ended' };

/** One open save. Whoever holds it must call `end()` when its screen goes away. */
export interface PhotoSave {
  /**
   * Runs one attempt, the first or a retry. Never rejects. While an attempt runs, a second call gets
   * the same one; after `saved` every call gets that outcome again.
   */
  save(): Promise<PhotoSaveOutcome>;
  /**
   * Ends the save: the confirmed discard or the lost screen (ADR-0035 "When an open save ends").
   * Drops the photo. Idempotent, and without effect once the photo is saved.
   */
  end(): void;
}

/** The outcome of `openPhotoSave`. */
export type PhotoSaveStart =
  | { readonly kind: 'open'; readonly save: PhotoSave }
  | { readonly kind: 'refused'; readonly failure: 'restore-running' }
  /** The input breaks `home-core`'s rules, such as a note that is too long; no save was opened. */
  | { readonly kind: 'invalid'; readonly issues: readonly ValidationIssue<keyof PhotoPatch>[] };

/** A file whose sync resolved in this save, and the ID it was written for. */
interface SyncedFile {
  readonly id: EntityId;
  readonly filePath: string;
  readonly size: number;
}

const ENDED: PhotoSaveOutcome = Object.freeze({ kind: 'ended' });

/** Opens a save for `request`, or refuses. Writes nothing yet: the first `save()` does. */
export function openPhotoSave(request: PhotoSaveRequest, deps: PhotoSaveDeps): PhotoSaveStart {
  const { photo, propertyId, roomId, wallId, stage, note } = request;
  // Before anything is written, so a note that is too long costs neither a file nor an open save.
  const checked = checkPhotoPatch({ stage, takenAt: photo.takenAt, note });
  if (!checked.ok) return { kind: 'invalid', issues: checked.error.issues };
  const open = deps.guard.openSave();
  if (open === null) return { kind: 'refused', failure: 'restore-running' };

  const row = {
    propertyId,
    roomId,
    wallId,
    stage,
    note,
    takenAt: photo.takenAt,
    widthPx: photo.jpeg.widthPx,
    heightPx: photo.jpeg.heightPx,
  };
  let jpeg: VerifiedJpeg | null = photo.jpeg;
  /** The file of the last create, which failed. */
  let synced: SyncedFile | null = null;
  /** The IDs whose create ended without a clear answer, so that a row with that ID may exist. */
  const mayHaveRow = new Set<EntityId>();
  let running: Promise<PhotoSaveOutcome> | null = null;
  let saved: PhotoSaveOutcome | null = null;

  const end = (): void => {
    jpeg = null;
    open.end();
  };

  const failed = (failure: PhotoSaveFailure): PhotoSaveOutcome => ({
    kind: 'failed',
    failure,
    maybeSaved: mayHaveRow.size > 0,
  });

  /** One save phase of ADR-0027 §8, under the capture lock. Never throws. */
  const runPhase = async (): Promise<PhotoSaveOutcome> => {
    // The save can have ended while this attempt waited for the lock.
    if (jpeg === null) return ENDED;
    if (synced !== null) {
      const state = lookAtFile(deps.files, synced);
      if (state === 'whole') return createRow(synced);
      // Its row may exist, so a new ID could make a second photo; the next attempt looks again.
      if (state === 'unknown' && mayHaveRow.has(synced.id)) return failed('storage-unavailable');
      // Says nothing about an earlier ID of this save, whose row may still exist.
      if (state === 'missing') mayHaveRow.delete(synced.id);
      synced = null;
    }
    const written = await writeNewFile(jpeg);
    if (!open.isOpen) return ENDED;
    if (typeof written === 'string') return failed(written);
    synced = written;
    return createRow(written);
  };

  /** Steps 1–3 of ADR-0035 §1 with a new ID, so also to a new path; or why they failed. */
  const writeNewFile = async (bytes: VerifiedJpeg): Promise<SyncedFile | PhotoSaveFailure> => {
    const free = freeStorageOrNull(deps.availableDiskSpace);
    if (free !== null && free < STORAGE_RESERVE_BYTES) return 'low-storage';
    try {
      const id = deps.newId();
      const result = await writeStoredPhoto(open, deps.files, id, bytes);
      if (!result.ok) return fileFailure(result.failure);
      return { id, filePath: result.filePath, size: result.size };
    } catch {
      // Only the ID generator can throw here; what it threw is of no use to the user.
      return 'file-not-written';
    }
  };

  /** Creates the row of `file`. The caller saw the save open with no `await` since. */
  const createRow = async (file: SyncedFile): Promise<PhotoSaveOutcome> => {
    try {
      const created = await open.runStep(async () =>
        deps.photos.create(file.id, { ...row, filePath: file.filePath }),
      );
      if (!created.ok) return open.isOpen ? failed('row-not-created') : ENDED;
    } catch (error: unknown) {
      if (!isEntityExists(error)) {
        if (mayHaveStoredRow(error)) mayHaveRow.add(file.id);
        return open.isOpen ? failed(rowFailure(error)) : ENDED;
      }
    }
    end();
    saved = { kind: 'saved', photoId: file.id };
    return saved;
  };

  const save = (): Promise<PhotoSaveOutcome> => {
    if (saved !== null) return Promise.resolve(saved);
    if (running !== null) return running;
    if (!open.isOpen) return Promise.resolve(ENDED);
    running = deps.lock.runExclusive(runPhase).finally(() => {
      running = null;
    });
    return running;
  };

  return { kind: 'open', save: { save, end } };
}

/**
 * How the file of a failed create is now (ADR-0035 §1, amended by ADR-0058):
 * - `whole`: in place with the size written, so it can still get its row.
 * - `missing`: the app deletes only files no row names, so no row has its ID.
 * - `changed`: another size, or no regular file. This says nothing about the row: after a COMMIT
 *   without a clear answer it can exist, and the photo saved anew is then a second one, next to one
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
function fileFailure(failure: StoredFileWriteFailure): PhotoSaveFailure {
  return failure === 'module-unavailable' || failure === 'files-folder-unsafe'
    ? 'storage-unavailable'
    : 'file-not-written';
}

/** The kind of an error `create` threw; the error itself, which can name a row, is dropped. */
function rowFailure(error: unknown): PhotoSaveFailure {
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
 */
function mayHaveStoredRow(error: unknown): boolean {
  if (error instanceof DatabaseError && error.detail.code === 'rollback-failed') return true;
  return rowFailure(error) === 'maybe-saved';
}

function isEntityExists(error: unknown): boolean {
  return error instanceof DatabaseError && error.detail.code === 'entity-exists';
}
