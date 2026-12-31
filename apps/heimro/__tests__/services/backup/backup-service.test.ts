import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  type BackupSnapshot,
  type DatabaseErrorDetail,
  type DeviceId,
} from '@nordbrise/home-core';

import { i18n } from '../../../i18n';
import {
  BackupArchiveError,
  type BackupArchiveFailure,
  type WrittenBackupArchive,
} from '../../../services/backup/backup-archive';
import { backupFailureMessage } from '../../../services/backup/backup-failure-message';
import {
  InvalidBackupFileNameError,
  reportBackupInDevelopment,
  runBackupSteps,
  runManualBackup,
  type BackupReport,
  type BackupStepFiles,
  type BackupSteps,
  type LiveDataMode,
  type ManualBackupOptions,
} from '../../../services/backup/backup-service';
import { createDataLock, type DataLock } from '../../../services/backup/data-lock';
import { runLeftoverCleanup } from '../../../services/backup/leftover-cleanup';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import type { DeviceBackupPorts } from '../../../services/files/backup-exclusion';
import {
  createFakeBackupExclusion,
  fileStatOverKind,
  type FakeBackupExclusion,
} from '../../../test-support/fake-backup-exclusion';
import { fakeMarkerFiles } from '../../../test-support/fake-backup-step-files';
import { storedZip } from '../../../test-support/stored-zip';

// Synthetic data only. The steps B2–B8 are fakes here: home-core's snapshot, the archive writer
// and the read-back have their own tests (snapshot.test.ts, backup-archive.test.ts,
// backup-read-back.test.ts). These tests cover the order around them, B1, the rename, the steps
// after it, B9 and the mapping of their outcomes (ADR-0012 §3, ADR-0020).

const DOCUMENTS = FAKE_DOCUMENT_DIRECTORY;
const NOW = 1_798_761_600_000;
const PREVIOUS_MS = 1_796_083_200_000;
const FILE_NAME = 'Wallory-Backup-2027-01-01.zip';
const MANUAL = `${DOCUMENTS}/backups/manual`;
const FOLDER = `${MANUAL}/${NOW}`;
const ZIP = `${FOLDER}/${FILE_NAME}`;
const PARTIAL = `${ZIP}.partial`;
const BACKUP_WORK = `${DOCUMENTS}/backup-work`;
const WORKING_COPY = `${BACKUP_WORK}/database.sqlite`;
const MARKER = `${FOLDER}/normal-mode.mark`;
const PREVIOUS_FOLDER = `${MANUAL}/${PREVIOUS_MS}`;
const PREVIOUS_ZIP = `${PREVIOUS_FOLDER}/Wallory-Backup-2026-12-01.zip`;
/** The `device_id` of the live database, and the marker of the backups made from it (ADR-0054). */
const DEVICE_ID = '01900000-0000-7000-8000-0000000000d1' as DeviceId;
const ORIGIN_FILE = `origin-${DEVICE_ID}-synced.mark`;
const ORIGIN = `${FOLDER}/${ORIGIN_FILE}`;
const PREVIOUS_ORIGIN = `${PREVIOUS_FOLDER}/${ORIGIN_FILE}`;
const LIVE_DATABASE = `${DOCUMENTS}/data/home.db`;
const LIVE_BYTES = Uint8Array.from([83, 81, 76, 105, 116, 101, 1, 2, 3]);

const SNAPSHOT: BackupSnapshot = Object.freeze({
  databasePath: WORKING_COPY,
  createdAt: NOW,
  schemaVersion: 3,
  checks: 'full',
  files: [],
  missingFiles: ['photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg'],
  liveDataSynced: true,
});

/** What the fake B2–B4 return: a snapshot with a missing file, unless a describe changes it. */
let snapshotOfRun = SNAPSHOT;

const B8_FAILED: BackupArchiveFailure = { code: 'archive-failed', step: 'B8', reason: 'error' };
const B2_FOLDER_FAILED = {
  code: 'snapshot-failed',
  step: 'B2',
  reason: 'error',
  resultCode: null,
} as const;

/** What a test can change about the fake files beyond `failOn`. */
interface FileHooks {
  /** Replaces the rename; `rename` is the fake's own. */
  rename: ((from: string, to: string, rename: (from: string, to: string) => void) => void) | null;
  /** Paths whose `createDirectory` throws. */
  readonly failCreateDirectory: Set<string>;
  /** Replaces the marker write; `createEmptyFile` is the fake's own. */
  createEmptyFile: ((path: string, createEmptyFile: (path: string) => void) => void) | null;
}

type FakeBackupFiles = FakeLeftoverFiles & BackupStepFiles & { readonly hooks: FileHooks };

/** The fake leftover files plus the operations only a backup needs, with live data. */
function backupFiles(): FakeBackupFiles {
  const fake = createFakeLeftoverFiles();
  fake.addFile(LIVE_DATABASE, LIVE_BYTES);
  const hooks: FileHooks = { rename: null, failCreateDirectory: new Set(), createEmptyFile: null };
  const { createEmptyFile, openForReading } = fakeMarkerFiles(fake);
  return {
    ...fake,
    hooks,
    openForReading,
    createDirectory: (path) => {
      if (hooks.failCreateDirectory.has(path)) throw new Error('fake: createDirectory failed');
      if (fake.kind(path.slice(0, path.lastIndexOf('/'))) !== 'directory') {
        throw new Error('fake: no parent folder');
      }
      if (fake.kind(path) !== 'missing') throw new Error('fake: entry exists');
      fake.addDirectory(path);
    },
    createEmptyFile: (path) => {
      if (hooks.createEmptyFile === null) createEmptyFile(path);
      else hooks.createEmptyFile(path, createEmptyFile);
    },
    rename: (from, to) => {
      if (hooks.rename === null) fake.rename(from, to);
      else hooks.rename(from, to, fake.rename);
    },
  };
}

/** The device backup ports over the fake files: `lstat` from their `kind`, a recording attribute. */
function deviceBackupOf(
  files: FakeBackupFiles,
  exclusion: FakeBackupExclusion = createFakeBackupExclusion(),
): DeviceBackupPorts {
  return { fileStat: fileStatOverKind((path) => files.kind(path)), exclusion };
}

/** A previous manual backup of the same database whose ZIP is intact. */
function withPreviousBackup(files: FakeBackupFiles): void {
  files.addFile(PREVIOUS_ZIP, storedZip());
  files.addFile(PREVIOUS_ORIGIN);
}

/**
 * A previous manual backup from normal mode: an intact ZIP and the marker. A backup in safe mode
 * keeps it (ADR-0054, addendum point 3).
 */
function withPreviousNormalModeBackup(files: FakeBackupFiles): void {
  withPreviousBackup(files);
  files.addFile(`${PREVIOUS_FOLDER}/normal-mode.mark`);
}

/** Fake steps B2–B8 over `files`, recording their calls. */
interface FakeSteps extends BackupSteps {
  readonly calls: string[];
}

function fakeSteps(files: FakeBackupFiles, overrides: Partial<BackupSteps> = {}): FakeSteps {
  const calls: string[] = [];
  const steps: FakeSteps = {
    calls,
    createSnapshot: (snapshotPath) => {
      calls.push('B2-B4');
      // Like `VACUUM INTO`: reads the live database and writes the copy beside nothing else.
      files.addFile(snapshotPath, Uint8Array.from(files.bytesOf(LIVE_DATABASE) ?? []));
      return Promise.resolve(snapshotOfRun);
    },
    writeArchive: (_snapshot, partialPath) => {
      calls.push('B5-B7');
      if (files.kind(partialPath.slice(0, partialPath.lastIndexOf('/'))) !== 'directory') {
        return Promise.reject(new Error('fake: no folder for the partial file'));
      }
      const bytes = storedZip();
      files.addFile(partialPath, bytes);
      const archive: WrittenBackupArchive = { partialPath, entries: [], archiveSize: bytes.length };
      return Promise.resolve(archive);
    },
    readBack: (_snapshot, archive) => {
      calls.push(`B8 ${files.kind(archive.partialPath)} ${files.kind(ZIP)}`);
      return Promise.resolve();
    },
  };
  return { ...steps, ...overrides, calls };
}

/** A live database whose `last_backup_at` writes are recorded. */
function normalMode(): LiveDataMode & { readonly recorded: number[] } {
  const recorded: number[] = [];
  return {
    kind: 'normal',
    recorded,
    recordLastBackupAt: (backedUpAt) => {
      recorded.push(backedUpAt);
    },
  };
}

interface Run {
  readonly options: ManualBackupOptions;
  readonly reports: BackupReport[];
}

