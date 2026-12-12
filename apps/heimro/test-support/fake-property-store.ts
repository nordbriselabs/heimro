/**
 * A `ready` data access for Jest that can create a Property with its floors, for the onboarding:
 * `property.createWithFloors` stores into memory what `property.list`, `floor.listByProperty` and
 * `room.listByFloor` then read, like the real repository does in one transaction (all or
 * nothing). The name is checked with `home-core`'s own rule (`createProperty`), so a test sees the
 * same issues the app does. A queued failure is thrown before anything is stored, as a failed
 * write transaction leaves nothing behind; `landThenFail` stores first and then throws, like a
 * `COMMIT` that reported an error but landed. A queued read failure makes the next
 * `property.list` throw, as a failed read of the overview does. Every other method is missing, so a test that needs
 * more fails loudly. Outside `__tests__/`, because Jest runs every file there as a test file.
 * Import it from tests only. Synthetic data only.
 */
import {
  createProperty,
  DatabaseError,
  type EntityId,
  type Floor,
  type Property,
  type PropertyWithFloorsInput,
} from '@nordbrise/home-core';

import type { ReadyDataAccess } from '../services/data-access/data-access';
import type { Repositories } from '../services/data-access/guarded-repositories';
import { syntheticFloor, syntheticProperty } from './fake-read-access';

/** One call of `createWithFloors`, as the fake received it. */
export interface CreateWithFloorsCall {
  readonly id: EntityId;
  readonly input: PropertyWithFloorsInput;
}

/** What the next call of `createWithFloors` does instead of only storing. */
export type QueuedFailure =
  | { readonly kind: 'throw'; readonly error: unknown }
  | { readonly kind: 'landThenFail'; readonly error: unknown };

/** The fake access with what the test inspects and steers. */
export interface FakePropertyStore {
  readonly access: ReadyDataAccess;
  /** Every call of `createWithFloors`, in order. */
  readonly calls: readonly CreateWithFloorsCall[];
  readonly properties: readonly Property[];
  readonly floors: readonly Floor[];
  /** Makes the next calls of `createWithFloors` fail, one entry per call. */
  queueFailure(failure: QueuedFailure): void;
  /** Makes the next calls of `property.list` throw `error`, one entry per call. */
  queueReadFailure(error: unknown): void;
}

/** The fixed clock of the synthetic rows. */
const SYNTHETIC_CLOCK = { now: () => new Date(1_764_000_000_000) };

/** A store without data whose `newId` hands out `01900000-0000-7000-8000-<n>`, counting up. */
export function fakePropertyStore(): FakePropertyStore {
  const calls: CreateWithFloorsCall[] = [];
  const properties: Property[] = [];
  const floors: Floor[] = [];
  const failures: QueuedFailure[] = [];
  const readFailures: unknown[] = [];
  let issued = 0;
  const newId = (): EntityId => {
    issued += 1;
    return `01900000-0000-7000-8000-${issued.toString(16).padStart(12, '0')}`;
  };

  const store = (id: EntityId, input: PropertyWithFloorsInput) => {
    const property = syntheticProperty(id, input.property.name.trim());
    const stored = input.floors.map((floor, index) =>
      syntheticFloor(floor.id, id, floor.name, index),
    );
    properties.push(property);
    floors.push(...stored);
    return { property, floors: stored };
  };

  const createWithFloors: Repositories['property']['createWithFloors'] = (id, input) => {
    calls.push({ id, input });
    const checked = createProperty(input.property, { clock: SYNTHETIC_CLOCK, newId: () => id });
    if (!checked.ok) {
      return {
        ok: false,
        error: { kind: 'validation', property: checked.error.issues, floors: [] },
      };
    }
    const failure = failures.shift();
    if (failure?.kind === 'throw') throw failure.error;
    if (properties.some((property) => property.id === id)) {
      throw new DatabaseError({ code: 'entity-exists', entity: 'property', id });
    }
    const stored = store(id, input);
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: stored };
  };

  const list = (): Property[] => {
    // `length`, not the shifted value: a queued error may be any value, `undefined` included.
    if (readFailures.length > 0) throw readFailures.shift();
    return [...properties];
  };

  const repositories = {
    property: { list, createWithFloors },
    floor: {
      listByProperty: (propertyId: EntityId) =>
        floors.filter((floor) => floor.propertyId === propertyId),
    },
    room: { listByFloor: () => [] },
  };
  return {
    // Only the listed methods exist; the cast is the point of a partial fake.
    access: { kind: 'ready', repositories: repositories as unknown as Repositories, newId },
    calls,
    properties,
    floors,
    queueFailure: (failure) => failures.push(failure),
    queueReadFailure: (error) => readFailures.push(error),
  };
}
