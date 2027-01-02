/**
 * Creating and changing a Device (spec F5, #474). Pure over the repositories, so the form only
 * keeps its input and shows the outcome. A save is one repository call, which writes the fields,
 * the Room, the Contact and the Documents that move along in one transaction, or nothing. The
 * texts are cleaned and checked by `home-core`'s own rules before anything is written; a blank
 * optional one is stored as `null`.
 */
import {
  checkDevicePatch,
  DatabaseError,
  type Device,
  type DevicePatch,
  type EntityId,
  type Result,
  type ValidationError,
  type ValidationIssue,
} from '@nordbrise/home-core';

import {
  EntryDeletedError,
  isInTrash,
  ParentDeletedError,
} from '../../services/data-access/entry-deleted';
import type { Repositories } from '../../services/data-access/guarded-repositories';
import { parseDayText, textOfDay } from '../ui/day-text';

/** The fields of the form, in its order. */
export const DEVICE_FIELDS = Object.freeze([
  'name',
  'manufacturer',
  'model',
  'serialNumber',
  'installedAt',
  'roomId',
  'contactId',
  'note',
] as const);

/** One of `DEVICE_FIELDS`. */
export type DeviceField = (typeof DEVICE_FIELDS)[number];

/** The fields that link another entity. */
type LinkField = 'roomId' | 'contactId';

/** A field the user types; `installedAt` as a German date (`day-text.ts`). */
export type DeviceTextField = Exclude<DeviceField, LinkField>;

/** The form's content: the texts as typed, and the chosen Room and Contact. */
export interface DeviceFormInput
  extends Readonly<Record<DeviceTextField, string>>, Readonly<Record<LinkField, EntityId | null>> {}

/** Which Device a form saves; the same on every try. */
export type DeviceTarget =
  /**
   * A new Device of the Property `propertyId`. `id` (UUID v7, ADR-0007) is created before the
   * first try and kept for every retry, so no retry ever creates a second Device.
   */
  | { readonly kind: 'new'; readonly id: EntityId; readonly propertyId: EntityId }
  | { readonly kind: 'stored'; readonly id: EntityId };

/**
 * Why a field was refused: an issue of `home-core`, a date the app cannot read (`unreadable`,
 * `shortYear`), or a Room or Contact that was deleted meanwhile (`gone`).
 */
export type DeviceIssue =
  ValidationIssue | { readonly code: 'unreadable' } | { readonly code: 'shortYear' } | Gone;

interface Gone {
  readonly code: 'gone';
}

/** Every refused field with its issue. */
export type DeviceIssues = Partial<Readonly<Record<DeviceField, DeviceIssue>>>;

