/**
 * A fake of the trash repository for Jest (#37): `countCascade` answers with fixed counts,
 * `moveToTrash` records the root and calls `onMove`, so the test's store can take the item out as
 * the cascade would. A queued failure is thrown before anything is recorded as moved, as a failed
 * write transaction leaves nothing behind. `restore` is not faked. Outside `__tests__/`, because
 * Jest runs every file there as a test file. Import it from tests only.
 */
import {
  DatabaseError,
  type CascadeCounts,
  type CascadeRoot,
  type RestoreOutcome,
  type TrashGroupListItem,
  type TrashGroupRoot,
  type TrashRepository,
} from '@nordbrise/home-core';

import type { ReadyDataAccess } from '../services/data-access/data-access';

/** The fake with what the test inspects and steers. */
export interface FakeTrash {
  readonly repository: TrashRepository;
  /** Every call in order, as `count <entity> <id>` or `move <entity> <id>`. */
  readonly calls: readonly string[];
  /** The roots that went to the trash. */
  readonly moved: readonly CascadeRoot[];
  /** Makes the next `moveToTrash` throw `error`, one entry per call. */
  queueMoveFailure(error: unknown): void;
  /** Makes the next `countCascade` throw `error`, one entry per call. */
  queueCountFailure(error: unknown): void;
}

/** A trash whose preview is `counts`; `onMove` runs for every root that goes to the trash. */
export function fakeTrash(
  counts: CascadeCounts,
  onMove: (root: CascadeRoot) => void = () => undefined,
): FakeTrash {
  const calls: string[] = [];
  const moved: CascadeRoot[] = [];
  const moveFailures: unknown[] = [];
  const countFailures: unknown[] = [];
  const repository: TrashRepository = {
    countCascade: (root) => {
      calls.push(`count ${root.entity} ${root.id}`);
      if (countFailures.length > 0) throw countFailures.shift();
      return counts;
    },
    previewCascade: () => {
      throw new Error('not faked: fakeTrash has no previewCascade');
    },
    moveToTrash: (root) => {
      calls.push(`move ${root.entity} ${root.id}`);
      if (moveFailures.length > 0) throw moveFailures.shift();
      moved.push(root);
      onMove(root);
      return counts;
    },
    restore: () => {
      throw new Error('not faked: fakeTrash has no restore');
    },
    describeGroup: () => {
      throw new Error('not faked: fakeTrash has no describeGroup');
    },
    listGroups: () => {
      throw new Error('not faked: fakeTrash has no listGroups');
    },
  };
  return {
    repository,
    calls,
    moved,
    queueMoveFailure: (error) => moveFailures.push(error),
    queueCountFailure: (error) => countFailures.push(error),
  };
}

/** A fake trash for the trash screen (#189): `listGroups` and what the test steers. */
export interface FakeTrashList {
  readonly repository: TrashRepository;
  /** How often `listGroups` was called. */
  readonly listCalls: () => number;
  /** Every root `restore` was called with, in order (#191). */
  readonly restoreCalls: readonly TrashGroupRoot[];
  /**
   * Answers the next `restore`, one entry per call: an error is thrown with the list unchanged,
   * as a failed write transaction leaves the group whole; an outcome is returned after the group
   * left the list. Without an entry, the group leaves the list and nothing was cleared.
   */
  queueRestore(answer: { readonly error: unknown } | RestoreOutcome): void;
  /** What the next `listGroups` calls return. */
  setGroups(groups: readonly TrashGroupListItem[]): void;
  /** Makes the next `listGroups` throw `error`, one entry per call. */
  queueListFailure(error: unknown): void;
}

/**
 * A trash whose `listGroups` returns `groups` (a copy, as home-core returns a new array), whose
 * `describeGroup` summarises a listed group (`entity-not-found` for any other root, as home-core)
 * and whose `restore` takes a group out of the list as steered by `queueRestore`; the cascade
 * methods throw, since the trash screen never calls them.
 */
export function fakeTrashList(groups: readonly TrashGroupListItem[]): FakeTrashList {
  let current = groups;
  let calls = 0;
  const failures: unknown[] = [];
  const restoreCalls: TrashGroupRoot[] = [];
  const restoreAnswers: ({ readonly error: unknown } | RestoreOutcome)[] = [];
  const notFaked = (): never => {
    throw new Error('not faked: fakeTrashList answers no cascade calls');
  };
  const repository: TrashRepository = {
    countCascade: notFaked,
    previewCascade: notFaked,
    moveToTrash: notFaked,
    restore: (root) => {
      restoreCalls.push(root);
      const answer = restoreAnswers.shift();
      if (answer !== undefined && 'error' in answer) throw answer.error;
      const listed = current.some(
        (item) => item.root.entity === root.entity && item.root.id === root.id,
      );
      if (!listed) {
        throw new DatabaseError({ code: 'entity-not-found', entity: root.entity, id: root.id });
      }
      current = current.filter(
        (item) => !(item.root.entity === root.entity && item.root.id === root.id),
      );
      return answer ?? { restoredRows: 1, movedLinkRows: 0, clearedAssignments: [] };
    },
    describeGroup: (root) => {
      const group = current.find(
        (item) => item.root.entity === root.entity && item.root.id === root.id,
      );
      if (group === undefined) {
        throw new DatabaseError({ code: 'entity-not-found', entity: root.entity, id: root.id });
      }
      const { deletedAt, counts, labelPhotos } = group;
      return { root: group.root, deletedAt, counts, labelPhotos };
    },
    listGroups: () => {
      calls += 1;
      if (failures.length > 0) throw failures.shift();
      return [...current];
    },
  };
  return {
    repository,
    listCalls: () => calls,
    restoreCalls,
    queueRestore: (answer) => restoreAnswers.push(answer),
    setGroups: (next) => {
      current = next;
    },
    queueListFailure: (error) => failures.push(error),
  };
}

/** `access` with `trash` as its trash repository. */
export function withTrash(
  access: ReadyDataAccess,
  trash: Pick<FakeTrash, 'repository'>,
): ReadyDataAccess {
  return { ...access, repositories: { ...access.repositories, trash: trash.repository } };
}
