import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type BackupSnapshot, type DatabaseErrorDetail } from '@nordbrise/home-core';

import {
  BackupArchiveError,
  type WrittenBackupArchive,
} from '../../../services/backup/backup-archive';
import type {
  BackupReport,
  BackupStepFiles,
  BackupSteps,
  CancelSignal,
} from '../../../services/backup/backup-service';
import { runLeftoverCleanup } from '../../../services/backup/leftover-cleanup';
import {
  runSafetyBackup,
  type SafetyBackupOptions,
  type SafetyBackupSource,
} from '../../../services/backup/safety-backup';
import { fakeMarkerFiles } from '../../../test-support/fake-backup-step-files';
import { storedZip } from '../../../test-support/stored-zip';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import {
  createFakeBackupExclusion,
  fileStatOverKind,
  type FakeBackupExclusion,
} from '../../../test-support/fake-backup-exclusion';

// Synthetic data only. B2–B8 are fakes here, as in backup-service.test.ts: home-core's snapshot,
// the archive writer and the read-back have their own tests. These tests cover R8 around them
// (ADR-0012 R8, ADR-0013 §6): the target `pending.zip`, the rerun after damage, the outcome that
// offers the folder fallback, and that `data/`, `safety.zip` and the manual backup stay as they
// were on every path.

const DOCUMENTS = FAKE_DOCUMENT_DIRECTORY;
const NOW = 1_798_761_600_000;
const BACKUPS = `${DOCUMENTS}/backups`;
const SAFETY = `${BACKUPS}/safety`;
const PENDING_ZIP = `${SAFETY}/pending.zip`;
const PENDING_PARTIAL = `${PENDING_ZIP}.partial`;
const SAFETY_ZIP = `${SAFETY}/safety.zip`;
const MANUAL_ZIP = `${BACKUPS}/manual/1796083200000/Wallory-Backup-2026-12-01.zip`;
const BACKUP_WORK = `${DOCUMENTS}/backup-work`;
const WORKING_COPY = `${BACKUP_WORK}/database.sqlite`;
const LIVE_DATABASE = `${DOCUMENTS}/data/home.db`;
const LIVE_PHOTO = `${DOCUMENTS}/data/files/photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg`;
const LIVE_BYTES = Uint8Array.from([83, 81, 76, 105, 116, 101, 1, 2, 3]);
const PHOTO_BYTES = Uint8Array.from([255, 216, 255, 224]);
const OLD_SAFETY_BYTES = Uint8Array.from([80, 75, 5, 6, 1]);
const MANUAL_BYTES = Uint8Array.from([80, 75, 5, 6, 2]);
const ARCHIVE_BYTES = Uint8Array.from([80, 75, 3, 4, 9, 9]);

const SNAPSHOT: BackupSnapshot = Object.freeze({
  databasePath: WORKING_COPY,
  createdAt: NOW,
  schemaVersion: 3,
  checks: 'full',
  files: [],
  missingFiles: ['photo/0194f3a2-7c1e-7abc-8def-0123456789ac.jpg'],
  liveDataSynced: true,
});

const DAMAGED: DatabaseErrorDetail = {
  code: 'snapshot-damaged',
  check: 'integrity',
  table: null,
  column: null,
  count: null,
};

/** What a test can change about the fake files beyond `failOn`. */
interface FileHooks {
  /** Paths whose `createDirectory` throws. */
  readonly failCreateDirectory: Set<string>;
  /** Paths whose `rename` target makes it throw. */
  readonly failRenameTo: Set<string>;
}

type FakeFiles = FakeLeftoverFiles & BackupStepFiles & { readonly hooks: FileHooks };

/** The fake leftover files plus `createDirectory`, with the live data, a safety and a manual ZIP. */
function safetyFiles(): FakeFiles {
  const fake = createFakeLeftoverFiles();
  fake.addFile(LIVE_DATABASE, LIVE_BYTES);
  fake.addFile(LIVE_PHOTO, PHOTO_BYTES);
  const hooks: FileHooks = { failCreateDirectory: new Set(), failRenameTo: new Set() };
  return {
    ...fake,
    ...fakeMarkerFiles(fake),
    hooks,
    createDirectory: (path) => {
      if (hooks.failCreateDirectory.has(path)) throw new Error('fake: createDirectory failed');
      if (fake.kind(path.slice(0, path.lastIndexOf('/'))) !== 'directory') {
        throw new Error('fake: no parent folder');
      }
      if (fake.kind(path) !== 'missing') throw new Error('fake: entry exists');
      fake.addDirectory(path);
    },
    rename: (from, to) => {
      if (hooks.failRenameTo.has(to)) throw new Error('fake: rename failed');
      if (fake.kind(to) !== 'missing') throw new Error('fake: target exists');
      fake.rename(from, to);
    },
  };
}

