import { describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  type PropertyWithFloorsValidationError,
  type Result,
} from '@nordbrise/home-core';

import {
  createPropertyWithTemplate,
  planNewProperty,
  TemplateInputRejectedError,
  type NewPropertyPlan,
} from '../../../features/onboarding/create-property';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import { fakePropertyStore } from '../../../test-support/fake-property-store';

/** An ID generator that hands out `id-1`, `id-2`, … and counts its calls. */
function countingIds() {
  let issued = 0;
  return jest.fn(() => {
    issued += 1;
    return `id-${issued}`;
  });
}

const HOUSE_FLOORS = ['Keller', 'Erdgeschoss', 'Obergeschoss', 'Dachgeschoss'];

describe('planNewProperty', () => {
  it('creates one ID for the property and one per floor before the first try', () => {
    const newId = countingIds();

    const plan = planNewProperty(
      { previousIds: null, name: 'Haus Muster', floorNames: HOUSE_FLOORS },
      newId,
    );

    expect(plan.ids).toEqual({ propertyId: 'id-1', floorIds: ['id-2', 'id-3', 'id-4', 'id-5'] });
    expect(plan.input).toEqual({
      property: { name: 'Haus Muster' },
      floors: [
        { id: 'id-2', name: 'Keller' },
        { id: 'id-3', name: 'Erdgeschoss' },
        { id: 'id-4', name: 'Obergeschoss' },
        { id: 'id-5', name: 'Dachgeschoss' },
      ],
    });
  });

  it('reuses every ID on a retry, so a landed first try is not saved twice', () => {
    const newId = countingIds();
    const first = planNewProperty(
      { previousIds: null, name: 'Haus', floorNames: HOUSE_FLOORS },
      newId,
    );

    const retry = planNewProperty(
      { previousIds: first.ids, name: 'Haus Muster', floorNames: HOUSE_FLOORS },
      newId,
    );

    expect(retry.ids).toEqual(first.ids);
    expect(retry.input.property).toEqual({ name: 'Haus Muster' });
    expect(newId).toHaveBeenCalledTimes(5);
  });

  it('keeps the property ID and the spare floor IDs when the template gets fewer floors', () => {
    const newId = countingIds();
    const house = planNewProperty(
      { previousIds: null, name: 'Haus', floorNames: HOUSE_FLOORS },
      newId,
    );

    const apartment = planNewProperty(
      { previousIds: house.ids, name: 'Haus', floorNames: ['Wohnung'] },
      newId,
    );
    const emptyTemplate = planNewProperty(
      { previousIds: apartment.ids, name: 'Haus', floorNames: [] },
      newId,
    );

    expect(apartment.input.floors).toEqual([{ id: 'id-2', name: 'Wohnung' }]);
    expect(apartment.ids).toEqual(house.ids);
    expect(emptyTemplate.input.floors).toEqual([]);
    expect(emptyTemplate.ids).toEqual(house.ids);
    expect(newId).toHaveBeenCalledTimes(5);
  });

  it('creates only the floor IDs still missing when the template gets more floors', () => {
    const newId = countingIds();
    const apartment = planNewProperty(
      { previousIds: null, name: 'Haus', floorNames: ['Wohnung'] },
      newId,
    );

    const house = planNewProperty(
      { previousIds: apartment.ids, name: 'Haus', floorNames: HOUSE_FLOORS },
      newId,
    );

    expect(house.ids).toEqual({ propertyId: 'id-1', floorIds: ['id-2', 'id-3', 'id-4', 'id-5'] });
  });
});

/** A plan with fixed IDs for the outcome tests. */
const plan: NewPropertyPlan = planNewProperty(
  { previousIds: null, name: 'Haus Muster', floorNames: HOUSE_FLOORS },
  countingIds(),
);

/** Repositories whose `createWithFloors` returns `result`. */
function returning(
  result: Result<never, PropertyWithFloorsValidationError>,
): Pick<Repositories, 'property'> {
  const createWithFloors = jest.fn(() => result);
  return { property: { createWithFloors } as unknown as Repositories['property'] };
}

describe('createPropertyWithTemplate', () => {
  it('stores the property with the four floors of the detached house, in order (A-F1-1)', () => {
    const store = fakePropertyStore();

    const outcome = createPropertyWithTemplate(store.access.repositories, plan);

    expect(outcome).toEqual({ kind: 'created' });
    expect(store.calls).toEqual([{ id: plan.ids.propertyId, input: plan.input }]);
    expect(store.properties.map((property) => property.name)).toEqual(['Haus Muster']);
    expect(store.floors.map((floor) => [floor.name, floor.sortOrder])).toEqual([
      ['Keller', 0],
      ['Erdgeschoss', 1],
      ['Obergeschoss', 2],
      ['Dachgeschoss', 3],
    ]);
  });

  it('reports an invalid name with its issue, and nothing is stored', () => {
    const store = fakePropertyStore();
    const blank = planNewProperty(
      { previousIds: null, name: '   ', floorNames: HOUSE_FLOORS },
      countingIds(),
    );

    const outcome = createPropertyWithTemplate(store.access.repositories, blank);

    expect(outcome).toEqual({ kind: 'invalid-name', issue: { field: 'name', code: 'required' } });
    expect(store.properties).toEqual([]);
  });

  it('returns what the repository threw as failed, and never throws', () => {
    const store = fakePropertyStore();
    const writeFailed = new DatabaseError({
      code: 'write-failed',
      step: 'statement',
      reason: 'error',
      entity: 'floor',
    });
    store.queueFailure({ kind: 'throw', error: writeFailed });

    const outcome = createPropertyWithTemplate(store.access.repositories, plan);

    expect(outcome).toEqual({ kind: 'failed', error: writeFailed });
    expect(store.properties).toEqual([]);
  });

  it('turns a refused template floor name into a programming error, not a field issue', () => {
    const repositories = returning({
      ok: false,
      error: {
        kind: 'validation',
        property: [],
        floors: [{ index: 1, issues: [{ field: 'name', code: 'required' }] }],
      },
    });

    const outcome = createPropertyWithTemplate(repositories, plan);

    expect(outcome.kind).toBe('failed');
    expect(outcome.kind === 'failed' && outcome.error).toBeInstanceOf(TemplateInputRejectedError);
  });

  it('turns a refused field the form never fills into a programming error', () => {
    const repositories = returning({
      ok: false,
      error: {
        kind: 'validation',
        property: [{ field: 'address', code: 'tooLong', max: 200, actual: 201 }],
        floors: [],
      },
    });

    const outcome = createPropertyWithTemplate(repositories, plan);

    expect(outcome.kind === 'failed' && outcome.error).toBeInstanceOf(TemplateInputRejectedError);
  });

  it('treats a name issue together with a refused floor as a programming error', () => {
    const repositories = returning({
      ok: false,
      error: {
        kind: 'validation',
        property: [{ field: 'name', code: 'required' }],
        floors: [{ index: 0, issues: [{ field: 'name', code: 'required' }] }],
      },
    });

    const outcome = createPropertyWithTemplate(repositories, plan);

    expect(outcome.kind === 'failed' && outcome.error).toBeInstanceOf(TemplateInputRejectedError);
  });
});

describe('TemplateInputRejectedError', () => {
  it('carries a code and no user input', () => {
    const error = new TemplateInputRejectedError();

    expect(error.name).toBe('TemplateInputRejectedError');
    expect(error.code).toBe('templateInputRejected');
  });
});
