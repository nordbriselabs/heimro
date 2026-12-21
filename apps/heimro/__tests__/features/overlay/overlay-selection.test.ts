// The pure parts of opening the overlay (#252): when the wall detail offers it, which two photos
// it starts with, choosing and swapping them without ever the same photo twice, and reading the
// stored alignment of the pair. Synthetic data only.
import { describe, expect, it } from '@jest/globals';
import { DatabaseError, type Photo, type PhotoAlignment } from '@nordbrise/home-core';

import {
  canOpenOverlay,
  choosePhoto,
  defaultPair,
  overlayHref,
  readAlignment,
  resolvePair,
  swapPair,
} from '../../../features/overlay/overlay-selection';
import { syntheticPhoto } from '../../../test-support/fake-read-access';

const WALL_ID = '01900000-0000-7000-8000-000000000002';

// In the order of the wall detail: shell, before plastering, finished.
const SHELL = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID);
const BEFORE = syntheticPhoto('01900000-0000-7000-8000-0000000000a2', WALL_ID, {
  stage: 'before_plaster',
});
const FINISHED_OLD = syntheticPhoto('01900000-0000-7000-8000-0000000000a3', WALL_ID, {
  stage: 'finished',
});
const FINISHED_NEW = syntheticPhoto('01900000-0000-7000-8000-0000000000a4', WALL_ID, {
  stage: 'finished',
});
const SHELL_LATER = syntheticPhoto('01900000-0000-7000-8000-0000000000a5', WALL_ID);

const PHOTOS: readonly Photo[] = [SHELL, BEFORE, FINISHED_OLD, FINISHED_NEW];

const ALIGNMENT: PhotoAlignment = {
  id: '01900000-0000-7000-8000-0000000000e1',
  basePhotoId: FINISHED_NEW.id,
  overlayPhotoId: SHELL.id,
  transform: { tx: 0.01, ty: -0.02, scale: 1.05, rotation: 1.5 },
  controlPoints: [
    { base: { x: 0.2, y: 0.3 }, overlay: { x: 0.21, y: 0.33 } },
    { base: { x: 0.8, y: 0.7 }, overlay: { x: 0.78, y: 0.72 } },
  ],
  errorPx: 1.25,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
};

describe('canOpenOverlay', () => {
  it('needs at least two photos that were read', () => {
    expect(canOpenOverlay({ kind: 'read', photos: [SHELL, FINISHED_NEW] })).toBe(true);
    expect(canOpenOverlay({ kind: 'read', photos: PHOTOS })).toBe(true);
    expect(canOpenOverlay({ kind: 'read', photos: [SHELL] })).toBe(false);
    expect(canOpenOverlay({ kind: 'read', photos: [] })).toBe(false);
    expect(canOpenOverlay({ kind: 'failed', error: new Error('read') })).toBe(false);
  });
});

describe('overlayHref', () => {
  it('leads to the overlay of the wall', () => {
    expect(overlayHref(WALL_ID)).toEqual({
      pathname: '/wall/overlay',
      params: { wallId: WALL_ID },
    });
  });
});

describe('defaultPair', () => {
  it('takes the newest finished photo as base and the oldest other photo as overlay', () => {
    expect(defaultPair(PHOTOS)).toEqual({ baseId: FINISHED_NEW.id, overlayId: SHELL.id });
  });

  it('takes the last photo as base when no photo is finished', () => {
    expect(defaultPair([SHELL, BEFORE])).toEqual({ baseId: BEFORE.id, overlayId: SHELL.id });
  });

  it('never pairs a photo with itself', () => {
    expect(defaultPair([FINISHED_OLD, FINISHED_NEW])).toEqual({
      baseId: FINISHED_NEW.id,
      overlayId: FINISHED_OLD.id,
    });
  });

  it('is null with fewer than two photos', () => {
    expect(defaultPair([SHELL])).toBeNull();
    expect(defaultPair([])).toBeNull();
  });
});

