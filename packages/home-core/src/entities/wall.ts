import { createEntity, type EntityId, type SyncDeps, type SyncFields } from '../sync';
import {
  checkIfGiven,
  checkName,
  checkParentId,
  checkWallDimension,
  validationFailure,
  type Result,
  type ValidationError,
} from './validation';

/** A wall of a room, e.g. "north wall" or "wall with door" (spec F1). */
export interface Wall extends SyncFields {
  /** Column `room_id`. */
  roomId: EntityId;
  name: string;
  /** Whole centimetres, `null` when not measured; column `width_cm`. */
  widthCm: number | null;
  /** Whole centimetres, `null` when not measured; column `height_cm`. */
  heightCm: number | null;
}

/** What `createWall` needs; the dimensions may be left out. */
export interface WallInput {
  roomId: EntityId;
  name: string;
  widthCm?: number | null;
  heightCm?: number | null;
}

/** The fields of a new Wall, checked and cleaned: everything but the sync fields. */
export type WallFields = Omit<Wall, keyof SyncFields>;

/**
 * The rules of a new Wall, shared by `createWall` and the repository: the name cleaned, left-out
 * dimensions as `null`, every invalid field reported.
 */
export function checkWallInput(
  input: WallInput,
): Result<WallFields, ValidationError<keyof WallInput>> {
  const roomId = checkParentId('roomId', input.roomId);
  const name = checkName('name', input.name);
  const widthCm = checkWallDimension('widthCm', input.widthCm);
  const heightCm = checkWallDimension('heightCm', input.heightCm);
  if (!roomId.ok || !name.ok || !widthCm.ok || !heightCm.ok) {
    return validationFailure([roomId, name, widthCm, heightCm]);
  }

  // Field by field, so extra properties on `input` never reach a stored row.
  const fields = {
    roomId: roomId.value,
    name: name.value,
    widthCm: widthCm.value,
    heightCm: heightCm.value,
  };
  return { ok: true, value: fields };
}

/**
 * Factory Method: the one place that creates a valid Wall with fresh sync fields. The name is
 * stored cleaned (NFC, trimmed). On failure it reports every invalid field and creates nothing –
 * no ID is used and the clock is not read.
 */
export function createWall(
  input: WallInput,
  deps: SyncDeps,
): Result<Wall, ValidationError<keyof WallInput>> {
  const checked = checkWallInput(input);
  if (!checked.ok) return checked;
  return { ok: true, value: createEntity(checked.value, deps) };
}

/**
 * What an update of a Wall may change. A field left out or `undefined` keeps its stored value;
 * `null` clears a dimension. A wall stays in its room: its photos and materials name that room as
 * `room_id` next to their `wall_id` (spec → "Data model").
 */
export interface WallPatch {
  name?: string;
  widthCm?: number | null;
  heightCm?: number | null;
}

/**
 * Checks the given fields of `patch` with the rules of `createWall` and returns them cleaned, the
 * left-out ones as `undefined`. On failure it reports every invalid field. Public, so the app can
 * tell whether a stored Wall already holds an input, by the rules it was stored with.
 */
export function checkWallPatch(
  patch: WallPatch,
): Result<WallPatch, ValidationError<keyof WallPatch>> {
  const name = checkIfGiven(patch.name, (given) => checkName('name', given));
  const widthCm = checkIfGiven(patch.widthCm, (given) => checkWallDimension('widthCm', given));
  const heightCm = checkIfGiven(patch.heightCm, (given) => checkWallDimension('heightCm', given));
  if (!name.ok || !widthCm.ok || !heightCm.ok) return validationFailure([name, widthCm, heightCm]);

  // Field by field, so extra properties on `patch` never reach a stored row.
  return {
    ok: true,
    value: { name: name.value, widthCm: widthCm.value, heightCm: heightCm.value },
  };
}
