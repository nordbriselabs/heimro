// Saving a transform adjusted by hand (#255) and "Neu laden" after an uncertain save, pure over
// stub repositories: one `photoAlignment.update` per save, home-core's refusals mapped, every error
// caught. Synthetic data only.
import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type AlignmentTransform, type PhotoAlignment } from '@nordbrise/home-core';

import { recheckFineTuning, saveFineTuning } from '../../../features/overlay/save-fine-tuning';
import type { Repositories } from '../../../services/data-access/guarded-repositories';

const STORED: PhotoAlignment = {
  id: '01900000-0000-7000-8000-0000000000e1',
  basePhotoId: '01900000-0000-7000-8000-0000000000a1',
  overlayPhotoId: '01900000-0000-7000-8000-0000000000a2',
  transform: { tx: 0, ty: 0, scale: 1, rotation: 0 },
  controlPoints: [
    { base: { x: 0.25, y: 0.5 }, overlay: { x: 0.25, y: 0.5 } },
    { base: { x: 0.75, y: 0.5 }, overlay: { x: 0.75, y: 0.5 } },
  ],
  errorPx: 0,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
};

const NEXT: AlignmentTransform = {
  tx: 0.12345678,
  ty: -0.98765432,
  scale: 1.23456789,
  rotation: 12.345678,
};
/** `NEXT` as home-core stores it. */
const ROUNDED = { tx: 0.123457, ty: -0.987654, scale: 1.234568, rotation: 12.3457 };

const READ_FAILED = new DatabaseError({ code: 'read-failed', entity: 'photo_alignment' });

type AlignmentRepository = Repositories['photoAlignment'];

const stub = (methods: Partial<AlignmentRepository>) => ({
  photoAlignment: methods as AlignmentRepository,
});

describe('saveFineTuning', () => {
  it('updates the alignment once, with the transform only', () => {
    const update = jest.fn<AlignmentRepository['update']>(() => ({ ok: true, value: STORED }));

    expect(saveFineTuning(stub({ update }), STORED.id, NEXT)).toEqual({ kind: 'saved' });
    expect(update.mock.calls).toEqual([[STORED.id, { transform: NEXT }]]);
  });

  it('maps a refusal, and returns a thrown error instead of throwing', () => {
    const refuse = () => ({ ok: false, error: { kind: 'transform-out-of-range' } }) as const;
    expect(saveFineTuning(stub({ update: refuse }), STORED.id, NEXT)).toEqual({
      kind: 'refused',
      refusal: { kind: 'transform-out-of-range' },
    });

    const fail = () => {
      throw READ_FAILED;
    };
    expect(saveFineTuning(stub({ update: fail }), STORED.id, NEXT)).toEqual({
      kind: 'failed',
      error: READ_FAILED,
    });
  });
});

describe('recheckFineTuning', () => {
  const recheck = (active: PhotoAlignment | null, transform = NEXT) =>
    recheckFineTuning(stub({ getByPair: () => active }), STORED, transform);

  it('finds it saved when the stored transform is the adjusted one, rounded', () => {
    expect(recheck({ ...STORED, transform: ROUNDED })).toEqual({ kind: 'saved' });
    // Just above -180 is stored as 180.
    expect(
      recheck(
        { ...STORED, transform: { ...ROUNDED, rotation: 180 } },
        { ...NEXT, rotation: -179.99999 },
      ),
    ).toEqual({ kind: 'saved' });
  });

  it.each([
    ['tx', 1e-6],
    ['ty', 1e-6],
    ['scale', 1e-6],
    ['rotation', 1e-4],
  ] as const)('finds it not saved when %s differs by one stored decimal', (key, by) => {
    const transform = { ...ROUNDED, [key]: ROUNDED[key] + by };
    expect(recheck({ ...STORED, transform })).toEqual({ kind: 'not-saved' });
  });

  it('leaves when the alignment is gone or replaced', () => {
    expect(recheck(null)).toEqual({ kind: 'leave' });
    expect(recheck({ ...STORED, id: '01900000-0000-7000-8000-0000000000e2' })).toEqual({
      kind: 'leave',
    });
  });

  it('returns a failed read instead of throwing', () => {
    const getByPair = () => {
      throw READ_FAILED;
    };
    expect(recheckFineTuning(stub({ getByPair }), STORED, NEXT)).toEqual({
      kind: 'failed',
      error: READ_FAILED,
    });
  });
});
