import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { loadStoredFileStat } from '../../../modules/stored-file-stat';
import { appDataLock } from '../../../services/backup/data-lock';
import {
  isLiveDataOpen,
  keptLiveManualBackups,
} from '../../../services/backup/expo-kept-manual-backups';
import { createExpoLeftoverFiles } from '../../../services/backup/expo-leftover-files';
import { deleteLiveSafetyBackup } from '../../../services/backup/expo-safety-backup-deletion';
import { liveSafetyBackups } from '../../../services/backup/expo-safety-backup-list';
import {
  readSafetyZipState,
  type SafetyBackupEntry,
} from '../../../services/backup/safety-backup-list';
import {
  safetyDeletionFactsOf,
  type SafetyDeletionFacts,
} from '../../../services/backup/safety-deletion-facts';
import { createNobleSha256 } from '../../../services/backup/sha256';
import { markCheckStuck } from '../../../services/backup/stuck-check';
import { holdRestoreRecoveryFailed } from '../../../services/database/hold-restore-recovery-failed';
import { holdDatabase } from '../../../services/database/live-database-slot';
import type { FileTree } from '../../../services/files/file-stat';
import { failedStart } from '../../../test-support/failed-start';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { keptBackupsOf } from '../../../test-support/kept-backups';
import { safetyBackupsOf } from '../../../test-support/safety-backups';
import { storedZip } from '../../../test-support/stored-zip';

// The wiring of the delete of a safety backup (#507, #514): the app's data lock, the database slot, both
// lists read again and the link-safe file adapter, whose own rules `expo-leftover-files.test.ts` covers.
// Synthetic data only.

jest.mock('../../../services/backup/expo-leftover-files', () => ({
  createExpoLeftoverFiles: jest.fn(),
}));
jest.mock('../../../services/backup/expo-kept-manual-backups', () => ({
  keptLiveManualBackups: jest.fn(),
  isLiveDataOpen: jest.fn(),
}));
jest.mock('../../../services/backup/expo-safety-backup-list', () => ({
  liveSafetyBackups: jest.fn(),
}));
jest.mock('../../../modules/stored-file-stat', () => ({ loadStoredFileStat: jest.fn() }));

const SAFETY_ZIP = `${FAKE_DOCUMENT_DIRECTORY}/backups/safety/safety.zip`;
const KEPT = keptBackupsOf([{ takenAt: 2000, shareablePath: '/backup.zip' }]);

let files: FakeLeftoverFiles;
let consoleWarn: jest.SpiedFunction<typeof console.warn>;

function entry(): SafetyBackupEntry {
  const { sizeInBytes, fingerprint, endsIntact } = readSafetyZipState('safety', {
    files,
    createSha256: createNobleSha256,
    reportError: () => undefined,
  });
  return {
    backup: 'safety',
    date: null,
    canShareAndRestore: endsIntact,
    sizeInBytes,
    fingerprint,
  };
}

function facts(): SafetyDeletionFacts {
  const safety = safetyBackupsOf([entry(), { backup: { keptAt: 5 } }]);
  jest.mocked(liveSafetyBackups).mockResolvedValue(safety);
  const said = safetyDeletionFactsOf({ safety, kept: KEPT, isDataOpen: true }, 'safety');
  if (said === null) throw new Error('test: no entry');
  return said;
}

const remove = (signal = { aborted: false }) => deleteLiveSafetyBackup({ facts: facts(), signal });

/** Holds the app's data lock until the returned function is called. */
function holdLock(): () => Promise<void> {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = appDataLock().runExclusive(() => released, { blocksWrites: true });
  return () => {
    release();
    return held;
  };
}

const expectUntouched = () => expect(files.bytesOf(SAFETY_ZIP)).toEqual(storedZip());

