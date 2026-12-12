/**
 * Creating the Property of the onboarding with the floors of its template (spec "Core flows" →
 * Onboarding, step 2; A-F1-1). Pure over the Property repository, so the form only keeps its
 * inputs and shows the outcome. Everything is written by `createWithFloors` in one transaction:
 * the Property with all its floors, or nothing.
 */
import type {
  EntityId,
  IdGenerator,
  PropertyWithFloorsInput,
  PropertyWithFloorsValidationError,
  ValidationIssue,
} from '@nordbrise/home-core';

import type { Repositories } from '../../services/data-access/guarded-repositories';

/**
 * The IDs of one new Property and its floors (UUID v7, ADR-0007). Created before the first try and
 * kept for every retry of the same form, so a try that landed although it reported an error
 * (a failed `COMMIT`) is answered with `entity-exists` instead of creating a second Property.
 */
export interface NewPropertyIds {
  readonly propertyId: EntityId;
  /** At least one per floor of the last try; extra ones stay for a template with more floors. */
  readonly floorIds: readonly EntityId[];
}

/** What one try needs: the IDs of the earlier tries, the typed name and the floor names. */
export interface NewPropertyRequest {
  /** The IDs of the form's earlier tries; null before the first. */
  readonly previousIds: NewPropertyIds | null;
  /** The name as typed; `home-core` cleans and checks it. */
  readonly name: string;
  /** The template's floor names, already translated, bottom first. */
  readonly floorNames: readonly string[];
}

/** A plan of one try: the IDs to keep for the next try, and what to pass to `createWithFloors`. */
export interface NewPropertyPlan {
  readonly ids: NewPropertyIds;
  readonly input: PropertyWithFloorsInput;
}

/**
 * Plans one try: reuses the IDs of the earlier tries and creates only those still missing, one
 * per floor beyond the earlier ones.
 */
export function planNewProperty(request: NewPropertyRequest, newId: IdGenerator): NewPropertyPlan {
  const previousFloorIds = request.previousIds?.floorIds ?? [];
  const propertyId = request.previousIds?.propertyId ?? newId();
  const floors = request.floorNames.map((floorName, index) => ({
    id: previousFloorIds[index] ?? newId(),
    name: floorName,
  }));
  const floorIds = [...floors.map((floor) => floor.id), ...previousFloorIds.slice(floors.length)];
  return {
    ids: { propertyId, floorIds },
    input: { property: { name: request.name }, floors },
  };
}

/** The outcome of one try, discriminated by `kind`. */
export type CreatePropertyOutcome =
  | { readonly kind: 'created' }
  /** The name did not pass `home-core`'s rule; nothing was written. The form marks the field. */
  | { readonly kind: 'invalid-name'; readonly issue: ValidationIssue<'name'> }
  /** A repository threw, or a template floor name was refused; mapped by `repositoryErrorKeys`. */
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * A template floor name, or a Property field the form never fills, did not pass `home-core`'s
 * rules. A programming error (the names come from `de.ts`); the form shows the general message.
 */
export class TemplateInputRejectedError extends Error {
  override readonly name = 'TemplateInputRejectedError';
  readonly code = 'templateInputRejected';

  constructor() {
    super('home-core refused a value of the onboarding template that the user did not type');
  }
}

/**
 * Creates the Property of `plan` with its floors through `createWithFloors`: one transaction, all
 * or nothing. Never throws: a thrown error comes back as `failed`.
 */
export function createPropertyWithTemplate(
  repositories: Pick<Repositories, 'property'>,
  plan: NewPropertyPlan,
): CreatePropertyOutcome {
  try {
    const result = repositories.property.createWithFloors(plan.ids.propertyId, plan.input);
    if (result.ok) return { kind: 'created' };
    return validationOutcome(result.error);
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/** Only the name is typed by the user; any other refused field is a programming error. */
function validationOutcome(error: PropertyWithFloorsValidationError): CreatePropertyOutcome {
  const [nameIssue] = error.property.filter(
    (issue): issue is ValidationIssue<'name'> => issue.field === 'name',
  );
  const onlyTheName = error.floors.length === 0 && error.property.length === 1;
  if (nameIssue !== undefined && onlyTheName) return { kind: 'invalid-name', issue: nameIssue };
  return { kind: 'failed', error: new TemplateInputRejectedError() };
}
