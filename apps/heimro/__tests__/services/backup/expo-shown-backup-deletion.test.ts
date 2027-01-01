import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { loadStoredFileStat } from '../../../modules/stored-file-stat';
import { appDataLock } from '../../../services/backup/data-lock';
import type { DeletionFacts } from '../../../services/backup/deletion-facts';
import {
  isLiveDataOpen,
  keptLiveManualBackups,
} from '../../../services/backup/expo-kept-manual-backups';
import { createExpoLeftoverFiles } from '../../../services/backup/expo-leftover-files';
import { deleteLiveManualBackup } from '../../../services/backup/expo-shown-backup-deletion';
import { markCheckStuck } from '../../../services/backup/stuck-check';
import { holdRestoreRecoveryFailed } from '../../../services/database/hold-restore-recovery-failed';
import { holdDatabase } from '../../../services/database/live-database-slot';
import { failedStart } from '../../../test-support/failed-start';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { keptBackupsOf } from '../../../test-support/kept-backups';
import { storedZip } from '../../../test-support/stored-zip';

// The wiring of the backup screen's delete (#494, #513): the app's data lock, the database slot, the list
// read again and the link-safe file adapter, whose own rules `expo-leftover-files.test.ts` covers.
// Synthetic data only.

jest.mock('../../../services/backup/expo-leftover-files', () => ({
  createExpoLeftoverFiles: jest.fn(),
}));
jest.mock('../../../services/backup/expo-kept-manual-backups', () => ({
  keptLiveManualBackups: jest.fn(),
  isLiveDataOpen: jest.fn(),
}));
jest.mock('../../../modules/stored-file-stat', () => ({ loadStoredFileStat: jest.fn() }));