/** The outcome of one save, discriminated by `kind`. */
export type DeviceSaveOutcome =
  | { readonly kind: 'saved'; readonly device: Device }
  /** Nothing was written; the form marks every field of `issues` at once. */
  | { readonly kind: 'invalid'; readonly issues: DeviceIssues }
  /** Nothing was written: the Device, or the home of a new one, was deleted meanwhile. */
  | { readonly kind: 'gone'; readonly entity: 'device' | 'property' }
  /** The repository threw; mapped by `repositoryErrorKeys`. */
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * What "Neu laden" found after an uncertain save: the input is stored (`saved`, the try landed), it
 * is not, or the read failed. A Device that is deleted is `failed` with `EntryDeletedError`, and a
 * new one whose Property is gone with `ParentDeletedError` (#763): nobody can say whether the try
 * landed before, and the form keeps the input until it is restored.
 */
export type DeviceRecheck =
  | { readonly kind: 'saved'; readonly device: Device }
  | { readonly kind: 'not-saved' }
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * Stores `input` in the Device of `target`. Every field is always sent: one that did not change
 * writes nothing and is not checked again, so a retry is always safe and a Contact in the trash
 * stays linked. Never throws: a thrown error comes back as `gone`, `invalid` or `failed`.
 */
export function saveDevice(
  repositories: Pick<Repositories, 'device'>,
  target: DeviceTarget,
  input: DeviceFormInput,
): DeviceSaveOutcome {
  const read = readTexts(input);
  if (!read.ok) return { kind: 'invalid', issues: read.issues };
  const { roomId, contactId } = input;
  try {
    const result =
      target.kind === 'new'
        ? createOrChange(repositories, target, { ...read.fields, roomId, contactId })
        : repositories.device.change(target.id, { ...read.fields, roomId, contactId });
    return result.ok
      ? { kind: 'saved', device: result.value }
      : { kind: 'invalid', issues: issuesByField(result.error.issues) };
  } catch (error: unknown) {
    return goneOutcome(error) ?? { kind: 'failed', error };
  }
}

/**
 * After an uncertain save: reads the Device of `target` and compares it with `input`. Never throws:
 * a failed read comes back as `failed`.
 */
export function recheckDevice(
  repositories: Pick<Repositories, 'device' | 'property'>,
  target: DeviceTarget,
  input: DeviceFormInput,
): DeviceRecheck {
  try {
    const stored = repositories.device.findById(target.id);
    if (stored !== null) {
      return holdsInput(stored, input) ? { kind: 'saved', device: stored } : { kind: 'not-saved' };
    }
    // A new Device can only be saved while its Property is there.
    if (target.kind === 'new' && repositories.property.findById(target.propertyId) === null) {
      return { kind: 'failed', error: new ParentDeletedError('property') };
    }
    return target.kind === 'stored' || isInTrash(() => repositories.device.countCascade(target.id))
      ? { kind: 'failed', error: new EntryDeletedError() }
      : { kind: 'not-saved' };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/**
 * The Device of `target` as the form would show it now: the start of a new one while it is not
 * stored, or null if a stored one is gone or the read failed. Never throws: the save and "Neu laden"
 * are what explains such an error.
 */
export function readStoredInput(
  repositories: Pick<Repositories, 'device'>,
  target: DeviceTarget,
): DeviceFormInput | null {
  try {
    const stored = repositories.device.findById(target.id);
    return stored === null && target.kind === 'stored' ? null : deviceFormInput(stored);
  } catch {
    return null;
  }
}

/** What a new Device starts with. */
const EMPTY_DEVICE: DeviceFormInput = Object.freeze({
  name: '',
  manufacturer: '',
  model: '',
  serialNumber: '',
  installedAt: '',
  roomId: null,
  contactId: null,
  note: '',
});

/** The fields as the form shows them: an empty one for a value not given, all for a new Device. */
export function deviceFormInput(device: Device | null): DeviceFormInput {
  if (device === null) return EMPTY_DEVICE;
  return {
    name: device.name,
    manufacturer: device.manufacturer ?? '',
    model: device.model ?? '',
    serialNumber: device.serialNumber ?? '',
    installedAt: textOfDay(device.installedAt),
    roomId: device.roomId,
    contactId: device.contactId,
    note: device.note ?? '',
  };
}

/** What is wrong with the typed day of installation, or null; for the check next to the field. */
export function installedAtIssue(text: string): DeviceIssue | null {
  const parsed = parseDayText(text);
  if (!parsed.ok) return { code: parsed.problem };
  const checked = checkDevicePatch({ installedAt: parsed.day });
  return checked.ok ? null : (checked.error.issues[0] ?? null);
}

/** The typed fields as `home-core` takes them. */
type ReadFields = Readonly<Record<Exclude<DeviceTextField, 'installedAt'>, string>> & {
  readonly installedAt: string | null;
};

/** The typed fields, or every issue if the day cannot be read, so the form shows all at once. */
function readTexts({
  roomId: _room,
  contactId: _contact,
  installedAt,
  ...texts
}: DeviceFormInput):
  | { readonly ok: true; readonly fields: ReadFields }
  | { readonly ok: false; readonly issues: DeviceIssues } {
  const parsed = parseDayText(installedAt);
  if (parsed.ok) return { ok: true, fields: { ...texts, installedAt: parsed.day } };
  const checked = checkDevicePatch(texts);
  const others = checked.ok ? {} : issuesByField(checked.error.issues);
  return { ok: false, issues: { ...others, installedAt: { code: parsed.problem } } };
}

/** The fields and links of one save. */
type DeviceValues = ReadFields & Pick<DeviceFormInput, LinkField>;

/**
 * Creates the Device. If its ID is stored already, an earlier try of this form landed although it
 * reported an error; the input may have changed since, so it goes into that Device.
 */
function createOrChange(
  { device }: Pick<Repositories, 'device'>,
  target: Extract<DeviceTarget, { readonly kind: 'new' }>,
  values: DeviceValues,
): Result<Device, ValidationError> {
  try {
    return device.create(target.id, { ...values, propertyId: target.propertyId });
  } catch (error: unknown) {
    const exists = error instanceof DatabaseError && error.detail.code === 'entity-exists';
    if (!exists) throw error;
    return device.change(target.id, values);
  }
}

/** What to say if `error` names a row that is missing or in the trash, else null. */
function goneOutcome(error: unknown): DeviceSaveOutcome | null {
  if (!(error instanceof DatabaseError)) return null;
  const { detail } = error;
  if (detail.code !== 'entity-not-found' && detail.code !== 'entity-deleted') return null;
  switch (detail.entity) {
    case 'device':
    case 'property':
      return { kind: 'gone', entity: detail.entity };
    // The floor goes to the trash with its rooms.
    case 'room':
    case 'floor':
      return { kind: 'invalid', issues: { roomId: { code: 'gone' } } };
    case 'contact':
      return { kind: 'invalid', issues: { contactId: { code: 'gone' } } };
    default:
      return null;
  }
}

/** By field; `propertyId` is no field of the form and is never blank here. */
function issuesByField(issues: readonly ValidationIssue[]): DeviceIssues {
  return Object.fromEntries(issues.map((issue) => [issue.field, issue]));
}

/** The fields `checkDevicePatch` cleans. */
const PATCH_FIELDS: readonly (keyof DevicePatch & DeviceTextField)[] = [
  'name',
  'manufacturer',
  'model',
  'serialNumber',
  'installedAt',
  'note',
];

/**
 * Whether `stored` has every value of `input`, compared after `home-core`'s own cleaning
 * (`checkDevicePatch`, the rules it is stored with). Refused input was never stored.
 */
function holdsInput(stored: Device, input: DeviceFormInput): boolean {
  if (stored.roomId !== input.roomId || stored.contactId !== input.contactId) return false;
  const read = readTexts(input);
  if (!read.ok) return false;
  const cleaned = checkDevicePatch(read.fields);
  return cleaned.ok && PATCH_FIELDS.every((field) => cleaned.value[field] === stored[field]);
}
