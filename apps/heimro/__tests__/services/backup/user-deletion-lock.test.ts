import { describe, expect, it, jest } from '@jest/globals';

import {
  isLockedAfterRestore,
  isUserDeletionLocked,
} from '../../../services/backup/user-deletion-lock';
import { RESTORE_MARKERS } from '../../../services/database/data-folder';
import { restoreRecoveryFailedStart } from '../../../services/database/hold-restore-recovery-failed';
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

  it('throws if the document directory cannot be listed', () => {
    const files = filesWith();
    files.failOn('list', FAKE_DOCUMENT_DIRECTORY);
    const heldStart = () => failedStart('unexpected');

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