const MANUAL = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual`;
const BACKUP = `${MANUAL}/2000/Heimro-Backup.zip`;
const COPY = `${MANUAL}/3000/other.partial`;
const SHOWN = { backups: [2000], furtherCopies: [3000] };
const KEPT = keptBackupsOf([{ takenAt: 2000, shareablePath: BACKUP }], {
  furtherCopies: [{ takenAt: 3000, sizeInBytes: 1 }],
});

const FACTS: DeletionFacts = {
  takenAt: 2000,
  kind: 'backup',
  sizeInBytes: 1,
  mayHoldMissingFiles: false,
  mayBeOtherData: false,
  fromNormalMode: true,
  leavesOneWithoutMark: false,
  leavesNoReadableBackup: false,
  mayHoldFinishedPartial: false,
  others: { backups: 0, furtherCopies: 1 },
  mayHideCopies: false,
  isDataOpen: true,
};
const COPY_FACTS: DeletionFacts = {
  ...FACTS,
  takenAt: 3000,
  kind: 'further-copy',
  others: { backups: 1, furtherCopies: 0 },
};

const deletion = (facts: DeletionFacts, signal = { aborted: false }) =>
  deleteLiveManualBackup({ facts, shown: SHOWN, signal });

const deletes = [
  ['a backup', FACTS, BACKUP, COPY],
  ['a further copy', COPY_FACTS, COPY, BACKUP],
] as const;

let files: FakeLeftoverFiles;
let consoleWarn: jest.SpiedFunction<typeof console.warn>;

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

beforeEach(() => {
  files = createFakeLeftoverFiles();
  files.addFile(BACKUP, storedZip());
  files.addFile(COPY, storedZip());
  jest.mocked(createExpoLeftoverFiles).mockReset().mockReturnValue(files);
  jest.mocked(keptLiveManualBackups).mockReset().mockResolvedValue(KEPT);
  jest.mocked(isLiveDataOpen).mockReset().mockReturnValue(true);
  consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  delete globalThis.__nordbriseWalloryDataLock;
  delete globalThis.__nordbriseWalloryLiveDatabase;
  delete globalThis.__nordbriseHeimroStuckCheck;
  consoleWarn.mockRestore();
});

describe.each(deletes)('deleting %s', (_name, facts, chosen, other) => {
  const run = () => deletion(facts);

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
    const release = holdLock();

    const running = run();
    await Promise.resolve();
    holdRestoreRecoveryFailed({ restartRequired: false });
    await release();

    await expect(running).resolves.toEqual({ status: 'restart-required' });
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

  // #513: the backup it waited for can protect the chosen one, or replace one that was to stay.
  it('reads the list again only under the lock, and deletes nothing if a fact changed', async () => {
    holdDatabase(failedStart('unexpected'));
    const release = holdLock();
    const running = run();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(keptLiveManualBackups).not.toHaveBeenCalled();
    jest
      .mocked(keptLiveManualBackups)
      .mockResolvedValue(keptBackupsOf([{ takenAt: facts.takenAt, shareablePath: null }]));
    await release();

    await expect(running).resolves.toEqual({ status: 'reload' });
    expect(files.bytesOf(chosen)).toEqual(storedZip());
  });

  it('deletes nothing if the data was closed since the question', async () => {
    holdDatabase(failedStart('unexpected'));
    jest.mocked(isLiveDataOpen).mockReturnValue(false);

    await expect(run()).resolves.toEqual({ status: 'reload' });
    expect(files.bytesOf(chosen)).toEqual(storedZip());
  });

  it('deletes nothing once it was called off', async () => {
    holdDatabase(failedStart('unexpected'));
    const signal = { aborted: false };
    const release = holdLock();
    const running = deletion(facts, signal);
    signal.aborted = true;
    await release();

    await expect(running).resolves.toEqual({ status: 'cancelled' });
    expect(files.bytesOf(chosen)).toEqual(storedZip());
  });

  // #698: the search for missing files holds the lock, so it runs only if it can change something.
  it('looks for missing files only if the question did not warn of them', async () => {
    holdDatabase(failedStart('unexpected'));

    await expect(deletion({ ...facts, mayHoldMissingFiles: true })).resolves.toEqual({
      status: 'done',
      remains: 'nothing',
    });
    expect(jest.mocked(keptLiveManualBackups).mock.calls).toEqual([['no-search']]);

    jest.mocked(keptLiveManualBackups).mockClear();
    await run();
    expect(jest.mocked(keptLiveManualBackups).mock.calls).toEqual([[{ aborted: false }]]);
  });

  it('calls the search off with the delete, deletes nothing and frees the lock', async () => {
    holdDatabase(failedStart('unexpected'));
    const signal = { aborted: false };
    // As the real search: it ends at its next pause, and then nobody knows what is missing.
    jest.mocked(keptLiveManualBackups).mockImplementation(async (search) => {
      while (search !== 'no-search' && !search.aborted) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      return keptBackupsOf([{ takenAt: 2000, shareablePath: BACKUP, mayHoldMissingFiles: true }], {
        furtherCopies: [{ takenAt: 3000, sizeInBytes: 1, mayHoldMissingFiles: true }],
      });
    });
    const running = deletion(facts, signal);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    signal.aborted = true;

    await expect(running).resolves.toEqual({ status: 'reload' });
    expect(files.bytesOf(chosen)).toEqual(storedZip());
    const next = jest.fn(() => Promise.resolve());
    await appDataLock().runExclusive(next, { blocksWrites: true });
    expect(next).toHaveBeenCalledTimes(1);
  });

  // The hint of #520: the lock is then held until the app is closed.
  it('ends at once if a backup or restore hangs, and deletes nothing even later', async () => {
    holdDatabase(failedStart('unexpected'));
    const release = holdLock();
    const running = run();
    markCheckStuck();

    await expect(running).resolves.toEqual({ status: 'check-stuck' });
    await expect(run()).resolves.toEqual({ status: 'check-stuck' });
    await release();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(files.bytesOf(chosen)).toEqual(storedZip());
  });
});
