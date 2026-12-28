// No import from `../schema/records`: that module imports the value lists from here.
import type { EntityId, SyncFields } from '../sync';
import { checkDayOrder, checkOptionalCalendarDay } from './calendar-day';
import type { Contact } from './contact';
import { checkCurrency, checkOptionalAmountCents, type Currency } from './money';
import {
  checkIfGiven,
  checkLabel,
  checkName,
  checkOptionalParentId,
  checkParentId,
  validationFailure,
  type FieldCheck,
  type Result,
  type ValidationError,
} from './validation';

/**
 * The stored values of `document.file_type` (spec → "Data model", F5; #40): whether the stored
 * file of a document is a photo or a PDF. Permanent: values are only ever added, never renamed or
 * removed, and a new one comes with a migration (ADR-0011, point 10). Frozen, so no caller can
 * change the list the enum checks rely on.
 */
export const DOCUMENT_FILE_TYPES = Object.freeze(['image', 'pdf'] as const);

/** One of `DOCUMENT_FILE_TYPES`. */
export type DocumentFileType = (typeof DOCUMENT_FILE_TYPES)[number];

/**
 * The stored values of `document.kind` (ADR-0059; migration 0007): what a document is, whatever
 * its file is. `quote` is an offer not yet owed, `contract` an agreement, `invoice` a bill or
 * receipt for something paid for, `manual` instructions for a device or a material, and `other`
 * none of these or not stated. `other` is the column's SQL default, so every row from before the
 * migration reads `other`; the app never guesses a kind and never counts `other` as an invoice.
 * Permanent: values are only ever added, never renamed or removed, and a new one comes with a
 * migration (ADR-0011, point 10). Labels come via i18n. Frozen, so no caller can change the list
 * the enum checks rely on.
 */
export const DOCUMENT_KINDS = Object.freeze([
  'quote',
  'contract',
  'invoice',
  'manual',
  'other',
] as const);

/** One of `DOCUMENT_KINDS`. */
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

/** The kind of a new document that states none (ADR-0059 §3). */
const DEFAULT_KIND: DocumentKind = 'other';
/** The currency of a new document that states none, as the column's default. */
const DEFAULT_CURRENCY: Currency = 'EUR';

/**
 * A quote, contract, invoice or manual with its one stored file, a photo or a PDF (spec F5, "Data
 * model"). It always belongs to one Property and optionally to one Room or one Device of it.
 */
export interface Document extends SyncFields {
  /** Column `property_id`; always set, and never changes after the create. */
  propertyId: EntityId;
  /** Column `room_id`. For a document of a Device, that Device's Room, `null` if it has none. */
  roomId: EntityId | null;
  /** Column `device_id`; `null` for a document of no Device. */
  deviceId: EntityId | null;
  /** Column `contact_id`: the Contact it comes from (F9); `null` for none. */
  contactId: EntityId | null;
  /** A single line. */
  title: string;
  kind: DocumentKind;
  /**
   * The vendor or contractor as text, a single line; `null` when empty. Linking a Contact copies
   * its company here, and the text stays when the link or the Contact goes away.
   */
  vendor: string | null;
  /** The document's own date, a calendar day `YYYY-MM-DD`; `null` when unknown. */
  date: string | null;
  /** Column `amount_cents`, in `currency`; negative for a credit note, `null` when unknown. */
  amountCents: number | null;
  currency: Currency;
  /** Column `warranty_until`: the last day of the warranty, `YYYY-MM-DD`; `null` for none. */
  warrantyUntil: string | null;
  /** Column `file_path`: relative to `files/` (ADR-0011), by the path rule of ADR-0012 §1. */
  filePath: string;
  /** Column `file_type`. */
  fileType: DocumentFileType;
}

/**
 * What a new Document needs: its Property, a title and its file. `roomId`, `deviceId` and
 * `contactId` left out or `null` mean none; `kind` left out is `other`, `currency` left out `EUR`;
 * every other field left out is stored as `null`.
 */
export interface DocumentInput {
  propertyId: EntityId;
  /** With a `deviceId`, the Room of that Device: leaving it out does not take it from the Device. */
  roomId?: EntityId | null;
  deviceId?: EntityId | null;
  contactId?: EntityId | null;
  title: string;
  kind?: DocumentKind;
  /** Replaced by the Contact's company (without one, its name) if `contactId` is given. */
  vendor?: string | null;
  date?: string | null;
  amountCents?: number | null;
  currency?: Currency;
  warrantyUntil?: string | null;
  /**
   * From the app's file service, never typed by the user. Copied unchanged: the write helpers
   * refuse a path that breaks the path rule (`invalidFilePath`, a programmer error).
   */
  filePath: string;
  fileType: DocumentFileType;
}