function manualOptions(files: FakeBackupFiles, overrides: Partial<ManualBackupOptions> = {}): Run {
  const reports: BackupReport[] = [];
  const options: ManualBackupOptions = {
    lock: createDataLock(),
    heldStart: () => undefined,
    cleanup: { now: () => NOW, reportError: () => undefined, snapshotWritesSettled: () => true },
    files,
    steps: fakeSteps(files),
    now: () => NOW,
    fileName: FILE_NAME,
    mode: normalMode(),
    readOrigin: () => ({ deviceId: DEVICE_ID, restoreNumber: { status: 'none' } }),
    deviceBackup: deviceBackupOf(files),
    signal: { aborted: false },
    report: (report) => reports.push(report),
    ...overrides,
  };
  return { options, reports };
}

/** What a resolved promise can be waited for with: a macrotask, after every microtask. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** A promise the test settles. */
function deferred<T>(): { readonly promise: Promise<T>; resolve(value: T): void } {
  let settle: ((value: T) => void) | null = null;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return {
    promise,
    resolve: (value) => {
      if (settle === null) throw new Error('deferred: not set up');
      settle(value);
    },
  };
}

/** The entries outside `data/`, relative to the document directory. */
function backupEntries(files: FakeLeftoverFiles): readonly string[] {
  return files.entries().filter((entry) => entry !== 'data' && !entry.startsWith('data/'));
}

const relative = (path: string): string => path.slice(DOCUMENTS.length + 1);

const NEW_ZIP_IN_ITS_FOLDER = ['backups', 'backups/manual', relative(FOLDER), relative(ZIP)];

/** The entries after a safe-mode backup that left exactly the new ZIP and its origin marker. */
const ONLY_NEW_SAFE_MODE_BACKUP = [...NEW_ZIP_IN_ITS_FOLDER, relative(ORIGIN)];

/** The entries after a normal-mode backup that left exactly the new ZIP and its two markers. */
const ONLY_NEW_BACKUP = [...NEW_ZIP_IN_ITS_FOLDER, relative(MARKER), relative(ORIGIN)];

/** Whether a second operation gets the lock at once, i.e. the backup released it. */
async function lockIsFree(lock: DataLock): Promise<boolean> {
  if (lock.isBusy()) return false;
  return (await lock.runExclusive(async () => 'ran', { blocksWrites: false })) === 'ran';
}

