import { createEntity, type EntityId, type SyncDeps, type SyncFields } from '../sync';
import {
  checkIfGiven,
  checkName,
  checkNotes,
  checkParentId,
  checkSortOrder,
  validationFailure,
  type FieldCheck,
  type Result,
  type ValidationError,
} from './validation';

/** A room on a floor, e.g. kitchen or bathroom (spec F1). */
export interface Room extends SyncFields {
  /** Column `floor_id`. */
  floorId: EntityId;
  name: string;
  /** Free text, may span several lines; `null` when empty. */
  notes: string | null;
  /** Position on the floor, ascending; column `sort_order`. */
  sortOrder: number;
}

/** What `createRoom` needs; `notes` may be left out. */
export interface RoomInput {
  floorId: EntityId;
  name: string;
  notes?: string | null;
  sortOrder: number;
}

/**
 * What `RoomRepository.create` needs: a `RoomInput` whose `sortOrder` may be left out. Left out
 * (or `undefined`), the repository puts the new Room after the active Rooms of its Floor.
 */
export interface NewRoomInput {
  floorId: EntityId;
  name: string;
  notes?: string | null;
  sortOrder?: number;
}

/** The fields of a new Room, checked and cleaned: everything but the sync fields. */
export type RoomFields = Omit<Room, keyof SyncFields>;

/** `RoomFields` as `checkNewRoomInput` returns them: `sortOrder` is `undefined` if left out. */
export type NewRoomFields = Omit<RoomFields, 'sortOrder'> & { sortOrder: number | undefined };

/** The rules of a new Room, used by `createRoom`: text cleaned, every invalid field reported. */
export function checkRoomInput(
  input: RoomInput,
): Result<RoomFields, ValidationError<keyof RoomInput>> {
  return checkRoomFields(input, checkSortOrder('sortOrder', input.sortOrder));
}

/**
 * The rules of `checkRoomInput` for the repository, where `sortOrder` may be left out; a given
 * one follows the same rule.
 */
export function checkNewRoomInput(
  input: NewRoomInput,
): Result<NewRoomFields, ValidationError<keyof NewRoomInput>> {
  const sortOrder = checkIfGiven(input.sortOrder, (given) => checkSortOrder('sortOrder', given));
  return checkRoomFields(input, sortOrder);
}

/** Checks `floorId`, `name` and `notes`, and builds the result with the `sortOrder` check given. */
function checkRoomFields<S>(
  input: Pick<RoomInput, 'floorId' | 'name' | 'notes'>,
  sortOrder: FieldCheck<S, 'sortOrder'>,
): Result<Omit<RoomFields, 'sortOrder'> & { sortOrder: S }, ValidationError<keyof RoomInput>> {
  const floorId = checkParentId('floorId', input.floorId);
  const name = checkName('name', input.name);
  const notes = checkNotes('notes', input.notes);
  if (!floorId.ok || !name.ok || !notes.ok || !sortOrder.ok) {
    return validationFailure([floorId, name, notes, sortOrder]);
  }

  // Field by field, so extra properties on `input` never reach a stored row.
  const fields = {
    floorId: floorId.value,
    name: name.value,
    notes: notes.value,
    sortOrder: sortOrder.value,
  };
  return { ok: true, value: fields };
}

/**
 * Factory Method: the one place that creates a valid Room with fresh sync fields. Text is stored
 * cleaned (NFC, trimmed). On failure it reports every invalid field and creates nothing – no ID
 * is used and the clock is not read.
 */
export function createRoom(
  input: RoomInput,
  deps: SyncDeps,
): Result<Room, ValidationError<keyof RoomInput>> {
  const checked = checkRoomInput(input);
  if (!checked.ok) return checked;
  return { ok: true, value: createEntity(checked.value, deps) };
}

/**
 * What an update of a Room may change. A field left out or `undefined` keeps its stored value;
 * `notes: null` (or blank) clears the notes. A room stays on its floor, as a floor stays in its
 * property: F1 has no move, and a move into another Property would also have to change the
 * `property_id` of the room's photos, devices and documents. Its position changes only by a
 * reorder of all rooms of the floor.
 */
export interface RoomPatch {
  name?: string;
  notes?: string | null;
}

/**
 * Checks the given fields of `patch` with the rules of `createRoom` and returns them cleaned, the
 * left-out ones as `undefined`. On failure it reports every invalid field. Public, so the app can
 * tell whether a stored Room already holds an input, by the rules it was stored with.
 */
export function checkRoomPatch(
  patch: RoomPatch,
): Result<RoomPatch, ValidationError<keyof RoomPatch>> {
  const name = checkIfGiven(patch.name, (given) => checkName('name', given));
  const notes = checkIfGiven(patch.notes, (given) => checkNotes('notes', given));
  if (!name.ok || !notes.ok) return validationFailure([name, notes]);

  // Field by field, so extra properties on `patch` never reach a stored row.
  return { ok: true, value: { name: name.value, notes: notes.value } };
}
