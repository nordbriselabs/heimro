import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { loadStoredFileStat } from '../../../modules/stored-file-stat';
import { appDataLock } from '../../../services/backup/data-lock';
import { createExpoLeftoverFiles } from '../../../services/backup/expo-leftover-files';
import {
  deleteLiveFurtherCopy,
  deleteLiveShownBackup,
} from '../../../services/backup/expo-shown-backup-deletion';
import { holdRestoreRecoveryFailed } from '../../../services/database/hold-restore-recovery-failed';
import { holdDatabase } from '../../../services/database/live-database-slot';
import { failedStart } from '../../../test-support/failed-start';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { storedZip } from '../../../test-support/stored-zip';

// The wiring of the backup screen's delete (#494): the app's data lock, the database slot and the
// link-safe file adapter, whose own rules `expo-leftover-files.test.ts` covers. Synthetic data only.

jest.mock('../../../services/backup/expo-leftover-files', () => ({
  createExpoLeftoverFiles: jest.fn(),
}));
jest.mock('../../../modules/stored-file-stat', () => ({ loadStoredFileStat: jest.fn() }));

const MANUAL = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual`;
const BACKUP = `${MANUAL}/2000/Heimro-Backup.zip`;
const COPY = `${MANUAL}/3000/other.partial`;
const SHOWN = { backups: [2000], furtherCopies: [3000] };

const deletes = [
  ['deleteLiveShownBackup', () => deleteLiveShownBackup(2000, SHOWN), BACKUP, COPY],
  ['deleteLiveFurtherCopy', () => deleteLiveFurtherCopy(3000), COPY, BACKUP],
] as const;

let files: FakeLeftoverFiles;
let consoleWarn: jest.SpiedFunction<typeof console.warn>;

beforeEach(() => {
  files = createFakeLeftoverFiles();
  files.addFile(BACKUP, storedZip());
  files.addFile(COPY, storedZip());
  jest.mocked(createExpoLeftoverFiles).mockReset().mockReturnValue(files);
  consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  delete globalThis.__nordbriseWalloryDataLock;
  delete globalThis.__nordbriseWalloryLiveDatabase;
  consoleWarn.mockRestore();
});

describe.each(deletes)('%s', (_name, run, chosen, other) => {
  it('deletes the chosen folder only, with the file access of the device', async () => {
    holdDatabase(failedStart('unexpected'));

    await expect(run()).resolves.toEqual({ status: 'done', remains: 'nothing' });

    expect(files.bytesOf(chosen)).toBeUndefined();
    expect(files.bytesOf(other)).toEqual(storedZip());
    expect(createExpoLeftoverFiles).toHaveBeenCalledWith(loadStoredFileStat);
  });

  it('deletes nothing if the slot is locked while it waits for the app’s data lock', async () => {
    holdDatabase(failedStart('unexpected'));
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data.failed/home.db`);
    const before = files.entries();
    let release: () => void = () => undefined;
    const restore = appDataLock().runExclusive(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      { blocksWrites: true },
    );

    const deletion = run();
    await Promise.resolve();
    holdRestoreRecoveryFailed({ restartRequired: false });
    release();
    await restore;

    await expect(deletion).resolves.toEqual({ status: 'restart-required' });
    expect(files.entries()).toEqual(before);
  });

  it('deletes next to a rest the held start tolerates, and next to no other', async () => {
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data.previous/home.db`);
    globalThis.__nordbriseWalloryLiveDatabase = failedStart('unexpected', ['restore.json']);

    await expect(run()).resolves.toEqual({ status: 'restart-required' });
    expect(files.bytesOf(chosen)).toEqual(storedZip());

    globalThis.__nordbriseWalloryLiveDatabase = failedStart('unexpected', ['data.previous']);
    await expect(run()).resolves.toEqual({ status: 'done', remains: 'nothing' });
    expect(files.entries()).toContain('data.previous/home.db');
  });

  it('logs an error without a path or a folder name', async () => {
    holdDatabase(failedStart('unexpected'));
    const folder = chosen.slice(0, chosen.lastIndexOf('/'));
    files.failOn('removeDirectory', folder);

    await expect(run()).resolves.toEqual({ status: 'done', remains: 'zip' });

    expect(consoleWarn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(consoleWarn.mock.calls);
    expect(logged).not.toContain('/');
    expect(logged).not.toContain(folder.slice(folder.lastIndexOf('/') + 1));
  });

  it('rejects if the file access cannot be set up', async () => {
    holdDatabase(failedStart('unexpected'));
    jest.mocked(createExpoLeftoverFiles).mockImplementation(() => {
      throw new Error('fake: no document directory');
    });

    await expect(run()).rejects.toThrow('fake: no document directory');
  });
});
