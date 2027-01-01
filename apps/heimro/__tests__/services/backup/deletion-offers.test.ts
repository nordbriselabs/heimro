// Which backup is proposed first when storage runs out (#291). A wrong order can cost the last good copy.
// Synthetic data only.
import { describe, expect, it } from '@jest/globals';

import { deletionFactsOf } from '../../../services/backup/deletion-facts';
import { deletionOffersOf, type FailedFacts } from '../../../services/backup/deletion-offers';
import type { KeptManualBackups } from '../../../services/backup/kept-manual-backups';
import type { ListedBackup } from '../../../services/backup/listed-backup';
import type { SafetyBackupList } from '../../../services/backup/safety-backup-list';
import { keptBackupsOf, type KeptBackupInput } from '../../../test-support/kept-backups';
import { safetyBackupsOf, safetyEntryOf } from '../../../test-support/safety-backups';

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

const NONE_FAILED: FailedFacts = () => undefined;

/** Each offer as a short name, in order. */
function order(
  kept: KeptManualBackups | null,
  safety: SafetyBackupList | null = NO_SAFETY,
  failedFacts = NONE_FAILED,
  restored: ListedBackup | null = null,
) {
  return deletionOffersOf({ kept, safety, isDataOpen: true }, failedFacts, restored).map(
    (offer) => {
      if (offer.kind === 'manual') return offer.backup.takenAt;
      const { backup: name } = offer.facts.entry;
      return name === 'safety' ? name : `kept ${name.keptAt}`;
    },
  );
}

/** Each manual offer with the one it says stays. */
const counterparts = (kept: KeptManualBackups) =>
  deletionOffersOf({ kept, safety: NO_SAFETY, isDataOpen: true }, NONE_FAILED, null).map((offer) =>
    offer.kind === 'manual' ? [offer.backup.takenAt, offer.counterpart?.takenAt ?? null] : null,
  );

describe('deletionOffersOf', () => {
  // ADR-0014 §7.8: whoever deletes it loses the backup the restore needs (#517).
  it.each<[string, ListedBackup, readonly (number | string)[]]>([
    ['a manual one', { kind: 'manual', takenAt: 1, zipPath: '/1.zip' }, [2, 'safety', 'kept 1', 3]],
    [
      'a protected one',
      { kind: 'manual', takenAt: 3, zipPath: '/3.zip' },
      [1, 2, 'safety', 'kept 1'],
    ],
    [
      'safety.zip, also if another ZIP has its name by now',
      { kind: 'safety', entry: safetyEntryOf({ backup: 'safety', fingerprint: 'earlier' }) },
      [1, 2, 'kept 1', 3],
    ],
    [
      'one that was set aside',
      { kind: 'safety', entry: safetyEntryOf({ backup: { keptAt: 1 } }) },
      [1, 2, 'safety', 3],
    ],
  ])('never proposes the backup that is being restored: %s', (_, restored, expected) => {
    const kept = keptBackupsOf([backup(3, PROTECTED), backup(2), backup(1)]);
    const safety = safetyBackupsOf([{ backup: 'safety' }, { backup: { keptAt: 1 } }]);

    expect(order(kept, safety, NONE_FAILED, restored)).toEqual(expected);
    expect(order(kept, safety)).toEqual([1, 2, 'safety', 'kept 1', 3]);
  });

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

  // #719, #741: the app judged the ZIP, but not the file next to it, and a delete takes both.
  it.each<[string, Partial<KeptBackupInput>, readonly number[]]>([
    ['damaged', CUT_SHORT, [1, 3]],
    ['intact', {}, [1, 3]],
    ['intact and protected', PROTECTED, [3, 1]],
  ])(
    'never proposes one next to a *.partial that may be a finished backup: %s',
    (_, state, expected) => {
      const kept = keptBackupsOf([
        backup(3),
        backup(2, { ...state, mayHoldFinishedPartial: true }),
        backup(1, state),
      ]);

      expect(order(kept)).toEqual(expected);
    },
  );

  it('still names an intact one next to such a file as the one that stays', () => {
    const kept = keptBackupsOf([
      backup(2, { ...UNMARKED, mayHoldFinishedPartial: true }),
      backup(1),
    ]);

    expect(counterparts(kept)).toEqual([[1, 2]]);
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

    expect(counterparts(kept)).toEqual([
      [2, 3],
      [4, 3],
      [3, 4],
    ]);
  });

  it.each([
    [
      'unreadable',
      UNREADABLE,
      [
        [3, 1],
        [1, 3],
      ],
    ],
    [
      'not intact',
      CUT_SHORT,
      [
        [2, null],
        [3, 1],
        [1, 3],
      ],
    ],
  ] as const)('never names one that is %s, but an older intact one', (_, broken, expected) => {
    const kept = keptBackupsOf([backup(3, UNMARKED), backup(2, broken), backup(1)]);

    expect(counterparts(kept)).toEqual(expected);
  });

  it.each([UNREADABLE, CUT_SHORT])('names none if only a broken one differs: %o', (broken) => {
    const kept = keptBackupsOf([backup(2, UNMARKED), backup(1, broken)]);

    expect(counterparts(kept).at(-1)).toEqual([2, null]);
  });

  it.each(['mayBeOtherData', 'mayHoldMissingFiles'] as const)(
    'keeps one last whose failed delete said %s, also if its markers are gone',
    (warning) => {
      const kept = keptBackupsOf([backup(2), backup(1, UNMARKED)]);
      const facts = deletionFactsOf(kept, 1, { isDataOpen: true });
      const failed: FailedFacts = (takenAt) =>
        takenAt === 1 && facts !== null ? { ...facts, [warning]: true } : undefined;

      expect(order(kept, safetyBackupsOf([{ backup: 'safety' }]), failed)).toEqual([
        2,
        'safety',
        1,
      ]);
    },
  );

  it('still counts a mark that a failed delete took', () => {
    const kept = keptBackupsOf([backup(2), backup(1)]);
    const facts = deletionFactsOf(kept, 1, { isDataOpen: true });
    const now = keptBackupsOf([backup(2, UNMARKED), backup(1, UNMARKED)]);

    expect(
      order(now, NO_SAFETY, (takenAt) => (takenAt === 1 ? (facts ?? undefined) : undefined)),
    ).toEqual([2, 1]);
  });
});
