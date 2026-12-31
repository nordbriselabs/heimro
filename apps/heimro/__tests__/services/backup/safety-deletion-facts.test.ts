import { describe, expect, it } from '@jest/globals';

import {
  isSameBackup,
  safetyConfirmationStillHolds,
  safetyDeletionFactsOf,
  type ListedBackups,
} from '../../../services/backup/safety-deletion-facts';
import { keptBackupsOf } from '../../../test-support/kept-backups';
import { safetyBackupsOf, type SafetyBackupInput } from '../../../test-support/safety-backups';

// What the question before the delete of a safety backup says (#514). Synthetic data only.

const SAFETY: SafetyBackupInput = { backup: 'safety' };
const KEPT_A: SafetyBackupInput = { backup: { keptAt: 1 } };
const KEPT_B: SafetyBackupInput = { backup: { keptAt: 2 } };
const MANUAL = { takenAt: 1000, shareablePath: '/a.zip' };
const COPY = { takenAt: 2000, sizeInBytes: 1 };

const LISTED: ListedBackups = {
  safety: safetyBackupsOf([SAFETY, KEPT_A, KEPT_B]),
  kept: keptBackupsOf([MANUAL], { furtherCopies: [COPY] }),
  isDataOpen: true,
};

function factsOf(listed: ListedBackups) {
  const facts = safetyDeletionFactsOf(listed, 'safety');
  if (facts === null) throw new Error('test: no entry');
  return facts;
}

describe('safetyDeletionFactsOf', () => {
  it('counts what stays next to the chosen one', () => {
    expect(factsOf(LISTED)).toEqual({
      entry: expect.objectContaining({ backup: 'safety' }),
      others: { safetyBackups: 2, manualBackups: 1, furtherCopies: 1 },
      mayHideCopies: false,
      leavesNoReadableBackup: false,
      isDataOpen: true,
    });
    expect(safetyDeletionFactsOf(LISTED, { keptAt: 2 })?.entry.backup).toEqual({ keptAt: 2 });
  });

  it('is null for an entry the list does not have, or a list that cannot be read', () => {
    expect(safetyDeletionFactsOf(LISTED, { keptAt: 3 })).toBeNull();
    const safety = { status: 'unreadable' } as const;
    expect(safetyDeletionFactsOf({ ...LISTED, safety }, 'safety')).toBeNull();
  });

  it.each([{ status: 'unreadable' } as const, keptBackupsOf([], { mayHideCopies: true })])(
    'says that more may stay if not every manual backup could be read',
    (kept) => {
      expect(factsOf({ ...LISTED, kept })).toMatchObject({ mayHideCopies: true });
    },
  );

  it('says if nothing that stays can be read, but not if nothing stays', () => {
    const unusable = { canShareAndRestore: false };
    const safety = safetyBackupsOf([SAFETY, { ...KEPT_A, ...unusable }]);
    const kept = keptBackupsOf([{ ...MANUAL, shareablePath: null }], { furtherCopies: [COPY] });
    expect(factsOf({ ...LISTED, safety, kept }).leavesNoReadableBackup).toBe(true);
    expect(factsOf({ ...LISTED, safety }).leavesNoReadableBackup).toBe(false);
    const alone = { ...LISTED, safety: safetyBackupsOf([SAFETY]), kept: keptBackupsOf([]) };
    expect(factsOf(alone).leavesNoReadableBackup).toBe(false);
  });
});

describe('safetyConfirmationStillHolds', () => {
  const confirmed = factsOf(LISTED);

  it('holds for the same lists, also if a manual backup is a further copy now', () => {
    expect(safetyConfirmationStillHolds(confirmed, LISTED)).toBe(true);
    const furtherCopies = [COPY, { takenAt: 1000, sizeInBytes: 1 }];
    const kept = keptBackupsOf([], { furtherCopies });
    expect(safetyConfirmationStillHolds(confirmed, { ...LISTED, kept })).toBe(true);
  });

  it.each<[string, Partial<ListedBackups>]>([
    ['the entry is gone', { safety: safetyBackupsOf([KEPT_A, KEPT_B]) }],
    ['the list cannot be read', { safety: { status: 'unreadable' } }],
    ['another safety backup is gone', { safety: safetyBackupsOf([SAFETY, KEPT_A]) }],
    ['the manual backup is gone', { kept: keptBackupsOf([], { furtherCopies: [COPY] }) }],
    [
      'copies may be hidden',
      { kept: keptBackupsOf([MANUAL], { furtherCopies: [COPY], mayHideCopies: true }) },
    ],
    ['the data was closed', { isDataOpen: false }],
    [
      'nothing that stays can be read any more',
      {
        safety: safetyBackupsOf([
          SAFETY,
          { ...KEPT_A, canShareAndRestore: false },
          { ...KEPT_B, canShareAndRestore: false },
        ]),
        kept: keptBackupsOf([{ ...MANUAL, shareablePath: null }], { furtherCopies: [COPY] }),
      },
    ],
  ])('does not hold if %s', (_case, change) => {
    expect(safetyConfirmationStillHolds(confirmed, { ...LISTED, ...change })).toBe(false);
  });
});

it('tells the names of two backups apart', () => {
  expect(isSameBackup('safety', 'safety')).toBe(true);
  expect(isSameBackup('safety', { keptAt: 1 })).toBe(false);
  expect(isSameBackup({ keptAt: 1 }, 'safety')).toBe(false);
  expect(isSameBackup({ keptAt: 1 }, { keptAt: 1 })).toBe(true);
  expect(isSameBackup({ keptAt: 1 }, { keptAt: 2 })).toBe(false);
});
