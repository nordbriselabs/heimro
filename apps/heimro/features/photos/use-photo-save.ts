/**
 * The save of the save step (#294, #296) over `openPhotoSave` (ADR-0035 §1): from the first
 * "Speichern" to the stored photo, a confirmed discard or the lost screen. A retry goes to the same
 * open save. If the user changed the Wall, the stage or the note after an attempt that certainly
 * stored nothing, a new save takes its place; after an unclear one nothing can be changed (ADR-0058).
 * So no retry and no double tap stores the photo twice.
 */
import type { BuildingStage, EntityId, ValidationIssue } from '@nordbrise/home-core';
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

/** What the user chose and typed. */
export interface PhotoSaveInput {
  readonly wallId: EntityId;
  readonly stage: BuildingStage;
  /** The note as typed; a blank one is stored as none. */
  readonly note: string;
}

/** Where the save stands. */
export type PhotoSaveView =
  /** Nothing was tried yet, or the input changed since. */
  | { readonly kind: 'choosing' }
  /** `maybeSaved`: an earlier attempt may have stored the photo (ADR-0058). */
  | { readonly kind: 'saving'; readonly maybeSaved: boolean }
  /** With `problem.maybeSaved` the photo may be stored with the input of then, which is fixed. */
  | { readonly kind: 'failed'; readonly problem: PhotoSaveProblem };

/** What the save needs. */
export interface PhotoSaveOptions {
  readonly photo: ProcessedPhoto;
  readonly access: ReadyDataAccess;
  readonly openSave: PhotoCaptureService['openSave'];
  /** Called once, after the photo is stored, with its Wall. */
  readonly onSaved: (wallId: EntityId) => void;
  /** An attempt wrote nothing because `home-core` refuses the note. */
  readonly onNoteRefused: (issue: ValidationIssue<'note'>) => void;
}

/** The save as the step uses it. */
export interface PhotoSaveControl {
  readonly view: PhotoSaveView;
  /** Saves `input`, or tries again; does nothing while an attempt runs. */
  readonly save: (input: PhotoSaveInput) => void;
  /** Whether the input may change now; reads the save itself, not the last render's view. Stable. */
  readonly mayEdit: () => boolean;
  /** The user chose another Wall: a message that the last one is gone is over. Stable. */
  readonly wallChanged: () => void;
  /**
   * After an unclear attempt: the Wall of the photo if it is stored after all, else null. The save
   * has then ended.
   */
  readonly confirmStored: () => EntityId | null;
  /** The confirmed discard: no later step stores the photo. */
  readonly end: () => void;
}

/** An open save and what it was opened with. */
interface OpenPhotoSave {
  readonly input: PhotoSaveInput;
  readonly save: PhotoSave;
}

export function usePhotoSave(options: PhotoSaveOptions): PhotoSaveControl {
  const { photo, access, openSave, onSaved, onNoteRefused } = options;
  const [view, setView] = useState<PhotoSaveView>({ kind: 'choosing' });
  const open = useRef<OpenPhotoSave | null>(null);
  const isSaving = useRef(false);
  /** Whether an attempt may have stored the photo with the input of `open`. */
  const isInputFixed = useRef(false);
  const hasEnded = useRef(false);

  const end = useCallback(() => {
    hasEnded.current = true;
    open.current?.save.end();
  }, []);
  // The lost screen ends the save as well (ADR-0035 "When an open save ends").
  useEffect(() => {
    hasEnded.current = false;
    return end;
  }, [end]);

  /**
   * The save for `input`: the open one, or a new one; null if none could be opened. The last one
   * ends only once the new one is open, so no restore starts while the photo waits here (ADR-0035).
   */
  const saveFor = (input: PhotoSaveInput): OpenPhotoSave | null => {
    const last = open.current;
    if (last !== null && (isInputFixed.current || isSameInput(last.input, input))) return last;
    const opened = openFor({ photo, access, openSave, input });
    switch (opened.kind) {
      case 'open':
        last?.save.end();
        open.current = { input, save: opened.save };
        return open.current;
      case 'note-refused':
        setView({ kind: 'choosing' });
        onNoteRefused(opened.issue);
        return null;
      case 'failed':
        setView({ kind: 'failed', problem: { failure: opened.failure } });
        return null;
    }
  };

  const save = (input: PhotoSaveInput): void => {
    if (isSaving.current || hasEnded.current) return;
    const current = saveFor(input);
    if (current === null) return;
    isSaving.current = true;
    setView({ kind: 'saving', maybeSaved: isInputFixed.current });
    void current.save.save().then((outcome) => {
      isSaving.current = false;
      if (hasEnded.current) return;
      if (outcome.kind === 'saved') onSaved(current.input.wallId);
      if (outcome.kind === 'failed') {
        isInputFixed.current = outcome.maybeSaved;
        setView({ kind: 'failed', problem: outcome });
      }
    });
  };

  const mayEdit = useCallback(() => !isSaving.current && !isInputFixed.current, []);
  const wallChanged = useCallback(() => {
    setView((shown) =>
      shown.kind === 'failed' &&
      shown.problem.failure === 'target-missing' &&
      shown.problem.maybeSaved !== true
        ? { kind: 'choosing' }
        : shown,
    );
  }, []);
  const confirmStored = (): EntityId | null => {
    const current = open.current;
    // Ended: saved as usual or given up while the question was open, and the step is gone.
    if (hasEnded.current || current === null || !current.save.confirmStored()) return null;
    hasEnded.current = true;
    return current.input.wallId;
  };

  return { view, save, mayEdit, wallChanged, confirmStored, end };
}

function isSameInput(one: PhotoSaveInput, other: PhotoSaveInput): boolean {
  return one.wallId === other.wallId && one.stage === other.stage && one.note === other.note;
}

/** The outcome of `openFor`. */
type Opened =
  | { readonly kind: 'open'; readonly save: PhotoSave }
  | { readonly kind: 'note-refused'; readonly issue: ValidationIssue<'note'> }
  | { readonly kind: 'failed'; readonly failure: PhotoSaveProblem['failure'] };

const failed = (failure: PhotoSaveProblem['failure']): Opened => ({ kind: 'failed', failure });

/** Opens the save of the photo for the Wall, or says why it cannot start. Writes nothing. */
function openFor({
  photo,
  access,
  openSave,
  input: { wallId, stage, note },
}: Pick<PhotoSaveOptions, 'photo' | 'access' | 'openSave'> & {
  readonly input: PhotoSaveInput;
}): Opened {
  try {
    const place = placeOfWall(access.repositories, wallId);
    if (place === null) return failed('target-missing');
    const typed = note.trim() === '' ? null : note;
    const start = openSave({ photo, ...place, wallId, stage, note: typed }, access);
    if (start.kind === 'open') return start;
    if (start.kind === 'refused') return failed(start.failure);
    const issue = start.issues.find((each) => isNoteIssue(each));
    // Else it cannot happen: the stage is one of the list, and the pipeline checked the date. If it
    // does, the user still gets a message and keeps the photo.
    return issue === undefined ? failed('row-not-created') : { kind: 'note-refused', issue };
  } catch (error: unknown) {
    if (error instanceof RestartRequiredError) return failed('restart-required');
    // This save holds the old repositories, so no retry of it can succeed.
    if (error instanceof DataReplacedError) return failed('data-replaced');
    return failed('row-not-created');
  }
}

function isNoteIssue(issue: ValidationIssue): issue is ValidationIssue<'note'> {
  return issue.field === 'note';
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
