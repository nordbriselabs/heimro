// Saving a distance of a marking (#224), pure over a stub repository: a new reference is one
// `measurement.create`, a stored one one `measurement.update`, every error caught. Synthetic data
// only.
import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Measurement } from '@nordbrise/home-core';

import {
  DistanceInputRejectedError,
  saveDistance,
  type DistanceRequest,
} from '../../../features/photo-editor/save-distance';
import type { Repositories } from '../../../services/data-access/guarded-repositories';

const MARKING_ID = '01900000-0000-7000-8000-0000000000b1';
const MEASUREMENT_ID = '01900000-0000-7000-8000-0000000000c1';

const REQUEST: DistanceRequest = {
  measurementId: MEASUREMENT_ID,
  stored: false,
  annotationId: MARKING_ID,
  reference: 'floor',
  distanceCm: 30.5,
};

const STORED: Measurement = {
  id: MEASUREMENT_ID,
  annotationId: MARKING_ID,
  reference: 'floor',
  distanceCm: 30.5,
  isEstimated: false,
  createdAt: 1_764_000_000_000,
  updatedAt: 1_764_000_000_000,
  deletedAt: null,
};

type Measurements = Repositories['measurement'];

function repositoriesWith(fields: Partial<Measurements>) {
  return { measurement: fields as Measurements };
}

const REFUSED = {
  ok: false,
  error: {
    kind: 'validation',
    issues: [{ field: 'distanceCm', code: 'outOfRange', min: 0, max: 10_000 }],
  },
} as const;

describe('saveDistance', () => {
  it('creates a distance for a reference without one, under the given ID', () => {
    const create = jest.fn<Measurements['create']>(() => ({ ok: true, value: STORED }));

    expect(saveDistance(repositoriesWith({ create }), REQUEST)).toEqual({
      kind: 'saved',
      measurement: STORED,
    });
    expect(create.mock.calls).toEqual([
      [MEASUREMENT_ID, { annotationId: MARKING_ID, reference: 'floor', distanceCm: 30.5 }],
    ]);
  });

  it('changes the stored distance of a reference', () => {
    const update = jest.fn<Measurements['update']>(() => ({ ok: true, value: STORED }));

    expect(saveDistance(repositoriesWith({ update }), { ...REQUEST, stored: true })).toEqual({
      kind: 'saved',
      measurement: STORED,
    });
    expect(update.mock.calls).toEqual([[MEASUREMENT_ID, { reference: 'floor', distanceCm: 30.5 }]]);
  });

  it('turns a refused distance into a failure with the general message', () => {
    const create = jest.fn<Measurements['create']>(() => REFUSED);
    const update = jest.fn<Measurements['update']>(() => REFUSED);

    for (const stored of [false, true]) {
      const outcome = saveDistance(repositoriesWith({ create, update }), { ...REQUEST, stored });
      expect(outcome.kind).toBe('failed');
      expect(outcome.kind === 'failed' ? outcome.error : null).toBeInstanceOf(
        DistanceInputRejectedError,
      );
    }
  });

  it('returns a thrown error instead of throwing', () => {
    const error = new DatabaseError({
      code: 'entity-deleted',
      entity: 'annotation',
      id: MARKING_ID,
    });
    const create = jest.fn<Measurements['create']>(() => {
      throw error;
    });

    expect(saveDistance(repositoriesWith({ create }), REQUEST)).toEqual({ kind: 'failed', error });
  });
});
