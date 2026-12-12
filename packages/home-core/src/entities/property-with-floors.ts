import type { EntityId } from '../sync';
import type { Floor, FloorFields } from './floor';
import {
  checkPropertyInput,
  type Property,
  type PropertyFields,
  type PropertyInput,
} from './property';
import { checkName, type Result, type ValidationIssue } from './validation';

/** One Floor of a new Property, e.g. one of a template's (spec → "Core flows" → Onboarding). */
export interface NewPropertyFloor {
  /**
   * A lowercase UUID v7 (ADR-0007) from the caller's `IdGenerator`, created before the first try
   * and passed again on a retry, like the Property's.
   */
  id: EntityId;
  /** The caller's name, e.g. "Keller"; checked with the rules of `createFloor`. */
  name: string;
}

/** What `PropertyRepository.createWithFloors` needs. */
export interface PropertyWithFloorsInput {
  property: PropertyInput;
  /** The Floors in their order, the first one at the bottom; may be empty. */
  floors: readonly NewPropertyFloor[];
}

/** What `PropertyRepository.createWithFloors` stored. */
export interface PropertyWithFloors {
  property: Property;
  /** In the order of the input; the Floor at index `i` has `sortOrder` `i`. */
  floors: readonly Floor[];
}

/** The invalid fields of one Floor of a `PropertyWithFloorsInput`. */
export interface FloorIssues {
  /** The Floor's index in `PropertyWithFloorsInput.floors`. */
  readonly index: number;
  /** Never empty. */
  readonly issues: readonly ValidationIssue<'name'>[];
}

/**
 * Why a Property with its Floors could not be created: every invalid field of the Property and of
 * each Floor at once, so a form can mark them all. At least one of `property` and `floors` is not
 * empty.
 */
export interface PropertyWithFloorsValidationError {
  readonly kind: 'validation';
  /** The invalid fields of the Property, in field order; empty if they all passed. */
  readonly property: readonly ValidationIssue<keyof PropertyInput>[];
  /** Each Floor with an invalid field, by ascending index; empty if every Floor passed. */
  readonly floors: readonly FloorIssues[];
}

/** The rows `checkPropertyWithFloorsInput` returns, ready for the write helpers. */
export interface PropertyWithFloorsFields {
  readonly property: PropertyFields;
  /** Each with its ID, in input order; `sortOrder` is the index. */
  readonly floors: readonly (FloorFields & { readonly id: EntityId })[];
}

/**
 * Checks a new Property and its Floors with the rules of `createProperty` and `createFloor`, and
 * returns them cleaned, each Floor below `propertyId` with its index as `sortOrder`. On failure it
 * reports every invalid field, the Floors' by index. The IDs are passed on unchecked: they are
 * no user input, and the repository refuses unusable ones (programmer errors) itself.
 */
export function checkPropertyWithFloorsInput(
  propertyId: EntityId,
  input: PropertyWithFloorsInput,
): Result<PropertyWithFloorsFields, PropertyWithFloorsValidationError> {
  const property = checkPropertyInput(input.property);
  const floors: (FloorFields & { readonly id: EntityId })[] = [];
  const floorIssues: FloorIssues[] = [];
  input.floors.forEach((floor, index) => {
    // The rule of `Floor.name` (`checkFloorInput`); the parent ID and the order are set here.
    const name = checkName('name', floor.name);
    if (name.ok) floors.push({ id: floor.id, propertyId, name: name.value, sortOrder: index });
    else floorIssues.push({ index, issues: [name.error] });
  });

  if (!property.ok || floorIssues.length > 0) {
    const propertyIssues = property.ok ? [] : property.error.issues;
    return {
      ok: false,
      error: { kind: 'validation', property: propertyIssues, floors: floorIssues },
    };
  }
  return { ok: true, value: { property: property.value, floors } };
}
