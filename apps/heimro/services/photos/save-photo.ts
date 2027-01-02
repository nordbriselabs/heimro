/**
 * The save phase of a capture (#293; ADR-0035 §1, ADR-0027 §8): a processed photo is stored whole or
 * not at all, first its file, then its row with `PhotoRepository.create`. The order, the retry, the
 * locks and the end of a save are those of `stored-file-save.ts`; here is only what a photo is. The
 * live wiring is `expo-save-photo.ts`, the texts are `photo-save-message.ts`.
 */
import {
  checkPhotoPatch,
  type BuildingStage,
  type EntityId,
  type PhotoPatch,
  type PhotoRepository,
  type ValidationIssue,
} from '@nordbrise/home-core';

import {
  openStoredFileSave,
  type StoredFileSaveDeps,
  type StoredFileSaveFailure,
  type StoredFileSaveNotDone,
} from '../files/stored-file-save';
import { writeStoredPhoto } from '../files/stored-files';
import type { ProcessedPhoto } from './photo-pipeline';

/**
 * What the user confirmed. Fixed for the whole save: a create that failed without a clear answer may
 * have stored exactly this. For another wall, stage or note after an attempt that certainly stored
 * nothing, the caller first opens a new save and then ends this one, so no restore starts in between
 * (ADR-0035).
 */
export interface PhotoSaveRequest {
  readonly photo: ProcessedPhoto;
  readonly propertyId: EntityId;
  /** Set for a room or wall photo; for a wall photo the room of that wall. */
  readonly roomId: EntityId | null;
  readonly wallId: EntityId | null;
  readonly stage: BuildingStage;
  /** The note as typed; `home-core` cleans it, a blank one is stored as null. */
  readonly note: string | null;
}

/** What a save needs. */
export interface PhotoSaveDeps extends StoredFileSaveDeps {
  readonly photos: Pick<PhotoRepository, 'create' | 'findById'>;
}

/** Why an attempt failed, or the save did not start; `photoSaveFailureMessage` has the texts. */
export type PhotoSaveFailure = StoredFileSaveFailure;

/** The outcome of one attempt. */
export type PhotoSaveOutcome =
  /** The photo is stored; the save has ended. */
  { readonly kind: 'saved'; readonly photoId: EntityId } | StoredFileSaveNotDone;

/** One open save. Whoever holds it must call `end()` when its screen goes away. */
export interface PhotoSave {
  /**
   * Runs one attempt, the first or a retry. Never rejects. While an attempt runs, a second call gets
   * the same one; after `saved` every call gets that outcome again.
   */
  save(): Promise<PhotoSaveOutcome>;
  /**
   * Whether an attempt with an unclear outcome stored the photo after all; true ends the save as
   * saved. Asked before the user gives the photo up. Never throws: a failed read answers false.
   */
  confirmStored(): boolean;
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

/** Opens a save for `request`, or refuses. Writes nothing yet: the first `save()` does. */
export function openPhotoSave(request: PhotoSaveRequest, deps: PhotoSaveDeps): PhotoSaveStart {
  const { photo, propertyId, roomId, wallId, stage, note } = request;
  // Before anything is written, so a note that is too long costs neither a file nor an open save.
  const checked = checkPhotoPatch({ stage, takenAt: photo.takenAt, note });
  if (!checked.ok) return { kind: 'invalid', issues: checked.error.issues };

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
  const save = openStoredFileSave(
    {
      content: photo.jpeg,
      writeFile: writeStoredPhoto,
      createRow: (id, filePath, fields: typeof row) =>
        deps.photos.create(id, { ...fields, filePath }),
    },
    deps,
  );
  if (save === null) return { kind: 'refused', failure: 'restore-running' };

  let saved: PhotoSaveOutcome | null = null;
  return {
    kind: 'open',
    save: {
      save: async () => {
        const outcome = await save.save(row);
        if (outcome.kind !== 'saved') return outcome;
        saved ??= { kind: 'saved', photoId: outcome.id };
        return saved;
      },
      confirmStored: () => {
        try {
          return save.confirmStored((id) => deps.photos.findById(id) !== null);
        } catch {
          return false;
        }
      },
      end: save.end,
    },
  };
}
