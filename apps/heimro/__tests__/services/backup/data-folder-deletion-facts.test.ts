import { describe, expect, it } from '@jest/globals';

import {
  dataFolderConfirmationStillHolds,
  stayingCopiesOf,
  type DataFolderDeletionFacts,
  type ListedCopies,
} from '../../../services/backup/data-folder-deletion-facts';
import {
  dataFolderOf,
  dataFoldersOf,
  type DataFolderInput,
} from '../../../test-support/data-folders';
import { keptBackupsOf } from '../../../test-support/kept-backups';
import { safetyBackupsOf } from '../../../test-support/safety-backups';

// What the question before the delete of a data folder set aside says (#515). Synthetic data only.

const NAME = 'data.damaged-5';
const CHOSEN: DataFolderInput = { deletableName: NAME };
const UNREAD: DataFolderInput = { deletableName: 'data.damaged-5-unread' };
const UNUSED: DataFolderInput = { deletableName: 'data.damaged-5-unused' };
const STUCK: DataFolderInput = { deletableName: null };
const SAFETY = { backup: 'safety' } as const;
const MANUAL = { takenAt: 1000, shareablePath: '/a.zip' };
const COPY = { takenAt: 2000, sizeInBytes: 1 };

const LISTED: ListedCopies = {
  folders: dataFoldersOf([CHOSEN, UNREAD, UNUSED, STUCK]),
  safety: safetyBackupsOf([SAFETY]),
  kept: keptBackupsOf([MANUAL], { furtherCopies: [COPY] }),
  isDataOpen: true,
};

function factsOf(listed: ListedCopies): DataFolderDeletionFacts {
  const staying = stayingCopiesOf(listed, NAME);
  if (staying === null) throw new Error('test: no folder');
  return { ...staying, folder: dataFolderOf(CHOSEN) };
}

describe('stayingCopiesOf', () => {
  it('counts what stays in all three lists, an unused backup on its own', () => {
    expect(stayingCopiesOf(LISTED, NAME)).toEqual({
      others: {
        dataFolders: 2,
        unusedBackups: 1,
        safetyBackups: 1,
        manualBackups: 1,
        furtherCopies: 1,
      },
      mayHideCopies: false,
      leavesNoReadableBackup: false,
      isDataOpen: true,
    });
  });

  it('is null for a folder that cannot be chosen or is not in the list', () => {
    expect(stayingCopiesOf(LISTED, null)).toBeNull();
    expect(stayingCopiesOf(LISTED, 'data.damaged-6')).toBeNull();
    expect(stayingCopiesOf({ ...LISTED, folders: { status: 'unreadable' } }, NAME)).toBeNull();
  });

  it.each<Partial<ListedCopies>>([
    { safety: { status: 'unreadable' } },
    { kept: { status: 'unreadable' } },
    { kept: keptBackupsOf([], { mayHideCopies: true }) },
  ])('says that more may stay if not all could be read: %j', (change) => {
    expect(stayingCopiesOf({ ...LISTED, ...change }, NAME)).toMatchObject({ mayHideCopies: true });
  });

  it('says if nothing that stays can be read, but not if nothing stays', () => {
    const none = { safety: safetyBackupsOf([]), kept: keptBackupsOf([]) };
    expect(factsOf({ ...LISTED, ...none }).leavesNoReadableBackup).toBe(true);
    expect(factsOf({ ...LISTED, kept: none.kept }).leavesNoReadableBackup).toBe(false);
    expect(factsOf({ ...LISTED, safety: none.safety }).leavesNoReadableBackup).toBe(false);
    const alone = { ...LISTED, ...none, folders: dataFoldersOf([CHOSEN]) };
    expect(factsOf(alone).leavesNoReadableBackup).toBe(false);
  });
});

describe('dataFolderConfirmationStillHolds', () => {
  const confirmed = factsOf(LISTED);

  it('holds for the same lists, also if a manual backup is a further copy now', () => {
    expect(dataFolderConfirmationStillHolds(confirmed, LISTED)).toBe(true);
    const kept = keptBackupsOf([], { furtherCopies: [COPY, { takenAt: 1000, sizeInBytes: 1 }] });
    expect(dataFolderConfirmationStillHolds(confirmed, { ...LISTED, kept })).toBe(true);
  });

  it.each<[string, Partial<ListedCopies>]>([
    ['the folder is gone', { folders: dataFoldersOf([UNREAD, UNUSED, STUCK]) }],
    ['the folders cannot be read', { folders: { status: 'unreadable' } }],
    ['another folder is gone', { folders: dataFoldersOf([CHOSEN, UNUSED, STUCK]) }],
    ['the unused backup is gone', { folders: dataFoldersOf([CHOSEN, UNREAD, STUCK]) }],
    ['the safety backup is gone', { safety: safetyBackupsOf([]) }],
    ['the manual backup is gone', { kept: keptBackupsOf([], { furtherCopies: [COPY] }) }],
    [
      'copies may be hidden',
      { kept: keptBackupsOf([MANUAL], { furtherCopies: [COPY], mayHideCopies: true }) },
    ],
    [
      'nothing that stays can be read any more',
      {
        safety: safetyBackupsOf([{ ...SAFETY, canShareAndRestore: false }]),
        kept: keptBackupsOf([{ ...MANUAL, shareablePath: null }], { furtherCopies: [COPY] }),
      },
    ],
    ['the data was closed', { isDataOpen: false }],
  ])('does not hold if %s', (_case, change) => {
    expect(dataFolderConfirmationStillHolds(confirmed, { ...LISTED, ...change })).toBe(false);
  });
});
