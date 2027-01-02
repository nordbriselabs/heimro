/**
 * A `ready` data access for Jest that can create and rename Rooms: `room.create` and `room.update`
 * store into memory what the reads of the overview, the room detail and the room screens
 * (`property.list`, `floor.listByProperty`, `floor.findById`, `room.findById`,
 * `room.listByFloor`) then return. Names are checked with `home-core`'s own rule (`createRoom`),
 * so a test sees the same issues the app does. A queued
 * failure is thrown before anything is stored, as a failed write transaction leaves nothing
 * behind; `landThenFail` stores first and then throws, like a `COMMIT` that reported an error but
 * landed. A queued read failure makes the next `room.findById` throw. `trash.countCascade` takes
 * every root for a Room. Every other method is missing, so a test that needs more fails loudly.
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests
 * only. Synthetic data only.
 */
import {
  type CascadeRoot,
  createRoom,
  DatabaseError,
  type EntityId,
  type Floor,
  type NewRoomInput,
  type Property,
  type Room,
  type RoomPatch,
  type ValidationIssue,
} from '@nordbrise/home-core';

import type { ReadyDataAccess } from '../services/data-access/data-access';
import type { Repositories } from '../services/data-access/guarded-repositories';
import type { QueuedFailure } from './fake-property-store';
import { syntheticRoom } from './fake-read-access';
import { fakeTrashedRows } from './fake-trashed-rows';

/** One call of `room.create`, as the fake received it. */
export interface RoomCreateCall {
  readonly id: EntityId;
  readonly input: NewRoomInput;
}

/** One call of `room.update`, as the fake received it. */
export interface RoomUpdateCall {
  readonly id: EntityId;
  readonly patch: RoomPatch;
}

/** The fixed clock of the synthetic rows. */
const SYNTHETIC_CLOCK = { now: () => new Date(1_764_000_000_000) };

/** `home-core`'s check of a Room with `name` on `floorId`, as `createRoom` runs it. */
function checkRoom(id: EntityId, floorId: EntityId, name: string) {
  return createRoom({ floorId, name, sortOrder: 0 }, { clock: SYNTHETIC_CLOCK, newId: () => id });
}

function isNameIssue(issue: ValidationIssue): issue is ValidationIssue<'name'> {
  return issue.field === 'name';
}

/** What the store starts with. */
export interface FakeRoomStoreData {
  readonly properties: readonly Property[];
  readonly floors: readonly Floor[];
  readonly rooms?: readonly Room[];
}

/** The fake access with what the test inspects and steers. */
export interface FakeRoomStore {
  readonly access: ReadyDataAccess;
  /** The stored Rooms, in the order they were stored. */
  readonly rooms: readonly Room[];
  readonly createCalls: readonly RoomCreateCall[];
  readonly updateCalls: readonly RoomUpdateCall[];
  /** Makes the next calls of `room.create` or `room.update` fail, one entry per call. */
  queueFailure(failure: QueuedFailure): void;
  /** Makes the next calls of `room.findById` throw `error`, one entry per call. */
  queueReadFailure(error: unknown): void;
  /** Moves the Room `id` to the trash, as deleting it on another screen would. */
  removeRoom(id: EntityId): void;
  /** Takes the Room `id` out of the trash again. */
  restoreRoom(id: EntityId): void;
  /** Deletes the Room `id` in the trash for good. */
  purgeRoom(id: EntityId): void;
  /** Takes the Floor `id` out, as if it had gone to the trash on another screen. */
  removeFloor(id: EntityId): void;
}

/** A store over `data` whose `newId` hands out `01900000-0000-7000-8000-00000000e<n>`. */
export function fakeRoomStore(data: FakeRoomStoreData): FakeRoomStore {
  const floors = [...data.floors];
  const rooms = [...(data.rooms ?? [])];
  const trash = fakeTrashedRows('room', rooms);
  const createCalls: RoomCreateCall[] = [];
  const updateCalls: RoomUpdateCall[] = [];
  const failures: QueuedFailure[] = [];
  const readFailures: unknown[] = [];
  let issued = 0;
  const newId = (): EntityId => {
    issued += 1;
    return `01900000-0000-7000-8000-00000000e${issued.toString(16).padStart(3, '0')}`;
  };

  const findRoom = (id: EntityId): Room | null => rooms.find((room) => room.id === id) ?? null;

  const create: Repositories['room']['create'] = (id, input) => {
    createCalls.push({ id, input });
    const checked = checkRoom(id, input.floorId, input.name);
    if (!checked.ok) return checked;
    const failure = failures.shift();
    if (failure?.kind === 'throw') throw failure.error;
    if (findRoom(id) !== null || trash.has(id))
      throw new DatabaseError({ code: 'entity-exists', entity: 'room', id });
    if (!floors.some((floor) => floor.id === input.floorId)) {
      throw new DatabaseError({ code: 'entity-not-found', entity: 'floor', id: input.floorId });
    }
    const room = syntheticRoom(id, checked.value.name, input.floorId);
    rooms.push(room);
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: room };
  };

  const update: Repositories['room']['update'] = (id, patch) => {
    updateCalls.push({ id, patch });
    const index = rooms.findIndex((room) => room.id === id);
    const stored = rooms[index];
    if (stored === undefined) {
      throw trash.goneError(id);
    }
    const checked = checkRoom(id, stored.floorId, patch.name ?? stored.name);
    if (!checked.ok) {
      return {
        ok: false,
        error: { kind: 'validation', issues: checked.error.issues.filter(isNameIssue) },
      };
    }
    const failure = failures.shift();
    if (failure?.kind === 'throw') throw failure.error;
    const renamed = { ...stored, name: checked.value.name };
    rooms[index] = renamed;
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: renamed };
  };

  const repositories = {
    property: { list: () => [...data.properties] },
    floor: {
      findById: (id: EntityId) => floors.find((floor) => floor.id === id) ?? null,
      listByProperty: (propertyId: EntityId) =>
        floors.filter((floor) => floor.propertyId === propertyId),
    },
    room: {
      create,
      update,
      findById: (id: EntityId) => {
        // `length`, not the shifted value: a queued error may be any value, `undefined` included.
        if (readFailures.length > 0) throw readFailures.shift();
        return findRoom(id);
      },
      listByFloor: (floorId: EntityId) => rooms.filter((room) => room.floorId === floorId),
    },
    trash: { countCascade: ({ id }: CascadeRoot) => trash.countCascade(id) },
  };
  return {
    // Only the listed methods exist; the cast is the point of a partial fake.
    access: { kind: 'ready', repositories: repositories as unknown as Repositories, newId },
    rooms,
    createCalls,
    updateCalls,
    queueFailure: (failure) => failures.push(failure),
    queueReadFailure: (error) => readFailures.push(error),
    removeRoom: trash.remove,
    restoreRoom: trash.restore,
    purgeRoom: trash.purge,
    removeFloor: (id) => {
      const index = floors.findIndex((floor) => floor.id === id);
      if (index >= 0) floors.splice(index, 1);
    },
  };
}
