// Saving the reference measure of a photo (#223) and "Neu laden" after an uncertain save, pure
// over stub repositories: one `calibration.set` per save under the request's own ID, home-core's
// refusals mapped to issues, every error caught. Synthetic data only.
import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Calibration } from '@nordbrise/home-core';

import {
  isInvalidStoredValue,
  recheckCalibration,
  saveCalibration,
  type CalibrationRequest,
} from '../../../features/photo-editor/save-calibration';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import { syntheticPhoto } from '../../../test-support/fake-read-access';

const PHOTO = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', null);
const CALIBRATION_ID = '01900000-0000-7000-8000-0000000000d1';

const REQUEST: CalibrationRequest = {
  calibrationId: CALIBRATION_ID,
  photoId: PHOTO.id,
  pointA: { x: 0.25, y: 0.5 },
  pointB: { x: 0.75, y: 0.5 },
  realLengthCm: 100,
};

const STORED: Calibration = {
  id: CALIBRATION_ID,
  photoId: PHOTO.id,
  pointA: REQUEST.pointA,
  pointB: REQUEST.pointB,
  realLengthCm: 100,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
};

const WRITE_FAILED = new DatabaseError({
  code: 'write-failed',
  entity: 'calibration',
  step: 'statement',
  reason: 'error',
});

const BROKEN = new DatabaseError({
  code: 'invalid-stored-value',
  table: 'calibration',
  id: '01900000-0000-7000-8000-0000000000d0',
  column: 'point_a',
  reason: 'not-json',
});

function calibrationRepositories(calibration: Partial<Repositories['calibration']>) {
  return {
    photo: { findById: () => PHOTO } as unknown as Repositories['photo'],
    calibration: calibration as Repositories['calibration'],
  };
}

describe('saveCalibration', () => {
  it('stores the reference measure with one set under its own ID', () => {
    const set = jest.fn<Repositories['calibration']['set']>(() => ({ ok: true, value: STORED }));

    const outcome = saveCalibration(calibrationRepositories({ set }), REQUEST);

    expect(outcome).toEqual({ kind: 'saved', calibration: STORED });
    expect(set).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith(CALIBRATION_ID, {
      photoId: PHOTO.id,
      pointA: REQUEST.pointA,
      pointB: REQUEST.pointB,
      realLengthCm: 100,
    });
  });

  it('maps equal points to samePoints', () => {
    const set = jest.fn<Repositories['calibration']['set']>(() => ({
      ok: false,
      error: { kind: 'samePoints' },
    }));

    expect(saveCalibration(calibrationRepositories({ set }), REQUEST)).toEqual({
      kind: 'rejected',
      rejection: { kind: 'samePoints' },
    });
  });

  it('maps a length out of range to outOfRange with its bounds', () => {
    const set = jest.fn<Repositories['calibration']['set']>(() => ({
      ok: false,
      error: {
        kind: 'validation',
        issues: [{ field: 'realLengthCm', code: 'outOfRange', min: 0.1, max: 10_000 }],
      },
    }));

    expect(saveCalibration(calibrationRepositories({ set }), REQUEST)).toEqual({
      kind: 'rejected',
      rejection: { kind: 'outOfRange', min: 0.1, max: 10_000 },
    });
  });

  it('maps any other refused field to other', () => {
    const set = jest.fn<Repositories['calibration']['set']>(() => ({
      ok: false,
      error: { kind: 'validation', issues: [{ field: 'photoId', code: 'required' }] },
    }));

    expect(saveCalibration(calibrationRepositories({ set }), REQUEST)).toEqual({
      kind: 'rejected',
      rejection: { kind: 'other' },
    });
  });

  it('returns a thrown error as failed instead of throwing', () => {
    const set = jest.fn<Repositories['calibration']['set']>(() => {
      throw WRITE_FAILED;
    });

    expect(saveCalibration(calibrationRepositories({ set }), REQUEST)).toEqual({
      kind: 'failed',
      error: WRITE_FAILED,
    });
  });
});

describe('recheckCalibration', () => {
  it('finds the reference measure stored when it is the active one', () => {
    const repositories = calibrationRepositories({ getByPhoto: () => STORED });

    expect(recheckCalibration(repositories, REQUEST)).toEqual({ kind: 'saved' });
  });

  it('finds it not stored when there is none or another one', () => {
    expect(
      recheckCalibration(calibrationRepositories({ getByPhoto: () => null }), REQUEST),
    ).toEqual({ kind: 'not-saved' });
    expect(
      recheckCalibration(
        calibrationRepositories({
          getByPhoto: () => ({ ...STORED, id: '01900000-0000-7000-8000-0000000000d0' }),
        }),
        REQUEST,
      ),
    ).toEqual({ kind: 'not-saved' });
  });

  it('finds it not stored when the active one is broken: the new one cannot be', () => {
    const repositories = calibrationRepositories({
      getByPhoto: () => {
        throw BROKEN;
      },
    });

    expect(recheckCalibration(repositories, REQUEST)).toEqual({ kind: 'not-saved' });
  });

  it('says the photo is gone', () => {
    const repositories = {
      ...calibrationRepositories({ getByPhoto: () => STORED }),
      photo: { findById: () => null } as unknown as Repositories['photo'],
    };

    expect(recheckCalibration(repositories, REQUEST)).toEqual({ kind: 'photo-gone' });
  });

  it('returns a failed read instead of throwing', () => {
    const readFailed = new DatabaseError({ code: 'read-failed', entity: 'calibration' });
    const repositories = calibrationRepositories({
      getByPhoto: () => {
        throw readFailed;
      },
    });

    expect(recheckCalibration(repositories, REQUEST)).toEqual({
      kind: 'failed',
      error: readFailed,
    });
  });
});

describe('isInvalidStoredValue', () => {
  it('is true only for invalid-stored-value', () => {
    expect(isInvalidStoredValue(BROKEN)).toBe(true);
    expect(isInvalidStoredValue(WRITE_FAILED)).toBe(false);
    expect(isInvalidStoredValue(new Error('x'))).toBe(false);
  });
});
