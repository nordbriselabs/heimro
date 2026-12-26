/**
 * The save of the save step (#294) over `openPhotoSave` (ADR-0035 §1): one open save from the first
 * "Speichern" to the stored photo, a confirmed discard or the lost screen. Every retry goes to that
 * same save, so no retry and no double tap stores the photo twice.
 */
import type { EntityId } from '@nordbrise/home-core';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import {
  DataReplacedError,
  RestartRequiredError,
  type Repositories,
} from '../../services/data-access/guarded-repositories';
import type { ProcessedPhoto } from '../../services/photos/photo-pipeline';
import type { PhotoSaveProblem } from '../../services/photos/photo-save-message';
import type { PhotoSave, PhotoSaveRequest } from '../../services/photos/save-photo';
import type { PhotoCaptureService } from './use-photo-capture';

/** Where the save stands. */
export type PhotoSaveView =
  /** Nothing was tried yet: the stage can still be chosen. */
  | { readonly kind: 'choosing' }
  /** `maybeSaved`: an earlier attempt may have stored the photo (ADR-0058). */
  | { readonly kind: 'saving'; readonly maybeSaved: boolean }
  | {
      readonly kind: 'failed';
      readonly problem: PhotoSaveProblem;
      /** False if no save was opened: nothing was tried, so the stage can still be chosen. */
      readonly isStageFixed: boolean;
    };

/** What the save needs. */
export interface PhotoSaveOptions {
  readonly photo: ProcessedPhoto;
  readonly wallId: EntityId;
  readonly access: ReadyDataAccess;
  readonly openSave: PhotoCaptureService['openSave'];
  /** Called once, after the photo is stored. */
  readonly onSaved: () => void;
}

/** The save as the step uses it. */
export interface PhotoSaveControl {
  readonly view: PhotoSaveView;
  /** Saves with `stage`, or tries again; the first call that opens a save fixes the stage. */
  readonly save: (stage: PhotoSaveRequest['stage']) => void;
  /** The confirmed discard: no later step stores the photo. */
  readonly end: () => void;
}

export function usePhotoSave(options: PhotoSaveOptions): PhotoSaveControl {
  const { photo, wallId, access, openSave, onSaved } = options;
  const [view, setView] = useState<PhotoSaveView>({ kind: 'choosing' });
  const open = useRef<PhotoSave | null>(null);
  const isSaving = useRef(false);
  const hasEnded = useRef(false);

  const end = useCallback(() => {
    hasEnded.current = true;
    open.current?.end();
  }, []);
  // The lost screen ends the save as well (ADR-0035 "When an open save ends").
  useEffect(() => {
    hasEnded.current = false;
    return end;
  }, [end]);

  const save = (stage: PhotoSaveRequest['stage']): void => {
    if (isSaving.current || hasEnded.current) return;
    if (open.current === null) {
      const opened = openFor({ photo, wallId, access, openSave, stage });
      if (typeof opened === 'string') {
        setView({ kind: 'failed', problem: { failure: opened }, isStageFixed: false });
        return;
      }
      open.current = opened;
    }
    isSaving.current = true;
    setView({
      kind: 'saving',
      maybeSaved: view.kind === 'failed' && view.problem.maybeSaved === true,
    });
    void open.current.save().then((outcome) => {
      isSaving.current = false;
      if (hasEnded.current) return;
      if (outcome.kind === 'saved') onSaved();
      if (outcome.kind === 'failed') {
        setView({ kind: 'failed', problem: outcome, isStageFixed: true });
      }
    });
  };

  return { view, save, end };
}

/** Opens the save of the photo for the Wall, or says why it cannot start. Writes nothing. */
function openFor({
  photo,
  wallId,
  access,
  openSave,
  stage,
}: Omit<PhotoSaveOptions, 'onSaved'> & Pick<PhotoSaveRequest, 'stage'>):
  PhotoSave | PhotoSaveProblem['failure'] {
  try {
    const place = placeOfWall(access.repositories, wallId);
    if (place === null) return 'target-missing';
    const start = openSave({ photo, ...place, wallId, stage, note: null }, access);
    if (start.kind === 'open') return start.save;
    // `invalid` cannot happen: the stage is one of the list, the pipeline checked the date, and
    // there is no note. If it does, the user still gets a message and keeps the photo.
    return start.kind === 'refused' ? start.failure : 'row-not-created';
  } catch (error: unknown) {
    if (error instanceof RestartRequiredError) return 'restart-required';
    // This save holds the old repositories, so no retry of it can succeed.
    if (error instanceof DataReplacedError) return 'data-replaced';
    return 'row-not-created';
  }
}

/** The Room and Property of an active Wall, or null if one of them is gone or in the trash. */
function placeOfWall(
  repositories: Pick<Repositories, 'wall' | 'room' | 'floor'>,
  wallId: EntityId,
): Pick<PhotoSaveRequest, 'roomId' | 'propertyId'> | null {
  const wall = repositories.wall.findById(wallId);
  const room = wall === null ? null : repositories.room.findById(wall.roomId);
  const floor = room === null ? null : repositories.floor.findById(room.floorId);
  if (room === null || floor === null) return null;
  return { roomId: room.id, propertyId: floor.propertyId };
}
