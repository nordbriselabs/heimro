/**
 * A `ready` data access for Jest whose Photos can be edited (#190): `photo.update` changes the
 * stored Photo in memory, which `photo.findById`, `photo.listByWall` and `wall.findById` then
 * read, like the real repository does in one transaction (all or nothing). The patch is checked
 * and cleaned with `home-core`'s own rules (`checkPhotoPatch`), so a test sees the same issues and
 * the same stored values the app does – a blank note becomes `null`. A queued failure is thrown
 * before anything is stored, as a failed write transaction leaves nothing behind; `landThenFail`
 * stores first and then throws, like a `COMMIT` that reported an error but landed. A queued read
 * failure makes the next `photo.findById` throw. Every other method is missing, so a test that
 * needs more fails loudly. Outside `__tests__/`, because Jest runs every file there as a test
 * file. Import it from tests only. Synthetic data only.
 */
import {
  checkPhotoPatch,
  DatabaseError,
  type EntityId,
  type Photo,
  type PhotoPatch,
  type Wall,
} from '@nordbrise/home-core';

import type { ReadyDataAccess } from '../services/data-access/data-access';
import type { Repositories } from '../services/data-access/guarded-repositories';
import type { QueuedFailure } from './fake-property-store';

/** One call of `photo.update`, as the fake received it. */
export interface PhotoUpdateCall {
  readonly id: EntityId;
  readonly patch: PhotoPatch;
}

/** The fake access with what the test inspects and steers. */
export interface FakePhotoEditStore {
  readonly access: ReadyDataAccess;
  /** Every call of `photo.update`, in order. */
  readonly calls: readonly PhotoUpdateCall[];
  /** The active Photos as stored now, in the stored order. */
  photos(): readonly Photo[];
  /** How many calls of `photo.update` changed a stored value. */
  writes(): number;
  /** Makes the next calls of `photo.update` fail, one entry per call. */
  queueFailure(failure: QueuedFailure): void;
  /** Makes the next calls of `photo.findById` throw `error`, one entry per call. */
  queueReadFailure(error: unknown): void;
  /** Moves the Photo to the trash, as deleting it on another screen would. */
  trash(id: EntityId): void;
}

/** A store over `photos` (in the stored order of `listByWall`) and `walls`. */
export function fakePhotoEditStore(
  photos: readonly Photo[],
  walls: readonly Wall[] = [],
): FakePhotoEditStore {
  let stored: Photo[] = [...photos];
  const trashed = new Set<EntityId>();
  const calls: PhotoUpdateCall[] = [];
  const failures: QueuedFailure[] = [];
  const readFailures: unknown[] = [];
  let writes = 0;

  const findById = (id: EntityId): Photo | null => {
    // `length`, not the shifted value: a queued error may be any value, `undefined` included.
    if (readFailures.length > 0) throw readFailures.shift();
    return stored.find((photo) => photo.id === id) ?? null;
  };

  const update: Repositories['photo']['update'] = (id, patch) => {
    calls.push({ id, patch });
    const checked = checkPhotoPatch(patch);
    if (!checked.ok) return checked;
    const current = stored.find((photo) => photo.id === id);
    if (current === undefined) {
      const code = trashed.has(id) ? 'entity-deleted' : 'entity-not-found';
      throw new DatabaseError({ code, entity: 'photo', id });
    }
    const failure = failures.shift();
    if (failure?.kind === 'throw') throw failure.error;
    const next: Photo = {
      ...current,
      stage: checked.value.stage ?? current.stage,
      takenAt: checked.value.takenAt ?? current.takenAt,
      note: checked.value.note === undefined ? current.note : checked.value.note,
    };
    if (
      next.stage !== current.stage ||
      next.takenAt !== current.takenAt ||
      next.note !== current.note
    ) {
      writes += 1;
      stored = stored.map((photo) => (photo.id === id ? next : photo));
    }
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: next };
  };

  const repositories = {
    wall: { findById: (id: EntityId) => walls.find((wall) => wall.id === id) ?? null },
    photo: {
      findById,
      listByWall: (wallId: EntityId) => stored.filter((photo) => photo.wallId === wallId),
      update,
    },
  };
  const notFaked = (): never => {
    throw new Error('not faked: editing a photo creates no entity');
  };
  return {
    // Only the listed methods exist; the cast is the point of a partial fake.
    access: {
      kind: 'ready',
      repositories: repositories as unknown as Repositories,
      newId: notFaked,
    },
    calls,
    photos: () => [...stored],
    writes: () => writes,
    queueFailure: (failure) => failures.push(failure),
    queueReadFailure: (error) => readFailures.push(error),
    trash: (id) => {
      trashed.add(id);
      stored = stored.filter((photo) => photo.id !== id);
    },
  };
}