describe('resolvePair', () => {
  it('keeps a chosen pair whose photos are still there', () => {
    const chosen = { baseId: BEFORE.id, overlayId: FINISHED_OLD.id };
    expect(resolvePair(PHOTOS, chosen)).toEqual(chosen);
  });

  it('starts with the default pair when nothing is chosen', () => {
    expect(resolvePair(PHOTOS, null)).toEqual(defaultPair(PHOTOS));
  });

  it('replaces a base photo that is gone by the default base', () => {
    const chosen = { baseId: SHELL_LATER.id, overlayId: BEFORE.id };
    expect(resolvePair(PHOTOS, chosen)).toEqual({ baseId: FINISHED_NEW.id, overlayId: BEFORE.id });
  });

  it('replaces an overlay photo that is gone by the first other photo', () => {
    const chosen = { baseId: SHELL.id, overlayId: SHELL_LATER.id };
    expect(resolvePair(PHOTOS, chosen)).toEqual({ baseId: SHELL.id, overlayId: BEFORE.id });
  });

  it('never resolves to the same photo twice', () => {
    // The base is gone and its default is the chosen overlay: the overlay moves on.
    const chosen = { baseId: SHELL_LATER.id, overlayId: FINISHED_NEW.id };
    expect(resolvePair(PHOTOS, chosen)).toEqual({ baseId: FINISHED_NEW.id, overlayId: SHELL.id });
    expect(resolvePair(PHOTOS, { baseId: SHELL.id, overlayId: SHELL.id })).toEqual({
      baseId: SHELL.id,
      overlayId: BEFORE.id,
    });
  });

  it('is null with fewer than two photos', () => {
    expect(resolvePair([SHELL], { baseId: SHELL.id, overlayId: BEFORE.id })).toBeNull();
  });
});

describe('choosePhoto', () => {
  const pair = { baseId: FINISHED_NEW.id, overlayId: SHELL.id };

  it('sets the base or the overlay photo', () => {
    expect(choosePhoto(pair, 'base', BEFORE.id)).toEqual({
      baseId: BEFORE.id,
      overlayId: SHELL.id,
    });
    expect(choosePhoto(pair, 'overlay', BEFORE.id)).toEqual({
      baseId: FINISHED_NEW.id,
      overlayId: BEFORE.id,
    });
  });

  it('refuses the photo the other role already has', () => {
    expect(choosePhoto(pair, 'base', SHELL.id)).toBe(pair);
    expect(choosePhoto(pair, 'overlay', FINISHED_NEW.id)).toBe(pair);
  });
});

describe('swapPair', () => {
  it('swaps base and overlay', () => {
    expect(swapPair({ baseId: FINISHED_NEW.id, overlayId: SHELL.id })).toEqual({
      baseId: SHELL.id,
      overlayId: FINISHED_NEW.id,
    });
  });
});

describe('readAlignment', () => {
  const pair = { baseId: FINISHED_NEW.id, overlayId: SHELL.id };

  it('loads the stored alignment of the ordered pair', () => {
    const asked: [string, string][] = [];
    const read = readAlignment(
      {
        getByPair: (base, overlay) => {
          asked.push([base, overlay]);
          return ALIGNMENT;
        },
      },
      pair,
    );
    expect(read).toEqual({ kind: 'stored', alignment: ALIGNMENT });
    expect(asked).toEqual([[FINISHED_NEW.id, SHELL.id]]);
  });

  it('says when the pair has no alignment yet', () => {
    expect(readAlignment({ getByPair: () => null }, pair)).toEqual({ kind: 'none' });
  });

  it('reports a stored alignment it cannot read as invalid, never as a failure', () => {
    const broken = new DatabaseError({
      code: 'invalid-stored-value',
      table: 'photo_alignment',
      id: ALIGNMENT.id,
      column: 'transform',
      reason: 'not-json',
    });
    expect(
      readAlignment(
        {
          getByPair: () => {
            throw broken;
          },
        },
        pair,
      ),
    ).toEqual({ kind: 'invalid' });
  });

  it('hands any other error on as a failed read', () => {
    const error = new DatabaseError({ code: 'read-failed', entity: 'photo_alignment' });
    expect(
      readAlignment(
        {
          getByPair: () => {
            throw error;
          },
        },
        pair,
      ),
    ).toEqual({ kind: 'failed', error });
  });
});