describe('runManualBackup', () => {
  it('runs B1 to B9 into backups/manual/<ms>/ and sets last_backup_at to <ms>', async () => {
    const files = backupFiles();
    files.addFile(`${BACKUP_WORK}/database.sqlite`, Uint8Array.from([7]));
    const mode = normalMode();
    const { options } = manualOptions(files, { mode });
    const steps = options.steps as FakeSteps;

    const outcome = await runManualBackup(options);

    expect(outcome).toEqual({
      status: 'done',
      value: {
        status: 'done',
        zipPath: ZIP,
        missingFiles: 1,
        protectedFolders: [],
        fromOtherData: [],
        warnings: [],
      },
    });
    // The read-back saw the partial file before any final name existed.
    expect(steps.calls).toEqual(['B2-B4', 'B5-B7', 'B8 file missing']);
    expect(backupEntries(files)).toEqual(ONLY_NEW_BACKUP);
    expect(mode.recorded).toEqual([NOW]);
    expect(await lockIsFree(options.lock)).toBe(true);
  });

  it('deletes the previous manual backup only after the rename, once the new end record is intact', async () => {
    const files = backupFiles();
    withPreviousBackup(files);
    let previousAtReadBack: string | null = null;
    const { options } = manualOptions(files);
    const steps = fakeSteps(files, {
      readBack: () => {
        previousAtReadBack = files.kind(PREVIOUS_ZIP);
        return Promise.resolve();
      },
    });

    const outcome = await runManualBackup({ ...options, steps });

    expect(outcome.status).toBe('done');
    expect(previousAtReadBack).toBe('file');
    expect(backupEntries(files)).toEqual(ONLY_NEW_BACKUP);
  });

  it('keeps entries in backups/manual/ whose name is no <ms>', async () => {
    const files = backupFiles();
    withPreviousBackup(files);
    files.addFile(`${MANUAL}/notes/readme.txt`);
    files.addFile(`${MANUAL}/0123/old.zip`, storedZip());
    files.addFile(`${MANUAL}/123.zip`, storedZip());

    await runManualBackup(manualOptions(files).options);

    expect(files.kind(PREVIOUS_FOLDER)).toBe('missing');
    expect(files.kind(`${MANUAL}/notes/readme.txt`)).toBe('file');
    expect(files.kind(`${MANUAL}/0123/old.zip`)).toBe('file');
    expect(files.kind(`${MANUAL}/123.zip`)).toBe('file');
  });

  it('keeps the previous backup when the new end record is not intact, sets no last_backup_at, and warns', async () => {
    const files = backupFiles();
    withPreviousBackup(files);
    const mode = normalMode();
    const { options, reports } = manualOptions(files, { mode });
    const steps = fakeSteps(files, {
      writeArchive: (_snapshot, partialPath) => {
        // Cut short after the rename's check, as a power loss without fsync could.
        files.addFile(partialPath, storedZip().slice(0, -1));
        return Promise.resolve({ partialPath, entries: [], archiveSize: 0 });
      },
    });

    const outcome = await runManualBackup({ ...options, steps });

    expect(outcome).toEqual({
      status: 'done',
      value: {
        status: 'done',
        zipPath: ZIP,
        missingFiles: 1,
        protectedFolders: [],
        fromOtherData: [],
        warnings: [{ step: 'previous-backup', code: 'end-record-not-intact' }],
      },
    });
    expect(files.kind(PREVIOUS_ZIP)).toBe('file');
    expect(files.kind(ZIP)).toBe('file');
    expect(mode.recorded).toEqual([]);
    expect(reports).toEqual([
      { name: 'BackupWarning', code: 'end-record-not-intact', step: 'previous-backup' },
    ]);
  });

  // Told apart from a previous backup it could not delete: only here the new one is unconfirmed (#665).
  it('keeps the previous backup when the new end record cannot be read, sets no last_backup_at, and warns', async () => {
    const files = backupFiles();
    withPreviousBackup(files);
    files.failOn('readEnd', ZIP);
    const mode = normalMode();
    const { options, reports } = manualOptions(files, { mode });

    const outcome = await runManualBackup(options);

    expect(outcome).toMatchObject({
      status: 'done',
      value: {
        status: 'done',
        warnings: [{ step: 'previous-backup', code: 'end-record-unreadable' }],
      },
    });
    expect(files.kind(PREVIOUS_ZIP)).toBe('file');
    expect(files.kind(ZIP)).toBe('file');
    expect(mode.recorded).toEqual([]);
    expect(reports).toEqual([
      { name: 'Error', code: 'error', step: 'previous-backup' },
      { name: 'BackupWarning', code: 'end-record-unreadable', step: 'previous-backup' },
    ]);
  });

  describe('in safe mode', () => {
    it('never writes the live database: it stays byte-equal and last_backup_at is not set', async () => {
      const files = backupFiles();
      withPreviousBackup(files);
      const before = Uint8Array.from(files.bytesOf(LIVE_DATABASE) ?? []);
      const { options } = manualOptions(files, { mode: { kind: 'safe' } });

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual({
        status: 'done',
        value: {
          status: 'done',
          zipPath: ZIP,
          missingFiles: 1,
          protectedFolders: [],
          fromOtherData: [],
          warnings: [],
        },
      });
      expect(files.bytesOf(LIVE_DATABASE)).toEqual(before);
      expect(files.entries().filter((entry) => entry.startsWith('data'))).toEqual([
        'data',
        'data/home.db',
      ]);
      expect(backupEntries(files)).toEqual(ONLY_NEW_SAFE_MODE_BACKUP);
    });

    it('renames only after a passed read-back', async () => {
      const files = backupFiles();
      withPreviousBackup(files);
      const { options } = manualOptions(files, { mode: { kind: 'safe' } });
      const steps = fakeSteps(files, {
        readBack: () => Promise.reject(new BackupArchiveError(B8_FAILED, new Error('flipped'))),
      });

      const outcome = await runManualBackup({ ...options, steps });

      expect(outcome).toEqual({ status: 'done', value: { status: 'failed', failure: B8_FAILED } });
      expect(files.kind(ZIP)).toBe('missing');
      expect(backupEntries(files)).toEqual([
        'backups',
        'backups/manual',
        relative(PREVIOUS_FOLDER),
        relative(PREVIOUS_ZIP),
        relative(PREVIOUS_ORIGIN),
      ]);
    });
  });

  describe('the rename', () => {
    it('keeps the previous backup when it fails: archive-failed, step B8, reason error', async () => {
      const files = backupFiles();
      withPreviousBackup(files);
      files.hooks.rename = () => {
        throw new Error('fake: rename failed');
      };
      const mode = normalMode();
      const { options, reports } = manualOptions(files, { mode });

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual({ status: 'done', value: { status: 'failed', failure: B8_FAILED } });
      // The partial file, backup-work/ and the then empty <ms>/ folder are gone (B9).
      expect(backupEntries(files)).toEqual([
        'backups',
        'backups/manual',
        relative(PREVIOUS_FOLDER),
        relative(PREVIOUS_ZIP),
        relative(PREVIOUS_ORIGIN),
      ]);
      expect(mode.recorded).toEqual([]);
      expect(reports).toEqual([{ name: 'Error', code: 'archive-failed', step: 'B8' }]);
    });

    it('keeps the ZIP of a rename that reported a failure after it landed', async () => {
      const files = backupFiles();
      withPreviousNormalModeBackup(files);
      files.hooks.rename = (from, to, rename) => {
        rename(from, to);
        throw new Error('fake: rename reported a failure');
      };
      const { options } = manualOptions(files);

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual({ status: 'done', value: { status: 'failed', failure: B8_FAILED } });
      expect(files.kind(ZIP)).toBe('file');
      expect(files.kind(PREVIOUS_ZIP)).toBe('file');
      expect(files.kind(BACKUP_WORK)).toBe('missing');
      // The next leftover cleanup keeps both (ADR-0054, addendum point 2). The next backup decides.
      runLeftoverCleanup({ ...options.cleanup, files });
      expect(files.kind(ZIP)).toBe('file');
      expect(files.kind(PREVIOUS_ZIP)).toBe('file');
    });
  });

  describe('a cancel', () => {
    it('in B2 waits until the call returns, then deletes the partial outputs', async () => {
      const files = backupFiles();
      const signal = { aborted: false };
      const snapshot = deferred<BackupSnapshot>();
      const writeArchive = jest.fn<BackupSteps['writeArchive']>();
      const mode = normalMode();
      const { options } = manualOptions(files, { signal, mode });
      const steps = fakeSteps(files, {
        createSnapshot: (snapshotPath) => {
          files.addFile(snapshotPath, Uint8Array.from([1]));
          return snapshot.promise;
        },
        writeArchive,
      });
      let settled = false;

      const running = runManualBackup({ ...options, steps }).then((outcome) => {
        settled = true;
        return outcome;
      });
      await flush();
      signal.aborted = true;
      await flush();

      expect(settled).toBe(false);
      expect(files.kind(WORKING_COPY)).toBe('file');
      expect(options.lock.isBusy()).toBe(true);

      snapshot.resolve(SNAPSHOT);
      const outcome = await running;

      expect(outcome).toEqual({ status: 'done', value: { status: 'cancelled' } });
      expect(writeArchive).not.toHaveBeenCalled();
      expect(backupEntries(files)).toEqual(['backups', 'backups/manual']);
      expect(mode.recorded).toEqual([]);
      expect(await lockIsFree(options.lock)).toBe(true);
    });

    it('before the rename deletes the partial outputs and reports no archive-failed', async () => {
      const files = backupFiles();
      withPreviousBackup(files);
      const signal = { aborted: false };
      const { options, reports } = manualOptions(files, { signal });
      const steps = fakeSteps(files, {
        readBack: () => {
          // The cancel arrives while B8 reads; the read then fails as well.
          signal.aborted = true;
          return Promise.reject(new BackupArchiveError(B8_FAILED));
        },
      });

      const outcome = await runManualBackup({ ...options, steps });

      expect(outcome).toEqual({ status: 'done', value: { status: 'cancelled' } });
      expect(files.kind(PARTIAL)).toBe('missing');
      expect(files.kind(FOLDER)).toBe('missing');
      expect(files.kind(BACKUP_WORK)).toBe('missing');
      expect(files.kind(PREVIOUS_ZIP)).toBe('file');
      expect(reports).toEqual([]);
    });

    it('before B2 creates nothing', async () => {
      const files = backupFiles();
      const { options } = manualOptions(files, { signal: { aborted: true } });
      const steps = options.steps as FakeSteps;

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual({ status: 'done', value: { status: 'cancelled' } });
      expect(steps.calls).toEqual([]);
      expect(backupEntries(files)).toEqual([]);
    });

    it('after B5-B7 skips the read-back and deletes the partial outputs', async () => {
      const files = backupFiles();
      const signal = { aborted: false };
      const { options } = manualOptions(files, { signal });
      const fake = fakeSteps(files);
      const steps = fakeSteps(files, {
        writeArchive: async (snapshot, partialPath) => {
          const archive = await fake.writeArchive(snapshot, partialPath);
          signal.aborted = true;
          return archive;
        },
      });

      const outcome = await runManualBackup({ ...options, steps });

      expect(outcome).toEqual({ status: 'done', value: { status: 'cancelled' } });
      expect(steps.calls).toEqual(['B2-B4']);
      expect(backupEntries(files)).toEqual(['backups', 'backups/manual']);
    });

    it('during a rename that landed reports success', async () => {
      const files = backupFiles();
      withPreviousBackup(files);
      const signal = { aborted: false };
      files.hooks.rename = (from, to, rename) => {
        signal.aborted = true;
        rename(from, to);
      };
      const mode = normalMode();
      const { options } = manualOptions(files, { signal, mode });

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual({
        status: 'done',
        value: {
          status: 'done',
          zipPath: ZIP,
          missingFiles: 1,
          protectedFolders: [],
          fromOtherData: [],
          warnings: [],
        },
      });
      expect(backupEntries(files)).toEqual(ONLY_NEW_BACKUP);
      expect(mode.recorded).toEqual([NOW]);
    });

    it('during a rename that did not land is a cancel', async () => {
      const files = backupFiles();
      withPreviousBackup(files);
      const signal = { aborted: false };
      files.hooks.rename = () => {
        signal.aborted = true;
        throw new Error('fake: rename interrupted');
      };
      const { options, reports } = manualOptions(files, { signal });

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual({ status: 'done', value: { status: 'cancelled' } });
      expect(files.kind(FOLDER)).toBe('missing');
      expect(files.kind(PREVIOUS_ZIP)).toBe('file');
      expect(reports).toEqual([]);
    });
  });

  describe('a failure after the rename is a warning', () => {
    it.each([
      {
        step: 'previous-backup',
        breakIt: (files: FakeBackupFiles, _mode: LiveDataMode) =>
          files.failOn('removeDirectory', PREVIOUS_FOLDER),
      },
      {
        step: 'last-backup-at',
        breakIt: (_files: FakeBackupFiles, mode: LiveDataMode) => {
          if (mode.kind !== 'normal') throw new Error('test: normal mode expected');
          mode.recordLastBackupAt = () => {
            throw new DatabaseError({
              code: 'write-failed',
              step: 'statement',
              entity: null,
              reason: 'error',
            });
          };
        },
      },
      {
        step: 'B9',
        breakIt: (files: FakeBackupFiles, _mode: LiveDataMode) =>
          files.failOn('removeDirectory', BACKUP_WORK),
      },
    ])(
      '$step: the backup is done, stays, the other steps run and the lock is released',
      async ({ step, breakIt }) => {
        const files = backupFiles();
        withPreviousBackup(files);
        const recorded: number[] = [];
        const mode: LiveDataMode = {
          kind: 'normal',
          recordLastBackupAt: (backedUpAt) => {
            recorded.push(backedUpAt);
          },
        };
        breakIt(files, mode);
        const { options, reports } = manualOptions(files, { mode });

        const outcome = await runManualBackup(options);

        expect(outcome).toEqual({
          status: 'done',
          value: {
            status: 'done',
            zipPath: ZIP,
            missingFiles: 1,
            protectedFolders: [],
            fromOtherData: [],
            warnings: [{ step, code: 'error' }],
          },
        });
        expect(files.kind(ZIP)).toBe('file');
        expect(files.kind(PREVIOUS_ZIP)).toBe(step === 'previous-backup' ? 'file' : 'missing');
        expect(recorded).toEqual(step === 'last-backup-at' ? [] : [NOW]);
        expect(files.kind(BACKUP_WORK)).toBe(step === 'B9' ? 'directory' : 'missing');
        // B8 also reports the error of the folder it could not delete, before its one warning.
        const folderReports = step === 'previous-backup' ? 1 : 0;
        expect(reports).toHaveLength(1 + folderReports);
        for (const report of reports) expect(report).toMatchObject({ code: 'error', step });
        expect(await lockIsFree(options.lock)).toBe(true);
      },
    );

    it('leaves backup-work/ to the next leftover cleanup, which keeps the backup B8 could not delete', async () => {
      const files = backupFiles();
      withPreviousNormalModeBackup(files);
      files.failOn('removeDirectory', PREVIOUS_FOLDER);
      files.failOn('removeDirectory', BACKUP_WORK);
      const { options } = manualOptions(files);

      await runManualBackup(options);
      const later = createFakeLeftoverFiles();
      for (const entry of files.entries()) {
        const path = `${DOCUMENTS}/${entry}`;
        const bytes = files.bytesOf(path);
        if (bytes === undefined) later.addDirectory(path);
        else later.addFile(path, bytes);
      }
      expect(later.kind(BACKUP_WORK)).toBe('directory');
      runLeftoverCleanup({ ...options.cleanup, files: later });

      expect(later.kind(BACKUP_WORK)).toBe('missing');
      expect(later.kind(ZIP)).toBe('file');
      expect(later.kind(PREVIOUS_ZIP)).toBe('file');
    });
  });

  describe('failures are mapped by code', () => {
    it.each<DatabaseErrorDetail>([
      { code: 'snapshot-failed', step: 'B3', reason: 'error', resultCode: 'SQLITE_CORRUPT' },
      { code: 'snapshot-failed', step: 'B2', reason: 'storage-full', bytesNeeded: 300_000_000 },
      { code: 'snapshot-failed', step: 'B3', reason: 'timeout' },
      { code: 'snapshot-damaged', check: 'integrity', table: null, column: null, count: null },
    ])('B2-B4 $code ($reason) passes on as it is', async (detail) => {
      const files = backupFiles();
      withPreviousBackup(files);
      const mode = normalMode();
      const { options, reports } = manualOptions(files, { mode });
      const steps = fakeSteps(files, {
        createSnapshot: (snapshotPath) => {
          files.addFile(snapshotPath, Uint8Array.from([1]));
          return Promise.reject(new DatabaseError(detail, { cause: new Error(DOCUMENTS) }));
        },
      });

      const outcome = await runManualBackup({ ...options, steps });

      expect(outcome).toEqual({ status: 'done', value: { status: 'failed', failure: detail } });
      expect(backupEntries(files)).toEqual([
        'backups',
        'backups/manual',
        relative(PREVIOUS_FOLDER),
        relative(PREVIOUS_ZIP),
        relative(PREVIOUS_ORIGIN),
      ]);
      expect(files.bytesOf(LIVE_DATABASE)).toEqual(LIVE_BYTES);
      expect(mode.recorded).toEqual([]);
      expect(reports).toEqual([
        {
          name: 'DatabaseError',
          code: detail.code,
          step: 'step' in detail ? detail.step : 'B2-B4',
        },
      ]);
    });

    it.each<BackupArchiveFailure>([
      { code: 'insufficient-storage', bytesNeeded: 500_000_000, bytesAvailable: 1 },
      { code: 'backup-too-large', cap: 'entries', actual: 100_001, limit: 100_000 },
      { code: 'archive-failed', step: 'B6', reason: 'file-changed' },
      { code: 'archive-failed', step: 'B7', reason: 'error' },
    ])('B5-B7 $code passes on as it is', async (failure) => {
      const files = backupFiles();
      const { options, reports } = manualOptions(files);
      const steps = fakeSteps(files, {
        writeArchive: (_snapshot, partialPath) => {
          files.addFile(partialPath, Uint8Array.from([1, 2]));
          return Promise.reject(new BackupArchiveError(failure, new Error(partialPath)));
        },
      });

      const outcome = await runManualBackup({ ...options, steps });

      expect(outcome).toEqual({ status: 'done', value: { status: 'failed', failure } });
      expect(backupEntries(files)).toEqual(['backups', 'backups/manual']);
      expect(reports).toEqual([
        {
          name: 'BackupArchiveError',
          code: failure.code,
          step: 'step' in failure ? failure.step : 'B5-B7',
        },
      ]);
    });

    it('backup-too-large reaches the message with actual - 1 files', async () => {
      const files = backupFiles();
      const failure: BackupArchiveFailure = {
        code: 'backup-too-large',
        cap: 'entries',
        actual: 100_001,
        limit: 100_000,
      };
      const { options } = manualOptions(files);
      const steps = fakeSteps(files, {
        writeArchive: () => Promise.reject(new BackupArchiveError(failure)),
      });

      const outcome = await runManualBackup({ ...options, steps });
      if (outcome.status !== 'done' || outcome.value.status !== 'failed') {
        throw new Error('test: a failed backup expected');
      }
      const { failure: reported } = outcome.value;
      if (reported.code !== 'backup-too-large') throw new Error('test: backup-too-large expected');
      const message = backupFailureMessage(
        reported,
        { hasPreviousBackup: false },
        { t: i18n.t, formatNumber: (value) => String(value) },
      );

      expect(message.message).toContain('100000 Fotos und Dokumente');
      expect(message.message).toContain('höchstens 99999');
    });

    it.each([
      ['a TypeError', new TypeError('bug')],
      [
        'a DatabaseError with another code',
        new DatabaseError({
          code: 'write-failed',
          step: 'statement',
          entity: null,
          reason: 'error',
        } as DatabaseErrorDetail),
      ],
      [
        'a snapshot-failed of the copy before migrating',
        new DatabaseError({ code: 'snapshot-failed', reason: 'error' }),
      ],
    ])('rejects on %s from B2-B4, after B9 and with the lock released', async (_what, error) => {
      const files = backupFiles();
      const { options } = manualOptions(files);
      const steps = fakeSteps(files, {
        createSnapshot: (snapshotPath) => {
          files.addFile(snapshotPath, Uint8Array.from([1]));
          return Promise.reject(error);
        },
      });

      await expect(runManualBackup({ ...options, steps })).rejects.toBe(error);
      expect(backupEntries(files)).toEqual(['backups', 'backups/manual']);
      expect(await lockIsFree(options.lock)).toBe(true);
    });

    it('rejects on an error outside the contract of B5-B8', async () => {
      const files = backupFiles();
      const error = new RangeError('bug');
      const { options } = manualOptions(files);
      const steps = fakeSteps(files, { readBack: () => Promise.reject(error) });

      await expect(runManualBackup({ ...options, steps })).rejects.toBe(error);
      expect(backupEntries(files)).toEqual(['backups', 'backups/manual']);
    });
  });

  describe('the folders', () => {
    it('never writes into the folder of another backup with the same <ms>', async () => {
      const files = backupFiles();
      const existing = `${FOLDER}/Wallory-Backup-other.zip`;
      files.addFile(existing, storedZip());
      const { options, reports } = manualOptions(files);
      const steps = options.steps as FakeSteps;

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual({
        status: 'done',
        value: { status: 'failed', failure: B2_FOLDER_FAILED },
      });
      expect(steps.calls).toEqual([]);
      expect(backupEntries(files)).toEqual([
        'backups',
        'backups/manual',
        relative(FOLDER),
        relative(existing),
      ]);
      expect(reports).toEqual([{ name: 'Error', code: 'snapshot-failed', step: 'B2' }]);
    });

    it('fails as B2 when backup-work/ cannot be created, and removes <ms>/ with only its marker', async () => {
      const files = backupFiles();
      files.hooks.failCreateDirectory.add(BACKUP_WORK);
      const { options } = manualOptions(files);

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual({
        status: 'done',
        value: { status: 'failed', failure: B2_FOLDER_FAILED },
      });
      expect(backupEntries(files)).toEqual(['backups', 'backups/manual']);
    });

    it.each([Number.NaN, -1, 1.5, Number.MAX_SAFE_INTEGER + 2])(
      'fails as B2 when the clock gives %s, creating nothing',
      async (now) => {
        const files = backupFiles();
        const { options, reports } = manualOptions(files, { now: () => now });

        const outcome = await runManualBackup(options);

        expect(outcome).toEqual({
          status: 'done',
          value: { status: 'failed', failure: B2_FOLDER_FAILED },
        });
        expect(backupEntries(files)).toEqual([]);
        expect(reports).toEqual([
          { name: 'InvalidBackupTimeError', code: 'snapshot-failed', step: 'B2' },
        ]);
      },
    );

    it('reports a failed removal of <ms>/ with only its marker and keeps the failure', async () => {
      const files = backupFiles();
      files.failOn('removeDirectory', FOLDER);
      const { options, reports } = manualOptions(files);
      const steps = fakeSteps(files, {
        readBack: () => Promise.reject(new BackupArchiveError(B8_FAILED)),
      });

      const outcome = await runManualBackup({ ...options, steps });

      expect(outcome).toEqual({ status: 'done', value: { status: 'failed', failure: B8_FAILED } });
      expect(files.kind(FOLDER)).toBe('directory');
      expect(reports).toEqual([
        { name: 'BackupArchiveError', code: 'archive-failed', step: 'B8' },
        { name: 'Error', code: 'error', step: 'B9' },
      ]);
    });
  });

  describe('the normal-mode marker (ADR-0034 §1)', () => {
    it('is written in normal mode as an empty regular file in <ms>/, before B2', async () => {
      const files = backupFiles();
      let markerAtB2: string | null = null;
      const { options } = manualOptions(files);
      const steps = fakeSteps(files, {
        createSnapshot: (snapshotPath) => {
          markerAtB2 = files.kind(MARKER);
          files.addFile(snapshotPath, Uint8Array.from([1]));
          return Promise.resolve(SNAPSHOT);
        },
      });

      const outcome = await runManualBackup({ ...options, steps });

      expect(outcome.status).toBe('done');
      expect(markerAtB2).toBe('file');
      expect(files.kind(MARKER)).toBe('file');
      expect(files.bytesOf(MARKER)).toEqual(new Uint8Array());
    });

    it('no origin marker is written, and earlier backups stay, without a connection', async () => {
      const files = backupFiles();
      withPreviousBackup(files);
      const { options, reports } = manualOptions(files, { readOrigin: () => null });

      const outcome = await runManualBackup(options);

      expect(outcome).toMatchObject({
        value: { status: 'done', fromOtherData: [PREVIOUS_FOLDER] },
      });
      expect(files.list(FOLDER).filter((name) => name.startsWith('origin-'))).toEqual([]);
      expect(files.kind(PREVIOUS_ZIP)).toBe('file');
      expect(reports).toEqual([]);
    });

    it('is never written in safe mode', async () => {
      const files = backupFiles();
      const created: string[] = [];
      files.hooks.createEmptyFile = (path, createEmptyFile) => {
        created.push(path);
        createEmptyFile(path);
      };
      const { options } = manualOptions(files, { mode: { kind: 'safe' } });

      const outcome = await runManualBackup(options);

      expect(outcome.status).toBe('done');
      expect(created).toEqual([ORIGIN]);
      expect(files.kind(MARKER)).toBe('missing');
      expect(backupEntries(files)).toEqual(ONLY_NEW_SAFE_MODE_BACKUP);
    });

    it('is never part of the archive: B5-B7 get only the snapshot of B2-B4', async () => {
      const files = backupFiles();
      const snapshot: BackupSnapshot = {
        ...SNAPSHOT,
        files: [{ storedPath: 'photo/0194f3a2-7c1e-7abc-8def-0123456789ac.jpg', size: 3 }],
      };
      const { options } = manualOptions(files);
      const steps = fakeSteps(files, {
        createSnapshot: (snapshotPath) => {
          files.addFile(snapshotPath, Uint8Array.from([1]));
          return Promise.resolve(snapshot);
        },
      });
      const writeArchive = jest.fn<BackupSteps['writeArchive']>((written, partialPath) =>
        steps.writeArchive(written, partialPath),
      );

      const outcome = await runManualBackup({ ...options, steps: { ...steps, writeArchive } });

      expect(outcome.status).toBe('done');
      // The archive holds `manifest.json`, the working copy and `files/<storedPath>` of the
      // snapshot only (backup-archive.ts). The service hands B5-B7 the snapshot unchanged, so the
      // marker beside the ZIP in <ms>/ never becomes an entry.
      expect(writeArchive).toHaveBeenCalledTimes(1);
      expect(writeArchive).toHaveBeenCalledWith(snapshot, PARTIAL);
      expect(files.kind(MARKER)).toBe('file');
    });

    it('fails the backup as B2 when it cannot be written, and deletes no previous backup', async () => {
      const files = backupFiles();
      withPreviousNormalModeBackup(files);
      files.hooks.createEmptyFile = () => {
        throw new Error('fake: createEmptyFile failed');
      };
      const mode = normalMode();
      const { options, reports } = manualOptions(files, { mode });
      const steps = options.steps as FakeSteps;

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual({
        status: 'done',
        value: { status: 'failed', failure: B2_FOLDER_FAILED },
      });
      expect(steps.calls).toEqual([]);
      expect(mode.recorded).toEqual([]);
      // Only the new, empty <ms>/ is gone; the previous backup is untouched.
      expect(backupEntries(files)).toEqual([
        'backups',
        'backups/manual',
        relative(PREVIOUS_FOLDER),
        relative(PREVIOUS_ZIP),
        `${relative(PREVIOUS_FOLDER)}/normal-mode.mark`,
        relative(PREVIOUS_ORIGIN),
      ]);
      expect(reports).toEqual([{ name: 'Error', code: 'snapshot-failed', step: 'B2' }]);
      expect(await lockIsFree(options.lock)).toBe(true);
    });

    it('removes <ms>/ when a write that failed still left the marker', async () => {
      const files = backupFiles();
      files.hooks.createEmptyFile = (path, createEmptyFile) => {
        createEmptyFile(path);
        throw new Error('fake: createEmptyFile reported a failure');
      };
      const { options } = manualOptions(files);

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual({
        status: 'done',
        value: { status: 'failed', failure: B2_FOLDER_FAILED },
      });
      expect(backupEntries(files)).toEqual(['backups', 'backups/manual']);
    });

    it('keeps <ms>/ when a failed write left something else at its name', async () => {
      const files = backupFiles();
      files.hooks.createEmptyFile = (path) => {
        files.addDirectory(path);
        throw new Error('fake: createEmptyFile failed');
      };
      const { options, reports } = manualOptions(files);

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual({
        status: 'done',
        value: { status: 'failed', failure: B2_FOLDER_FAILED },
      });
      expect(files.kind(MARKER)).toBe('directory');
      expect(reports).toEqual([{ name: 'Error', code: 'snapshot-failed', step: 'B2' }]);
    });

    it('reports a failed removal of <ms>/ after a failed write and keeps the failure', async () => {
      const files = backupFiles();
      files.hooks.createEmptyFile = () => {
        throw new Error('fake: createEmptyFile failed');
      };
      files.failOn('list', FOLDER);
      const { options, reports } = manualOptions(files);

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual({
        status: 'done',
        value: { status: 'failed', failure: B2_FOLDER_FAILED },
      });
      expect(files.kind(FOLDER)).toBe('directory');
      expect(reports).toEqual([
        { name: 'Error', code: 'snapshot-failed', step: 'B2' },
        { name: 'Error', code: 'error', step: 'B9' },
      ]);
    });

    it('lets a cancel after it remove <ms>/ with only the marker', async () => {
      const files = backupFiles();
      const signal = { aborted: false };
      files.hooks.createEmptyFile = (path, createEmptyFile) => {
        createEmptyFile(path);
        signal.aborted = true;
      };
      const { options, reports } = manualOptions(files, { signal });
      const steps = options.steps as FakeSteps;

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual({ status: 'done', value: { status: 'cancelled' } });
      expect(steps.calls).toEqual([]);
      expect(backupEntries(files)).toEqual(['backups', 'backups/manual']);
      expect(reports).toEqual([]);
    });

    it('lets a failure after it remove <ms>/ with only the marker', async () => {
      const files = backupFiles();
      withPreviousNormalModeBackup(files);
      const { options } = manualOptions(files);
      const steps = fakeSteps(files, {
        readBack: () => Promise.reject(new BackupArchiveError(B8_FAILED)),
      });

      const outcome = await runManualBackup({ ...options, steps });

      expect(outcome).toEqual({ status: 'done', value: { status: 'failed', failure: B8_FAILED } });
      expect(files.kind(FOLDER)).toBe('missing');
      expect(files.kind(PREVIOUS_ZIP)).toBe('file');
    });

    it('keeps <ms>/ when the kind of the marker throws, and reports B9', async () => {
      const files = backupFiles();
      const { options, reports } = manualOptions(files);
      const steps = fakeSteps(files, {
        readBack: () => {
          // From now on the marker reads as a link or another entry type would (#175).
          files.failOn('kind', MARKER);
          return Promise.reject(new BackupArchiveError(B8_FAILED));
        },
      });

      const outcome = await runManualBackup({ ...options, steps });

      expect(outcome).toEqual({ status: 'done', value: { status: 'failed', failure: B8_FAILED } });
      expect(files.kind(FOLDER)).toBe('directory');
      expect(reports).toEqual([
        { name: 'BackupArchiveError', code: 'archive-failed', step: 'B8' },
        { name: 'Error', code: 'error', step: 'B9' },
      ]);
    });

    it('keeps <ms>/ when the marker is no regular file', async () => {
      const files = backupFiles();
      files.hooks.createEmptyFile = (path) => files.addDirectory(path);
      const { options, reports } = manualOptions(files);
      const steps = fakeSteps(files, {
        readBack: () => Promise.reject(new BackupArchiveError(B8_FAILED)),
      });

      await runManualBackup({ ...options, steps });

      expect(files.kind(MARKER)).toBe('directory');
      expect(reports).toEqual([{ name: 'BackupArchiveError', code: 'archive-failed', step: 'B8' }]);
    });

    it('keeps <ms>/ when it holds anything besides the marker', async () => {
      const files = backupFiles();
      files.failOn('removeFile', PARTIAL);
      const { options } = manualOptions(files);
      const steps = fakeSteps(files, {
        readBack: () => Promise.reject(new BackupArchiveError(B8_FAILED)),
      });

      await runManualBackup({ ...options, steps });

      expect(files.kind(PARTIAL)).toBe('file');
      expect(files.kind(MARKER)).toBe('file');
    });

    it('keeps <ms>/ when its single entry is no marker', async () => {
      const files = backupFiles();
      const other = `${FOLDER}/notes.txt`;
      const { options } = manualOptions(files, { mode: { kind: 'safe' } });
      const steps = fakeSteps(files, {
        createSnapshot: () => {
          files.addFile(other);
          return Promise.reject(new Error('fake: outside the contract'));
        },
      });

      await expect(runManualBackup({ ...options, steps })).rejects.toThrow('outside the contract');

      expect(files.kind(other)).toBe('file');
    });

    it('lets a failed safe-mode backup remove its empty <ms>/', async () => {
      const files = backupFiles();
      withPreviousBackup(files);
      const { options } = manualOptions(files, { mode: { kind: 'safe' } });
      const steps = fakeSteps(files, {
        readBack: () => Promise.reject(new BackupArchiveError(B8_FAILED)),
      });

      const outcome = await runManualBackup({ ...options, steps });

      expect(outcome).toEqual({ status: 'done', value: { status: 'failed', failure: B8_FAILED } });
      expect(files.kind(FOLDER)).toBe('missing');
      expect(files.kind(PREVIOUS_ZIP)).toBe('file');
    });
  });

  describe('B8 deletes the previous backups by ADR-0034 §2', () => {
    // No file is missing, so nothing is protected (`manual-backup-protection.test.ts`, ADR-0048).
    beforeEach(() => {
      snapshotOfRun = { ...SNAPSHOT, missingFiles: [] };
    });
    afterEach(() => {
      snapshotOfRun = SNAPSHOT;
    });

    const OLDER_MS = PREVIOUS_MS - 1000;
    const OLDER_FOLDER = `${MANUAL}/${OLDER_MS}`;
    const OLDER_ZIP = `${OLDER_FOLDER}/Wallory-Backup-2026-11-30.zip`;
    const UNMARKED_FOLDER = `${MANUAL}/${PREVIOUS_MS + 1000}`;
    const UNMARKED_ZIP = `${UNMARKED_FOLDER}/Wallory-Backup-2026-12-02.zip`;

    /**
     * An older and a newer marked folder, and a newer unmarked one, all intact. Added during the
     * read-back, after B1's leftover cleanup.
     */
    function withMarkedAndUnmarkedAfterB1(files: FakeBackupFiles): FakeSteps {
      return fakeSteps(files, {
        readBack: () => {
          withPreviousNormalModeBackup(files);
          files.addFile(OLDER_ZIP, storedZip());
          files.addFile(`${OLDER_FOLDER}/normal-mode.mark`);
          files.addFile(`${OLDER_FOLDER}/${ORIGIN_FILE}`);
          files.addFile(UNMARKED_ZIP, storedZip());
          files.addFile(`${UNMARKED_FOLDER}/${ORIGIN_FILE}`);
          return Promise.resolve();
        },
      });
    }

    const DONE_WITHOUT_WARNINGS = {
      status: 'done',
      value: {
        status: 'done',
        zipPath: ZIP,
        missingFiles: 0,
        protectedFolders: [],
        fromOtherData: [],
        warnings: [],
      },
    };

    const DONE_WITH_B8_WARNING = {
      status: 'done',
      value: {
        status: 'done',
        zipPath: ZIP,
        missingFiles: 0,
        protectedFolders: [],
        fromOtherData: [],
        warnings: [{ step: 'previous-backup', code: 'error' }],
      },
    };

    // ADR-0054, addendum of #425: after a power loss the database may lack what these backups hold.
    it.each<LiveDataMode['kind']>(['normal', 'safe'])(
      '%s: deletes nothing and warns when the live data was not fully synced',
      async (kind) => {
        const files = backupFiles();
        const steps = withMarkedAndUnmarkedAfterB1(files);
        const attempt = `${MANUAL}/${OLDER_MS - 1000}`;
        files.addDirectory(attempt);
        files.failOn('removeDirectory', attempt); // B1 leaves it, so B8 meets it.
        const removed: string[] = [];
        snapshotOfRun = { ...SNAPSHOT, missingFiles: [], liveDataSynced: false };
        const normal = normalMode();
        const { options, reports } = manualOptions(
          {
            ...files,
            removeDirectory: (path) => {
              removed.push(path);
              files.removeDirectory(path);
            },
          },
          { mode: kind === 'normal' ? normal : { kind: 'safe' }, steps },
        );

        const outcome = await runManualBackup(options);

        expect(outcome).toEqual({
          status: 'done',
          value: {
            ...DONE_WITHOUT_WARNINGS.value,
            warnings: [{ step: 'sync-live-data', code: 'error' }],
          },
        });
        expect(files.kind(ZIP)).toBe('file');
        // The new backup says so to every later one (addendum of #438).
        expect(files.kind(ORIGIN)).toBe('missing');
        expect(files.kind(`${FOLDER}/origin-${DEVICE_ID}.mark`)).toBe('file');
        for (const zip of [PREVIOUS_ZIP, OLDER_ZIP, UNMARKED_ZIP]) {
          expect(files.kind(zip)).toBe('file');
        }
        // Once by the cleanup of B1, never by B8.
        expect(removed.filter((path) => path !== BACKUP_WORK)).toEqual([attempt]);
        expect(normal.recorded).toEqual(kind === 'normal' ? [NOW] : []);
        expect(reports).toEqual([{ name: 'BackupWarning', code: 'error', step: 'sync-live-data' }]);
      },
    );

    it('in safe mode keeps every marked folder and deletes the unmarked', async () => {
      const files = backupFiles();
      const steps = withMarkedAndUnmarkedAfterB1(files);
      const { options, reports } = manualOptions(files, { mode: { kind: 'safe' }, steps });

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual(DONE_WITHOUT_WARNINGS);
      expect(files.kind(PREVIOUS_ZIP)).toBe('file');
      expect(files.kind(`${PREVIOUS_FOLDER}/normal-mode.mark`)).toBe('file');
      expect(files.kind(OLDER_ZIP)).toBe('file');
      expect(files.kind(UNMARKED_FOLDER)).toBe('missing');
      expect(files.kind(ZIP)).toBe('file');
      expect(reports).toEqual([]);
    });

    it('in normal mode deletes every other folder, marked ones included', async () => {
      const files = backupFiles();
      const steps = withMarkedAndUnmarkedAfterB1(files);
      const { options } = manualOptions(files, { steps });

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual(DONE_WITHOUT_WARNINGS);
      expect(backupEntries(files)).toEqual(ONLY_NEW_BACKUP);
    });

    it.each<LiveDataMode['kind']>(['normal', 'safe'])(
      '%s: skips and reports a <ms> link in backups/manual/ and still deletes the others',
      async (kind) => {
        const files = backupFiles();
        withPreviousBackup(files);
        files.addLink(UNMARKED_FOLDER);
        const mode = kind === 'normal' ? normalMode() : ({ kind: 'safe' } as const);
        const { options, reports } = manualOptions(files, { mode });

        const outcome = await runManualBackup(options);

        expect(outcome).toEqual(DONE_WITHOUT_WARNINGS);
        expect(files.kind(PREVIOUS_FOLDER)).toBe('missing');
        expect(files.entries()).toContain(relative(UNMARKED_FOLDER));
        const refused = { name: 'EntryTypeRefusedError', code: 'entryTypeRefused' };
        expect(reports).toEqual([
          { ...refused, step: 'protect-backups' },
          { ...refused, step: 'previous-backup' },
        ]);
      },
    );

    it('tries every folder when one delete fails, then warns once and ends done', async () => {
      const files = backupFiles();
      const steps = withMarkedAndUnmarkedAfterB1(files);
      files.failOn('removeDirectory', OLDER_FOLDER);
      const mode = normalMode();
      const { options, reports } = manualOptions(files, { mode, steps });

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual(DONE_WITH_B8_WARNING);
      expect(files.kind(OLDER_ZIP)).toBe('file');
      expect(files.kind(PREVIOUS_FOLDER)).toBe('missing');
      expect(files.kind(UNMARKED_FOLDER)).toBe('missing');
      expect(mode.recorded).toEqual([NOW]);
      expect(reports).toEqual([
        { name: 'Error', code: 'error', step: 'previous-backup' },
        { name: 'PreviousBackupNotDeletedError', code: 'error', step: 'previous-backup' },
      ]);
    });

    it.each<LiveDataMode['kind']>(['normal', 'safe'])(
      '%s: deletes nothing when the judgement throws, and warns',
      async (kind) => {
        const files = backupFiles();
        withPreviousNormalModeBackup(files);
        files.addFile(UNMARKED_ZIP, storedZip());
        files.addFile(`${UNMARKED_FOLDER}/${ORIGIN_FILE}`);
        const mode = kind === 'normal' ? normalMode() : ({ kind: 'safe' } as const);
        const { options } = manualOptions(files, { mode });
        // Only after B1 and the look before the rename, which both read the same listing.
        files.hooks.rename = (from, to, rename) => {
          rename(from, to);
          files.failOn('list', MANUAL);
        };

        const outcome = await runManualBackup(options);

        expect(outcome).toEqual(DONE_WITH_B8_WARNING);
        expect(files.kind(PREVIOUS_ZIP)).toBe('file');
        expect(files.kind(UNMARKED_ZIP)).toBe('file');
      },
    );

    it('warns once when a cleared folder keeps its regular ZIP, and still deletes the others', async () => {
      const files = backupFiles();
      const arranged = withMarkedAndUnmarkedAfterB1(files);
      const steps = fakeSteps(files, {
        readBack: async (snapshot, archive) => {
          await arranged.readBack(snapshot, archive);
          files.addLink(`${OLDER_FOLDER}/notes`);
        },
      });
      files.failOn('removeFile', OLDER_ZIP);
      const { options, reports } = manualOptions(files, { steps });

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual(DONE_WITH_B8_WARNING);
      expect(files.kind(OLDER_ZIP)).toBe('file');
      expect(files.kind(PREVIOUS_FOLDER)).toBe('missing');
      expect(files.kind(UNMARKED_FOLDER)).toBe('missing');
      expect(reports).toEqual([
        // The refused whole-folder delete; then, in listing order, the ZIP whose delete threw and
        // the link clearing refused; then the one warning.
        { name: 'EntryTypeRefusedError', code: 'entryTypeRefused', step: 'previous-backup' },
        { name: 'Error', code: 'error', step: 'previous-backup' },
        { name: 'EntryTypeRefusedError', code: 'entryTypeRefused', step: 'previous-backup' },
        { name: 'PreviousBackupNotDeletedError', code: 'error', step: 'previous-backup' },
      ]);
    });

    it('in normal mode clears an unjudged folder with a linked marker and reports only codes', async () => {
      const files = backupFiles();
      withPreviousBackup(files);
      files.addLink(`${PREVIOUS_FOLDER}/normal-mode.mark`);
      files.addDirectory(`${PREVIOUS_FOLDER}/z.zip`);
      const { options, reports } = manualOptions(files);

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual(DONE_WITHOUT_WARNINGS);
      expect(files.kind(PREVIOUS_ZIP)).toBe('missing');
      expect(files.entries()).toEqual(
        expect.arrayContaining([
          relative(`${PREVIOUS_FOLDER}/normal-mode.mark`),
          relative(`${PREVIOUS_FOLDER}/z.zip`),
        ]),
      );
      expect(reports).toEqual([
        // The look before the rename and B8's judgement: the unjudged folder, once each.
        { name: 'EntryTypeRefusedError', code: 'entryTypeRefused', step: 'protect-backups' },
        { name: 'EntryTypeRefusedError', code: 'entryTypeRefused', step: 'previous-backup' },
        // The refused whole-folder delete.
        { name: 'EntryTypeRefusedError', code: 'entryTypeRefused', step: 'previous-backup' },
        // What clearing refused: the linked marker and the folder named z.zip.
        { name: 'EntryTypeRefusedError', code: 'entryTypeRefused', step: 'previous-backup' },
        { name: 'EntryNotAFileError', code: 'entryNotAFile', step: 'previous-backup' },
      ]);
    });

    it('in safe mode neither deletes nor clears an unjudged folder, and does not warn', async () => {
      const files = backupFiles();
      withPreviousBackup(files);
      files.addLink(`${PREVIOUS_FOLDER}/normal-mode.mark`);
      const { options, reports } = manualOptions(files, { mode: { kind: 'safe' } });

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual(DONE_WITHOUT_WARNINGS);
      expect(files.bytesOf(PREVIOUS_ZIP)).toEqual(storedZip());
      expect(reports).toEqual([
        { name: 'EntryTypeRefusedError', code: 'entryTypeRefused', step: 'protect-backups' },
        { name: 'EntryTypeRefusedError', code: 'entryTypeRefused', step: 'previous-backup' },
      ]);
    });

    it('never passes on the code or message of a platform error, which may hold a path', async () => {
      const files = backupFiles();
      withPreviousBackup(files);
      const platformError = Object.assign(new Error(`cannot delete ${PREVIOUS_FOLDER}`), {
        code: `ERR_DELETE ${PREVIOUS_FOLDER}`,
      });
      const removeDirectory = files.removeDirectory;
      const { options, reports } = manualOptions({
        ...files,
        removeDirectory: (path) => {
          if (path === PREVIOUS_FOLDER) throw platformError;
          removeDirectory(path);
        },
      });

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual(DONE_WITH_B8_WARNING);
      expect(reports).toEqual([
        { name: 'Error', code: 'error', step: 'previous-backup' },
        { name: 'PreviousBackupNotDeletedError', code: 'error', step: 'previous-backup' },
      ]);
      for (const report of reports) expect(JSON.stringify(report)).not.toContain('/');
    });
  });

  describe('B1', () => {
    it.each(['restore.json', 'restore-rollback.json'])(
      'starts nothing while %s exists',
      async (marker) => {
        const files = backupFiles();
        files.addFile(`${DOCUMENTS}/${marker}`);
        const { options } = manualOptions(files);
        const steps = options.steps as FakeSteps;

        const outcome = await runManualBackup(options);

        expect(outcome).toEqual({ status: 'restart-required' });
        expect(steps.calls).toEqual([]);
        expect(backupEntries(files)).toEqual([marker]);
      },
    );

    it('starts nothing when the leftover cleanup fails', async () => {
      const files = backupFiles();
      files.addFile(WORKING_COPY);
      files.failOn('removeDirectory', BACKUP_WORK);
      const { options } = manualOptions(files);
      const steps = options.steps as FakeSteps;

      const outcome = await runManualBackup(options);

      expect(outcome).toEqual({
        status: 'cleanup-failed',
        code: 'leftoverCleanupFailed',
        failedSteps: ['backup-work'],
      });
      expect(steps.calls).toEqual([]);
    });

    it('lets a second backup wait for the lock, which isBusy() shows, and keeps only the newest', async () => {
      const files = backupFiles();
      const lock = createDataLock();
      const firstSnapshot = deferred<BackupSnapshot>();
      const later = NOW + 1;
      const first = manualOptions(files, { lock }).options;
      const second = manualOptions(files, { lock, now: () => later }).options;
      const firstSteps = fakeSteps(files, {
        createSnapshot: (snapshotPath) => {
          files.addFile(snapshotPath, Uint8Array.from([1]));
          return firstSnapshot.promise;
        },
      });
      const secondSteps = fakeSteps(files);

      const runningFirst = runManualBackup({ ...first, steps: firstSteps });
      const runningSecond = runManualBackup({ ...second, steps: secondSteps });
      await flush();

      expect(lock.isBusy()).toBe(true);
      expect(secondSteps.calls).toEqual([]);

      firstSnapshot.resolve(SNAPSHOT);
      expect((await runningFirst).status).toBe('done');
      expect((await runningSecond).status).toBe('done');
      expect(lock.isBusy()).toBe(false);
      expect(backupEntries(files)).toEqual([
        'backups',
        'backups/manual',
        `backups/manual/${later}`,
        `backups/manual/${later}/${FILE_NAME}`,
        `backups/manual/${later}/normal-mode.mark`,
        `backups/manual/${later}/${ORIGIN_FILE}`,
      ]);
    });
  });

  it.each(['', 'backup', '.zip', 'a/b.zip', '../b.zip', 'Bäckup.zip', 'b.zip.partial', ' b.zip'])(
    'refuses the file name %j before it takes the lock',
    async (fileName) => {
      const files = backupFiles();
      const { options } = manualOptions(files, { fileName });

      await expect(runManualBackup(options)).rejects.toBeInstanceOf(InvalidBackupFileNameError);
      expect(options.lock.isBusy()).toBe(false);
      expect(backupEntries(files)).toEqual([]);
    },
  );

  it('accepts a file name of the longest allowed length', async () => {
    const files = backupFiles();
    const fileName = `${'a'.repeat(96)}.zip`;
    const { options } = manualOptions(files, { fileName });

    const outcome = await runManualBackup(options);

    expect(outcome.status).toBe('done');
    await expect(
      runManualBackup({ ...options, fileName: `${'a'.repeat(97)}.zip` }),
    ).rejects.toBeInstanceOf(InvalidBackupFileNameError);
  });

  it('reports only a name, a code and a step: no path, message or cause', async () => {
    const files = backupFiles();
    withPreviousBackup(files);
    files.failOn('removeDirectory', PREVIOUS_FOLDER);
    files.failOn('removeDirectory', BACKUP_WORK);
    const { options, reports } = manualOptions(files);

    await runManualBackup(options);

    expect(reports.length).toBeGreaterThan(0);
    for (const report of reports) {
      expect(Object.keys(report).sort()).toEqual(['code', 'name', 'step']);
      expect(JSON.stringify(report)).not.toContain('/');
    }
  });
});

