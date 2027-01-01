/**
 * Changing the details of a stored Document (spec F5, #475). Pure over the repositories, so the
 * form only keeps its input and shows the outcome. A save is one `document.change`, all or nothing,
 * with only the fields and links that differ from what is stored: the file is never in it, a link
 * into the trash stays, and a stored value that today's rules would refuse (a restored backup)
 * blocks no other change. The texts are cleaned and checked by `home-core`'s own rules before
 * anything is written.
 */
import {
  checkDocumentPatch,
  DatabaseError,
  type Document,
  type DocumentChange,
  type DocumentKind,
  type EntityId,
  type ValidationIssue,
} from '@nordbrise/home-core';

import { EntryDeletedError } from '../../services/data-access/entry-deleted';
import type { Repositories } from '../../services/data-access/guarded-repositories';
import { parseDayText, textOfDay } from '../ui/day-text';
import { parseAmountText, textOfAmount } from './amount-text';

/** The fields of the form, in its order. */
export const DOCUMENT_FIELDS = Object.freeze([
  'title',
  'kind',
  'contactId',
  'vendor',
  'date',
  'amountCents',
  'warrantyUntil',
  'roomId',
  'deviceId',
] as const);

/** One of `DOCUMENT_FIELDS`. */
export type DocumentField = (typeof DOCUMENT_FIELDS)[number];

/** The fields that link another entity. */
export type DocumentLinkField = 'contactId' | 'roomId' | 'deviceId';

/** A field the user types; the days as German dates, the amount in euros (`amount-text.ts`). */
export type DocumentTextField = Exclude<DocumentField, 'kind' | DocumentLinkField>;

/** A typed field that is read as a day or an amount. */
export type TypedValueField = 'date' | 'amountCents' | 'warrantyUntil';

/**
 * The form's content: the texts as typed, the chosen kind and links. With a Contact, `vendor` is the
 * name that comes with it (`vendorOfContact`), and stays as a text once the link is removed.
 */
export interface DocumentFormInput
  extends
    Readonly<Record<DocumentTextField, string>>,
    Readonly<Record<DocumentLinkField, EntityId | null>> {
  readonly kind: DocumentKind;
}

/**
 * Why a field was refused: an issue of `home-core`, a day or amount the app cannot read, a linked
 * entity that was deleted meanwhile (`gone`), or a Room that is not the one of the Device
 * (`otherRoom`, on `roomId`).
 */
export type DocumentIssue =
  | ValidationIssue
  | { readonly code: 'unreadable' }
  | { readonly code: 'shortYear' }
  | { readonly code: 'ambiguous' }
  | { readonly code: 'gone' }
  | { readonly code: 'otherRoom' };

/** Every refused field with its issue. */
export type DocumentIssues = Partial<Readonly<Record<DocumentField, DocumentIssue>>>;

/** The outcome of one save, discriminated by `kind`. */
export type DocumentSaveOutcome =
  | { readonly kind: 'saved' }
  /** Nothing was written; the form marks every field of `issues` at once. */
  | { readonly kind: 'invalid'; readonly issues: DocumentIssues }
  /** Nothing was written: the Document was deleted meanwhile. */
  | { readonly kind: 'gone' }
  /** The repository threw; mapped by `repositoryErrorKeys`. */
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * What "Neu laden" found after an uncertain save: the input is stored (`saved`, the try landed), it
 * is not, or the read failed. A Document that is deleted is `failed` with `EntryDeletedError`: nobody
 * can say whether the try landed before, and the form keeps the input until it is restored.
 */
export type DocumentRecheck =
  | { readonly kind: 'saved' }
  | { readonly kind: 'not-saved' }
  | { readonly kind: 'failed'; readonly error: unknown };

/** The stored fields as the form shows them: an empty one for a value not given. */
export function documentFormInput(document: Document): DocumentFormInput {
  return {
    title: document.title,
    kind: document.kind,
    vendor: document.vendor ?? '',
    date: textOfDay(document.date),
    amountCents: textOfAmount(document.amountCents),
    warrantyUntil: textOfDay(document.warrantyUntil),
    contactId: document.contactId,
    roomId: document.roomId,
    deviceId: document.deviceId,
  };
}

/**
 * Stores `input` in the Document `id`. Compared with what is stored now, not with what the form
 * started with, so after an uncertain save a retry stores exactly what the form shows. Never
 * throws: a thrown error comes back as `failed`.
 */
export function saveDocument(
  repositories: Pick<Repositories, 'document'>,
  id: EntityId,
  input: DocumentFormInput,
): DocumentSaveOutcome {
  try {
    const stored = repositories.document.findById(id);
    if (stored === null) return { kind: 'gone' };
    const changed = changedFields(stored, input);
    const { change, issues } = readFields(input, changed);
    // An issue left out by the check of the changed fields alone: a day against the one that stays.
    const order = dayOrderIssue(input, changed);
    if (Object.keys(issues).length > 0) {
      // Not all can be read: check the others too, so the form shows every issue at once.
      const checked = checkDocumentPatch(change);
      const others = checked.ok ? {} : issuesByField(checked.error.issues);
      return { kind: 'invalid', issues: { ...order, ...others, ...issues } };
    }
    const result = repositories.document.change(id, change);
    return result.ok
      ? { kind: 'saved' }
      : { kind: 'invalid', issues: { ...order, ...issuesByField(result.error.issues) } };
  } catch (error: unknown) {
    return linkOutcome(error) ?? { kind: 'failed', error };
  }
}