/** The earlier backups a restore must keep: the old `safety.zip` and the manual backup. */
function withEarlierBackups(files: FakeFiles): void {
  files.addFile(SAFETY_ZIP, OLD_SAFETY_BYTES);
  files.addFile(MANUAL_ZIP, MANUAL_BYTES);
}

/** Fake steps B2–B8 over `files`, recording their calls. */
interface FakeSteps extends BackupSteps {
  readonly calls: string[];
}

/** What a step of the fake does instead of succeeding, per call of `createSnapshot`. */
type SnapshotScript = readonly (DatabaseErrorDetail | 'ok')[];

function fakeSteps(
  files: FakeFiles,
  options: { readonly snapshots?: SnapshotScript; readonly overrides?: Partial<BackupSteps> } = {},
): FakeSteps {
  const calls: string[] = [];
  const script = options.snapshots ?? ['ok'];
  let snapshotCalls = 0;
  const steps: BackupSteps = {
    createSnapshot: (snapshotPath) => {
      const step = script[snapshotCalls] ?? 'ok';
      snapshotCalls += 1;
      // What the working folder holds when B2 starts: a fresh copy must find it empty.
      calls.push(`B2-B4 backup-work:[${files.list(BACKUP_WORK).join(',')}]`);
      // Like `VACUUM INTO`: reads the live database and writes the copy.
      files.addFile(snapshotPath, Uint8Array.from(files.bytesOf(LIVE_DATABASE) ?? []));
      if (step === 'ok') return Promise.resolve(SNAPSHOT);
      return Promise.reject(new DatabaseError(step, { cause: new Error('fake driver error') }));
    },
    writeArchive: (_snapshot, partialPath) => {
      calls.push('B5-B7');
      files.addFile(partialPath, ARCHIVE_BYTES);
      const archive: WrittenBackupArchive = {
        partialPath,
        entries: [],
        archiveSize: ARCHIVE_BYTES.length,
      };
      return Promise.resolve(archive);
    },
    readBack: (_snapshot, archive) => {
      calls.push(`B8 ${files.kind(archive.partialPath)} ${files.kind(PENDING_ZIP)}`);
      return Promise.resolve();
    },
  };
  return { ...steps, ...options.overrides, calls };
}

/** What a resolved promise can be waited for with: a macrotask, after every microtask. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** A promise the test rejects. */
function rejectable<T>(): { readonly promise: Promise<T>; reject(error: unknown): void } {
  let settle: ((error: unknown) => void) | null = null;
  const promise = new Promise<T>((_resolve, reject) => {
    settle = reject;
  });
  return {
    promise,
    reject: (error) => {
      if (settle === null) throw new Error('rejectable: not set up');
      settle(error);
    },
  };
}

interface Run {
  readonly options: SafetyBackupOptions;
  readonly reports: BackupReport[];
  /** The device backup attribute (ADR-0039); records into `log` if one was given. */
  readonly exclusion: FakeBackupExclusion;
}

function safetyOptions(
  files: FakeFiles,
  source: SafetyBackupSource,
  signal: CancelSignal = { aborted: false },
  log: string[] = [],
): Run {
  const reports: BackupReport[] = [];
  const exclusion = createFakeBackupExclusion(log);
  const deviceBackup = { fileStat: fileStatOverKind((path) => files.kind(path)), exclusion };
  return {
    options: { files, source, deviceBackup, signal, report: (report) => reports.push(report) },
    reports,
    exclusion,
  };
}

const withHandle = (steps: BackupSteps): SafetyBackupSource => ({ kind: 'handle', steps });

/** The entries outside `data/`, relative to the document directory. */
function backupEntries(files: FakeLeftoverFiles): readonly string[] {
  return files.entries().filter((entry) => entry !== 'data' && !entry.startsWith('data/'));
}

const relative = (path: string): string => path.slice(DOCUMENTS.length + 1);

/** `data/`, `safety.zip` and the manual backup are byte for byte as before. */
function expectEarlierDataKept(files: FakeFiles): void {
  expect(files.bytesOf(LIVE_DATABASE)).toEqual(LIVE_BYTES);
  expect(files.bytesOf(LIVE_PHOTO)).toEqual(PHOTO_BYTES);
  expect(files.bytesOf(SAFETY_ZIP)).toEqual(OLD_SAFETY_BYTES);
  expect(files.bytesOf(MANUAL_ZIP)).toEqual(MANUAL_BYTES);
}

/** The entries after a run that left only the earlier backups. */
const EARLIER_BACKUPS = [
  'backups',
  'backups/manual',
  relative(`${BACKUPS}/manual/1796083200000`),
  relative(MANUAL_ZIP),
  'backups/safety',
  relative(SAFETY_ZIP),
];

/** The entries after a run that wrote `pending.zip` next to the earlier backups. */
const WITH_PENDING = [...EARLIER_BACKUPS.slice(0, 5), relative(PENDING_ZIP), relative(SAFETY_ZIP)];