describe('runManualBackup and the iOS device backup (ADR-0039 §3)', () => {
  const BACKUPS = `${DOCUMENTS}/backups`;

  /** A fake attribute that records, per set, what the folders held at that moment. */
  function observingExclusion(files: FakeBackupFiles, log: string[]): FakeBackupExclusion {
    const exclusion = createFakeBackupExclusion();
    return {
      ...exclusion,
      setExcluded: (path, excluded) => {
        log.push(
          `set ${path} ${String(excluded)} <ms>:${files.kind(FOLDER)} backup-work:[${
            files.kind(BACKUP_WORK) === 'directory' ? files.list(BACKUP_WORK).join(',') : '-'
          }]`,
        );
        exclusion.setExcluded(path, excluded);
      },
    };
  }

  it('excludes backups/ before <ms>/ is created and backup-work/ before B2 writes into it', async () => {
    const files = backupFiles();
    const steps = fakeSteps(files);
    const exclusion = observingExclusion(files, steps.calls);
    const { options } = manualOptions(files, {
      steps,
      deviceBackup: deviceBackupOf(files, exclusion),
    });

    const outcome = await runManualBackup(options);

    expect(outcome.status).toBe('done');
    expect(steps.calls).toEqual([
      `set ${BACKUPS} true <ms>:missing backup-work:[-]`,
      `set ${BACKUP_WORK} true <ms>:directory backup-work:[]`,
      'B2-B4',
      'B5-B7',
      'B8 file missing',
    ]);
  });

  it.each<LiveDataMode['kind']>(['normal', 'safe'])(
    'never touches data/, a parent or a file in %s mode',
    async (kind) => {
      const files = backupFiles();
      const exclusion = createFakeBackupExclusion();
      const mode = kind === 'normal' ? normalMode() : ({ kind: 'safe' } as const);
      const { options } = manualOptions(files, {
        mode,
        deviceBackup: deviceBackupOf(files, exclusion),
      });

      await runManualBackup(options);

      expect(exclusion.calls).toEqual([`set ${BACKUPS} true`, `set ${BACKUP_WORK} true`]);
    },
  );

  it('reports failing exclusions and still ends done with a verified ZIP', async () => {
    const files = backupFiles();
    const exclusion = createFakeBackupExclusion();
    exclusion.failOn('set', BACKUPS, new Error(`fake: failed at ${BACKUPS}`));
    exclusion.failOn('set', BACKUP_WORK, new Error(`fake: failed at ${BACKUP_WORK}`));
    const { options, reports } = manualOptions(files, {
      deviceBackup: deviceBackupOf(files, exclusion),
    });

    const outcome = await runManualBackup(options);

    expect(outcome).toEqual({
      status: 'done',
      value: {
        status: 'done',
        zipPath: ZIP,
        missingFiles: 1,
        protectedFolders: [],
        fromOtherData: [],
        warnings: [],
      },
    });
    expect(backupEntries(files)).toEqual(ONLY_NEW_BACKUP);
    expect(reports).toEqual([
      { name: 'Error', code: 'error', step: 'device-backup-backups' },
      { name: 'Error', code: 'error', step: 'device-backup-backup-work' },
    ]);
  });

  it('sets nothing on backup-work/ when it could not be created', async () => {
    const files = backupFiles();
    files.hooks.failCreateDirectory.add(BACKUP_WORK);
    const exclusion = createFakeBackupExclusion();
    const { options } = manualOptions(files, { deviceBackup: deviceBackupOf(files, exclusion) });

    const outcome = await runManualBackup(options);

    expect(outcome).toEqual({
      status: 'done',
      value: { status: 'failed', failure: B2_FOLDER_FAILED },
    });
    expect(exclusion.calls).toEqual([`set ${BACKUPS} true`]);
  });
});

