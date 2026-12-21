// Saving the alignment of two photos (#254) and "Neu laden" after an uncertain save, pure over stub
// repositories: one `photoAlignment.set` per save under the request's own ID, home-core's refusals
// (ADR-0043) mapped, every error caught. Synthetic data only.
import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type PhotoAlignment, type PhotoAlignmentError } from '@nordbrise/home-core';

import {
  recheckAlignment,
  saveAlignment,
  type AlignmentRefusal,
  type AlignmentRequest,
} from '../../../features/overlay/save-alignment';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import { syntheticPhoto } from '../../../test-support/fake-read-access';

const WALL_ID = '01900000-0000-7000-8000-000000000002';
const BASE = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID);
const OVERLAY = syntheticPhoto('01900000-0000-7000-8000-0000000000a2', WALL_ID);

const REQUEST: AlignmentRequest = {
  alignmentId: '01900000-0000-7000-8000-0000000000e1',
  basePhotoId: BASE.id,
  overlayPhotoId: OVERLAY.id,
  controlPoints: [
    { base: { x: 0.25, y: 0.5 }, overlay: { x: 0.2, y: 0.4 } },
    { base: { x: 0.75, y: 0.5 }, overlay: { x: 0.8, y: 0.4 } },
  ],
};

const STORED: PhotoAlignment = {
  id: REQUEST.alignmentId,
  basePhotoId: BASE.id,
  overlayPhotoId: OVERLAY.id,
  transform: { tx: 0, ty: 0, scale: 1, rotation: 0 },
  controlPoints: REQUEST.controlPoints,
  errorPx: 0,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
};

const WRITE_FAILED = new DatabaseError({
  code: 'write-failed',
  entity: 'photo_alignment',
  step: 'statement',
  reason: 'error',
});

type AlignmentSet = Repositories['photoAlignment']['set'];
type GetByPair = Repositories['photoAlignment']['getByPair'];

const writing = (set: AlignmentSet) => ({
  photoAlignment: { set } as unknown as Repositories['photoAlignment'],
});

const reading = (getByPair: GetByPair, photos = [BASE, OVERLAY]) => ({
  photo: {
    findById: (id: string) => photos.find((photo) => photo.id === id) ?? null,
  } as unknown as Repositories['photo'],
  photoAlignment: { getByPair } as unknown as Repositories['photoAlignment'],
});

describe('saveAlignment', () => {
  it('stores the points with one set under the ID of the request', () => {
    const set = jest.fn<AlignmentSet>(() => ({ ok: true, value: STORED }));

    expect(saveAlignment(writing(set), REQUEST)).toEqual({ kind: 'saved' });
    expect(set.mock.calls).toEqual([
      [
        REQUEST.alignmentId,
        {
          basePhotoId: BASE.id,
          overlayPhotoId: OVERLAY.id,
          controlPoints: REQUEST.controlPoints,
        },
      ],
    ]);
  });

  it.each<[PhotoAlignmentError, AlignmentRefusal]>([
    [
      { kind: 'points-too-close', photo: 'overlay' },
      { kind: 'points-too-close', photo: 'overlay' },
    ],
    [{ kind: 'transform-out-of-range' }, { kind: 'transform-out-of-range' }],
    [{ kind: 'invalid-photo-size' }, { kind: 'invalid-photo-size' }],
    [{ kind: 'different-walls' }, { kind: 'different-walls' }],
    [{ kind: 'same-photo' }, { kind: 'other' }],
    [{ kind: 'invalid-computed-error-px' }, { kind: 'other' }],
    [
      { kind: 'validation', issues: [{ field: 'basePhotoId', code: 'required' }] },
      { kind: 'other' },
    ],
  ])('maps the refusal %j', (error, refusal) => {
    expect(
      saveAlignment(
        writing(() => ({ ok: false, error })),
        REQUEST,
      ),
    ).toEqual({
      kind: 'refused',
      refusal,
    });
  });

  it('returns a thrown error as failed instead of throwing', () => {
    const outcome = saveAlignment(
      writing(() => {
        throw WRITE_FAILED;
      }),
      REQUEST,
    );

    expect(outcome).toEqual({ kind: 'failed', error: WRITE_FAILED });
  });
});

describe('recheckAlignment', () => {
  it('finds the alignment stored when it is the active one of the pair', () => {
    const getByPair = jest.fn<GetByPair>(() => STORED);

    expect(recheckAlignment(reading(getByPair), REQUEST)).toEqual({ kind: 'saved' });
    expect(getByPair).toHaveBeenCalledWith(BASE.id, OVERLAY.id);
  });

  it('finds it not stored when the pair has none or another one', () => {
    const other = { ...STORED, id: '01900000-0000-7000-8000-0000000000e0' };

    expect(
      recheckAlignment(
        reading(() => null),
        REQUEST,
      ),
    ).toEqual({ kind: 'not-saved' });
    expect(
      recheckAlignment(
        reading(() => other),
        REQUEST,
      ),
    ).toEqual({ kind: 'not-saved' });
  });

  it('finds it not stored when the active one is broken: the new one cannot be', () => {
    const repositories = reading(() => {
      throw new DatabaseError({
        code: 'invalid-stored-value',
        table: 'photo_alignment',
        id: '01900000-0000-7000-8000-0000000000e0',
        column: 'transform',
        reason: 'not-json',
      });
    });

    expect(recheckAlignment(repositories, REQUEST)).toEqual({ kind: 'not-saved' });
  });

  it.each([
    ['base', [OVERLAY]],
    ['overlay', [BASE]],
  ])('leaves when the %s photo is gone', (_role, photos) => {
    expect(
      recheckAlignment(
        reading(() => null, photos),
        REQUEST,
      ),
    ).toEqual({ kind: 'leave' });
  });

  it('returns a failed read instead of throwing', () => {
    const error = new DatabaseError({ code: 'read-failed', entity: 'photo_alignment' });
    const repositories = reading(() => {
      throw error;
    });

    expect(recheckAlignment(repositories, REQUEST)).toEqual({ kind: 'failed', error });
  });
});