describe('runSafetyBackup when files are missing (ADR-0048)', () => {
  const KEEP_MARK = `${BACKUPS}/manual/1796083200000/keep.mark`;

  it('protects the manual backup that holds a missing file before pending.zip gets its name', async () => {
    const files = safetyFiles();
    files.addFile(MANUAL_ZIP, storedZip({ files: SNAPSHOT.missingFiles }));
    files.hooks.failRenameTo.add(PENDING_ZIP);
    const { options } = safetyOptions(files, withHandle(fakeSteps(files)));

    expect((await runSafetyBackup(options)).status).toBe('failed');
    expect(files.kind(KEEP_MARK)).toBe('file');

    files.hooks.failRenameTo.clear();
    expect(await runSafetyBackup(options)).toMatchObject({ status: 'done', missingFiles: 1 });
  });

  it('protects nothing when the manual backup lacks the missing file', async () => {
    const files = safetyFiles();
    files.addFile(MANUAL_ZIP, storedZip({ missingFiles: SNAPSHOT.missingFiles }));
    const { options } = safetyOptions(files, withHandle(fakeSteps(files)));

    expect((await runSafetyBackup(options)).status).toBe('done');
    expect(files.kind(KEEP_MARK)).toBe('missing');
  });

  // ADR-0054, addendum point 4: R8 deletes no manual backup, so the restore goes on.
  it('ends done with a warning when a manual backup cannot be protected', async () => {
    const files = safetyFiles();
    const manual = storedZip({ files: SNAPSHOT.missingFiles });
    files.addFile(MANUAL_ZIP, manual);
    const { options } = safetyOptions(files, withHandle(fakeSteps(files)));
    const full: BackupStepFiles = {
      ...files,
      createEmptyFile: () => {
        throw new Error('fake: storage full');
      },
    };

    expect(await runSafetyBackup({ ...options, files: full })).toEqual({
      status: 'done',
      zipPath: PENDING_ZIP,
      missingFiles: 1,
      protectedFolders: [],
      fromOtherData: [],
      warnings: [{ step: 'protect-backups', code: 'error', takenAt: 1_796_083_200_000 }],
    });
    expect(files.bytesOf(PENDING_ZIP)).toEqual(ARCHIVE_BYTES);
    expect(files.bytesOf(MANUAL_ZIP)).toEqual(manual);
  });

  // ADR-0054, addendum of #425: R8 replaces no earlier backup, so there is nothing to warn of.
  it('ends done without a warning when the live data was not fully synced', async () => {
    const files = safetyFiles();
    const steps: BackupSteps = {
      ...fakeSteps(files),
      createSnapshot: () =>
        Promise.resolve({ ...SNAPSHOT, missingFiles: [], liveDataSynced: false }),
    };
    const { options } = safetyOptions(files, withHandle(steps));

    expect(await runSafetyBackup(options)).toMatchObject({ status: 'done', warnings: [] });
  });

  it('ends done and touches no manual backup when none of them can be listed', async () => {
    const files = safetyFiles();
    const manual = storedZip({ files: SNAPSHOT.missingFiles });
    files.addFile(MANUAL_ZIP, manual);
    files.failOn('list', `${BACKUPS}/manual`);
    const { options } = safetyOptions(files, withHandle(fakeSteps(files)));

    expect(await runSafetyBackup(options)).toMatchObject({
      status: 'done',
      warnings: [{ step: 'protect-backups', code: 'error', takenAt: null }],
    });
    expect(files.bytesOf(MANUAL_ZIP)).toEqual(manual);
    expect(files.kind(KEEP_MARK)).toBe('missing');
  });
});

