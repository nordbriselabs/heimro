import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { loadStoredFileStat } from '../../../modules/stored-file-stat';
import { appDataLock } from '../../../services/backup/data-lock';
import { createExpoLeftoverFiles } from '../../../services/backup/expo-leftover-files';
import { deleteLiveSafetyBackup } from '../../../services/backup/expo-safety-backup-deletion';
import type { ShownSafetyBackup } from '../../../services/backup/safety-backup-deletion';
import { readSafetyZipState } from '../../../services/backup/safety-backup-list';
import { createNobleSha256 } from '../../../services/backup/sha256';
import { holdRestoreRecoveryFailed } from '../../../services/database/hold-restore-recovery-failed';
import { holdDatabase } from '../../../services/database/live-database-slot';
import type { FileTree } from '../../../services/files/file-stat';
import { failedStart } from '../../../test-support/failed-start';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { storedZip } from '../../../test-support/stored-zip';

// The wiring of the delete of a safety backup (#507): the app's data lock, the database slot and the
// link-safe file adapter, whose own rules `expo-leftover-files.test.ts` covers. Synthetic data only.

jest.mock('../../../services/backup/expo-leftover-files', () => ({
  createExpoLeftoverFiles: jest.fn(),
}));
jest.mock('../../../modules/stored-file-stat', () => ({ loadStoredFileStat: jest.fn() }));

const SAFETY_ZIP = `${FAKE_DOCUMENT_DIRECTORY}/backups/safety/safety.zip`;

let files: FakeLeftoverFiles;
let consoleWarn: jest.SpiedFunction<typeof console.warn>;

function shown(): ShownSafetyBackup {
  const { sizeInBytes, fingerprint } = readSafetyZipState('safety', {
    files,
    createSha256: createNobleSha256,
    reportError: () => undefined,
  });
  return { backup: 'safety', sizeInBytes, fingerprint };
}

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
  consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  delete globalThis.__nordbriseWalloryDataLock;
  delete globalThis.__nordbriseWalloryLiveDatabase;
  consoleWarn.mockRestore();
});

describe('deleteLiveSafetyBackup', () => {
  it('deletes the shown ZIP with the file access of the device', async () => {
    holdDatabase(failedStart('unexpected'));
    await expect(deleteLiveSafetyBackup(shown())).resolves.toEqual({
      status: 'done',
      remains: 'nothing',
    });
    expect(files.bytesOf(SAFETY_ZIP)).toBeUndefined();
    expect(createExpoLeftoverFiles).toHaveBeenCalledWith(loadStoredFileStat);
  });

  it('deletes nothing if the slot is locked while it waits for the app’s data lock', async () => {
    holdDatabase(failedStart('unexpected'));
    let release: () => void = () => undefined;
    const restore = appDataLock().runExclusive(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      { blocksWrites: true },
    );

    const deletion = deleteLiveSafetyBackup(shown());
    await Promise.resolve();
    holdRestoreRecoveryFailed({ restartRequired: false });
    release();
    await restore;

    await expect(deletion).resolves.toEqual({ status: 'restart-required' });
    expect(files.bytesOf(SAFETY_ZIP)).toEqual(storedZip());
  });

  it('hands the confirmation of an unreadable ZIP on, and logs no path', async () => {
    holdDatabase(failedStart('unexpected'));
    files.failOn('readEnd', SAFETY_ZIP);
    const zip = { sizeInBytes: storedZip().length, modifiedAt: 9 };

    await expect(deleteLiveSafetyBackup(shown())).resolves.toEqual({
      status: 'confirm-unreadable',
      zip,
    });
    expect(files.bytesOf(SAFETY_ZIP)).toEqual(storedZip());
    await expect(deleteLiveSafetyBackup(shown(), zip)).resolves.toEqual({
      status: 'done',
      remains: 'nothing',
    });
    expect(consoleWarn).toHaveBeenCalled();
    expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain('/');
  });

  it('rejects and deletes nothing if the native module cannot be loaded', async () => {
    holdDatabase(failedStart('unexpected'));
    jest.mocked(loadStoredFileStat).mockImplementation(() => {
      throw new Error('fake: no module');
    });
    await expect(deleteLiveSafetyBackup(shown())).rejects.toThrow('fake: no module');
    expect(files.bytesOf(SAFETY_ZIP)).toEqual(storedZip());
  });
});
