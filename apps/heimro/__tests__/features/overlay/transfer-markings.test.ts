// Transferring the markings (#257) and "Neu laden" after an uncertain transfer, pure over stub
// repositories: one `transferAnnotations` per try, every error caught, and the IDs given out
// decide whether the try landed. Synthetic data only.
import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type AnnotationTransfer } from '@nordbrise/home-core';

import { recheckTransfer, transferMarkings } from '../../../features/overlay/transfer-markings';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import { syntheticAnnotation } from '../../../test-support/fake-read-access';

const ALIGNMENT_ID = '01900000-0000-7000-8000-0000000000e1';
const BASE_ID = '01900000-0000-7000-8000-0000000000a1';
const GIVEN = ['01900000-0000-7000-8000-0000000000d1', '01900000-0000-7000-8000-0000000000d2'];
const OTHER = '01900000-0000-7000-8000-0000000000b1';

const TRANSFER: AnnotationTransfer = {
  transferred: [],
  alreadyTransferred: 1,
  skippedOutside: 0,
  skippedInvalid: 0,
};

type Transfer = Repositories['photoAlignment']['transferAnnotations'];
type ListByPhoto = Repositories['annotation']['listByPhoto'];

function tryWith(transferAnnotations: Transfer) {
  const ids = [...GIVEN];
  const repositories = { photoAlignment: { transferAnnotations } } as unknown as Repositories;
  return transferMarkings({ repositories, newId: () => ids.shift() ?? '' }, ALIGNMENT_ID);
}

const recheck = (listByPhoto: ListByPhoto, givenIds = GIVEN) =>
  recheckTransfer(
    { annotation: { listByPhoto } as Repositories['annotation'] },
    { basePhotoId: BASE_ID },
    givenIds,
  );

describe('transferMarkings', () => {
  it('transfers once along the alignment and records the given IDs', () => {
    const transfer = jest.fn<Transfer>((_id, newId) => {
      newId();
      newId();
      return { ok: true, value: TRANSFER };
    });

    expect(tryWith(transfer)).toEqual({
      outcome: { kind: 'transferred', transfer: TRANSFER },
      givenIds: GIVEN,
    });
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(transfer.mock.calls[0]?.[0]).toBe(ALIGNMENT_ID);
  });

  it('returns a refusal', () => {
    expect(tryWith(() => ({ ok: false, error: { kind: 'different-walls' } }))).toEqual({
      outcome: { kind: 'refused', reason: 'different-walls' },
      givenIds: [],
    });
  });

  it('returns a thrown error with the IDs given out before it', () => {
    const error = new DatabaseError({
      code: 'write-failed',
      entity: null,
      step: 'commit',
      reason: 'error',
    });
    const fail: Transfer = (_id, newId) => {
      newId();
      throw error;
    };

    expect(tryWith(fail)).toEqual({
      outcome: { kind: 'failed', error },
      givenIds: GIVEN.slice(0, 1),
    });
  });
});

describe('recheckTransfer', () => {
  it('finds the try landed by one of its IDs on the base photo, also on a broken marking', () => {
    const listByPhoto = jest.fn<ListByPhoto>(() => [
      { status: 'valid', annotation: syntheticAnnotation(OTHER, BASE_ID) },
      { status: 'valid', annotation: syntheticAnnotation(GIVEN[0] ?? '', BASE_ID) },
    ]);
    expect(recheck(listByPhoto)).toEqual({ kind: 'landed' });
    expect(listByPhoto.mock.calls).toEqual([[BASE_ID]]);

    const broken: ListByPhoto = () => [
      { status: 'invalid', id: GIVEN[1] ?? '', kind: 'line', reason: 'not-json' },
    ];
    expect(recheck(broken)).toEqual({ kind: 'landed' });
  });

  it('finds it not landed when only other markings are there', () => {
    const others: ListByPhoto = () => [
      { status: 'valid', annotation: syntheticAnnotation(OTHER, BASE_ID) },
    ];
    expect(recheck(others)).toEqual({ kind: 'not-saved' });
    expect(recheck(others, [])).toEqual({ kind: 'not-saved' });
  });

  it('returns a failed read instead of throwing', () => {
    const error = new DatabaseError({ code: 'read-failed', entity: 'annotation' });
    expect(
      recheck(() => {
        throw error;
      }),
    ).toEqual({ kind: 'failed', error });
  });
});