describe('runSafetyBackup with a handle', () => {
  it('writes the verified safety backup to backups/safety/pending.zip and keeps safety.zip', async () => {
    const files = safetyFiles();
    withEarlierBackups(files);
    const steps = fakeSteps(files);
    const { options, reports } = safetyOptions(files, withHandle(steps));

    const outcome = await runSafetyBackup(options);

    expect(outcome).toEqual({
      status: 'done',
      zipPath: PENDING_ZIP,
      missingFiles: 1,
      protectedFolders: [],
      fromOtherData: [],
      warnings: [],
    });
    // The read-back saw the partial file before pending.zip existed; B9 removed backup-work/.
    expect(steps.calls).toEqual(['B2-B4 backup-work:[]', 'B5-B7', 'B8 file missing']);
    expect(files.bytesOf(PENDING_ZIP)).toEqual(ARCHIVE_BYTES);
    expect(backupEntries(files)).toEqual(WITH_PENDING);
    expectEarlierDataKept(files);
    expect(reports).toEqual([]);
  });

  it('creates backups/ and backups/safety/ on a device without earlier backups', async () => {
    const files = safetyFiles();
    const { options } = safetyOptions(files, withHandle(fakeSteps(files)));

    const outcome = await runSafetyBackup(options);

    expect(outcome.status).toBe('done');
    expect(backupEntries(files)).toEqual(['backups', 'backups/safety', relative(PENDING_ZIP)]);
  });

  it.each([
    ['pending.zip', PENDING_ZIP],
    // It can be a finished backup whose rename a power loss undid (ADR-0055 §4).
    ['pending.zip.partial', PENDING_PARTIAL],
  ])('refuses an entry at %s without running a step or deleting it', async (_name, path) => {
    const files = safetyFiles();
    withEarlierBackups(files);
    const stale = Uint8Array.from([1, 2, 3]);
    files.addFile(path, stale);
    const steps = fakeSteps(files);
    const { options, reports } = safetyOptions(files, withHandle(steps));

    const outcome = await runSafetyBackup(options);

    expect(outcome).toEqual({
      status: 'failed',
      failure: { code: 'snapshot-failed', step: 'B2', reason: 'target-exists' },
    });
    expect(steps.calls).toEqual([]);
    expect(files.bytesOf(path)).toEqual(stale);
    expectEarlierDataKept(files);
    expect(reports).toEqual([{ name: 'SafetyBackupFailure', code: 'snapshot-failed', step: 'B2' }]);
  });

  it('runs after the cleanup of R0 kept an earlier pending.zip and its partial file', async () => {
    const files = safetyFiles();
    withEarlierBackups(files);
    const finished = storedZip();
    files.addFile(PENDING_ZIP, Uint8Array.from([1, 2, 3]));
    files.addFile(PENDING_PARTIAL, finished);
    const cleanup = runLeftoverCleanup({
      files,
      now: () => NOW,
      reportError: () => undefined,
      snapshotWritesSettled: () => true,
    });
    expect(cleanup).toBe('done');
    const { options } = safetyOptions(files, withHandle(fakeSteps(files)));

    expect((await runSafetyBackup(options)).status).toBe('done');

    expect(files.bytesOf(PENDING_ZIP)).toEqual(ARCHIVE_BYTES);
    expect(files.bytesOf(`${SAFETY}/kept-${NOW}.zip`)).toEqual(finished);
    expect(files.bytesOf(`${SAFETY}/kept-${NOW + 1}.zip`)).toEqual(Uint8Array.from([1, 2, 3]));
    expectEarlierDataKept(files);
  });

  it.each([
    ['backups/', BACKUPS],
    ['backups/safety/', SAFETY],
  ])('ends with snapshot-failed B2 error when creating %s fails', async (_name, folder) => {
    const files = safetyFiles();
    files.hooks.failCreateDirectory.add(folder);
    const steps = fakeSteps(files);
    const { options, reports } = safetyOptions(files, withHandle(steps));

    const outcome = await runSafetyBackup(options);

    expect(outcome).toEqual({
      status: 'failed',
      failure: { code: 'snapshot-failed', step: 'B2', reason: 'error', resultCode: null },
    });
    expect(steps.calls).toEqual([]);
    expect(reports).toEqual([{ name: 'Error', code: 'snapshot-failed', step: 'B2' }]);
  });

  it('reports only the type of a folder failure that is no Error', async () => {
    const files = safetyFiles();
    files.createDirectory = () => {
      throw 'fake: a thrown string';
    };
    const { options, reports } = safetyOptions(files, withHandle(fakeSteps(files)));

    expect((await runSafetyBackup(options)).status).toBe('failed');
    expect(reports).toEqual([{ name: 'string', code: 'snapshot-failed', step: 'B2' }]);
  });

  it('ends with snapshot-failed B2 error when it cannot tell what sits at pending.zip', async () => {
    const files = safetyFiles();
    withEarlierBackups(files);
    files.failOn('kind', PENDING_ZIP);
    const steps = fakeSteps(files);
    const { options } = safetyOptions(files, withHandle(steps));

    const outcome = await runSafetyBackup(options);

    expect(outcome).toEqual({
      status: 'failed',
      failure: { code: 'snapshot-failed', step: 'B2', reason: 'error', resultCode: null },
    });
    expect(steps.calls).toEqual([]);
    expectEarlierDataKept(files);
  });

  it('ends cancelled before anything is written when the user cancelled first', async () => {
    const files = safetyFiles();
    withEarlierBackups(files);
    const steps = fakeSteps(files);
    const { options } = safetyOptions(files, withHandle(steps), { aborted: true });

    expect(await runSafetyBackup(options)).toEqual({ status: 'cancelled' });
    expect(steps.calls).toEqual([]);
    expect(backupEntries(files)).toEqual(EARLIER_BACKUPS);
  });

  it('deletes the partial output and keeps safety.zip when the read-back fails', async () => {
    const files = safetyFiles();
    withEarlierBackups(files);
    const steps = fakeSteps(files, {
      overrides: {
        readBack: () =>
          Promise.reject(
            new BackupArchiveError({ code: 'archive-failed', step: 'B8', reason: 'error' }),
          ),
      },
    });
    const { options } = safetyOptions(files, withHandle(steps));

    const outcome = await runSafetyBackup(options);

    expect(outcome).toEqual({
      status: 'failed',
      failure: { code: 'archive-failed', step: 'B8', reason: 'error' },
    });
    expect(files.kind(PENDING_PARTIAL)).toBe('missing');
    expect(backupEntries(files)).toEqual(EARLIER_BACKUPS);
    expectEarlierDataKept(files);
  });

  it('keeps safety.zip when the rename to pending.zip fails', async () => {
    const files = safetyFiles();
    withEarlierBackups(files);
    files.hooks.failRenameTo.add(PENDING_ZIP);
    const { options } = safetyOptions(files, withHandle(fakeSteps(files)));

    const outcome = await runSafetyBackup(options);

    expect(outcome).toEqual({
      status: 'failed',
      failure: { code: 'archive-failed', step: 'B8', reason: 'error' },
    });
    expect(backupEntries(files)).toEqual(EARLIER_BACKUPS);
    expectEarlierDataKept(files);
  });

  it('stops on lack of space in B5 with insufficient-storage, never with a fallback', async () => {
    const files = safetyFiles();
    const storage = { code: 'insufficient-storage', bytesNeeded: 9, bytesAvailable: 1 } as const;
    const steps = fakeSteps(files, {
      overrides: { writeArchive: () => Promise.reject(new BackupArchiveError(storage)) },
    });
    const { options } = safetyOptions(files, withHandle(steps));

    expect(await runSafetyBackup(options)).toEqual({ status: 'failed', failure: storage });
  });
});

