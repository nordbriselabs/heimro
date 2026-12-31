import { describe, expect, it } from '@jest/globals';

import {
  deletionFactsOf,
  factsStillHold,
  type DeletionFacts,
} from '../../../services/backup/deletion-facts';
import { keptBackupsOf } from '../../../test-support/kept-backups';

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

describe('factsStillHold', () => {
  const said: DeletionFacts = {
    ...FACTS,
    mayHoldMissingFiles: true,
    mayBeOtherData: true,
    leavesOneWithoutMark: true,
    mayHideCopies: true,
    isDataOpen: false,
  };

  it('is true for the same, for fewer warnings and without the entry', () => {
    expect(factsStillHold(FACTS, FACTS)).toBe(true);
    expect(factsStillHold(said, FACTS)).toBe(true);
    expect(factsStillHold(FACTS, null)).toBe(true);
  });

  it.each([
    'mayHoldMissingFiles',
    'mayBeOtherData',
    'leavesOneWithoutMark',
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
