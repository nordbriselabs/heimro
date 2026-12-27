// No import from `../schema/records`: that module imports `CONTACT_TRADES` from here.
import type { EntityId, SyncFields } from '../sync';
import {
  checkEmail,
  checkIfGiven,
  checkLabel,
  checkName,
  checkNotes,
  checkOptionalParentId,
  checkPhone,
  checkWebsite,
  validationFailure,
  type FieldCheck,
  type Result,
  type ValidationError,
} from './validation';

/**
 * The stored values of `contact.trade` (spec → "Data model", F9; D3 on #40): the trade of a
 * contractor. Permanent once written: values are only ever added, never renamed or removed, and a
 * new one comes with a migration (ADR-0011, point 10). Labels come via i18n. Frozen, so no caller
 * can change the list the enum checks rely on.
 *
 * `chimney_sweep` (Schornsteinfeger), `drywall_masonry` (Trockenbau und Maurer) and `windows`
 * (Fenster) came with migration 0007 (#468) and are appended, so `other` is not the last entry: a
 * list for the user orders the trades itself and never relies on this order.
 */
export const CONTACT_TRADES = Object.freeze([
  'electrical',
  'plumbing',
  'heating',
  'painting',
  'tiling',
  'flooring',
  'carpentry',
  'roofing',
  'other',
  'chimney_sweep',
  'drywall_masonry',
  'windows',
] as const);

/** One of `CONTACT_TRADES`. */
export type ContactTrade = (typeof CONTACT_TRADES)[number];

/**
 * A contractor or company (spec F9, "Data model"). It belongs to one Property, or to none: then it
 * is a contact for all and shows up in every Property's list.
 */
export interface Contact extends SyncFields {
  /**
   * Column `property_id`; `null` for a contact for all. No patch changes it. It only ever becomes
   * `null`: when a row of another Property links the Contact (`requireLinkableContact`).
   */
  propertyId: EntityId | null;
  /** The person or, without one, the company; a single line. */
  name: string;
  /** A single line; `null` when empty. */
  company: string | null;
  trade: ContactTrade;
  /** As typed, a single line; `null` when empty. Not checked for how it looks. */
  phone: string | null;
  /** As typed, a single line; `null` when empty. Not checked for how it looks. */
  email: string | null;
  /**
   * As typed, a single line; `null` when empty. Not checked for how it looks, so the app must not
   * open it unseen (`checkWebsite`).
   */
  website: string | null;
  /** Free text, may span several lines; `null` when empty. */
  note: string | null;
}

/**
 * What a new Contact needs: a name and a trade. `propertyId` left out or `null` makes it a contact
 * for all; every other field left out is stored as `null`.
 */
export interface ContactInput {
  propertyId?: EntityId | null;
  name: string;
  company?: string | null;
  trade: ContactTrade;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  note?: string | null;
}

/** The fields of a new Contact, checked and cleaned: everything but the sync fields. */
export type ContactFields = Omit<Contact, keyof SyncFields>;

/**
 * The rules of a new Contact (#465): name and company by the name rule, phone, e-mail and website
 * as single lines with their own maximum length, the note like `Room.notes`. Texts are cleaned,
 * blank optional ones become `null`, and every invalid field is reported in field order. A given
 * `propertyId` must not be blank; whether that Property exists and is not in the trash is the
 * repository's check, inside its transaction.
 */
export function checkContactInput(
  input: ContactInput,
): Result<ContactFields, ValidationError<keyof ContactInput>> {
  const propertyId = checkOptionalParentId('propertyId', input.propertyId);
  const name = checkName('name', input.name);
  const company = checkLabel('company', input.company);
  const trade = checkTrade('trade', input.trade);
  const phone = checkPhone('phone', input.phone);
  const email = checkEmail('email', input.email);
  const website = checkWebsite('website', input.website);
  const note = checkNotes('note', input.note);
  if (
    !propertyId.ok ||
    !name.ok ||
    !company.ok ||
    !trade.ok ||
    !phone.ok ||
    !email.ok ||
    !website.ok ||
    !note.ok
  ) {
    return validationFailure([propertyId, name, company, trade, phone, email, website, note]);
  }

  // Field by field, so extra properties on `input` never reach a stored row.
  const fields = {
    propertyId: propertyId.value,
    name: name.value,
    company: company.value,
    trade: trade.value,
    phone: phone.value,
    email: email.value,
    website: website.value,
    note: note.value,
  };
  return { ok: true, value: fields };
}

/**
 * What an update of a Contact may change: everything the form shows. A field left out or
 * `undefined` keeps its stored value; `null` (or a blank text) clears an optional one. There is no
 * `propertyId`: no update moves a Contact. Moving one would have to check every Device, Document
 * and Event that names it (`contact_id` links stay within one Property). A Contact of a Property
 * becomes one for all only when a row of another Property links it (`requireLinkableContact`).
 */
export interface ContactPatch {
  name?: string;
  company?: string | null;
  trade?: ContactTrade;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  note?: string | null;
}

/**
 * Checks the given fields of `patch` with the rules of `checkContactInput` and returns them
 * cleaned, the left-out ones as `undefined`. `name: null` and `trade: null` are `required`. On
 * failure it reports every invalid field, as the repository does. The app compares what is stored
 * with it after an uncertain save, and checks a form without a trade (#472).
 */
export function checkContactPatch(
  patch: ContactPatch,
): Result<ContactPatch, ValidationError<keyof ContactPatch>> {
  const name = checkIfGiven(patch.name, (given) => checkName('name', given));
  const company = checkIfGiven(patch.company, (given) => checkLabel('company', given));
  const trade = checkIfGiven(patch.trade, (given) => checkTrade('trade', given));
  const phone = checkIfGiven(patch.phone, (given) => checkPhone('phone', given));
  const email = checkIfGiven(patch.email, (given) => checkEmail('email', given));
  const website = checkIfGiven(patch.website, (given) => checkWebsite('website', given));
  const note = checkIfGiven(patch.note, (given) => checkNotes('note', given));
  if (!name.ok || !company.ok || !trade.ok || !phone.ok || !email.ok || !website.ok || !note.ok) {
    return validationFailure([name, company, trade, phone, email, website, note]);
  }

  // Field by field, so extra properties on `patch` (such as a `propertyId`) never reach a row.
  const fields = {
    name: name.value,
    company: company.value,
    trade: trade.value,
    phone: phone.value,
    email: email.value,
    website: website.value,
    note: note.value,
  };
  return { ok: true, value: fields };
}

/**
 * Rule for `trade`: exactly one of `CONTACT_TRADES`. Missing or `null` is `required`; any other
 * text is `unknownValue` with the allowed trades, never mapped to `'other'`. The typed API only
 * lets a `ContactTrade` in, so that issue is for input that arrives untyped (a form value, a later
 * import).
 */
function checkTrade<F extends string>(
  field: F,
  value: ContactTrade | null | undefined,
): FieldCheck<ContactTrade, F> {
  if (value === undefined || value === null) {
    return { ok: false, error: { field, code: 'required' } };
  }
  if (typeof value !== 'string') {
    // Only an untyped caller gets here: a bug, not user input (see `ValidationError`).
    throw new TypeError('A trade must be a string');
  }
  if (!CONTACT_TRADES.includes(value)) {
    return { ok: false, error: { field, code: 'unknownValue', allowed: [...CONTACT_TRADES] } };
  }
  return { ok: true, value };
}