describe('runSafetyBackup and the iOS device backup (ADR-0039 §3)', () => {
  it('excludes backups/ after creating it and backup-work/ before B2 writes into it', async () => {
    const files = safetyFiles();
    const steps = fakeSteps(files);
    const { options, exclusion } = safetyOptions(
      files,
      withHandle(steps),
      { aborted: false },
      steps.calls,
    );

    const outcome = await runSafetyBackup(options);

    expect(outcome.status).toBe('done');
    expect(steps.calls).toEqual([
      `set ${BACKUPS} true`,
      `set ${BACKUP_WORK} true`,
      'B2-B4 backup-work:[]',
      'B5-B7',
      'B8 file missing',
    ]);
    expect(exclusion.calls.some((call) => call.includes('/data'))).toBe(false);
  });

  it('excludes the fresh backup-work/ of a rerun again before the rerun writes into it', async () => {
    const files = safetyFiles();
    const steps = fakeSteps(files, { snapshots: [DAMAGED, 'ok'] });
    const { options } = safetyOptions(files, withHandle(steps), { aborted: false }, steps.calls);

    const outcome = await runSafetyBackup(options);

    expect(outcome.status).toBe('done');
    expect(steps.calls).toEqual([
      `set ${BACKUPS} true`,
      `set ${BACKUP_WORK} true`,
      'B2-B4 backup-work:[]',
      `set ${BACKUP_WORK} true`,
      'B2-B4 backup-work:[]',
      'B5-B7',
      'B8 file missing',
    ]);
  });

  it('reports failing exclusions and still writes a verified pending.zip', async () => {
    const files = safetyFiles();
    withEarlierBackups(files);
    const steps = fakeSteps(files, { snapshots: [DAMAGED, 'ok'] });
    const { options, reports, exclusion } = safetyOptions(files, withHandle(steps));
    exclusion.failOn('set', BACKUPS, new Error(`fake: failed at ${BACKUPS}`));
    exclusion.failOn('set', BACKUP_WORK, new Error(`fake: failed at ${BACKUP_WORK}`));

    const outcome = await runSafetyBackup(options);

    expect(outcome).toEqual({
      status: 'done',
      zipPath: PENDING_ZIP,
      missingFiles: 1,
      protectedFolders: [],
      fromOtherData: [],
      warnings: [],
    });
    expect(files.bytesOf(PENDING_ZIP)).toEqual(ARCHIVE_BYTES);
    expect(reports).toEqual([
      { name: 'Error', code: 'error', step: 'device-backup-backups' },
      { name: 'Error', code: 'error', step: 'device-backup-backup-work' },
      { name: 'DatabaseError', code: 'snapshot-damaged', step: 'R8-rerun' },
      { name: 'Error', code: 'error', step: 'device-backup-backup-work' },
    ]);
    expectEarlierDataKept(files);
  });
});

