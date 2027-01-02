/**
 * A `ready` data access for Jest that can create, rename and sort Floors: `floor.create`,
 * `floor.update` and `floor.reorder` change in memory what the reads of the overview and the
 * floor screens (`property.list`, `property.findById`, `floor.findById`, `floor.listByProperty`,
 * `room.listByFloor`) then return. Names are checked with `home-core`'s own rule (`createFloor`),
 * so a test sees the same issues the app does; a new Floor goes to the end, and a reorder that
 * does not name every Floor of the Property exactly once is refused with `order-mismatch`, as in
 * `home-core`. A queued failure is thrown before anything is stored, as a failed write
 * transaction leaves nothing behind; `landThenFail` stores first and then throws, like a `COMMIT`
 * that reported an error but landed. A queued read failure makes the next Floor read throw.
 * `trash.countCascade` takes every root for a Floor. Every other method is missing, so a test that
 * needs more fails loudly. Outside `__tests__/`, because Jest runs every file there as a test file.
 * Import it from tests only. Synthetic data only.
 */
import {
  type CascadeRoot,
  createFloor,
  DatabaseError,
  type EntityId,
  type Floor,
  type FloorPatch,
  type NewFloorInput,
  type Property,
  type ValidationIssue,
} from '@nordbrise/home-core';

import type { ReadyDataAccess } from '../services/data-access/data-access';
import type { Repositories } from '../services/data-access/guarded-repositories';
import type { QueuedFailure } from './fake-property-store';
import { syntheticFloor } from './fake-read-access';
import { fakeTrashedRows } from './fake-trashed-rows';

/** One call of `floor.create`, as the fake received it. */
export interface FloorCreateCall {
  readonly id: EntityId;
  readonly input: NewFloorInput;
}

/** One call of `floor.update`, as the fake received it. */
export interface FloorUpdateCall {
  readonly id: EntityId;
  readonly patch: FloorPatch;
}

/** One call of `floor.reorder`, as the fake received it. */
export interface FloorReorderCall {
  readonly propertyId: EntityId;
  readonly floorIds: readonly EntityId[];
}

/** The fixed clock of the synthetic rows. */
const SYNTHETIC_CLOCK = { now: () => new Date(1_764_000_000_000) };

/** `home-core`'s check of a Floor with `name` of `propertyId`, as `createFloor` runs it. */
function checkFloor(id: EntityId, propertyId: EntityId, name: string) {
  return createFloor(
    { propertyId, name, sortOrder: 0 },
    { clock: SYNTHETIC_CLOCK, newId: () => id },
  );
}

function isNameIssue(issue: ValidationIssue): issue is ValidationIssue<'name'> {
  return issue.field === 'name';
}

/** What the store starts with. */
export interface FakeFloorStoreData {
  readonly properties: readonly Property[];
  /** In their stored order. */
  readonly floors?: readonly Floor[];
}

/** The fake access with what the test inspects and steers. */
export interface FakeFloorStore {
  readonly access: ReadyDataAccess;
  /** The stored Floors of every Property, in their stored order. */
  readonly floors: readonly Floor[];
  readonly createCalls: readonly FloorCreateCall[];
  readonly updateCalls: readonly FloorUpdateCall[];
  readonly reorderCalls: readonly FloorReorderCall[];
  /** Makes the next calls of `floor.create`, `floor.update` or `floor.reorder` fail, in order. */
  queueFailure(failure: QueuedFailure): void;
  /** Makes the next calls of `floor.findById` or `floor.listByProperty` throw `error`, in order. */
  queueReadFailure(error: unknown): void;
  /** Adds a Floor at the end, as if it had been created on another screen. */
  addFloor(floor: Floor): void;
  /** Moves the Floor `id` to the trash, as deleting it on another screen would. */
  removeFloor(id: EntityId): void;
  /** Takes the Floor `id` out of the trash again. */
  restoreFloor(id: EntityId): void;
  /** Deletes the Floor `id` in the trash for good. */
  purgeFloor(id: EntityId): void;
  /** Takes the Property `id` out, as if it had gone to the trash on another screen. */
  removeProperty(id: EntityId): void;
}

