/**
 * Changing the details of a stored Document (spec F5, #475). Pure over the repositories, so the
 * form only keeps its input and shows the outcome. A save is one `document.update` with only the
 * fields that differ from what is stored: the Room, the Device, the Contact and the file are never
 * in it, and a stored value that today's rules would refuse (a restored backup) blocks no other
 * change. The texts are cleaned and checked by `home-core`'s own rules before anything is written.
 */
import {
  checkDocumentPatch,
  type Document,
  type DocumentKind,
  type DocumentPatch,
  type EntityId,
  type ValidationIssue,
} from '@nordbrise/home-core';

import type { Repositories } from '../../services/data-access/guarded-repositories';
import { parseDayText, textOfDay } from '../ui/day-text';
import { parseAmountText, textOfAmount } from './amount-text';

/** The fields of the form, in its order. */
export const DOCUMENT_FIELDS = Object.freeze([
  'title',
  'kind',
  'vendor',
  'date',
  'amountCents',
  'warrantyUntil',
] as const);

/** One of `DOCUMENT_FIELDS`. */
export type DocumentField = (typeof DOCUMENT_FIELDS)[number];

/** A field the user types; the days as German dates, the amount in euros (`amount-text.ts`). */
export type DocumentTextField = Exclude<DocumentField, 'kind'>;

/** A typed field that is read as a day or an amount. */
export type TypedValueField = 'date' | 'amountCents' | 'warrantyUntil';

/** The form's content: the texts as typed, and the chosen kind. */
export interface DocumentFormInput extends Readonly<Record<DocumentTextField, string>> {
  readonly kind: DocumentKind;
}

/** Why a field was refused: an issue of `home-core`, or a day or amount the app cannot read. */
export type DocumentIssue =
  | ValidationIssue
  | { readonly code: 'unreadable' }
  | { readonly code: 'shortYear' }
  | { readonly code: 'ambiguous' };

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
 * is not, or the read failed. A Document that is gone is not stored either; the next save says so
 * and keeps the input.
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
    const { patch, issues } = readFields(input, changedFields(stored, input));
    if (Object.keys(issues).length > 0) {
      // Not all can be read: check the others too, so the form shows every issue at once.
      const checked = checkDocumentPatch(patch);
      const others = checked.ok ? {} : issuesByField(checked.error.issues);
      return { kind: 'invalid', issues: { ...others, ...issues } };
    }
    const result = repositories.document.update(id, patch);
    return result.ok
      ? { kind: 'saved' }
      : { kind: 'invalid', issues: issuesByField(result.error.issues) };
  } catch (error: unknown) {
    return { kind: 'failed', error };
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
    return stored !== null && holdsInput(stored, input) ? { kind: 'saved' } : { kind: 'not-saved' };
  } catch (error: unknown) {
    return { kind: 'failed', error };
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
  const { patch, issues } = readFields(
    input,
    field === 'warrantyUntil' ? ['date', 'warrantyUntil'] : [field],
  );
  const unreadable = issues[field];
  if (unreadable !== undefined) return unreadable;
  const checked = checkDocumentPatch(patch);
  return checked.ok ? null : (issuesByField(checked.error.issues)[field] ?? null);
}

/**
 * The fields whose text or choice differs from the stored one. Never the vendor of a linked
 * Contact: `home-core` copied it from there, and the form only shows it.
 */
function changedFields(stored: Document, input: DocumentFormInput): readonly DocumentField[] {
  const shown = documentFormInput(stored);
  return DOCUMENT_FIELDS.filter(
    (field) => input[field] !== shown[field] && !(field === 'vendor' && stored.contactId !== null),
  );
}

/** `fields` as `home-core` takes them, and an issue for each that cannot be read as its value. */
function readFields(
  input: DocumentFormInput,
  fields: readonly DocumentField[],
): { readonly patch: DocumentPatch; readonly issues: DocumentIssues } {
  const patch: DocumentPatch = {};
  const issues: Partial<Record<DocumentField, DocumentIssue>> = {};
  for (const field of fields) {
    switch (field) {
      case 'title':
      case 'vendor':
        patch[field] = input[field];
        break;
      case 'kind':
        patch.kind = input.kind;
        break;
      case 'date':
      case 'warrantyUntil': {
        const parsed = parseDayText(input[field]);
        if (parsed.ok) patch[field] = parsed.day;
        else issues[field] = { code: parsed.problem };
        break;
      }
      case 'amountCents': {
        const parsed = parseAmountText(input.amountCents);
        if (parsed.ok) patch.amountCents = parsed.cents;
        else issues.amountCents = { code: parsed.problem };
        break;
      }
    }
  }
  return { patch, issues };
}

/** By field; `home-core` names only fields of the patch, all of them fields of the form. */
function issuesByField(issues: readonly ValidationIssue[]): DocumentIssues {
  return Object.fromEntries(issues.map((issue) => [issue.field, issue]));
}

/** Whether `stored` has every value of `input`. Refused input was never stored. */
function holdsInput(stored: Document, input: DocumentFormInput): boolean {
  const changed = changedFields(stored, input);
  const { patch, issues } = readFields(input, changed);
  if (Object.keys(issues).length > 0) return false;
  const cleaned = checkDocumentPatch(patch);
  return cleaned.ok && changed.every((field) => cleaned.value[field] === stored[field]);
}
