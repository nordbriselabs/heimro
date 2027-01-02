/**
 * Changing the name and the optional address of a Property (spec F1 point 1; #317). Pure over the
 * Property repository, so the form only keeps its input and shows the outcome. A save is one
 * `PropertyRepository.update`, which writes the row with its `change_log` entry in one
 * transaction, or nothing. Name and address are cleaned and checked by `home-core`'s own rules in
 * the repository, before anything is written; a blank address is stored as `null` there.
 */
import {
  checkPropertyPatch,
  type EntityId,
  type Property,
  type PropertyPatch,
  type ValidationError,
  type ValidationIssue,
} from '@nordbrise/home-core';

import { EntryDeletedError } from '../../services/data-access/entry-deleted';
import type { Repositories } from '../../services/data-access/guarded-repositories';

/** The form's content: the two fields as typed. */
export interface PropertyEditInput {
  /** The name as typed; `home-core` cleans and checks it. */
  readonly name: string;
  /** The address as typed; blank clears it (`null` is stored), `home-core` cleans the rest. */
  readonly address: string;
}

/** One save: the Property and its new name and address. */
export interface PropertyEditRequest extends PropertyEditInput {
  readonly propertyId: EntityId;
}

/** The outcome of one save, discriminated by `kind`. */
export type PropertySaveOutcome =
  | { readonly kind: 'saved' }
  /**
   * Name, address or both did not pass `home-core`'s rules; nothing was written. The form marks
   * each field with its issue (null: that field is fine).
   */
  | {
      readonly kind: 'invalid';
      readonly nameIssue: ValidationIssue<'name'> | null;
      readonly addressIssue: ValidationIssue<'address'> | null;
    }
  /** The repository threw; mapped by `repositoryErrorKeys`. */
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * What "Neu laden" found after an uncertain or refused save: the Property already holds the input
 * (`saved`, the earlier try landed), it does not (`not-saved`, so saving again is the step), or the
 * read failed. A deleted Property is `failed` with `EntryDeletedError`: the form says so and keeps
 * the input (#756).
 */
export type PropertyRecheck =
  | { readonly kind: 'saved' }
  | { readonly kind: 'not-saved' }
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * Saves name and address of the Property of `request`. Both fields are always sent: a field that
 * did not change writes nothing, and saving the same values again writes nothing either, so a
 * retry after an uncertain save is always safe. Never throws: a thrown error comes back as
 * `failed`.
 */
export function saveProperty(
  repositories: Pick<Repositories, 'property'>,
  request: PropertyEditRequest,
): PropertySaveOutcome {
  try {
    const result = repositories.property.update(request.propertyId, {
      name: request.name,
      address: request.address,
    });
    return result.ok ? { kind: 'saved' } : invalidOutcome(result.error);
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/**
 * After an uncertain or refused save: reads the Property of `request` and tells whether it already
 * holds the typed name and address, or does not. Never throws: a failed read comes back as
 * `failed`, and so does a deleted Property.
 */
export function recheckProperty(
  repositories: Pick<Repositories, 'property'>,
  request: PropertyEditRequest,
): PropertyRecheck {
  let stored: Property | null;
  try {
    stored = repositories.property.findById(request.propertyId);
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
  if (stored === null) return { kind: 'failed', error: new EntryDeletedError() };
  return holdsInput(stored, request) ? { kind: 'saved' } : { kind: 'not-saved' };
}

/** Name and address as the form shows them: an empty address for none. */
export function propertyEditInput(property: Pick<Property, 'name' | 'address'>): PropertyEditInput {
  return { name: property.name, address: property.address ?? '' };
}

/**
 * The Property `propertyId` as the form would show it now, or null if it is gone or cannot be read.
 * Never throws: the save and "Neu laden" are what explains such an error.
 */
export function readStoredPropertyEdit(
  repositories: Pick<Repositories, 'property'>,
  propertyId: EntityId,
): PropertyEditInput | null {
  try {
    const stored = repositories.property.findById(propertyId);
    return stored === null ? null : propertyEditInput(stored);
  } catch {
    return null;
  }
}

/**
 * Whether `stored` has the name and address of `request`, compared after `home-core`'s own
 * cleaning (`checkPropertyPatch`, the rules `update` stores with): "Haus " typed is "Haus" stored,
 * a blank address is `null`. Input that does not pass the rules was never stored.
 */
function holdsInput(stored: Property, request: PropertyEditRequest): boolean {
  const cleaned = checkPropertyPatch({ name: request.name, address: request.address });
  return (
    cleaned.ok && cleaned.value.name === stored.name && cleaned.value.address === stored.address
  );
}

/** The first issue of each field; `PropertyPatch` has no other field the user does not type. */
function invalidOutcome(error: ValidationError<keyof PropertyPatch>): PropertySaveOutcome {
  return {
    kind: 'invalid',
    nameIssue: error.issues.find(isIssueOf('name')) ?? null,
    addressIssue: error.issues.find(isIssueOf('address')) ?? null,
  };
}

function isIssueOf<F extends keyof PropertyPatch>(field: F) {
  return (issue: ValidationIssue<keyof PropertyPatch>): issue is ValidationIssue<F> =>
    issue.field === field;
}