describe('runSafetyBackup after snapshot-damaged (ADR-0013 §6)', () => {
  it('reruns B2–B4 once on a fresh copy and goes on with B5–B9 when that passes', async () => {
    const files = safetyFiles();
    withEarlierBackups(files);
    const steps = fakeSteps(files, { snapshots: [DAMAGED, 'ok'] });
    const { options, reports } = safetyOptions(files, withHandle(steps));

    const outcome = await runSafetyBackup(options);

    expect(outcome).toEqual({
      status: 'done',
      zipPath: PENDING_ZIP,
      missingFiles: 1,
      protectedFolders: [],
      fromOtherData: [],
      warnings: [],
    });
    // The rerun found backup-work/ empty: the first copy was deleted before it started.
    expect(steps.calls).toEqual([
      'B2-B4 backup-work:[]',
      'B2-B4 backup-work:[]',
      'B5-B7',
      'B8 file missing',
    ]);
    expect(reports).toEqual([
      { name: 'DatabaseError', code: 'snapshot-damaged', step: 'R8-rerun' },
    ]);
    expect(backupEntries(files)).toEqual(WITH_PENDING);
    expectEarlierDataKept(files);
  });

  it('starts the rerun only after the first call has settled', async () => {
    const files = safetyFiles();
    const order: string[] = [];
    const first = rejectable<BackupSnapshot>();
    let calls = 0;
    const steps = fakeSteps(files, {
      overrides: {
        createSnapshot: (snapshotPath) => {
          calls += 1;
          files.addFile(snapshotPath, LIVE_BYTES);
          order.push(calls === 1 ? 'first' : 'rerun');
          return calls === 1 ? first.promise : Promise.resolve(SNAPSHOT);
        },
      },
    });
    const { options } = safetyOptions(files, withHandle(steps));

    const running = runSafetyBackup(options);
    await flush();
    expect(order).toEqual(['first']);
    order.push('first settled');
    first.reject(new DatabaseError(DAMAGED));

    expect((await running).status).toBe('done');
    expect(order).toEqual(['first', 'first settled', 'rerun']);
  });

  it('creates backup-work/ for the rerun even if the first copy left none', async () => {
    const files = safetyFiles();
    let calls = 0;
    const steps = fakeSteps(files, {
      overrides: {
        createSnapshot: () => {
          calls += 1;
          if (calls > 1) {
            files.addFile(WORKING_COPY, LIVE_BYTES);
            return Promise.resolve(SNAPSHOT);
          }
          files.removeDirectory(BACKUP_WORK);
          return Promise.reject(new DatabaseError(DAMAGED));
        },
      },
    });
    const { options } = safetyOptions(files, withHandle(steps));

    expect((await runSafetyBackup(options)).status).toBe('done');
    expect(calls).toBe(2);
    expect(files.kind(BACKUP_WORK)).toBe('missing');
  });

  it('stops with snapshot-damaged when the damage comes back on the fresh copy', async () => {
    // ADR-0013 "Work": no folder fallback after damage until the device check in
    // nordbriselabs/heimro#59 showed B2 and B3 pass on intact data on iOS and Android; the restore
    // stops with the ways out instead.
    const files = safetyFiles();
    withEarlierBackups(files);
    const again = { ...DAMAGED, check: 'foreign-key', table: 'room', count: 2 } as const;
    const steps = fakeSteps(files, { snapshots: [DAMAGED, again] });
    const { options } = safetyOptions(files, withHandle(steps));

    const outcome = await runSafetyBackup(options);

    expect(outcome).toEqual({ status: 'failed', failure: again });
    expect(steps.calls).toHaveLength(2);
    expect(backupEntries(files)).toEqual(EARLIER_BACKUPS);
    expectEarlierDataKept(files);
  });

  it.each<[string, DatabaseErrorDetail]>([
    [
      'storage-full',
      { code: 'snapshot-failed', step: 'B2', reason: 'storage-full', bytesNeeded: 9 },
    ],
    ['timeout', { code: 'snapshot-failed', step: 'B3', reason: 'timeout' }],
    ['not-closed', { code: 'snapshot-failed', step: 'B4', reason: 'not-closed' }],
    [
      'error with SQLITE_CORRUPT',
      { code: 'snapshot-failed', step: 'B3', reason: 'error', resultCode: 'SQLITE_CORRUPT' },
    ],
  ])(
    'stops with the rerun’s snapshot-failed (%s), never offering the fallback',
    async (_n, rerun) => {
      const files = safetyFiles();
      const steps = fakeSteps(files, { snapshots: [DAMAGED, rerun] });
      const { options } = safetyOptions(files, withHandle(steps));

      expect(await runSafetyBackup(options)).toEqual({ status: 'failed', failure: rerun });
      expect(steps.calls).toHaveLength(2);
    },
  );

  it.each<[string, DatabaseErrorDetail]>([
    [
      'storage-full',
      { code: 'snapshot-failed', step: 'B2', reason: 'storage-full', bytesNeeded: 9 },
    ],
    ['timeout', { code: 'snapshot-failed', step: 'B3', reason: 'timeout' }],
    [
      'error with SQLITE_NOTADB',
      { code: 'snapshot-failed', step: 'B2', reason: 'error', resultCode: 'SQLITE_NOTADB' },
    ],
  ])('does not rerun after snapshot-failed (%s) on the first copy', async (_n, first) => {
    const files = safetyFiles();
    withEarlierBackups(files);
    const steps = fakeSteps(files, { snapshots: [first] });
    const { options } = safetyOptions(files, withHandle(steps));

    expect(await runSafetyBackup(options)).toEqual({ status: 'failed', failure: first });
    expect(steps.calls).toHaveLength(1);
    expect(backupEntries(files)).toEqual(EARLIER_BACKUPS);
  });

  it('ends cancelled without a rerun when the user cancelled during the first copy', async () => {
    const files = safetyFiles();
    withEarlierBackups(files);
    const signal = { aborted: false };
    const steps = fakeSteps(files, {
      overrides: {
        createSnapshot: (snapshotPath) => {
          files.addFile(snapshotPath, LIVE_BYTES);
          signal.aborted = true;
          return Promise.reject(new DatabaseError(DAMAGED));
        },
      },
    });
    const { options, reports } = safetyOptions(files, withHandle(steps), signal);

    expect(await runSafetyBackup(options)).toEqual({ status: 'cancelled' });
    expect(reports).toEqual([]);
    expect(backupEntries(files)).toEqual(EARLIER_BACKUPS);
  });

  it.each([
    ['deleting', 'removeDirectory'],
    ['creating', 'createDirectory'],
  ] as const)(
    'stops with snapshot-failed B2 error, not as damage twice, when %s backup-work/ fails',
    async (_n, operation) => {
      const files = safetyFiles();
      withEarlierBackups(files);
      const steps = fakeSteps(files, { snapshots: [DAMAGED, 'ok'] });
      if (operation === 'removeDirectory') files.failOn('removeDirectory', BACKUP_WORK);
      else {
        // The first create (by runBackupSteps) passes; the one before the rerun fails.
        const create = files.createDirectory;
        let creates = 0;
        files.createDirectory = (path) => {
          if (path === BACKUP_WORK) creates += 1;
          if (path === BACKUP_WORK && creates === 2)
            throw new Error('fake: createDirectory failed');
          create(path);
        };
      }
      const { options, reports } = safetyOptions(files, withHandle(steps));

      const outcome = await runSafetyBackup(options);

      expect(outcome).toEqual({
        status: 'failed',
        failure: { code: 'snapshot-failed', step: 'B2', reason: 'error', resultCode: null },
      });
      expect(steps.calls).toHaveLength(1);
      expect(reports).toContainEqual({
        name: 'DatabaseError',
        code: 'snapshot-failed',
        step: 'B2',
      });
      expectEarlierDataKept(files);
      expect(files.kind(PENDING_ZIP)).toBe('missing');
    },
  );
});

