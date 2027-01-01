import { describe, expect, it } from '@jest/globals';

import {
  confirmationStillHolds,
  deletionFactsOf,
  factsStillHold,
  type DeletionFacts,
} from '../../../services/backup/deletion-facts';
import type { KeptManualBackups } from '../../../services/backup/kept-manual-backups';
import { keptBackupsOf, type KeptBackupInput } from '../../../test-support/kept-backups';

// What the question before a delete says, and whether it still holds later. Synthetic data only.

const backup = (takenAt: number) => ({ takenAt, shareablePath: null });
const OPEN = { isDataOpen: true };

const FACTS: DeletionFacts = {
  takenAt: 1000,
  kind: 'backup',
  sizeInBytes: 1,
  mayHoldMissingFiles: false,
  mayBeOtherData: false,
  fromNormalMode: true,
  leavesOneWithoutMark: false,
  leavesNoReadableBackup: false,
  mayHoldFinishedPartial: false,
  others: { backups: 1, furtherCopies: 1 },
  mayHideCopies: false,
  isDataOpen: true,
};

describe('deletionFactsOf', () => {
  it('names nothing it does not find', () => {
    expect(deletionFactsOf({ status: 'unreadable' }, 1000, OPEN)).toBeNull();
    expect(deletionFactsOf(keptBackupsOf([backup(1000)]), 2000, OPEN)).toBeNull();
  });

  it('takes a further copy from its own list', () => {
    const kept = keptBackupsOf([backup(1000)], {
      furtherCopies: [{ takenAt: 2000, sizeInBytes: 7 }],
      mayHideCopies: true,
    });

    expect(deletionFactsOf(kept, 2000, { isDataOpen: false })).toEqual({
      ...FACTS,
      takenAt: 2000,
      kind: 'further-copy',
      sizeInBytes: 7,
      fromNormalMode: false,
      leavesNoReadableBackup: true,
      others: { backups: 1, furtherCopies: 0 },
      mayHideCopies: true,
      isDataOpen: false,
    });
  });

  it.each([
    [['may-hold-missing-files'], true, false],
    [['from-other-data'], false, true],
    [['origin-unconfirmed'], false, true],
    [['may-hold-missing-files', 'from-other-data'], true, true],
  ] as const)('gives each reason of %s', (keepReasons, mayHoldMissingFiles, mayBeOtherData) => {
    const kept = keptBackupsOf([{ ...backup(1000), keepReasons }]);

    expect(deletionFactsOf(kept, 1000, OPEN)).toMatchObject({
      mayHoldMissingFiles,
      mayBeOtherData,
    });
  });

  // #692: without a `keep.mark` there is no reason to keep it, but it may still be the last copy.
  it('says that one without protection may hold missing files, also a further copy', () => {
    const kept = keptBackupsOf([{ ...backup(1000), mayHoldMissingFiles: true }], {
      furtherCopies: [{ takenAt: 2000, sizeInBytes: 7, mayHoldMissingFiles: true }],
    });

    for (const takenAt of [1000, 2000]) {
      const facts = deletionFactsOf(kept, takenAt, OPEN);
      expect(facts).toMatchObject({ mayHoldMissingFiles: true, mayBeOtherData: false });
    }
  });

  // #741: the delete takes both files.
  it('knows of a second file that may be a finished backup, also of a further copy', () => {
    const second = { mayHoldFinishedPartial: true };
    const kept = keptBackupsOf([{ ...backup(1000), ...second }, backup(2000)], {
      furtherCopies: [
        { takenAt: 3000, sizeInBytes: 7, ...second },
        { takenAt: 4000, sizeInBytes: 7 },
      ],
    });

    const found = [1000, 2000, 3000, 4000].map(
      (takenAt) => deletionFactsOf(kept, takenAt, OPEN)?.mayHoldFinishedPartial,
    );
    expect(found).toEqual([true, false, true, false]);
  });

  it('does not speak of a second file that a failed delete took already', () => {
    const earlier = { ...FACTS, mayHoldFinishedPartial: true };
    const facts = deletionFactsOf(keptBackupsOf([backup(1000)]), 1000, { ...OPEN, earlier });

    expect(facts?.mayHoldFinishedPartial).toBe(false);
  });

  it.each([
    ['a marked one while an unmarked one stays', true, false, true],
    ['a marked one while a marked one stays', true, true, false],
    ['an unmarked one', false, false, false],
  ])('knows about the mark of the others: %s', (_case, chosen, other, expected) => {
    const kept = keptBackupsOf([
      { ...backup(1000), fromNormalMode: chosen },
      { ...backup(2000), fromNormalMode: other },
    ]);

    expect(deletionFactsOf(kept, 1000, OPEN)?.leavesOneWithoutMark).toBe(expected);
  });

  it.each<[string, readonly KeptBackupInput[], boolean]>([
    ['one that cannot be read', [backup(2000)], true],
    ['none at all', [], false],
    ['one of each', [backup(2000), { takenAt: 3000, shareablePath: '/3000.zip' }], false],
  ])('knows whether one that can be read stays: %s', (_case, others, expected) => {
    // Whether the chosen one can be read right now does not matter: that may be a short read error.
    for (const shareablePath of ['/1000.zip', null]) {
      const kept = keptBackupsOf([{ takenAt: 1000, shareablePath }, ...others]);

      expect(deletionFactsOf(kept, 1000, OPEN)?.leavesNoReadableBackup).toBe(expected);
    }
  });

  it.each<[string, readonly KeptBackupInput[], boolean]>([
    ['is none that can be read', [backup(2000)], true],
    // A short read error can make a good backup look like one (ADR-0034 §7).
    ['does not count as one that cannot', [], false],
  ])('knows that a further copy %s', (_case, others, expected) => {
    const furtherCopies = [{ takenAt: 3000, sizeInBytes: 1 }];
    const kept = keptBackupsOf([backup(1000), ...others], { furtherCopies });

    expect(deletionFactsOf(kept, 1000, OPEN)?.leavesNoReadableBackup).toBe(expected);
  });

  it('keeps the warnings of a delete that failed after it took the markers', () => {
    const earlier = { ...FACTS, mayHoldMissingFiles: true, mayBeOtherData: true };
    const kept = keptBackupsOf([
      { ...backup(1000), fromNormalMode: false },
      { ...backup(2000), fromNormalMode: false },
    ]);

    expect(deletionFactsOf(kept, 1000, { ...OPEN, earlier })).toMatchObject({
      mayHoldMissingFiles: true,
      mayBeOtherData: true,
      leavesOneWithoutMark: true,
    });
    // Its own lost mark is not that of another one.
    const alone = keptBackupsOf([{ ...backup(1000), fromNormalMode: false }]);
    expect(deletionFactsOf(alone, 1000, { ...OPEN, earlier })?.leavesOneWithoutMark).toBe(false);
  });
});

