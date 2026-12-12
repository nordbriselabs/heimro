/**
 * Creating a Wall in a Room (spec F1 point 4: "Create walls per room (free name …)"). Pure over the
 * Wall and Room repositories, so the form only keeps its input and shows the outcome. Each save is
 * one repository call, which writes the Wall with its `change_log` entry in one transaction, or
 * nothing. The name is checked by `home-core`'s own rule, in the repository, before anything is
 * written; two Walls of a Room may share a name, as the repository allows it. Walls share the
 * form of Rooms (`../rooms/room-name-form.tsx`), so a save answers with its outcome types.
 */
import type { EntityId, ValidationError, ValidationIssue } from '@nordbrise/home-core';

import type { Repositories } from '../../services/data-access/guarded-repositories';
import type { RoomRecheck, RoomSaveOutcome } from '../rooms/save-room';

/**
 * `home-core` refused a field of the Wall that the user did not type (the Room's ID). A
 * programming error; the form shows the general message.
 */
export class WallInputRejectedError extends Error {
  override readonly name = 'WallInputRejectedError';
  readonly code = 'wallInputRejected';

  constructor() {
    super('home-core refused a value of the new wall that the user did not type');
  }
}

/** One try of creating a Wall. */
export interface NewWallRequest {
  /**
   * The Wall's ID (UUID v7, ADR-0007), created before the first try and kept for every retry, so
   * a try that landed although it reported an error is answered with `entity-exists` instead of
   * creating a second Wall.
   */
  readonly wallId: EntityId;
  readonly roomId: EntityId;
  /** The name as typed or suggested; `home-core` cleans and checks it. */
  readonly name: string;
}

/**
 * Creates the Wall of `request` in its Room, with the name only: width and height stay unmeasured
 * (`null`). Never throws: a thrown error comes back as `failed`.
 */
export function createWallInRoom(
  repositories: Pick<Repositories, 'wall'>,
  request: NewWallRequest,
): RoomSaveOutcome {
  try {
    const result = repositories.wall.create(request.wallId, {
      roomId: request.roomId,
      name: request.name,
    });
    return result.ok ? { kind: 'saved' } : validationOutcome(result.error);
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/**
 * After an uncertain or refused create: leaves if the Wall was stored after all, or if its Room
 * is gone (saving again could not help); stays otherwise, so the same ID is saved again.
 */
export function recheckCreatedWall(
  repositories: Pick<Repositories, 'wall' | 'room'>,
  request: Pick<NewWallRequest, 'wallId' | 'roomId'>,
): RoomRecheck {
  try {
    if (repositories.wall.findById(request.wallId) !== null) return { kind: 'leave' };
    return repositories.room.findById(request.roomId) === null
      ? { kind: 'leave' }
      : { kind: 'stay' };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/** Only the name is typed by the user; any other refused field is a programming error. */
function validationOutcome(error: ValidationError): RoomSaveOutcome {
  const [issue] = error.issues;
  if (error.issues.length === 1 && issue !== undefined && isNameIssue(issue)) {
    return { kind: 'invalid-name', issue };
  }
  return { kind: 'failed', error: new WallInputRejectedError() };
}

function isNameIssue(issue: ValidationIssue): issue is ValidationIssue<'name'> {
  return issue.field === 'name';
}