describe('runSafetyBackup without a handle (ADR-0013 §6, point 0)', () => {
  it('opens data/home.db once more and backs it up when that gives a handle', async () => {
    const files = safetyFiles();
    withEarlierBackups(files);
    const steps = fakeSteps(files);
    let reopened = 0;
    const source: SafetyBackupSource = {
      kind: 'no-handle',
      reopen: () => {
        reopened += 1;
        return Promise.resolve({ status: 'opened', steps });
      },
    };
    const { options } = safetyOptions(files, source);

    const outcome = await runSafetyBackup(options);

    expect(outcome.status).toBe('done');
    expect(reopened).toBe(1);
    expect(files.bytesOf(PENDING_ZIP)).toEqual(ARCHIVE_BYTES);
    expectEarlierDataKept(files);
  });

  it('ends with the failure of reopening, writing nothing and offering no fallback', async () => {
    const files = safetyFiles();
    withEarlierBackups(files);
    const failure = {
      code: 'snapshot-failed',
      step: 'B2',
      reason: 'storage-full',
      bytesNeeded: 200_000_000,
    } as const;
    const { options, reports } = safetyOptions(files, {
      kind: 'no-handle',
      reopen: () => Promise.resolve({ status: 'failed', failure }),
    });

    expect(await runSafetyBackup(options)).toEqual({ status: 'failed', failure });
    expect(backupEntries(files)).toEqual(EARLIER_BACKUPS);
    expectEarlierDataKept(files);
    // `reopen` reported it already.
    expect(reports).toEqual([]);
  });

  it('offers the folder fallback and writes nothing when the database is unreadable', async () => {
    const files = safetyFiles();
    withEarlierBackups(files);
    const { options, reports } = safetyOptions(files, {
      kind: 'no-handle',
      reopen: () => Promise.resolve({ status: 'unreadable' }),
    });

    const outcome = await runSafetyBackup(options);

    expect(outcome).toEqual({ status: 'folder-fallback-offered', reason: 'no-handle' });
    expect(backupEntries(files)).toEqual(EARLIER_BACKUPS);
    expectEarlierDataKept(files);
    expect(reports).toEqual([]);
  });

  // With `safety: 'folder'` in the marker, a start could delete the entry or put it in the place of
  // `safety.zip`.
  it.each([
    ['pending.zip', PENDING_ZIP],
    ['pending.zip.partial', PENDING_PARTIAL],
  ])('offers no fallback next to %s, opens nothing and keeps it', async (_name, path) => {
    const files = safetyFiles();
    withEarlierBackups(files);
    const foreign = storedZip();
    files.addFile(path, foreign);
    const before = files.entries();
    const reopen = jest.fn(() => Promise.resolve({ status: 'unreadable' } as const));
    const { options, reports } = safetyOptions(files, { kind: 'no-handle', reopen });

    expect(await runSafetyBackup(options)).toEqual({
      status: 'failed',
      failure: { code: 'snapshot-failed', step: 'B2', reason: 'target-exists' },
    });
    expect(reopen).not.toHaveBeenCalled();
    expect(files.bytesOf(path)).toEqual(foreign);
    expect(files.entries()).toEqual(before);
    expectEarlierDataKept(files);
    expect(reports).toEqual([{ name: 'SafetyBackupFailure', code: 'snapshot-failed', step: 'B2' }]);
  });

  it.each([
    ['pending.zip', PENDING_ZIP],
    ['pending.zip.partial', PENDING_PARTIAL],
  ])('offers no fallback when it cannot tell what sits at %s', async (_name, path) => {
    const files = safetyFiles();
    withEarlierBackups(files);
    files.failOn('kind', path);
    const { options } = safetyOptions(files, {
      kind: 'no-handle',
      reopen: () => Promise.resolve({ status: 'unreadable' }),
    });

    expect(await runSafetyBackup(options)).toEqual({
      status: 'failed',
      failure: { code: 'snapshot-failed', step: 'B2', reason: 'error', resultCode: null },
    });
    expect(backupEntries(files)).toEqual(EARLIER_BACKUPS);
  });

  it('offers the fallback once the cleanup removed the partial file of a failed run', async () => {
    const files = safetyFiles();
    withEarlierBackups(files);
    const { removeFile } = files;
    let stuck = true;
    files.removeFile = (path) => {
      if (stuck && path === PENDING_PARTIAL) throw new Error('fake: removeFile failed');
      removeFile(path);
    };
    const error = new BackupArchiveError({ code: 'archive-failed', step: 'B8', reason: 'error' });
    const steps = fakeSteps(files, { overrides: { readBack: () => Promise.reject(error) } });
    const failedRun = safetyOptions(files, withHandle(steps));
    expect((await runSafetyBackup(failedRun.options)).status).toBe('failed');
    expect(files.bytesOf(PENDING_PARTIAL)).toEqual(ARCHIVE_BYTES);

    stuck = false;
    runLeftoverCleanup({
      files,
      now: () => NOW,
      reportError: () => undefined,
      snapshotWritesSettled: () => true,
    });
    const { options } = safetyOptions(files, {
      kind: 'no-handle',
      reopen: () => Promise.resolve({ status: 'unreadable' }),
    });

    expect((await runSafetyBackup(options)).status).toBe('folder-fallback-offered');
    expectEarlierDataKept(files);
  });

  it('passes on a rejected reopen instead of offering the fallback', async () => {
    const files = safetyFiles();
    withEarlierBackups(files);
    const bug = new TypeError('fake: wiring bug');
    const { options } = safetyOptions(files, {
      kind: 'no-handle',
      reopen: () => Promise.reject(bug),
    });

    await expect(runSafetyBackup(options)).rejects.toBe(bug);
    expect(backupEntries(files)).toEqual(EARLIER_BACKUPS);
  });

  it('ends cancelled, without reopening, when the user cancelled first', async () => {
    const files = safetyFiles();
    let reopened = 0;
    const { options } = safetyOptions(
      files,
      {
        kind: 'no-handle',
        reopen: () => {
          reopened += 1;
          return Promise.resolve({ status: 'unreadable' });
        },
      },
      { aborted: true },
    );

    expect(await runSafetyBackup(options)).toEqual({ status: 'cancelled' });
    expect(reopened).toBe(0);
  });

  it('ends cancelled, writing nothing, when the user cancelled while it reopened', async () => {
    const files = safetyFiles();
    const signal = { aborted: false };
    const steps = fakeSteps(files);
    const { options } = safetyOptions(
      files,
      {
        kind: 'no-handle',
        reopen: () => {
          signal.aborted = true;
          return Promise.resolve({ status: 'opened', steps });
        },
      },
      signal,
    );

    expect(await runSafetyBackup(options)).toEqual({ status: 'cancelled' });
    expect(steps.calls).toEqual([]);
    expect(backupEntries(files)).toEqual([]);
  });
});