describe('runBackupSteps', () => {
  const PENDING_ZIP = `${DOCUMENTS}/backups/safety/pending.zip`;

  it('reports done when B9 fails after the rename, so a restore goes on with R9', async () => {
    const files = backupFiles();
    files.addDirectory(`${DOCUMENTS}/backups/safety`);
    files.failOn('removeDirectory', BACKUP_WORK);
    const reports: BackupReport[] = [];

    const outcome = await runBackupSteps({
      files,
      steps: fakeSteps(files),
      zipPath: PENDING_ZIP,
      afterRename: [],
      deviceBackup: deviceBackupOf(files),
      signal: { aborted: false },
      report: (report) => reports.push(report),
    });

    expect(outcome).toEqual({
      status: 'done',
      zipPath: PENDING_ZIP,
      missingFiles: 1,
      protectedFolders: [],
      fromOtherData: [],
      warnings: [{ step: 'B9', code: 'error' }],
    });
    expect(files.kind(PENDING_ZIP)).toBe('file');
    expect(files.kind(`${PENDING_ZIP}.partial`)).toBe('missing');
    expect(reports).toEqual([{ name: 'Error', code: 'error', step: 'B9' }]);
  });

  it('creates nothing when cancelled before it starts', async () => {
    const files = backupFiles();
    const steps = fakeSteps(files);

    const outcome = await runBackupSteps({
      files,
      steps,
      zipPath: PENDING_ZIP,
      afterRename: [],
      deviceBackup: deviceBackupOf(files),
      signal: { aborted: true },
      report: () => undefined,
    });

    expect(outcome).toEqual({ status: 'cancelled' });
    expect(steps.calls).toEqual([]);
    expect(backupEntries(files)).toEqual([]);
  });

  it('reports a failed deletion of the partial file and still fails with the step code', async () => {
    const files = backupFiles();
    files.addDirectory(`${DOCUMENTS}/backups/safety`);
    files.failOn('removeFile', `${PENDING_ZIP}.partial`);
    const reports: BackupReport[] = [];

    const outcome = await runBackupSteps({
      files,
      steps: fakeSteps(files, {
        readBack: () => Promise.reject(new BackupArchiveError(B8_FAILED)),
      }),
      zipPath: PENDING_ZIP,
      afterRename: [],
      deviceBackup: deviceBackupOf(files),
      signal: { aborted: false },
      report: (report) => reports.push(report),
    });

    expect(outcome).toEqual({ status: 'failed', failure: B8_FAILED });
    expect(files.kind(`${PENDING_ZIP}.partial`)).toBe('file');
    expect(files.kind(BACKUP_WORK)).toBe('missing');
    expect(reports).toEqual([
      { name: 'BackupArchiveError', code: 'archive-failed', step: 'B8' },
      { name: 'Error', code: 'error', step: 'B9' },
    ]);
  });

  it('reports a thrown value that is no Error by its type', async () => {
    const files = backupFiles();
    files.addDirectory(`${DOCUMENTS}/backups/safety`);
    const reports: BackupReport[] = [];

    const outcome = await runBackupSteps({
      files,
      steps: fakeSteps(files),
      zipPath: PENDING_ZIP,
      afterRename: [
        {
          step: 'previous-backup',
          run: () => {
            throw 'not an error';
          },
        },
      ],
      deviceBackup: deviceBackupOf(files),
      signal: { aborted: false },
      report: (report) => reports.push(report),
    });

    expect(outcome).toEqual({
      status: 'done',
      zipPath: PENDING_ZIP,
      missingFiles: 1,
      protectedFolders: [],
      fromOtherData: [],
      warnings: [{ step: 'previous-backup', code: 'error' }],
    });
    expect(reports).toEqual([{ name: 'string', code: 'error', step: 'previous-backup' }]);
  });
});

describe('reportBackupInDevelopment', () => {
  const report: BackupReport = { name: 'Error', code: 'error', step: 'B9' };

  it('logs the report in development builds', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      reportBackupInDevelopment(report);

      expect(warn).toHaveBeenCalledWith('Backup step reported', report);
    } finally {
      warn.mockRestore();
    }
  });

  it('logs nothing in a release build', () => {
    const scope = globalThis as unknown as { __DEV__: boolean };
    const wasDevelopment = scope.__DEV__;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    scope.__DEV__ = false;
    try {
      reportBackupInDevelopment(report);

      expect(warn).not.toHaveBeenCalled();
    } finally {
      scope.__DEV__ = wasDevelopment;
      warn.mockRestore();
    }
  });
});
