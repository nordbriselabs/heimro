/**
 * Creating and changing a Contact (spec F9, #472). Pure over the repositories, so the form only
 * keeps its input and shows the outcome. A save is one repository call, which writes the Contact
 * with its `change_log` entry in one transaction, or nothing. The texts are cleaned and checked by
 * `home-core`'s own rules before anything is written; a blank optional one is stored as `null`.
 */
import {
  checkContactPatch,
  DatabaseError,
  type Contact,
  type ContactTrade,
  type EntityId,
  type Result,
  type ValidationError,
  type ValidationIssue,
} from '@nordbrise/home-core';

import type { Repositories } from '../../services/data-access/guarded-repositories';

/** The fields of the form, in its order. */
export const CONTACT_FIELDS = Object.freeze([
  'name',
  'company',
  'trade',
  'phone',
  'email',
  'website',
  'note',
] as const);

/** One of `CONTACT_FIELDS`. */
export type ContactField = (typeof CONTACT_FIELDS)[number];

/** The form's content: the texts as typed, and the trade once one is chosen. */
export interface ContactFormInput extends Readonly<Record<Exclude<ContactField, 'trade'>, string>> {
  readonly trade: ContactTrade | null;
}

/** The input of a form with every trade given. */
type CompleteInput = ContactFormInput & { readonly trade: ContactTrade };

/** Which Contact a form saves; the same on every try. */
export type ContactTarget =
  /**
   * A new Contact of the Property `propertyId`. `id` (UUID v7, ADR-0007) is created before the
   * first try and kept for every retry, so no retry ever creates a second Contact.
   */
  | { readonly kind: 'new'; readonly id: EntityId; readonly propertyId: EntityId }
  | { readonly kind: 'stored'; readonly id: EntityId };

/** Every refused field with its issue. */
export type ContactIssues = Partial<Readonly<Record<ContactField, ValidationIssue>>>;

/** The outcome of one save, discriminated by `kind`. */
export type ContactSaveOutcome =
  | { readonly kind: 'saved'; readonly contact: Contact }
  /** Nothing was written; the form marks every field of `issues` at once. */
  | { readonly kind: 'invalid'; readonly issues: ContactIssues }
  /** The repository threw; mapped by `repositoryErrorKeys`. */
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * What "Neu laden" found after an uncertain or refused save: the Contact is deleted for good, or the
 * Property of a new one is gone (`leave`), the input is stored (`saved`, the earlier try landed), it
 * is not, or the read failed. A Contact that lies in the trash is `failed` with `entity-deleted`,
 * whose message says to restore it first.
 */
export type ContactRecheck =
  | { readonly kind: 'leave' }
  | { readonly kind: 'saved'; readonly contact: Contact }
  | { readonly kind: 'not-saved' }
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * Stores `input` in the Contact of `target`. Every field is always sent: one that did not change
 * writes nothing, so a retry is always safe. Never throws: a thrown error comes back as `failed`.
 */