/** A store over `data` whose `newId` hands out `01900000-0000-7000-8000-00000000d<n>`. */
export function fakeFloorStore(data: FakeFloorStoreData): FakeFloorStore {
  const properties = [...data.properties];
  const floors = [...(data.floors ?? [])];
  const trash = fakeTrashedRows('floor', floors);
  const createCalls: FloorCreateCall[] = [];
  const updateCalls: FloorUpdateCall[] = [];
  const reorderCalls: FloorReorderCall[] = [];
  const failures: QueuedFailure[] = [];
  const readFailures: unknown[] = [];
  let issued = 0;
  const newId = (): EntityId => {
    issued += 1;
    return `01900000-0000-7000-8000-00000000d${issued.toString(16).padStart(3, '0')}`;
  };

  const floorsOf = (propertyId: EntityId) =>
    floors.filter((floor) => floor.propertyId === propertyId);
  const throwQueuedRead = () => {
    // `length`, not the shifted value: a queued error may be any value, `undefined` included.
    if (readFailures.length > 0) throw readFailures.shift();
  };

  const create: Repositories['floor']['create'] = (id, input) => {
    createCalls.push({ id, input });
    const checked = checkFloor(id, input.propertyId, input.name);
    if (!checked.ok) return checked;
    const failure = failures.shift();
    if (failure?.kind === 'throw') throw failure.error;
    if (floors.some((floor) => floor.id === id) || trash.has(id)) {
      throw new DatabaseError({ code: 'entity-exists', entity: 'floor', id });
    }
    if (!properties.some((property) => property.id === input.propertyId)) {
      throw new DatabaseError({
        code: 'entity-not-found',
        entity: 'property',
        id: input.propertyId,
      });
    }
    const floor = syntheticFloor(
      id,
      input.propertyId,
      checked.value.name,
      floorsOf(input.propertyId).length,
    );
    floors.push(floor);
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: floor };
  };

  const update: Repositories['floor']['update'] = (id, patch) => {
    updateCalls.push({ id, patch });
    const index = floors.findIndex((floor) => floor.id === id);
    const stored = floors[index];
    if (stored === undefined) {
      throw trash.goneError(id);
    }
    const checked = checkFloor(id, stored.propertyId, patch.name ?? stored.name);
    if (!checked.ok) {
      return {
        ok: false,
        error: { kind: 'validation', issues: checked.error.issues.filter(isNameIssue) },
      };
    }
    const failure = failures.shift();
    if (failure?.kind === 'throw') throw failure.error;
    const renamed = { ...stored, name: checked.value.name };
    floors[index] = renamed;
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: renamed };
  };

  const reorder: Repositories['floor']['reorder'] = (propertyId, floorIds) => {
    reorderCalls.push({ propertyId, floorIds: [...floorIds] });
    const failure = failures.shift();
    if (failure?.kind === 'throw') throw failure.error;
    const active = floorsOf(propertyId);
    const named = new Set(floorIds);
    const isPermutation =
      named.size === floorIds.length &&
      floorIds.length === active.length &&
      active.every((floor) => named.has(floor.id));
    if (!isPermutation) throw new DatabaseError({ code: 'order-mismatch', entity: 'floor' });
    const reordered = floorIds.map((id, sortOrder) => {
      const floor = active.find((candidate) => candidate.id === id);
      if (floor === undefined) throw new Error('unreachable: checked as a permutation');
      return { ...floor, sortOrder };
    });
    const others = floors.filter((floor) => floor.propertyId !== propertyId);
    floors.splice(0, floors.length, ...others, ...reordered);
    if (failure?.kind === 'landThenFail') throw failure.error;
    return reordered;
  };

  const repositories = {
    property: {
      list: () => [...properties],
      findById: (id: EntityId) => properties.find((property) => property.id === id) ?? null,
    },
    floor: {
      create,
      update,
      reorder,
      findById: (id: EntityId) => {
        throwQueuedRead();
        return floors.find((floor) => floor.id === id) ?? null;
      },
      listByProperty: (propertyId: EntityId) => {
        throwQueuedRead();
        return floorsOf(propertyId);
      },
    },
    room: { listByFloor: () => [] },
    trash: { countCascade: ({ id }: CascadeRoot) => trash.countCascade(id) },
  };
  return {
    // Only the listed methods exist; the cast is the point of a partial fake.
    access: { kind: 'ready', repositories: repositories as unknown as Repositories, newId },
    floors,
    createCalls,
    updateCalls,
    reorderCalls,
    queueFailure: (failure) => failures.push(failure),
    queueReadFailure: (error) => readFailures.push(error),
    addFloor: (floor) => floors.push(floor),
    removeFloor: trash.remove,
    restoreFloor: trash.restore,
    purgeFloor: trash.purge,
    removeProperty: (id) => {
      const index = properties.findIndex((property) => property.id === id);
      if (index >= 0) properties.splice(index, 1);
    },
  };
}