/** The fields of a new Document, checked and cleaned: everything but the sync fields. */
export type DocumentFields = Omit<Document, keyof SyncFields>;

/**
 * The rules of a new Document (#465, ADR-0059): the title by the name rule, the vendor as an
 * optional single line, the days as optional calendar days, the amount in whole cents. The warranty
 * must not end before the document's date (`beforeDay` on `warrantyUntil`); the same day is fine.
 * Every invalid field is reported in field order. A given `roomId`, `deviceId` or `contactId` must
 * not be blank; whether they exist, are not in the trash and belong together is the repository's
 * check, inside its transaction.
 */
export function checkDocumentInput(
  input: DocumentInput,
): Result<DocumentFields, ValidationError<keyof DocumentInput>> {
  const propertyId = checkParentId('propertyId', input.propertyId);
  const roomId = checkOptionalParentId('roomId', input.roomId);
  const deviceId = checkOptionalParentId('deviceId', input.deviceId);
  const contactId = checkOptionalParentId('contactId', input.contactId);
  const title = checkName('title', input.title);
  // Defaults for `undefined` only: `null` is no value of these columns and stays an issue.
  const { kind: givenKind = DEFAULT_KIND, currency: givenCurrency = DEFAULT_CURRENCY } = input;
  const kind = checkListedValue('kind', givenKind, DOCUMENT_KINDS);
  const vendor = checkLabel('vendor', input.vendor);
  const date = checkOptionalCalendarDay('date', input.date);
  const amountCents = checkOptionalAmountCents('amountCents', input.amountCents);
  const currency = checkCurrency('currency', givenCurrency);
  const warrantyUntil = checkNotBeforeDate(
    checkOptionalCalendarDay('warrantyUntil', input.warrantyUntil),
    date,
  );
  const fileType = checkListedValue('fileType', input.fileType, DOCUMENT_FILE_TYPES);
  if (
    !propertyId.ok ||
    !roomId.ok ||
    !deviceId.ok ||
    !contactId.ok ||
    !title.ok ||
    !kind.ok ||
    !vendor.ok ||
    !date.ok ||
    !amountCents.ok ||
    !currency.ok ||
    !warrantyUntil.ok ||
    !fileType.ok
  ) {
    return validationFailure([
      propertyId,
      roomId,
      deviceId,
      contactId,
      title,
      kind,
      vendor,
      date,
      amountCents,
      currency,
      warrantyUntil,
      fileType,
    ]);
  }

  // Field by field, so extra properties on `input` never reach a stored row.
  const fields = {
    propertyId: propertyId.value,
    roomId: roomId.value,
    deviceId: deviceId.value,
    contactId: contactId.value,
    title: title.value,
    kind: kind.value,
    vendor: vendor.value,
    date: date.value,
    amountCents: amountCents.value,
    currency: currency.value,
    warrantyUntil: warrantyUntil.value,
    filePath: input.filePath,
    fileType: fileType.value,
  };
  return { ok: true, value: fields };
}

/**
 * What an update of a Document may change: the fields the form shows. A field left out or
 * `undefined` keeps its stored value; `null` (or a blank text) clears an optional one. There is no
 * `propertyId`, `filePath` or `fileType`: they never change. The Room and the Device change only
 * through `DocumentRepository.setAssignment` and the Contact only through `setContact`, or all of
 * them through `change`; each checks a new one in full.
 */
export interface DocumentPatch {
  title?: string;
  kind?: DocumentKind;
  vendor?: string | null;
  date?: string | null;
  amountCents?: number | null;
  currency?: Currency;
  warrantyUntil?: string | null;
}

/**
 * What `DocumentRepository.change` takes: the fields together with the Room, the Device and the
 * Contact. One left out or `undefined` stays as it is; `null` removes the link.
 */
export interface DocumentChange extends DocumentPatch {
  roomId?: EntityId | null;
  deviceId?: EntityId | null;
  contactId?: EntityId | null;
}

/**
 * What linking `contact` puts into `vendor`: its company, or its name without one. The app calls it
 * to show, before saving, the text that stays when the link is removed (#475).
 */
export function vendorOfContact({ company, name }: Pick<Contact, 'company' | 'name'>): string {
  return company ?? name;
}

