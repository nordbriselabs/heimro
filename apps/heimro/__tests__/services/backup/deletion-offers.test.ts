// Which backup is proposed first when storage runs out (#291). A wrong order can cost the last good copy.
// Synthetic data only.
import { describe, expect, it } from '@jest/globals';

import { deletionOffersOf } from '../../../services/backup/deletion-offers';
import type { KeptManualBackups } from '../../../services/backup/kept-manual-backups';
import type { SafetyBackupList } from '../../../services/backup/safety-backup-list';
import { keptBackupsOf, type KeptBackupInput } from '../../../test-support/kept-backups';
import { safetyBackupsOf } from '../../../test-support/safety-backups';

const backup = (takenAt: number, rest: Partial<KeptBackupInput> = {}): KeptBackupInput => ({
  takenAt,
  shareablePath: `/manual/${takenAt}.zip`,
  ...rest,
});
const UNMARKED = { fromNormalMode: false } as const;
const CUT_SHORT = { shareablePath: null, isNotIntact: true } as const;
const UNREADABLE = { shareablePath: null } as const;
const PROTECTED = { keepReasons: ['from-other-data'] } as const;
const MISSING = { mayHoldMissingFiles: true } as const;
const NO_SAFETY = safetyBackupsOf([]);

/** Each offer as a short name, in order. */
function order(kept: KeptManualBackups | null, safety: SafetyBackupList | null = NO_SAFETY) {
  return deletionOffersOf(kept, safety).map((offer) => {
    if (offer.kind === 'manual') return offer.backup.takenAt;
    return offer.entry.backup === 'safety' ? 'safety' : `kept ${offer.entry.backup.keptAt}`;
  });
}

describe('deletionOffersOf', () => {
  it('proposes the only backup', () => {
    expect(order(keptBackupsOf([backup(1)]))).toEqual([1]);
  });

  it.each([
    ['older', [backup(2), backup(1, UNMARKED)], [1, 2]],
    ['newer', [backup(2, UNMARKED), backup(1)], [2, 1]],
  ] as const)(
    'proposes the one without the mark first, also if it is %s',
    (_, backups, expected) => {
      expect(order(keptBackupsOf(backups))).toEqual(expected);
    },
  );

  it('proposes the oldest first among more than two of a kind', () => {
    const kept = keptBackupsOf([backup(4), backup(3, UNMARKED), backup(2), backup(1, UNMARKED)]);

    expect(order(kept)).toEqual([1, 3, 2, 4]);
  });

  it('does not go by the mark alone: a damaged one with it goes before an intact one without', () => {
    expect(order(keptBackupsOf([backup(2, UNMARKED), backup(1, CUT_SHORT)]))).toEqual([1, 2]);
  });

  it('proposes one that may hold the last copy of a file after one that does not', () => {
    const kept = keptBackupsOf([backup(2), backup(1, { ...UNMARKED, ...MISSING })]);

    expect(order(kept)).toEqual([2, 1]);
  });

  it('proposes protected ones last, after the safety backups', () => {
    const kept = keptBackupsOf([backup(3), backup(2, { ...UNMARKED, ...PROTECTED }), backup(1)]);

    expect(order(kept, safetyBackupsOf([{ backup: 'safety' }]))).toEqual([1, 3, 'safety', 2]);
  });

  it('proposes unusable safety backups first, then safety.zip, then the oldest', () => {
    const safety = safetyBackupsOf([
      { backup: 'safety' },
      { backup: { keptAt: 9 } },
      { backup: { keptAt: 8 } },
      { backup: { keptAt: 7 }, canShareAndRestore: false },
    ]);

    expect(order(keptBackupsOf([]), safety)).toEqual(['kept 7', 'safety', 'kept 8', 'kept 9']);
  });

  it('never proposes what cannot be read right now: it may be a good one', () => {
    const kept = keptBackupsOf([backup(1, UNREADABLE)], {
      furtherCopies: [{ takenAt: 2, sizeInBytes: 1 }],
    });
    const safety = safetyBackupsOf([
      { backup: 'safety', fingerprint: null, canShareAndRestore: false },
    ]);

    expect(order(kept, safety)).toEqual([]);
  });

  it('proposes nothing before the manual backups were read, and what it knows after that', () => {
    const safety = safetyBackupsOf([{ backup: 'safety' }]);

    expect(order(null, safety)).toEqual([]);
    expect(order({ status: 'unreadable' }, safety)).toEqual(['safety']);
    expect(order(keptBackupsOf([backup(1)]), null)).toEqual([1]);
    expect(order(keptBackupsOf([backup(1)]), { status: 'unreadable' })).toEqual([1]);
  });

  it('names the newest one that stays and differs in the mark', () => {
    const kept = keptBackupsOf([backup(4, UNMARKED), backup(3), backup(2, UNMARKED)]);

    const counterparts = deletionOffersOf(kept, NO_SAFETY).map((offer) =>
      offer.kind === 'manual' ? [offer.backup.takenAt, offer.counterpart?.takenAt] : null,
    );

    expect(counterparts).toEqual([
      [2, 3],
      [4, 3],
      [3, 4],
    ]);
  });
});
