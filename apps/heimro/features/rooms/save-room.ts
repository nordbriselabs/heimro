/**
 * Creating a Room on a Floor and renaming a Room (spec F1 point 3, "Core flows" → Onboarding,
 * step 3). Pure over the Room and Floor repositories, so the form only keeps its input and shows
 * the outcome. Each save is one repository call, which writes the Room with its `change_log` entry
 * in one transaction, or nothing. The name is checked by `home-core`'s own rule, in the
 * repository, before anything is written.
 */
import {
  checkRoomPatch,
  type EntityId,
  type Room,
  type ValidationError,
  type ValidationIssue,
} from '@nordbrise/home-core';

import { EntryDeletedError } from '../../services/data-access/entry-deleted';
import type { Repositories } from '../../services/data-access/guarded-repositories';
import type { SaveRecheck } from '../ui/save-lock';

/** The outcome of one save, discriminated by `kind`. */
export type RoomSaveOutcome =
  | { readonly kind: 'saved' }
  /** The name did not pass `home-core`'s rule; nothing was written. The form marks the field. */
  | { readonly kind: 'invalid-name'; readonly issue: ValidationIssue<'name'> }
  /** A repository threw, or a field the user does not type was refused; see `repositoryErrorKeys`. */
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * What "Neu laden" found (`SaveRecheck`): the save landed (`saved`) or what a new row belongs to is
 * gone (`leave`), so the screen below shows the current state; the input is not what is stored
 * (`not-saved`); or, where the stored state cannot tell (`stay`), the input is saved again; or the
 * read failed. A rename whose row is deleted is `failed` with `EntryDeletedError`: the form says so
 * and keeps the input (#756).
 */
export type RoomRecheck = SaveRecheck;

/**
 * `home-core` refused a field of the Room that the user did not type (the Floor's ID). A
 * programming error; the form shows the general message.
 */
export class RoomInputRejectedError extends Error {
  override readonly name = 'RoomInputRejectedError';
  readonly code = 'roomInputRejected';

  constructor() {
    super('home-core refused a value of the new room that the user did not type');
  }
}

/** One try of creating a Room. */
export interface NewRoomRequest {
  /**
   * The Room's ID (UUID v7, ADR-0007), created before the first try and kept for every retry, so
   * a try that landed although it reported an error is answered with `entity-exists` instead of
   * creating a second Room.
   */
  readonly roomId: EntityId;
  readonly floorId: EntityId;
  /** The name as typed or suggested; `home-core` cleans and checks it. */
  readonly name: string;
}

/**
 * Creates the Room of `request` at the end of its Floor. Never throws: a thrown error comes back
 * as `failed`.
 */
export function createRoomOnFloor(
  repositories: Pick<Repositories, 'room'>,
  request: NewRoomRequest,
): RoomSaveOutcome {
  try {
    const result = repositories.room.create(request.roomId, {
      floorId: request.floorId,
      name: request.name,
    });
    return result.ok ? { kind: 'saved' } : validationOutcome(result.error);
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/** One try of renaming a Room. */
export interface RenameRoomRequest {
  readonly roomId: EntityId;
  /** The name as typed; `home-core` cleans and checks it. */
  readonly name: string;
}

/**
 * Gives the Room of `request` its new name. Saving the same name again writes nothing, so a retry
 * is always safe. Never throws: a thrown error comes back as `failed`.
 */
export function renameRoom(
  repositories: Pick<Repositories, 'room'>,
  request: RenameRoomRequest,
): RoomSaveOutcome {
  try {
    const result = repositories.room.update(request.roomId, { name: request.name });
    return result.ok ? { kind: 'saved' } : validationOutcome(result.error);
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/**
 * After an uncertain or refused create: `saved` if the Room is stored – whatever its name, as
 * saving again under its ID could only answer "Bereits gespeichert", and the overview shows the
 * stored name; `leave` if its Floor is gone (saving again could not help); `not-saved` otherwise,
 * so the same ID is saved again.
 */
export function recheckCreatedRoom(
  repositories: Pick<Repositories, 'room' | 'floor'>,
  request: Pick<NewRoomRequest, 'roomId' | 'floorId'>,
): RoomRecheck {
  return readSafely(() => {
    if (repositories.room.findById(request.roomId) !== null) return { kind: 'saved' };
    if (repositories.floor.findById(request.floorId) === null) return { kind: 'leave' };
    return { kind: 'not-saved' };
  });
}

/**
 * After an uncertain or refused rename: `failed` with `EntryDeletedError` if the Room is gone;
 * `saved` if it already holds the typed name, so the earlier try landed; `not-saved` otherwise, and
 * saving the name again is safe.
 */
export function recheckRenamedRoom(
  repositories: Pick<Repositories, 'room'>,
  request: RenameRoomRequest,
): RoomRecheck {
  return readSafely(() => {
    const stored = repositories.room.findById(request.roomId);
    if (stored === null) return { kind: 'failed', error: new EntryDeletedError() };
    return holdsName(stored, request.name) ? { kind: 'saved' } : { kind: 'not-saved' };
  });
}

/**
 * Whether `stored` has the name `typed`, compared after `home-core`'s own cleaning
 * (`checkRoomPatch`, the rule `update` stores with): "Bad " typed is "Bad" stored. A name that does
 * not pass the rule was never stored.
 */
function holdsName(stored: Room, typed: string): boolean {
  const cleaned = checkRoomPatch({ name: typed });
  return cleaned.ok && cleaned.value.name === stored.name;
}

/**
 * The stored name of the Room, Floor or Wall that `find` reads, as the form would show it now.
 * While nothing is there it is `ifMissing`: empty for a new one, null (nobody can say) for a rename.
 * Null after a failed read too. Never throws: the save and "Neu laden" are what explains such an
 * error.
 */
export function readStoredName(
  find: () => { readonly name: string } | null,
  ifMissing: '' | null,
): string | null {
  try {
    const stored = find();
    return stored === null ? ifMissing : stored.name;
  } catch {
    return null;
  }
}

/** Runs the reads of a recheck; a thrown error comes back as `failed`. */
function readSafely(read: () => RoomRecheck): RoomRecheck {
  try {
    return read();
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
  return { kind: 'failed', error: new RoomInputRejectedError() };
}

function isNameIssue(issue: ValidationIssue): issue is ValidationIssue<'name'> {
  return issue.field === 'name';
}
