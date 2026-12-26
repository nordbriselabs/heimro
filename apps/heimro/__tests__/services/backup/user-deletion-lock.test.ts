import { describe, expect, it, jest } from '@jest/globals';

import {
  isLockedAfterRestore,
  isUserDeletionLocked,
} from '../../../services/backup/user-deletion-lock';
import { RESTORE_MARKERS } from '../../../services/database/data-folder';
import { restoreRecoveryFailedStart } from '../../../services/database/hold-restore-recovery-failed';
import { UNEXPECTED_START } from '../../../services/database/retry-database-start';
import { failedStart } from '../../../test-support/failed-start';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
} from '../../../test-support/fake-leftover-files';

// Synthetic data only. The one check before the user deletes a backup or data set aside (#494).

function filesWith(...names: readonly string[]) {
  const files = createFakeLeftoverFiles();
  for (const name of names) files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${name}`);
  return files;
}

describe('isUserDeletionLocked', () => {
  it.each([
    ['nothing else', []],
    ['data.failed/', ['data.failed/home.db']],
  ])('is locked after a restore that could not be finished, next to %s', (_label, names) => {
    for (const restartRequired of [true, false]) {
      const heldStart = () => restoreRecoveryFailedStart(restartRequired, null);

      expect(isUserDeletionLocked({ files: filesWith(...names), heldStart })).toBe(true);
    }
  });

  it('is locked while no start is held: nobody knows then what the repair found', () => {
    expect(isUserDeletionLocked({ files: filesWith(), heldStart: () => undefined })).toBe(true);
  });

  it.each(['unexpected', 'data-folder-unexpected'] as const)(
    'is open after a start that failed as %s, without a rest of a restore',
    (reason) => {
      const heldStart = () => failedStart(reason);

      expect(isUserDeletionLocked({ files: filesWith('data/home.db'), heldStart })).toBe(false);
    },
  );

  it.each([...RESTORE_MARKERS, 'data.previous'])('is open next to %s only if tolerated', (rest) => {
    const files = filesWith(rest);

    expect(isUserDeletionLocked({ files, heldStart: () => failedStart('unexpected') })).toBe(true);
    const heldStart = () => failedStart('unexpected', [rest]);
    expect(isUserDeletionLocked({ files, heldStart })).toBe(false);
  });

  it('is locked next to a rest that is not the tolerated one', () => {
    const files = filesWith('restore.json', 'data.previous/home.db');
    const heldStart = () => failedStart('unexpected', ['restore.json']);

    expect(isUserDeletionLocked({ files, heldStart })).toBe(true);
  });

  it('takes the lock and the tolerated rests from one look at the slot', () => {
    const heldStart = jest.fn(() => failedStart('unexpected', ['restore.json']));

    isUserDeletionLocked({ files: filesWith('restore.json'), heldStart });

    expect(heldStart).toHaveBeenCalledTimes(1);
  });

  describe('after a start that could not check the data folder', () => {
    const heldStart = () => UNEXPECTED_START;

    it.each([
      ['only data.failed/', ['data.failed/home.db']],
      ['data.failed/ next to data/', ['data/home.db', 'data.failed/home.db']],
      ['only restore-check.started', ['restore-check.started']],
      ['restore-staging/ without data/', ['restore-staging/home.db']],
      ['data.discard/ without data/', ['data.discard/home.db']],
    ])('is locked while a repair may be due: %s', (_label, names) => {
      expect(isUserDeletionLocked({ files: filesWith(...names), heldStart })).toBe(true);
    });

    it.each([
      ['an ordinary data/', ['data/home.db']],
      ['restore-staging/ next to data/', ['data/home.db', 'restore-staging/home.db']],
    ])('is open if no repair is due: %s', (_label, names) => {
      expect(isUserDeletionLocked({ files: filesWith(...names), heldStart })).toBe(false);
    });
  });

  it.each(['unexpected', 'data-folder-unexpected'] as const)(
    'is open next to data.failed/ if the start that failed as %s checked the data folder (#407)',
    (reason) => {
      const files = filesWith('data/home.db', 'data.failed/home.db');

      expect(isUserDeletionLocked({ files, heldStart: () => failedStart(reason) })).toBe(false);
    },
  );

  it.each([
    ['checked the data folder', failedStart('unexpected')],
    ['could not check it', UNEXPECTED_START],
  ])('throws if the document directory cannot be listed, and the start %s', (_label, held) => {
    const files = filesWith();
    files.failOn('list', FAKE_DOCUMENT_DIRECTORY);
    const heldStart = () => held;

    expect(() => isUserDeletionLocked({ files, heldStart })).toThrow('fake: list failed');
  });
});

describe('isLockedAfterRestore', () => {
  it('is true only for restore-recovery-failed', () => {
    expect(isLockedAfterRestore(restoreRecoveryFailedStart(false, null))).toBe(true);
    expect(isLockedAfterRestore(failedStart('data-folder-unexpected'))).toBe(false);
    expect(isLockedAfterRestore(undefined)).toBe(false);
  });
});