/** What to say if `error` names a link that cannot be stored or a Document that is gone, else null. */
function linkOutcome(error: unknown): DocumentSaveOutcome | null {
  if (!(error instanceof DatabaseError)) return null;
  const { detail } = error;
  if (detail.code === 'assignment-mismatch' && detail.column === 'room_id') {
    return { kind: 'invalid', issues: { roomId: { code: 'otherRoom' } } };
  }
  if (detail.code !== 'entity-not-found' && detail.code !== 'entity-deleted') return null;
  switch (detail.entity) {
    // The home takes its Documents along to the trash.
    case 'document':
    case 'property':
      return { kind: 'gone' };
    // The floor goes to the trash with its rooms.
    case 'room':
    case 'floor':
      return { kind: 'invalid', issues: { roomId: { code: 'gone' } } };
    case 'device':
      return { kind: 'invalid', issues: { deviceId: { code: 'gone' } } };
    case 'contact':
      return { kind: 'invalid', issues: { contactId: { code: 'gone' } } };
    default:
      return null;
  }
}

/**
 * After an uncertain save: reads the Document `id` and compares it with `input`, cleaned by the
 * rules it is stored with. Never throws: a failed read comes back as `failed`.
 */
export function recheckDocument(
  repositories: Pick<Repositories, 'document'>,
  id: EntityId,
  input: DocumentFormInput,
): DocumentRecheck {
  try {
    const stored = repositories.document.findById(id);
    if (stored === null) return { kind: 'failed', error: new EntryDeletedError() };
    return holdsInput(stored, input) ? { kind: 'saved' } : { kind: 'not-saved' };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/**
 * The Document `id` as the form would show it now, or null if it is gone or cannot be read. Never
 * throws: the save and "Neu laden" are what explains such an error.
 */
export function readStoredInput(
  repositories: Pick<Repositories, 'document'>,
  id: EntityId,
): DocumentFormInput | null {
  try {
    const stored = repositories.document.findById(id);
    return stored === null ? null : documentFormInput(stored);
  } catch {
    return null;
  }
}

/**
 * What is wrong with a typed day or amount, or null; for the check next to the field. The end of
 * the warranty is compared with the date as well, once both are days.
 */
export function typedValueIssue(
  field: TypedValueField,
  input: DocumentFormInput,
): DocumentIssue | null {
  const { change, issues } = readFields(
    input,
    field === 'warrantyUntil' ? ['date', 'warrantyUntil'] : [field],
  );
  const unreadable = issues[field];
  if (unreadable !== undefined) return unreadable;
  const checked = checkDocumentPatch(change);
  return checked.ok ? null : (issuesByField(checked.error.issues)[field] ?? null);
}

/**
 * The issue of a warranty that ends before the date, if one of the two days changed: both count as
 * the form shows them. Stored days in the wrong order (a restored backup) block no other change.
 */
function dayOrderIssue(
  input: DocumentFormInput,
  changed: readonly DocumentField[],
): DocumentIssues {
  if (!changed.includes('date') && !changed.includes('warrantyUntil')) return {};
  const issue = typedValueIssue('warrantyUntil', input);
  return issue?.code === 'beforeDay' ? { warrantyUntil: issue } : {};
}

/**
 * The fields whose text or choice differs from the stored one. Never the vendor next to a Contact:
 * `home-core` copies it from there, and the form only shows it.
 */
function changedFields(stored: Document, input: DocumentFormInput): readonly DocumentField[] {
  const shown = documentFormInput(stored);
  return DOCUMENT_FIELDS.filter(
    (field) => input[field] !== shown[field] && !(field === 'vendor' && input.contactId !== null),
  );
}

/**
 * The `issues` that still hold after `changes`: one about a value that changed is checked again on
 * the next save.
 */
export function issuesAfterChange(
  issues: DocumentIssues,
  changes: Partial<DocumentFormInput>,
): DocumentIssues {
  return Object.fromEntries(
    Object.entries(issues).filter(
      ([field, { code }]) =>
        !(field in changes) &&
        !('date' in changes && code === 'beforeDay') &&
        !('deviceId' in changes && code === 'otherRoom'),
    ),
  );
}

/** `fields` as `home-core` takes them, and an issue for each that cannot be read as its value. */
export function readFields(
  input: DocumentFormInput,
  fields: readonly DocumentField[],
): { readonly change: DocumentChange; readonly issues: DocumentIssues } {
  const change: DocumentChange = {};
  const issues: Partial<Record<DocumentField, DocumentIssue>> = {};
  for (const field of fields) {
    switch (field) {
      case 'title':
      case 'vendor':
        change[field] = input[field];
        break;
      case 'kind':
        change.kind = input.kind;
        break;
      case 'contactId':
      case 'roomId':
      case 'deviceId':
        change[field] = input[field];
        break;
      case 'date':
      case 'warrantyUntil': {
        const parsed = parseDayText(input[field]);
        if (parsed.ok) change[field] = parsed.day;
        else issues[field] = { code: parsed.problem };
        break;
      }
      case 'amountCents': {
        const parsed = parseAmountText(input.amountCents);
        if (parsed.ok) change.amountCents = parsed.cents;
        else issues.amountCents = { code: parsed.problem };
        break;
      }
    }
  }
  return { change, issues };
}

/** By field; `home-core` names only fields of the patch, all of them fields of the form. */
export function issuesByField(issues: readonly ValidationIssue[]): DocumentIssues {
  return Object.fromEntries(issues.map((issue) => [issue.field, issue]));
}

/** Whether `stored` has every value of `input`. Refused input was never stored. */
function holdsInput(stored: Document, input: DocumentFormInput): boolean {
  const changed = changedFields(stored, input);
  const { change, issues } = readFields(input, changed);
  if (Object.keys(issues).length > 0) return false;
  const cleaned = checkDocumentPatch(change);
  if (!cleaned.ok) return false;
  // A changed link is none that cleaning could make equal.
  const values: DocumentChange = { ...change, ...cleaned.value };
  return changed.every((field) => values[field] === stored[field]);
}
