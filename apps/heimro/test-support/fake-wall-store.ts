/**
 * A `ready` data access for Jest that can create Walls: `wall.create` stores into memory what the
 * reads of the room detail and of "Wand anlegen" (`room.findById`, `wall.findById`,
 * `wall.listByRoom`) then return. Names are checked with `home-core`'s own rule (`createWall`), so
 * a test sees the same issues the app does; like the repository, it allows two Walls of a Room
 * with the same name. A queued failure is thrown before anything is stored, as a failed write
 * transaction leaves nothing behind; `landThenFail` stores first and then throws, like a `COMMIT`
 * that reported an error but landed. A queued read failure makes the next Wall read
 * (`wall.findById` or `wall.listByRoom`) throw. Every other method is missing, so a test that
 * needs more fails loudly. Outside `__tests__/`, because Jest runs every file there as a test
 * file. Import it from tests only. Synthetic data only.
 */
import {
  createWall,
  DatabaseError,
  type EntityId,
  type Room,
  type Wall,
  type WallInput,
} from '@nordbrise/home-core';

import type { ReadyDataAccess } from '../services/data-access/data-access';
import type { Repositories } from '../services/data-access/guarded-repositories';
import type { QueuedFailure } from './fake-property-store';
import { syntheticWall } from './fake-read-access';

/** One call of `wall.create`, as the fake received it. */
export interface WallCreateCall {
  readonly id: EntityId;
  readonly input: WallInput;
}

/** The fixed clock of the synthetic rows. */
const SYNTHETIC_CLOCK = { now: () => new Date(1_764_000_000_000) };

/** What the store starts with. */
export interface FakeWallStoreData {
  readonly rooms: readonly Room[];
  readonly walls?: readonly Wall[];
}

/** The fake access with what the test inspects and steers. */
export interface FakeWallStore {
  readonly access: ReadyDataAccess;
  /** The stored Walls, in the order they were stored. */
  readonly walls: readonly Wall[];
  readonly createCalls: readonly WallCreateCall[];
  /** Makes the next calls of `wall.create` fail, one entry per call. */
  queueFailure(failure: QueuedFailure): void;
  /** Makes the next Wall reads throw `error`, one entry per read. */
  queueReadFailure(error: unknown): void;
  /** Takes the Room `id` out, as if it had gone to the trash on another screen. */
  removeRoom(id: EntityId): void;
}

/** A store over `data` whose `newId` hands out `01900000-0000-7000-8000-00000000c<n>`. */
export function fakeWallStore(data: FakeWallStoreData): FakeWallStore {
  const rooms = [...data.rooms];
  const walls = [...(data.walls ?? [])];
  const createCalls: WallCreateCall[] = [];
  const failures: QueuedFailure[] = [];
  const readFailures: unknown[] = [];
  let issued = 0;
  const newId = (): EntityId => {
    issued += 1;
    return `01900000-0000-7000-8000-00000000c${issued.toString(16).padStart(3, '0')}`;
  };
  const throwQueuedRead = () => {
    // `length`, not the shifted value: a queued error may be any value, `undefined` included.
    if (readFailures.length > 0) throw readFailures.shift();
  };

  const create: Repositories['wall']['create'] = (id, input) => {
    createCalls.push({ id, input });
    const checked = createWall(input, { clock: SYNTHETIC_CLOCK, newId: () => id });
    if (!checked.ok) return checked;
    const failure = failures.shift();
    if (failure?.kind === 'throw') throw failure.error;
    if (walls.some((wall) => wall.id === id)) {
      throw new DatabaseError({ code: 'entity-exists', entity: 'wall', id });
    }
    if (!rooms.some((room) => room.id === input.roomId)) {
      throw new DatabaseError({ code: 'entity-not-found', entity: 'room', id: input.roomId });
    }
    const wall = syntheticWall(id, input.roomId, checked.value.name);
    walls.push(wall);
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: wall };
  };

  const repositories = {
    room: { findById: (id: EntityId) => rooms.find((room) => room.id === id) ?? null },
    wall: {
      create,
      findById: (id: EntityId) => {
        throwQueuedRead();
        return walls.find((wall) => wall.id === id) ?? null;
      },
      listByRoom: (roomId: EntityId) => {
        throwQueuedRead();
        return walls.filter((wall) => wall.roomId === roomId);
      },
    },
  };
  return {
    // Only the listed methods exist; the cast is the point of a partial fake.
    access: { kind: 'ready', repositories: repositories as unknown as Repositories, newId },
    walls,
    createCalls,
    queueFailure: (failure) => failures.push(failure),
    queueReadFailure: (error) => readFailures.push(error),
    removeRoom: (id) => {
      const index = rooms.findIndex((room) => room.id === id);
      if (index >= 0) rooms.splice(index, 1);
    },
  };
}
