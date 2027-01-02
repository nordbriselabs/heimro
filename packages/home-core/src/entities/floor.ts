import { createEntity, type EntityId, type SyncDeps, type SyncFields } from '../sync';
import {
  checkIfGiven,
  checkName,
  checkParentId,
  checkSortOrder,
  validationFailure,
  type FieldCheck,
  type Result,
  type ValidationError,
} from './validation';

/** A level of a property, e.g. basement or ground floor (spec F1). */
export interface Floor extends SyncFields {
  /** Column `property_id`. */
  propertyId: EntityId;
  name: string;
  /** Position in the property, ascending; column `sort_order`. */
  sortOrder: number;
}

/** What `createFloor` needs. */
export interface FloorInput {
  propertyId: EntityId;
  name: string;
  sortOrder: number;
}

/**
 * What `FloorRepository.create` needs: a `FloorInput` whose `sortOrder` may be left out. Left
 * out (or `undefined`), the repository puts the new Floor after the active Floors of its
 * Property.
 */
export interface NewFloorInput {
  propertyId: EntityId;
  name: string;
  sortOrder?: number;
}

/** The fields of a new Floor, checked and cleaned: everything but the sync fields. */
export type FloorFields = Omit<Floor, keyof SyncFields>;

/** `FloorFields` as `checkNewFloorInput` returns them: `sortOrder` is `undefined` if left out. */
export type NewFloorFields = Omit<FloorFields, 'sortOrder'> & { sortOrder: number | undefined };

/** The rules of a new Floor, used by `createFloor`: the name cleaned, every invalid field reported. */
export function checkFloorInput(
  input: FloorInput,
): Result<FloorFields, ValidationError<keyof FloorInput>> {
  return checkFloorFields(input, checkSortOrder('sortOrder', input.sortOrder));
}

/**
 * The rules of `checkFloorInput` for the repository, where `sortOrder` may be left out; a given
 * one follows the same rule.
 */
export function checkNewFloorInput(
  input: NewFloorInput,
): Result<NewFloorFields, ValidationError<keyof NewFloorInput>> {
  const sortOrder = checkIfGiven(input.sortOrder, (given) => checkSortOrder('sortOrder', given));
  return checkFloorFields(input, sortOrder);
}

/** Checks `propertyId` and `name`, and builds the result with the `sortOrder` check given. */
function checkFloorFields<S>(
  input: Pick<FloorInput, 'propertyId' | 'name'>,
  sortOrder: FieldCheck<S, 'sortOrder'>,
): Result<Omit<FloorFields, 'sortOrder'> & { sortOrder: S }, ValidationError<keyof FloorInput>> {
  const propertyId = checkParentId('propertyId', input.propertyId);
  const name = checkName('name', input.name);
  if (!propertyId.ok || !name.ok || !sortOrder.ok) {
    return validationFailure([propertyId, name, sortOrder]);
  }

  // Field by field, so extra properties on `input` never reach a stored row.
  const fields = { propertyId: propertyId.value, name: name.value, sortOrder: sortOrder.value };
  return { ok: true, value: fields };
}

/**
 * Factory Method: the one place that creates a valid Floor with fresh sync fields. The name is
 * stored cleaned (NFC, trimmed). On failure it reports every invalid field and creates nothing –
 * no ID is used and the clock is not read.
 */
export function createFloor(
  input: FloorInput,
  deps: SyncDeps,
): Result<Floor, ValidationError<keyof FloorInput>> {
  const checked = checkFloorInput(input);
  if (!checked.ok) return checked;
  return { ok: true, value: createEntity(checked.value, deps) };
}

/**
 * What an update of a Floor may change; a field left out or `undefined` keeps its stored value.
 * A floor stays in its property, and its position changes only by a reorder of all floors.
 */
export interface FloorPatch {
  name?: string;
}

/**
 * Checks the given fields of `patch` with the rules of `createFloor` and returns them cleaned,
 * the left-out ones as `undefined`. Public, so the app can tell whether a stored Floor already
 * holds an input, by the rules it was stored with.
 */
export function checkFloorPatch(
  patch: FloorPatch,
): Result<FloorPatch, ValidationError<keyof FloorPatch>> {
  const name = checkIfGiven(patch.name, (given) => checkName('name', given));
  if (!name.ok) return validationFailure([name]);

  // Field by field, so extra properties on `patch` never reach a stored row.
  return { ok: true, value: { name: name.value } };
}