beforeEach(() => {
  files = createFakeLeftoverFiles();
  files.addFile(SAFETY_ZIP, storedZip());
  const refuse = (): never => {
    throw new Error('test: not used by the delete');
  };
  const fileTree: FileTree = {
    lstat: (path) => {
      const bytes = files.bytesOf(path);
      return bytes === undefined ? null : { type: 'file', size: bytes.length, mtimeMs: 9 };
    },
    realpath: (path) => path,
    list: refuse,
    unlink: refuse,
    removeEmptyDirectory: refuse,
  };
  jest.mocked(loadStoredFileStat).mockReset().mockReturnValue(fileTree);
  jest.mocked(createExpoLeftoverFiles).mockReset().mockReturnValue(files);
  jest.mocked(keptLiveManualBackups).mockReset().mockResolvedValue(KEPT);
  jest.mocked(isLiveDataOpen).mockReset().mockReturnValue(true);
  jest.mocked(liveSafetyBackups).mockReset();
  consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  holdDatabase(failedStart('unexpected'));
});

afterEach(() => {
  delete globalThis.__nordbriseWalloryDataLock;
  delete globalThis.__nordbriseWalloryLiveDatabase;
  delete globalThis.__nordbriseHeimroStuckCheck;
  consoleWarn.mockRestore();
});

describe('deleteLiveSafetyBackup', () => {
  it('deletes the shown ZIP with the file access of the device', async () => {
    await expect(remove()).resolves.toEqual({ status: 'done', remains: 'nothing' });
    expect(files.bytesOf(SAFETY_ZIP)).toBeUndefined();
    expect(createExpoLeftoverFiles).toHaveBeenCalledWith(loadStoredFileStat);
    // The question says nothing of missing files, so nobody looks for them under the lock (#698).
    expect(jest.mocked(keptLiveManualBackups).mock.calls).toEqual([['no-search']]);
  });

  it('deletes nothing if the slot is locked while it waits for the app’s data lock', async () => {
    const release = holdLock();
    const deletion = remove();
    await Promise.resolve();
    holdRestoreRecoveryFailed({ restartRequired: false });
    await release();

    await expect(deletion).resolves.toEqual({ status: 'restart-required' });
    expectUntouched();
  });

  it('hands the confirmation of an unreadable ZIP on, and logs no path', async () => {
    files.failOn('readEnd', SAFETY_ZIP);
    const zip = { sizeInBytes: storedZip().length, modifiedAt: 9 };
    const signal = { aborted: false };

    await expect(remove()).resolves.toEqual({ status: 'confirm-unreadable', zip });
    expectUntouched();
    await expect(
      deleteLiveSafetyBackup({ facts: facts(), confirmedUnreadable: zip, signal }),
    ).resolves.toEqual({ status: 'done', remains: 'nothing' });
    expect(consoleWarn).toHaveBeenCalled();
    expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain('/');
  });

  it('rejects and deletes nothing if the native module cannot be loaded', async () => {
    jest.mocked(loadStoredFileStat).mockImplementation(() => {
      throw new Error('fake: no module');
    });
    await expect(remove()).rejects.toThrow('fake: no module');
    expectUntouched();
  });

  it('reads both lists only under the lock, and deletes nothing if fewer copies stay', async () => {
    const release = holdLock();
    const deletion = remove();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(liveSafetyBackups).not.toHaveBeenCalled();
    expect(keptLiveManualBackups).not.toHaveBeenCalled();
    jest.mocked(keptLiveManualBackups).mockResolvedValue(keptBackupsOf([]));
    await release();

    await expect(deletion).resolves.toEqual({ status: 'reload' });
    expectUntouched();
  });

  it('deletes nothing if the data was closed since the question', async () => {
    jest.mocked(isLiveDataOpen).mockReturnValue(false);
    await expect(remove()).resolves.toEqual({ status: 'reload' });
    expectUntouched();
  });

  it('deletes nothing once it was called off', async () => {
    const signal = { aborted: false };
    const release = holdLock();
    const deletion = remove(signal);
    signal.aborted = true;
    await release();

    await expect(deletion).resolves.toEqual({ status: 'cancelled' });
    expectUntouched();
  });

  it('ends at once if a backup or restore hangs, and deletes nothing even later', async () => {
    const release = holdLock();
    const deletion = remove();
    markCheckStuck();

    await expect(deletion).resolves.toEqual({ status: 'check-stuck' });
    await expect(remove()).resolves.toEqual({ status: 'check-stuck' });
    await release();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expectUntouched();
  });
});
