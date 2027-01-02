/**
 * Creating a Floor of a Property and renaming a Floor (spec F1 point 2, screen "Edit
 * floor/room"). Pure over the Floor and Property repositories, so the form only keeps its input
 * and shows the outcome. Each save is one repository call, which writes the Floor with its
 * `change_log` entry in one transaction, or nothing. The name is checked by `home-core`'s own
 * rule, in the repository, before anything is written. Floors share the form of Rooms
 * (`../rooms/room-name-form.tsx`), so a save answers with its outcome types.
 */
import {
  checkFloorPatch,
  type EntityId,
  type ValidationError,
  type ValidationIssue,
} from '@nordbrise/home-core';

import {
  EntryDeletedError,
  isInTrash,
  ParentDeletedError,
} from '../../services/data-access/entry-deleted';
import type { Repositories } from '../../services/data-access/guarded-repositories';
import {
  compareCreated,
  holdsName,
  readSafely,
  type RoomRecheck,
  type RoomSaveOutcome,
} from '../rooms/save-room';

/**
 * `home-core` refused a field of the Floor that the user did not type (the Property's ID). A
 * programming error; the form shows the general message.
 */
export class FloorInputRejectedError extends Error {
  override readonly name = 'FloorInputRejectedError';
  readonly code = 'floorInputRejected';

  constructor() {
    super('home-core refused a value of the floor that the user did not type');
  }
}

/** One try of creating a Floor. */
export interface NewFloorRequest {
  /**
   * The Floor's ID (UUID v7, ADR-0007), created before the first try and kept for every retry, so
   * a try that landed although it reported an error is answered with `entity-exists` instead of
   * creating a second Floor.
   */
  readonly floorId: EntityId;
  readonly propertyId: EntityId;
  /** The name as typed; `home-core` cleans and checks it. */
  readonly name: string;
}

/**
 * Creates the Floor of `request` after the active Floors of its Property: no `sortOrder` is
 * given, so `home-core` puts it at the end in the same transaction. Never throws: a thrown error
 * comes back as `failed`.
 */
export function createFloorOfProperty(
  repositories: Pick<Repositories, 'floor'>,
  request: NewFloorRequest,
): RoomSaveOutcome {
  try {
    const result = repositories.floor.create(request.floorId, {
      propertyId: request.propertyId,
      name: request.name,
    });
    return result.ok ? { kind: 'saved' } : validationOutcome(result.error);
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/** One try of renaming a Floor. */
export interface RenameFloorRequest {
  readonly floorId: EntityId;
  /** The name as typed; `home-core` cleans and checks it. */
  readonly name: string;
}

/**
 * Gives the Floor of `request` its new name. Saving the same name again writes nothing, so a
 * retry is always safe. Never throws: a thrown error comes back as `failed`.
 */
export function renameFloor(
  repositories: Pick<Repositories, 'floor'>,
  request: RenameFloorRequest,
): RoomSaveOutcome {
  try {
    const result = repositories.floor.update(request.floorId, { name: request.name });
    return result.ok ? { kind: 'saved' } : validationOutcome(result.error);
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/**
 * After an uncertain or refused create: if the Floor is stored, `compareCreated` says whether under
 * the typed name; `failed` with `ParentDeletedError` if its Property is gone, or `EntryDeletedError`
 * if the Floor is in the trash (#763), as saving again could not help; stays otherwise, so the same
 * ID is saved again.
 */
export function recheckCreatedFloor(
  repositories: Pick<Repositories, 'floor' | 'property' | 'trash'>,
  request: NewFloorRequest,
): RoomRecheck {
  return readSafely(() => {
    const stored = repositories.floor.findById(request.floorId);
    if (stored !== null) return compareCreated(stored, checkFloorPatch({ name: request.name }));
    if (repositories.property.findById(request.propertyId) === null) {
      return { kind: 'failed', error: new ParentDeletedError('property') };
    }
    return isInTrash(() =>
      repositories.trash.countCascade({ entity: 'floor', id: request.floorId }),
    )
      ? { kind: 'failed', error: new EntryDeletedError() }
      : { kind: 'stay' };
  });
}

/**
 * After an uncertain or refused rename: `failed` with `EntryDeletedError` if the Floor is gone, so
 * the form says so and keeps the input (#756); `saved` if it already holds the typed name, cleaned
 * as it is stored, so the earlier try landed (#760); `not-saved` otherwise, and saving the name
 * again is safe.
 */
export function recheckRenamedFloor(
  repositories: Pick<Repositories, 'floor'>,
  request: RenameFloorRequest,
): RoomRecheck {
  return readSafely(() => {
    const stored = repositories.floor.findById(request.floorId);
    if (stored === null) return { kind: 'failed', error: new EntryDeletedError() };
    return holdsName(stored, checkFloorPatch({ name: request.name }))
      ? { kind: 'saved' }
      : { kind: 'not-saved' };
  });
}

/** Only the name is typed by the user; any other refused field is a programming error. */
function validationOutcome(error: ValidationError): RoomSaveOutcome {
  const [issue] = error.issues;
  if (error.issues.length === 1 && issue !== undefined && isNameIssue(issue)) {
    return { kind: 'invalid-name', issue };
  }
  return { kind: 'failed', error: new FloorInputRejectedError() };
}

function isNameIssue(issue: ValidationIssue): issue is ValidationIssue<'name'> {
  return issue.field === 'name';
}