/**
 * Checks the given fields of `patch` with the rules of `checkDocumentInput` and returns them
 * cleaned, the left-out ones as `undefined`. `null` for `title`, `kind` or `currency` is
 * `required`. The two days are compared if both are given; one given alone needs the stored other
 * one (`checkPatchedDays`). On failure it reports every invalid field. The repository reports the
 * same issues; the app calls it to check a typed day or amount next to its field, and to compare a
 * stored Document with its form after an uncertain save (#475).
 */
export function checkDocumentPatch(
  patch: DocumentPatch,
): Result<DocumentPatch, ValidationError<keyof DocumentPatch>> {
  const title = checkIfGiven(patch.title, (given) => checkName('title', given));
  const kind = checkIfGiven(patch.kind, (given) => checkListedValue('kind', given, DOCUMENT_KINDS));
  const vendor = checkIfGiven(patch.vendor, (given) => checkLabel('vendor', given));
  const date = checkIfGiven(patch.date, (given) => checkOptionalCalendarDay('date', given));
  const amountCents = checkIfGiven(patch.amountCents, (given) =>
    checkOptionalAmountCents('amountCents', given),
  );
  const currency = checkIfGiven(patch.currency, (given) => checkCurrency('currency', given));
  const warrantyUntil = checkNotBeforeDate(
    checkIfGiven(patch.warrantyUntil, (given) => checkOptionalCalendarDay('warrantyUntil', given)),
    date,
  );
  if (
    !title.ok ||
    !kind.ok ||
    !vendor.ok ||
    !date.ok ||
    !amountCents.ok ||
    !currency.ok ||
    !warrantyUntil.ok
  ) {
    return validationFailure([title, kind, vendor, date, amountCents, currency, warrantyUntil]);
  }

  // Field by field, so extra properties on `patch` (such as a `roomId`) never reach a row.
  const fields = {
    title: title.value,
    kind: kind.value,
    vendor: vendor.value,
    date: date.value,
    amountCents: amountCents.value,
    currency: currency.value,
    warrantyUntil: warrantyUntil.value,
  };
  return { ok: true, value: fields };
}

/** The two days whose order is checked. */
type DocumentDays = Pick<Document, 'date' | 'warrantyUntil'>;

/**
 * The order of the days a Document would have after `patch`: a day the patch leaves out counts as
 * stored. A patch that gives neither day passes, so stored days in the wrong order (a restored
 * backup) never block another change.
 *
 * @param patch Checked by `checkDocumentPatch`.
 */
export function checkPatchedDays(
  stored: DocumentDays,
  patch: DocumentPatch,
): FieldCheck<string | null, keyof DocumentDays> {
  const { date = stored.date, warrantyUntil = stored.warrantyUntil } = patch;
  if (patch.date === undefined && patch.warrantyUntil === undefined) {
    return { ok: true, value: warrantyUntil };
  }
  return checkDayOrder(
    { field: 'warrantyUntil', day: warrantyUntil },
    { field: 'date', day: date },
  );
}

/**
 * The check of `warrantyUntil`, plus its order after `date` if both passed and are set. So a day
 * that is invalid itself keeps its own issue.
 */
function checkNotBeforeDate<T extends string | null | undefined>(
  warrantyUntil: FieldCheck<T, 'warrantyUntil'>,
  date: FieldCheck<string | null | undefined, 'date'>,
): FieldCheck<T, keyof DocumentDays> {
  if (!warrantyUntil.ok || !date.ok) return warrantyUntil;
  const order = checkDayOrder<keyof DocumentDays>(
    { field: 'warrantyUntil', day: warrantyUntil.value ?? null },
    { field: 'date', day: date.value ?? null },
  );
  return order.ok ? warrantyUntil : order;
}

/**
 * Rule for `kind` and `fileType`: exactly one of `allowed`. Missing or `null` is `required`; any
 * other text is `unknownValue` with the allowed values, never mapped to one of them. The typed API
 * only lets a listed value in, so that issue is for input that arrives untyped.
 */
function checkListedValue<V extends string, F extends string>(
  field: F,
  value: V | null | undefined,
  allowed: readonly V[],
): FieldCheck<V, F> {
  if (value === undefined || value === null) {
    return { ok: false, error: { field, code: 'required' } };
  }
  if (typeof value !== 'string') {
    // Only an untyped caller gets here: a bug, not user input (see `ValidationError`).
    throw new TypeError('A kind or file type must be a string');
  }
  if (!allowed.includes(value)) {
    return { ok: false, error: { field, code: 'unknownValue', allowed: [...allowed] } };
  }
  return { ok: true, value };
}
