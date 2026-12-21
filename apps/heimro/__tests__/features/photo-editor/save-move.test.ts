// Saving a moved marking (#222), pure over a stub repository: one `annotation.update` with only
// the new points, every error caught; and the marking shown at its moved points. Synthetic data
// only.
import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Annotation } from '@nordbrise/home-core';

import {
  MoveInputRejectedError,
  saveMove,
  withMovedPoints,
  type MoveRequest,
} from '../../../features/photo-editor/save-move';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import { syntheticAnnotation } from '../../../test-support/fake-read-access';

const PHOTO_ID = '01900000-0000-7000-8000-0000000000a1';
const LINE = syntheticAnnotation('01900000-0000-7000-8000-0000000000b1', PHOTO_ID);
const OTHER = syntheticAnnotation('01900000-0000-7000-8000-0000000000b2', PHOTO_ID);

const REQUEST: MoveRequest = {
  markingId: LINE.id,
  points: [
    { x: 0, y: 0.6 },
    { x: 1, y: 0.6 },
  ],
};

const MOVED: Annotation = { ...LINE, points: REQUEST.points };

type Update = Repositories['annotation']['update'];

function repositoriesWith(update: Update) {
  return { annotation: { update } as unknown as Repositories['annotation'] };
}

describe('saveMove', () => {
  it('stores only the new points of the marking, once', () => {
    const update = jest.fn<Update>(() => ({ ok: true, value: MOVED }));

    expect(saveMove(repositoriesWith(update), REQUEST)).toEqual({
      kind: 'saved',
      annotation: MOVED,
    });
    expect(update.mock.calls).toEqual([[LINE.id, { points: REQUEST.points }]]);
  });

  it('turns refused points into a failure with the general message', () => {
    const update = jest.fn<Update>(() => ({
      ok: false,
      error: {
        kind: 'validation',
        issues: [{ field: 'points', code: 'outOfRange', min: 2, max: 2 }],
      },
    }));

    const outcome = saveMove(repositoriesWith(update), REQUEST);

    expect(outcome.kind).toBe('failed');
    expect(outcome.kind === 'failed' ? outcome.error : null).toBeInstanceOf(MoveInputRejectedError);
  });

  it('returns a thrown error instead of throwing', () => {
    const error = new DatabaseError({ code: 'entity-deleted', entity: 'annotation', id: LINE.id });
    const update = jest.fn<Update>(() => {
      throw error;
    });

    expect(saveMove(repositoriesWith(update), REQUEST)).toEqual({ kind: 'failed', error });
  });
});

describe('withMovedPoints', () => {
  it('shows the moved marking at its new points and leaves the others', () => {
    expect(withMovedPoints([LINE, OTHER], REQUEST)).toEqual([MOVED, OTHER]);
  });

  it('returns the markings themselves without a move', () => {
    const markings = [LINE, OTHER];
    expect(withMovedPoints(markings, null)).toBe(markings);
  });
});