export function saveContact(
  repositories: Pick<Repositories, 'contact'>,
  target: ContactTarget,
  input: ContactFormInput,
): ContactSaveOutcome {
  if (!hasTrade(input)) return withoutTrade(input);
  try {
    const result =
      target.kind === 'new'
        ? createOrUpdate(repositories, target, input)
        : repositories.contact.update(target.id, input);
    return result.ok
      ? { kind: 'saved', contact: result.value }
      : { kind: 'invalid', issues: issuesByField(result.error.issues) };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/**
 * After an uncertain or refused save: reads the Contact of `target` and compares it with `input`.
 * Never throws: a failed read comes back as `failed`, and so does a Contact in the trash. Saving
 * that one again would only end in `entity-deleted` once more, so the form does not offer it; it
 * keeps the input until the user has restored the Contact (#481, #672).
 */
export function recheckContact(
  repositories: Pick<Repositories, 'contact' | 'property'>,
  target: ContactTarget,
  input: ContactFormInput,
): ContactRecheck {
  try {
    const stored = repositories.contact.findById(target.id);
    if (stored !== null) {
      return holdsInput(stored, input) ? { kind: 'saved', contact: stored } : { kind: 'not-saved' };
    }
    // A new Contact can only be saved while its Property is there.
    if (target.kind === 'new' && repositories.property.findById(target.propertyId) === null) {
      return { kind: 'leave' };
    }
    refuseTrashedContact(repositories, target.id);
    return target.kind === 'new' ? { kind: 'not-saved' } : { kind: 'leave' };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/**
 * Throws `entity-deleted` if the Contact `id` is in the trash; nothing if it was never stored or is
 * deleted for good. `findById` cannot tell the two apart, the preview of a delete can.
 */
function refuseTrashedContact({ contact }: Pick<Repositories, 'contact'>, id: EntityId): void {
  try {
    contact.countCascade(id);
  } catch (error: unknown) {
    const missing = error instanceof DatabaseError && error.detail.code === 'entity-not-found';
    if (!missing) throw error;
  }
}

/**
 * The Contact of `target` as the form would show it now: the start of a new one while it is not
 * stored, or null if a stored one is gone or the read failed. Never throws: the save and "Neu laden"
 * are what explains such an error.
 */
export function readStoredInput(
  repositories: Pick<Repositories, 'contact'>,
  target: ContactTarget,
): ContactFormInput | null {
  try {
    const stored = repositories.contact.findById(target.id);
    return stored === null && target.kind === 'stored' ? null : contactFormInput(stored);
  } catch {
    return null;
  }
}

/** What a new Contact starts with. */
const EMPTY_CONTACT: ContactFormInput = Object.freeze({
  name: '',
  company: '',
  trade: null,
  phone: '',
  email: '',
  website: '',
  note: '',
});

/** The fields as the form shows them: an empty one for a value not given, all for a new Contact. */
export function contactFormInput(contact: Contact | null): ContactFormInput {
  if (contact === null) return EMPTY_CONTACT;
  return {
    name: contact.name,
    company: contact.company ?? '',
    trade: contact.trade,
    phone: contact.phone ?? '',
    email: contact.email ?? '',
    website: contact.website ?? '',
    note: contact.note ?? '',
  };
}

/**
 * Creates the Contact. If its ID is stored already, an earlier try of this form landed although it
 * reported an error; the input may have changed since, so it goes into that Contact.
 */
function createOrUpdate(
  { contact }: Pick<Repositories, 'contact'>,
  target: Extract<ContactTarget, { readonly kind: 'new' }>,
  input: CompleteInput,
): Result<Contact, ValidationError> {
  try {
    return contact.create(target.id, { ...input, propertyId: target.propertyId });
  } catch (error: unknown) {
    const exists = error instanceof DatabaseError && error.detail.code === 'entity-exists';
    if (!exists) throw error;
    return contact.update(target.id, input);
  }
}

function hasTrade(input: ContactFormInput): input is CompleteInput {
  return input.trade !== null;
}

/** The missing trade together with the issues of all other fields, so the form shows them at once. */
function withoutTrade({ trade: _missing, ...texts }: ContactFormInput): ContactSaveOutcome {
  const checked = checkContactPatch(texts);
  const others = checked.ok ? {} : issuesByField(checked.error.issues);
  return { kind: 'invalid', issues: { ...others, trade: { field: 'trade', code: 'required' } } };
}

/** By field; `propertyId` is no field of the form and is never blank here. */
function issuesByField(issues: readonly ValidationIssue[]): ContactIssues {
  return Object.fromEntries(issues.map((issue) => [issue.field, issue]));
}

/**
 * Whether `stored` has every value of `input`, compared after `home-core`'s own cleaning
 * (`checkContactPatch`, the rules it is stored with). Refused input was never stored.
 */
function holdsInput(stored: Contact, input: ContactFormInput): boolean {
  if (!hasTrade(input)) return false;
  const cleaned = checkContactPatch(input);
  return cleaned.ok && CONTACT_FIELDS.every((field) => cleaned.value[field] === stored[field]);
}
