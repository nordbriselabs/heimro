/**
 * A `ready` data access for Jest that can create and rename Walls: `wall.create` and
 * `wall.update` store into memory what the reads of the room detail and of "Wand anlegen"
 * (`room.findById`, `wall.findById`, `wall.listByRoom`) then return, and
 * `photo.listWallSummariesByRoom` summarizes the Photos it was given, as home-core does.
 * Names are checked with `home-core`'s own rules (`createWall`, `checkWallPatch`), so a test sees
 * the same issues the app does; like the repository, it allows two Walls of a Room with the same
 * name. A queued failure is thrown before anything is stored, as a failed write transaction leaves
 * nothing behind; `landThenFail` stores first and then throws, like a `COMMIT`
 * that reported an error but landed. A queued read failure makes the next Wall read
 * (`wall.findById` or `wall.listByRoom`) throw. For the room detail, every Floor is there and no Room
 * has documents or devices. Every other method is missing, so a test that needs more fails loudly.
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests only.
 * Synthetic data only.
 */
import {
  checkWallPatch,
  createWall,
  DatabaseError,
  type EntityId,
  type Photo,
  type Room,
  type Wall,
  type WallInput,
  type WallPatch,
  type WallPhotoSummary,
} from '@nordbrise/home-core';

import type { ReadyDataAccess } from '../services/data-access/data-access';
import type { Repositories } from '../services/data-access/guarded-repositories';
import type { QueuedFailure } from './fake-property-store';
import { syntheticFloor, syntheticWall } from './fake-read-access';
import { fakeTrashedRows } from './fake-trashed-rows';

/** One call of `wall.create`, as the fake received it. */
export interface WallCreateCall {
  readonly id: EntityId;
  readonly input: WallInput;
}

/** One call of `wall.update`, as the fake received it; the fake changes the name only. */
export interface WallUpdateCall {
  readonly id: EntityId;
  readonly patch: WallPatch;
}

/** The fixed clock of the synthetic rows. */
const SYNTHETIC_CLOCK = { now: () => new Date(1_764_000_000_000) };

/** What the store starts with. */
export interface FakeWallStoreData {
  readonly rooms: readonly Room[];
  readonly walls?: readonly Wall[];
  /** Active Photos, whatever their order; `photo.listWallSummariesByRoom` summarizes them. */
  readonly photos?: readonly Photo[];
}

/**
 * An active synthetic wall photo of `wallId` in `roomId`, stored under `photo/<id>.jpg`, taken at
 * `takenAt`. Synthetic data only: no real file behind it.
 */
export function syntheticWallPhoto(
  id: EntityId,
  roomId: EntityId,
  wallId: EntityId,
  takenAt = SYNTHETIC_CLOCK.now().getTime(),
): Photo {
  return {
    id,
    propertyId: '01900000-0000-7000-8000-0000000000a1',
    roomId,
    wallId,
    filePath: `photo/${id}.jpg`,
    widthPx: 2048,
    heightPx: 1536,
    stage: 'shell',
    takenAt,
    note: null,
    createdAt: SYNTHETIC_CLOCK.now().getTime(),
    updatedAt: SYNTHETIC_CLOCK.now().getTime(),
    deletedAt: null,
  };
}

/**
 * What `PhotoRepository.listWallSummariesByRoom` returns for `photos`: per Wall of `roomId` the
 * count and the newest by `takenAt`, then `createdAt`, then `id`, ordered by Wall ID.
 */
function wallSummaries(photos: readonly Photo[], roomId: EntityId): WallPhotoSummary[] {
  const byWall = new Map<EntityId, Photo[]>();
  for (const photo of photos) {
    if (photo.roomId !== roomId || photo.wallId === null) continue;
    byWall.set(photo.wallId, [...(byWall.get(photo.wallId) ?? []), photo]);
  }
  const newer = (left: Photo, right: Photo): boolean =>
    left.takenAt !== right.takenAt
      ? left.takenAt > right.takenAt
      : left.createdAt !== right.createdAt
        ? left.createdAt > right.createdAt
        : left.id > right.id;
  return [...byWall.entries()]
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([wallId, wallPhotos]) => ({
      wallId,
      photoCount: wallPhotos.length,
      newestPhoto: wallPhotos.reduce((newest, photo) => (newer(photo, newest) ? photo : newest)),
    }));
}

