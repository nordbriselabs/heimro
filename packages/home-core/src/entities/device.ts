import type { EntityId, SyncFields } from '../sync';
import { checkOptionalCalendarDay } from './calendar-day';
import {
  checkIfGiven,
  checkLabel,
  checkName,
  checkNotes,
  checkOptionalParentId,
  checkParentId,
  validationFailure,
  type Result,
  type ValidationError,
} from './validation';

/**
 * A device of a home, e.g. a heating or a washing machine (spec F5, "Data model"). It always
 * belongs to one Property and optionally stands in one Room of it.
 */
export interface Device extends SyncFields {
  /** Column `property_id`; always set, and never changes after the create. */
  propertyId: EntityId;
  /** Column `room_id`; `null` for a device of the Property as a whole. */
  roomId: EntityId | null;
  /** Column `contact_id`: the Contact who installed it (F9, "installed by"); `null` for none. */
  contactId: EntityId | null;
  /** A single line. */
  name: string;
  /** A single line; `null` when empty. */
  manufacturer: string | null;
  /** A single line; `null` when empty. */
  model: string | null;
  /** Column `serial_number`; as typed, a single line; `null` when empty. */
  serialNumber: string | null;
  /**
   * Column `installed_at`: the day it was installed, a calendar day `YYYY-MM-DD` and never a
   * timestamp, whatever the name says; `null` when unknown.
   */
  installedAt: string | null;
  /** Free text, may span several lines; `null` when empty. */
  note: string | null;
}

/**
 * What a new Device needs: its Property and a name. `roomId` and `contactId` left out or `null`
 * mean no Room and no Contact; every other field left out is stored as `null`.
 */
export interface DeviceInput {
  propertyId: EntityId;
  roomId?: EntityId | null;
  contactId?: EntityId | null;
  name: string;
  manufacturer?: string | null;
  model?: string | null;
  serialNumber?: string | null;
  installedAt?: string | null;
  note?: string | null;
}

/** The fields of a new Device, checked and cleaned: everything but the sync fields. */
export type DeviceFields = Omit<Device, keyof SyncFields>;

/**
 * The rules of a new Device (#465): the name by the name rule, manufacturer, model and serial
 * number as optional single lines, the day of installation as an optional calendar day, the note
 * like `Room.notes`. Texts are cleaned, blank optional ones become `null`, and every invalid field
 * is reported in field order. A given `roomId` or `contactId` must not be blank; whether the
 * Property, the Room and the Contact exist, are not in the trash and belong together is the
 * repository's check, inside its transaction.
 */
export function checkDeviceInput(
  input: DeviceInput,
): Result<DeviceFields, ValidationError<keyof DeviceInput>> {
  const propertyId = checkParentId('propertyId', input.propertyId);
  const roomId = checkOptionalParentId('roomId', input.roomId);
  const contactId = checkOptionalParentId('contactId', input.contactId);
  const name = checkName('name', input.name);
  const manufacturer = checkLabel('manufacturer', input.manufacturer);
  const model = checkLabel('model', input.model);
  const serialNumber = checkLabel('serialNumber', input.serialNumber);
  const installedAt = checkOptionalCalendarDay('installedAt', input.installedAt);
  const note = checkNotes('note', input.note);
  if (
    !propertyId.ok ||
    !roomId.ok ||
    !contactId.ok ||
    !name.ok ||
    !manufacturer.ok ||
    !model.ok ||
    !serialNumber.ok ||
    !installedAt.ok ||
    !note.ok
  ) {
    return validationFailure([
      propertyId,
      roomId,
      contactId,
      name,
      manufacturer,
      model,
      serialNumber,
      installedAt,
      note,
    ]);
  }

  // Field by field, so extra properties on `input` never reach a stored row.
  const fields = {
    propertyId: propertyId.value,
    roomId: roomId.value,
    contactId: contactId.value,
    name: name.value,
    manufacturer: manufacturer.value,
    model: model.value,
    serialNumber: serialNumber.value,
    installedAt: installedAt.value,
    note: note.value,
  };
  return { ok: true, value: fields };
}

/**
 * What an update of a Device may change: the fields the form shows. A field left out or
 * `undefined` keeps its stored value; `null` (or a blank text) clears an optional one. There is no
 * `propertyId`, `roomId` or `contactId`: a Device never changes its Property, and its Room and its
 * Contact change only through `DeviceRepository.change`, `setRoom` and `setContact`, which check
 * them in full.
 */
export interface DevicePatch {
  name?: string;
  manufacturer?: string | null;
  model?: string | null;
  serialNumber?: string | null;
  installedAt?: string | null;
  note?: string | null;
}

/**
 * What `DeviceRepository.change` takes: the fields together with the Room and the Contact. One
 * left out or `undefined` stays as it is; `null` takes the Device out of its Room or removes the
 * link to the Contact.
 */
export interface DeviceChange extends DevicePatch {
  roomId?: EntityId | null;
  contactId?: EntityId | null;
}

/**
 * Checks the given fields of `patch` with the rules of `checkDeviceInput` and returns them
 * cleaned, the left-out ones as `undefined`. `name: null` is `required`. On failure it reports
 * every invalid field. The repository reports the same issues; the app calls it to compare a
 * stored Device with its form after an uncertain save, and to check the other fields while one
 * cannot be read as a value (#474).
 */
export function checkDevicePatch(
  patch: DevicePatch,
): Result<DevicePatch, ValidationError<keyof DevicePatch>> {
  const name = checkIfGiven(patch.name, (given) => checkName('name', given));
  const manufacturer = checkIfGiven(patch.manufacturer, (given) =>
    checkLabel('manufacturer', given),
  );
  const model = checkIfGiven(patch.model, (given) => checkLabel('model', given));
  const serialNumber = checkIfGiven(patch.serialNumber, (given) =>
    checkLabel('serialNumber', given),
  );
  const installedAt = checkIfGiven(patch.installedAt, (given) =>
    checkOptionalCalendarDay('installedAt', given),
  );
  const note = checkIfGiven(patch.note, (given) => checkNotes('note', given));
  if (
    !name.ok ||
    !manufacturer.ok ||
    !model.ok ||
    !serialNumber.ok ||
    !installedAt.ok ||
    !note.ok
  ) {
    return validationFailure([name, manufacturer, model, serialNumber, installedAt, note]);
  }

  // Field by field, so extra properties on `patch` (such as a `roomId`) never reach a row.
  const fields = {
    name: name.value,
    manufacturer: manufacturer.value,
    model: model.value,
    serialNumber: serialNumber.value,
    installedAt: installedAt.value,
    note: note.value,
  };
  return { ok: true, value: fields };
}
