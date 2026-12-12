import { createEntity, type EntityId, type SyncDeps, type SyncFields } from '../sync';
import {
  checkAddress,
  checkIfGiven,
  checkName,
  validationFailure,
  type Result,
  type ValidationError,
} from './validation';

/**
 * A house or apartment the user documents; the root of property → floor → room → wall (spec F1).
 * Optional fields are always present and `null` when empty, like SQLite `NULL`.
 */
export interface Property extends SyncFields {
  name: string;
  /** Free text, may span several lines. */
  address: string | null;
  /**
   * Photo shown on the property overview; column `cover_photo_id`. Always `null` on creation: a
   * photo belongs to a property, so it can only be chosen as the cover afterwards, with
   * `PhotoRepository.setCoverPhoto`, which checks that the photo exists, is active and belongs to
   * this property.
   */
  coverPhotoId: EntityId | null;
}

/** What `createProperty` needs; optional fields may be left out. */
export interface PropertyInput {
  name: string;
  address?: string | null;
}

/** The fields of a new Property, checked and cleaned: everything but the sync fields. */
export type PropertyFields = Omit<Property, keyof SyncFields>;

/**
 * The rules of a new Property, shared by `createProperty` and the repository: text cleaned (NFC,
 * trimmed), every invalid field reported, no cover photo yet.
 */
export function checkPropertyInput(
  input: PropertyInput,
): Result<PropertyFields, ValidationError<keyof PropertyInput>> {
  const name = checkName('name', input.name);
  const address = checkAddress('address', input.address);
  if (!name.ok || !address.ok) return validationFailure([name, address]);

  // Field by field, so extra properties on `input` never reach a stored row.
  return { ok: true, value: { name: name.value, address: address.value, coverPhotoId: null } };
}

/**
 * Factory Method: the one place that creates a valid Property with fresh sync fields. Text is
 * stored cleaned (NFC, trimmed). On failure it reports every invalid field and creates nothing –
 * no ID is used and the clock is not read.
 */
export function createProperty(
  input: PropertyInput,
  deps: SyncDeps,
): Result<Property, ValidationError<keyof PropertyInput>> {
  const checked = checkPropertyInput(input);
  if (!checked.ok) return checked;
  return { ok: true, value: createEntity(checked.value, deps) };
}

/**
 * What an update of a Property may change. A field left out or `undefined` keeps its stored
 * value; `address: null` (or blank) clears the address. The cover photo is set by
 * `PhotoRepository.setCoverPhoto`, which checks the photo; a `coverPhotoId` here is dropped.
 */
export interface PropertyPatch {
  name?: string;
  address?: string | null;
}

/**
 * Checks the given fields of `patch` with the rules of `createProperty` and returns them cleaned,
 * the left-out ones as `undefined`. On failure it reports every invalid field. Public, so the app
 * can tell whether a stored Property already holds an input, by the rules it was stored with.
 */
export function checkPropertyPatch(
  patch: PropertyPatch,
): Result<PropertyPatch, ValidationError<keyof PropertyPatch>> {
  const name = checkIfGiven(patch.name, (given) => checkName('name', given));
  const address = checkIfGiven(patch.address, (given) => checkAddress('address', given));
  if (!name.ok || !address.ok) return validationFailure([name, address]);

  // Field by field, so extra properties on `patch` never reach a stored row.
  return { ok: true, value: { name: name.value, address: address.value } };
}
