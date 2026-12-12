/**
 * A `ready` data access for Jest whose Property repository can be edited: `property.update`
 * changes the stored Property in memory, which `property.list` and `property.findById` then read,
 * like the real repository does in one transaction (all or nothing). The fields are checked and
 * cleaned with `home-core`'s own rules (`createProperty`), so a test sees the same issues and the
 * same stored values the app does – a blank address becomes `null`. A queued failure is thrown
 * before anything is stored, as a failed write transaction leaves nothing behind; `landThenFail`
 * stores first and then throws, like a `COMMIT` that reported an error but landed. A queued read
 * failure makes the next `property.findById` throw. Floors and rooms are read from fixed lists for
 * the overview. Every other method is missing, so a test that needs more fails loudly. Outside
 * `__tests__/`, because Jest runs every file there as a test file. Import it from tests only.
 * Synthetic data only.
 */
import {
  createProperty,
  DatabaseError,
  type EntityId,
  type Floor,
  type Property,
  type PropertyPatch,
  type Room,
} from '@nordbrise/home-core';

import type { ReadyDataAccess } from '../services/data-access/data-access';
import type { Repositories } from '../services/data-access/guarded-repositories';
import type { QueuedFailure } from './fake-property-store';

/** One call of `property.update`, as the fake received it. */
export interface UpdateCall {
  readonly id: EntityId;
  readonly patch: PropertyPatch;
}

/** What the store starts with. */
export interface FakePropertyEditData {
  readonly properties: readonly Property[];
  readonly floors?: readonly Floor[];
  readonly rooms?: readonly Room[];
}

/** The fake access with what the test inspects and steers. */
export interface FakePropertyEditStore {
  readonly access: ReadyDataAccess;
  /** Every call of `property.update`, in order. */
  readonly calls: readonly UpdateCall[];
  /** The active Properties as stored now. */
  readonly properties: () => readonly Property[];
  /** How many calls of `property.update` changed a stored value. */
  readonly writes: () => number;
  /** Makes the next calls of `property.update` fail, one entry per call. */
  queueFailure(failure: QueuedFailure): void;
  /** Makes the next calls of `property.findById` throw `error`, one entry per call. */
  queueReadFailure(error: unknown): void;
  /** Moves the Property to the trash, as deleting it on another screen would. */
  trash(id: EntityId): void;
}

/** The fixed clock of the checks. */
const SYNTHETIC_CLOCK = { now: () => new Date(1_764_000_000_000) };

/** A store over `data`; `newId` throws, as editing creates no entity. */
export function fakePropertyEditStore(data: FakePropertyEditData): FakePropertyEditStore {
  let stored: Property[] = [...data.properties];
  const calls: UpdateCall[] = [];
  const failures: QueuedFailure[] = [];
  const readFailures: unknown[] = [];
  let writes = 0;

  const findById = (id: EntityId): Property | null => {
    // `length`, not the shifted value: a queued error may be any value, `undefined` included.
    if (readFailures.length > 0) throw readFailures.shift();
    return stored.find((property) => property.id === id) ?? null;
  };

  const update: Repositories['property']['update'] = (id, patch) => {
    calls.push({ id, patch });
    const current = stored.find((property) => property.id === id);
    if (current === undefined) {
      throw new DatabaseError({ code: 'entity-not-found', entity: 'property', id });
    }
    const checked = createProperty(
      {
        name: patch.name ?? current.name,
        address: patch.address === undefined ? current.address : patch.address,
      },
      { clock: SYNTHETIC_CLOCK, newId: () => id },
    );
    if (!checked.ok) return { ok: false, error: checked.error };
    const failure = failures.shift();
    if (failure?.kind === 'throw') throw failure.error;
    const next = { ...current, name: checked.value.name, address: checked.value.address };
    if (next.name !== current.name || next.address !== current.address) {
      writes += 1;
      stored = stored.map((property) => (property.id === id ? next : property));
    }
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: next };
  };

  const repositories = {
    property: { list: () => [...stored], findById, update },
    floor: {
      listByProperty: (propertyId: EntityId) =>
        (data.floors ?? []).filter((floor) => floor.propertyId === propertyId),
    },
    room: {
      listByFloor: (floorId: EntityId) =>
        (data.rooms ?? []).filter((room) => room.floorId === floorId),
    },
  };
  const notFaked = (): never => {
    throw new Error('not faked: editing a property creates no entity');
  };
  return {
    // Only the listed methods exist; the cast is the point of a partial fake.
    access: {
      kind: 'ready',
      repositories: repositories as unknown as Repositories,
      newId: notFaked,
    },
    calls,
    properties: () => [...stored],
    writes: () => writes,
    queueFailure: (failure) => failures.push(failure),
    queueReadFailure: (error) => readFailures.push(error),
    trash: (id) => {
      stored = stored.filter((property) => property.id !== id);
    },
  };
}
