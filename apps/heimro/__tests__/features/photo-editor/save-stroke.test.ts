// Saving a drawn stroke (#220) and "Neu laden" after an uncertain save, pure over stub
// repositories: one `annotation.create` per stroke under the stroke's own ID, every error caught.
// Synthetic data only.
import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Annotation } from '@nordbrise/home-core';

import {
  recheckStroke,
  saveStroke,
  StrokeInputRejectedError,
  type StrokeRequest,
} from '../../../features/photo-editor/save-stroke';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import { syntheticAnnotation, syntheticPhoto } from '../../../test-support/fake-read-access';

const PHOTO = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', null);
const STROKE_ID = '01900000-0000-7000-8000-0000000000c1';

const REQUEST: StrokeRequest = {
  strokeId: STROKE_ID,
  photoId: PHOTO.id,
  stroke: {
    kind: 'line',
    utility: 'water_cold',
    points: [
      { x: 0.1, y: 0.1 },
      { x: 0.9, y: 0.1 },
    ],
  },
};

const STORED: Annotation = syntheticAnnotation(STROKE_ID, PHOTO.id, {
  utilityType: 'water_cold',
  points: REQUEST.stroke.points,
});

const WRITE_FAILED = new DatabaseError({
  code: 'write-failed',
  entity: 'annotation',
  step: 'statement',
  reason: 'error',
});

function annotationRepositories(annotation: Partial<Repositories['annotation']>) {
  return { annotation: annotation as Repositories['annotation'] };
}

describe('saveStroke', () => {
  it('stores the stroke with one create under its own ID', () => {
    const create = jest.fn<Repositories['annotation']['create']>(() => ({
      ok: true,
      value: STORED,
    }));

    const outcome = saveStroke(annotationRepositories({ create }), REQUEST);

    expect(outcome).toEqual({ kind: 'saved', annotation: STORED });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(STROKE_ID, {
      photoId: PHOTO.id,
      kind: 'line',
      utilityType: 'water_cold',
      points: REQUEST.stroke.points,
    });
  });

  it('hands back an error the repository throws instead of throwing it', () => {
    const create = jest.fn<Repositories['annotation']['create']>(() => {
      throw WRITE_FAILED;
    });

    expect(saveStroke(annotationRepositories({ create }), REQUEST)).toEqual({
      kind: 'failed',
      error: WRITE_FAILED,
    });
  });

  it('treats a refused field as a programming error: the user types none of them', () => {
    const create = jest.fn<Repositories['annotation']['create']>(() => ({
      ok: false,
      error: {
        kind: 'validation',
        issues: [{ field: 'points', code: 'outOfRange', min: 2, max: 2 }],
      },
    }));

    const outcome = saveStroke(annotationRepositories({ create }), REQUEST);

    expect(outcome.kind).toBe('failed');
    expect(outcome.kind === 'failed' ? outcome.error : null).toBeInstanceOf(
      StrokeInputRejectedError,
    );
  });
});

describe('recheckStroke', () => {
  function repositories(options: {
    photo?: typeof PHOTO | null;
    entries?: ReturnType<Repositories['annotation']['listByPhoto']>;
    readError?: unknown;
  }) {
    return {
      photo: {
        findById: () => {
          if (options.readError !== undefined) throw options.readError;
          return options.photo === undefined ? PHOTO : options.photo;
        },
      } as unknown as Repositories['photo'],
      annotation: {
        listByPhoto: () => options.entries ?? [],
      } as unknown as Repositories['annotation'],
    };
  }

  it('finds the stroke stored when the earlier try landed', () => {
    expect(
      recheckStroke(repositories({ entries: [{ status: 'valid', annotation: STORED }] }), REQUEST),
    ).toEqual({ kind: 'saved' });
  });

  it('counts a stored but broken row with the stroke ID as saved: saving again cannot help', () => {
    expect(
      recheckStroke(
        repositories({
          entries: [{ status: 'invalid', id: STROKE_ID, kind: 'line', reason: 'invalid-format' }],
        }),
        REQUEST,
      ),
    ).toEqual({ kind: 'saved' });
  });

  it('says not saved when the photo is there and the stroke is not', () => {
    const other = syntheticAnnotation('01900000-0000-7000-8000-0000000000c2', PHOTO.id);
    expect(
      recheckStroke(repositories({ entries: [{ status: 'valid', annotation: other }] }), REQUEST),
    ).toEqual({ kind: 'not-saved' });
  });

  it('says the photo is gone when it is missing or in the trash', () => {
    expect(recheckStroke(repositories({ photo: null }), REQUEST)).toEqual({ kind: 'photo-gone' });
  });

  it('hands back a failed read instead of throwing it', () => {
    const error = new DatabaseError({ code: 'read-failed', entity: 'photo' });
    expect(recheckStroke(repositories({ readError: error }), REQUEST)).toEqual({
      kind: 'failed',
      error,
    });
  });
});
