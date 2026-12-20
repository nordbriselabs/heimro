// The pure parts of the wall detail (#187): reading the Wall with its Photos, grouping them by
// stage and when a failed Photo read offers a retry. Synthetic data only.
import { describe, expect, it } from '@jest/globals';
import { DatabaseError, type Photo } from '@nordbrise/home-core';

import {
  canRetryPhotoRead,
  findWallWithPhotos,
  groupByStage,
} from '../../../features/walls/wall-detail';
import {
  RestartRequiredError,
  WritesBlockedError,
  type Repositories,
} from '../../../services/data-access/guarded-repositories';
import {
  fakeReadAccess,
  syntheticPhoto,
  syntheticWall,
} from '../../../test-support/fake-read-access';

const ROOM_ID = '01900000-0000-7000-8000-000000000001';
const WALL_ID = '01900000-0000-7000-8000-000000000002';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';

const WALL = syntheticWall(WALL_ID, ROOM_ID, 'Nordwand');

// Stored order (`listByWall`): finished, shell, before plastering, shell.
const FINISHED = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID, {
  stage: 'finished',
});
const SHELL_FIRST = syntheticPhoto('01900000-0000-7000-8000-0000000000a2', WALL_ID);
const BEFORE_PLASTER = syntheticPhoto('01900000-0000-7000-8000-0000000000a3', WALL_ID, {
  stage: 'before_plaster',
});
const SHELL_SECOND = syntheticPhoto('01900000-0000-7000-8000-0000000000a4', WALL_ID);
const PHOTOS: readonly Photo[] = [FINISHED, SHELL_FIRST, BEFORE_PLASTER, SHELL_SECOND];

function repositoriesOf(photos: readonly Photo[] = PHOTOS): Repositories {
  const access = fakeReadAccess({ walls: [WALL], photos });
  if (access.kind !== 'ready') throw new Error('expected a ready access');
  return access.repositories;
}

const ids = (photos: readonly Photo[]) => photos.map((photo) => photo.id);

describe('findWallWithPhotos', () => {
  it('reads the wall and its photos in the order of the wall detail', () => {
    const found = findWallWithPhotos(repositoriesOf(), WALL_ID);

    expect(found?.wall).toBe(WALL);
    expect(found?.photos.kind).toBe('read');
    if (found?.photos.kind !== 'read') return;
    expect(ids(found.photos.photos)).toEqual([
      SHELL_FIRST.id,
      SHELL_SECOND.id,
      BEFORE_PLASTER.id,
      FINISHED.id,
    ]);
  });

  it('finds nothing for a wall that is gone', () => {
    expect(findWallWithPhotos(repositoriesOf(), MISSING_ID)).toBeNull();
  });

  it('keeps the wall and hands back a failed photo read', () => {
    const unknownStage = new DatabaseError({
      code: 'unknown-enum-value',
      table: 'photo',
      id: SHELL_FIRST.id,
      column: 'stage',
    });
    const repositories = {
      wall: { findById: () => WALL },
      photo: {
        listByWall: () => {
          throw unknownStage;
        },
      },
    } as unknown as Repositories;

    expect(findWallWithPhotos(repositories, WALL_ID)).toEqual({
      wall: WALL,
      photos: { kind: 'failed', error: unknownStage },
    });
  });

  it('lets a failed wall read reach the frame', () => {
    const failure = new DatabaseError({ code: 'read-failed', entity: 'wall' });
    const repositories = {
      wall: {
        findById: () => {
          throw failure;
        },
      },
    } as unknown as Repositories;

    expect(() => findWallWithPhotos(repositories, WALL_ID)).toThrow(failure);
  });
});

describe('groupByStage', () => {
  it('makes one group per stage with photos, in the given order', () => {
    const groups = groupByStage([SHELL_FIRST, SHELL_SECOND, FINISHED]);

    expect(groups.map((group) => group.stage)).toEqual(['shell', 'finished']);
    expect(groups.map((group) => ids(group.photos))).toEqual([
      [SHELL_FIRST.id, SHELL_SECOND.id],
      [FINISHED.id],
    ]);
  });

  it('makes no group for no photos', () => {
    expect(groupByStage([])).toEqual([]);
  });
});

describe('canRetryPhotoRead', () => {
  it.each([
    ['a failed read', new DatabaseError({ code: 'read-failed', entity: 'photo' })],
    [
      'an unknown stage',
      new DatabaseError({
        code: 'unknown-enum-value',
        table: 'photo',
        id: SHELL_FIRST.id,
        column: 'stage',
      }),
    ],
    [
      'an invalid stored value',
      new DatabaseError({
        code: 'invalid-stored-value',
        table: 'photo',
        id: SHELL_FIRST.id,
        column: 'stage',
      }),
    ],
    ['blocked writes', new WritesBlockedError()],
    ['an unexpected error', new Error('synthetic')],
  ])('offers a retry after %s', (_name, error) => {
    expect(canRetryPhotoRead(error)).toBe(true);
  });

  it.each([
    ['a restart', new RestartRequiredError()],
    ['a failed rollback', new DatabaseError({ code: 'rollback-failed' })],
    [
      'a full storage',
      new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'storage-full',
        entity: 'photo',
      }),
    ],
  ])('offers no retry after %s', (_name, error) => {
    expect(canRetryPhotoRead(error)).toBe(false);
  });
});
