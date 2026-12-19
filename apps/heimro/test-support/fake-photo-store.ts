/**
 * A `ready` data access for Jest whose Photos can go to the trash (#164): `photo.findById` and
 * `photo.listByWall` read the active Photos in memory, `photo.countCascade` answers with the
 * counts given per Photo, and `photo.moveToTrash` takes the Photo out of the active ones, as the
 * repository's cascade would. A queued failure is thrown before anything is moved, as a failed
 * write transaction leaves nothing behind. Every other method is missing, so a test that needs
 * more fails loudly. Outside `__tests__/`, because Jest runs every file there as a test file.
 * Import it from tests only. Synthetic data only.
 */
import type { CascadeCounts, EntityId, Photo } from '@nordbrise/home-core';

import type { ReadyDataAccess } from '../services/data-access/data-access';
import type { Repositories } from '../services/data-access/guarded-repositories';

/** The fake with what the test inspects and steers. */
export interface FakePhotoStore {
  readonly access: ReadyDataAccess;
  /** Every trash call in order, as `count <id>` or `move <id>`. */
  readonly calls: readonly string[];
  /** The IDs of the Photos that are still active, in the stored order. */
  activeIds(): readonly EntityId[];
  /** Makes the next `moveToTrash` throw `error`, one entry per call. */
  queueMoveFailure(error: unknown): void;
}

/**
 * A store over `photos` (in the stored order of `listByWall`); `counts` holds the preview of a
 * Photo by ID, `{}` for one not listed.
 */
export function fakePhotoStore(
  photos: readonly Photo[],
  counts: Readonly<Record<EntityId, CascadeCounts>> = {},
): FakePhotoStore {
  let active = [...photos];
  const calls: string[] = [];
  const moveFailures: unknown[] = [];
  const photo = {
    findById: (id: EntityId) => active.find((candidate) => candidate.id === id) ?? null,
    listByWall: (wallId: EntityId) => active.filter((candidate) => candidate.wallId === wallId),
    countCascade: (id: EntityId) => {
      calls.push(`count ${id}`);
      return counts[id] ?? {};
    },
    moveToTrash: (id: EntityId) => {
      calls.push(`move ${id}`);
      if (moveFailures.length > 0) throw moveFailures.shift();
      active = active.filter((candidate) => candidate.id !== id);
      return counts[id] ?? {};
    },
  };
  const notFaked = (): never => {
    throw new Error('not faked: fakePhotoStore has no newId');
  };
  return {
    access: {
      kind: 'ready',
      // Only the listed calls exist; the cast is the point of a partial fake.
      repositories: { photo } as unknown as Repositories,
      newId: notFaked,
    },
    calls,
    activeIds: () => active.map(({ id }) => id),
    queueMoveFailure: (error) => moveFailures.push(error),
  };
}