/** The fake access with what the test inspects and steers. */
export interface FakeWallStore {
  readonly access: ReadyDataAccess;
  /** The stored Walls, in the order they were stored. */
  readonly walls: readonly Wall[];
  readonly createCalls: readonly WallCreateCall[];
  readonly updateCalls: readonly WallUpdateCall[];
  /** Makes the next calls of `wall.create` or `wall.update` fail, one entry per call. */
  queueFailure(failure: QueuedFailure): void;
  /** Makes the next Wall reads throw `error`, one entry per read. */
  queueReadFailure(error: unknown): void;
  /** Makes the next calls of `photo.listWallSummariesByRoom` throw `error`, one entry per read. */
  queuePhotoReadFailure(error: unknown): void;
  /** Takes the Room `id` out, as if it had gone to the trash on another screen. */
  removeRoom(id: EntityId): void;
  /** Moves the Wall `id` to the trash and takes its Photos out, as its trash cascade does. */
  removeWall(id: EntityId): void;
  /** Takes the Wall `id` out of the trash again, without its Photos. */
  restoreWall(id: EntityId): void;
  /** Deletes the Wall `id` in the trash for good. */
  purgeWall(id: EntityId): void;
}

/** A store over `data` whose `newId` hands out `01900000-0000-7000-8000-00000000c<n>`. */
export function fakeWallStore(data: FakeWallStoreData): FakeWallStore {
  const rooms = [...data.rooms];
  const walls = [...(data.walls ?? [])];
  const trash = fakeTrashedRows('wall', walls);
  const photos = [...(data.photos ?? [])];
  const createCalls: WallCreateCall[] = [];
  const updateCalls: WallUpdateCall[] = [];
  const failures: QueuedFailure[] = [];
  const readFailures: unknown[] = [];
  const photoReadFailures: unknown[] = [];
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
    if (walls.some((wall) => wall.id === id) || trash.has(id)) {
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

  const update: Repositories['wall']['update'] = (id, patch) => {
    updateCalls.push({ id, patch });
    const index = walls.findIndex((wall) => wall.id === id);
    const stored = walls[index];
    if (stored === undefined) {
      throw trash.goneError(id);
    }
    const checked = checkWallPatch(patch);
    if (!checked.ok) return checked;
    const failure = failures.shift();
    if (failure?.kind === 'throw') throw failure.error;
    const changed = { ...stored, name: checked.value.name ?? stored.name };
    walls[index] = changed;
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: changed };
  };

  const repositories = {
    room: { findById: (id: EntityId) => rooms.find((room) => room.id === id) ?? null },
    wall: {
      create,
      update,
      findById: (id: EntityId) => {
        throwQueuedRead();
        return walls.find((wall) => wall.id === id) ?? null;
      },
      countCascade: trash.countCascade,
      listByRoom: (roomId: EntityId) => {
        throwQueuedRead();
        return walls.filter((wall) => wall.roomId === roomId);
      },
    },
    photo: {
      listWallSummariesByRoom: (roomId: EntityId) => {
        if (photoReadFailures.length > 0) throw photoReadFailures.shift();
        return wallSummaries(photos, roomId);
      },
    },
    floor: {
      findById: (id: EntityId) =>
        syntheticFloor(id, '01900000-0000-7000-8000-0000000000a1', 'Erdgeschoss', 0),
    },
    document: { listByRoom: () => [] },
    device: { listByRoom: () => [] },
  };
  return {
    // Only the listed methods exist; the cast is the point of a partial fake.
    access: { kind: 'ready', repositories: repositories as unknown as Repositories, newId },
    walls,
    createCalls,
    updateCalls,
    queueFailure: (failure) => failures.push(failure),
    queueReadFailure: (error) => readFailures.push(error),
    queuePhotoReadFailure: (error) => photoReadFailures.push(error),
    removeRoom: (id) => {
      const index = rooms.findIndex((room) => room.id === id);
      if (index >= 0) rooms.splice(index, 1);
    },
    removeWall: (id) => {
      trash.remove(id);
      for (let at = photos.length - 1; at >= 0; at -= 1) {
        if (photos[at]?.wallId === id) photos.splice(at, 1);
      }
    },
    restoreWall: trash.restore,
    purgeWall: trash.purge,
  };
}