describe('confirmationStillHolds', () => {
  const other = { takenAt: 2000, shareablePath: '/2000.zip' };

  it('compares with the list as it is now', () => {
    const kept = keptBackupsOf([backup(1000), other], {
      furtherCopies: [{ takenAt: 3000, sizeInBytes: 1 }],
    });

    expect(confirmationStillHolds(FACTS, kept, OPEN)).toBe(true);
    expect(confirmationStillHolds(FACTS, kept, { isDataOpen: false })).toBe(false);
  });

  // #741
  it('no longer holds once there is a second file that the question did not name', () => {
    const kept = keptBackupsOf([{ ...backup(1000), mayHoldFinishedPartial: true }, other], {
      furtherCopies: [{ takenAt: 3000, sizeInBytes: 1 }],
    });

    expect(confirmationStillHolds(FACTS, kept, OPEN)).toBe(false);
    const named = { ...FACTS, mayHoldFinishedPartial: true };
    expect(confirmationStillHolds(named, kept, OPEN)).toBe(true);
  });

  it.each<[string, KeptManualBackups, boolean]>([
    ['nothing could be read (ADR-0034 §7)', { status: 'unreadable' }, true],
    ['it is gone', keptBackupsOf([other]), true],
    ['a folder could not be read', keptBackupsOf([other], { mayHideCopies: true }), false],
  ])('knows why the entry is not in the list: %s', (_case, kept, expected) => {
    for (const mayHideCopies of [false, true]) {
      expect(confirmationStillHolds({ ...FACTS, mayHideCopies }, kept, OPEN)).toBe(expected);
    }
  });
});

describe('factsStillHold', () => {
  const said: DeletionFacts = {
    ...FACTS,
    mayHoldMissingFiles: true,
    mayBeOtherData: true,
    leavesOneWithoutMark: true,
    leavesNoReadableBackup: true,
    mayHoldFinishedPartial: true,
    mayHideCopies: true,
    isDataOpen: false,
  };

  it('is true for the same and for fewer warnings', () => {
    expect(factsStillHold(FACTS, FACTS)).toBe(true);
    expect(factsStillHold(said, FACTS)).toBe(true);
  });

  it.each([
    'mayHoldMissingFiles',
    'mayBeOtherData',
    'leavesOneWithoutMark',
    'leavesNoReadableBackup',
    'mayHoldFinishedPartial',
    'mayHideCopies',
    'isDataOpen',
  ] as const)('is false once %s was not said', (fact) => {
    expect(factsStillHold(FACTS, { ...FACTS, [fact]: said[fact] })).toBe(false);
  });

  it('counts what stays, whichever list it is in', () => {
    const now = (backups: number, furtherCopies: number): DeletionFacts => ({
      ...FACTS,
      others: { backups, furtherCopies },
    });
    expect(factsStillHold(FACTS, now(0, 2))).toBe(true);
    expect(factsStillHold(FACTS, now(1, 0))).toBe(false);
    expect(factsStillHold(FACTS, now(2, 1))).toBe(false);
  });
});
