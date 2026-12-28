/**
 * A whole restore on the fake device of `fake-restore-device.ts`, for tests that end the app anywhere
 * between R0 and the open database (#368). `runDeviceRestore` runs the real `runRestore` in an app that
 * is open on a `DeviceState`, and returns the state it leaves.
 *
 * Real are R0 with its leftover cleanup, R8 up to the steps that read the database, the folder
 * fallback, R9, R10, the swap, the hand-over, the latch and the locks. Fakes are the steps that read the
 * picked file (R1 to R7), which only write `restore-staging/` entry by entry, the steps of R8 that read
 * the database, and SQLite. The safety backup names the files that are in `data/files/` when it is
 * written, so a test can tell which data it was made from.
 *
 * Every call to the platform is a step the app can end at. A folder is deleted entry by entry, so
 * the app can also end with half of it gone.
 *
 * The test file has to mock `setUpConnection`, `runMigrations` and `ensureDeviceId` of
 * `@nordbrise/home-core`, since the connections here run no SQL.
 *
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests only.
 */
import { DatabaseError, type DeviceId, type MigratedDatabase } from '@nordbrise/home-core';

import type { BackupStepFiles, BackupSteps } from '../services/backup/backup-service';
import type { RestoreMarker } from '../services/backup/restore-marker';
import type { RestorePreparationOutcome } from '../services/backup/restore-preparation';
import { runRestoreSafetyBackup } from '../services/backup/restore-safety-backup';
import { removeRestoreStaging } from '../services/backup/restore-staging';
import type { RestoredDatabase, RestoreSource } from '../services/backup/restore-swap';
import {
  runRestore,
  type RestoreOutcome,
  type RunRestoreOptions,
} from '../services/backup/run-restore';
import { heldDatabase, holdDatabase } from '../services/database/live-database-slot';
import type {
  OpenedDatabase,
  StartedDatabase,
  SyncDatabase,
} from '../services/database/start-database';
import { createFileSaveGuard } from '../services/files/file-save-guard';
import { createFakeBackupExclusion, fileStatOverKind } from './fake-backup-exclusion';
import { fakeMarkerFiles } from './fake-backup-step-files';
import { createFakeDatabaseFiles } from './fake-database-files';
import { dataFilesIn } from './fake-device-backup';
import {
  createRuntime,
  DEVICE_NOW,
  textOf,
  type AppStart,
  type DeviceState,
  type SwapRunOutcome,
} from './fake-restore-device';
import {
  bytesAt,
  createFakeSwapFiles,
  doc,
  DOCUMENT,
  ENTRY_IDS,
  leftoverFilesOf,
  real,
  setUpRestore,
  STAGING,
  type FakeConnection,
  type FakeSwapFiles,
} from './fake-restore-swap';
import { createFakeRuntimeCountProcess } from './fake-runtime-count';
import { storedZip } from './stored-zip';

/**
 * What the app has open when the restore starts: the connection of its start (`held`), also if that start
 * failed (`held-in-safe-mode`), or none because the start failed. Then R8 opens `data/home.db` itself
 * (`reopened`), or cannot read it (`unreadable`), which leads to the folder fallback.
 */
export type LiveConnection = 'held' | 'held-in-safe-mode' | 'reopened' | 'unreadable';

/** How one restore goes. */
export interface DeviceRestoreStart extends Pick<AppStart, 'endsAt' | 'fails'> {
  /** Default `held`. */
  readonly live?: LiveConnection;
  /** Default `other`. */
  readonly source?: RestoreSource;
  /** What `PRAGMA quick_check` says. Default true. */
  readonly checkPasses?: boolean;
  /** Which entries of a folder are deleted first; the platform promises no order. Default `database`. */
  readonly deletesFirst?: 'database' | 'files';
  /** The runtimes of this process. By default this one is the first. */
  readonly loadRuntimeCount?: RunRestoreOptions<unknown>['start']['loadRuntimeCount'];
}

/** What one restore did. */
export interface DeviceRestoreRun extends Omit<SwapRunOutcome, 'outcome'> {
  /** Null if the app ended at a step. */
  readonly outcome: RestoreOutcome | null;
  /** What the database slot holds at the end; undefined if the app ended. */
  readonly started: StartedDatabase | undefined;
  /** True if the data lock is still held or blocks writes, or a save is refused. */
  readonly locksHeld: boolean;
}

/** R12's connection, with the database that the setup and the hand-over have to share. */
interface Connection extends FakeConnection {
  readonly database: SyncDatabase;
}

const BACKUP_WORK = doc('backup-work');

const FAILED_START: StartedDatabase = {
  status: {
    kind: 'failed',
    reason: 'unexpected',
    restartRequired: false,
    storageFull: false,
    bytesNeeded: null,
  },
  connection: null,
  dataFolder: 'ready',
};

/**
 * R0 to the open database in the running app, with the marker `marker` in R9. `state` is the device
 * with the app open on it; with `live` `held` or `held-in-safe-mode` its connection is among
 * `openConnections`.
 */
export async function runDeviceRestore(
  state: DeviceState,
  marker: RestoreMarker,
  {
    live = 'held',
    source = 'other',
    checkPasses = true,
    deletesFirst = 'database',
    loadRuntimeCount = createFakeRuntimeCountProcess().load,
    ...start
  }: DeviceRestoreStart = {},
): Promise<DeviceRestoreRun> {
  const runtime = createRuntime(state, start, 'restore');
  const { step, scope, lock, reports } = runtime;
  const files = deletingEntryByEntry(runtime.swapFiles, deletesFirst);
  const { fileStat } = files;
  const base = leftoverFilesOf(files);
  const nameOf = (path: string): string => path.slice(DOCUMENT.length + 1);
  const guard = createFileSaveGuard();

  const connectionOf = (database: SyncDatabase): OpenedDatabase => ({
    database,
    close: runtime.close,
  });
  const openForBackup = async (): Promise<OpenedDatabase> => {
    if (live === 'unreadable') {
      step('open for the safety backup', { waits: true }, () => undefined);
      throw new DatabaseError({
        code: 'connection-setup-failed',
        reason: 'error',
        resultCode: 'SQLITE_NOTADB',
      });
    }
    step('open for the safety backup', { changes: true, waits: true }, runtime.connect);
    return connectionOf({} as SyncDatabase);
  };

  const stepFiles: BackupStepFiles = {
    ...base,
    createDirectory: (path) =>
      step(`create ${nameOf(path)}`, { changes: true }, () => fileStat.addDirectory(real(path))),
    createEmptyFile: files.createEmptyFile,
    openForReading: (path) =>
      fakeMarkerFiles({
        kind: base.kind,
        addFile: () => undefined,
        bytesOf: (stored) => bytesAt(fileStat, stored) ?? undefined,
      }).openForReading(path),
  };
  const write = (path: string, part: string, action: () => void): void =>
    step(`write ${nameOf(path)} ${part}`, { changes: true, waits: true }, action);

  /** R1 to R7: the checked backup, entry by entry. As the real ones, they take their own staging back. */
  const prepare = async (): Promise<RestorePreparationOutcome> => {
    try {
      step(`create ${nameOf(STAGING)}`, { changes: true, waits: true }, () => {
        fileStat.addDirectory(real(STAGING));
        fileStat.setTag(real(STAGING), { id: ENTRY_IDS.restored });
      });
      for (const [path, size] of stagedFiles()) {
        write(path, '1/2', () => fileStat.addFile(real(path), 0));
        write(path, '2/2', () => fileStat.addFile(real(path), size));
      }
    } catch {
      removeRestoreStaging(base, STAGING, (entry) => reports.push(entry));
      return {
        status: 'failed',
        failure: { code: 'backup-corrupted', reason: 'hash' },
        connectionMayBeOpen: false,
      };
    }
    const { files: stored, missingFiles } = marker;
    return { status: 'prepared', files: stored, missingFiles };
  };

  const backupSteps: BackupSteps = {
    createSnapshot: async (databasePath) => {
      write(databasePath, 'whole', () => fileStat.addFile(real(databasePath), 1));
      return {
        databasePath,
        createdAt: DEVICE_NOW,
        schemaVersion: 1,
        checks: 'full',
        files: [],
        missingFiles: [],
        liveDataSynced: true,
      };
    },
    writeArchive: async (_snapshot, partialPath) => {
      const zip = textOf(storedZip({ files: dataFilesIn(runtime.state()) }));
      files.createEmptyFile(partialPath);
      fileStat.setTag(real(partialPath), { id: ENTRY_IDS.pending });
      write(partialPath, '1/2', () =>
        fileStat.addTextFile(real(partialPath), zip.slice(0, Math.floor(zip.length / 2))),
      );
      write(partialPath, '2/2', () => fileStat.addTextFile(real(partialPath), zip));
      return { partialPath, entries: [], archiveSize: zip.length };
    },
    readBack: async () => step('read the safety backup back', { waits: true }, () => undefined),
  };

  const swapDatabase = runtime.restoredDatabase(checkPasses);
  const createDatabase = (
    setUp: (database: SyncDatabase) => void,
  ): RestoredDatabase<Connection> => ({
    ...swapDatabase,
    open: async () => {
      const opened = { ...(await swapDatabase.open()), database: {} as SyncDatabase };
      setUp(opened.database);
      return opened;
    },
  });

  const own = connectionOf({} as SyncDatabase);
  const held: Record<LiveConnection, StartedDatabase> = {
    held: startedOn(own),
    'held-in-safe-mode': { ...FAILED_START, connection: own },
    reopened: FAILED_START,
    unreadable: FAILED_START,
  };
  holdDatabase(held[live], scope);
  const signal = new AbortController().signal;
  const running = runRestore<Connection>({
    start: {
      guard,
      lock,
      cleanup: {
        files: base,
        now: () => DEVICE_NOW,
        reportError: ({ name, code, step: failedStep }) =>
          reports.push({ name, code, step: failedStep }),
        snapshotWritesSettled: () => true,
      },
      loadRuntimeCount,
      loadLatch: runtime.loadLatch,
      onWaitingForSave: () => undefined,
    },
    prepare,
    safetyBackup: () =>
      runRestoreSafetyBackup({
        files: stepFiles,
        deviceBackup: {
          fileStat: fileStatOverKind(base.kind),
          exclusion: createFakeBackupExclusion(),
        },
        createSteps: () => backupSteps,
        loadOpener: () => openForBackup,
        blockedNote: {
          take: () => ({ gone: true, kind: null }),
          write: () => true,
          rememberOutlived: () => undefined,
        },
        isDataFolderInPlace: () => true,
        signal,
        report: (entry) => reports.push(entry),
        scope,
      }),
    questions: { 'no-handle': async () => true, unreadable: async () => true },
    blockedNote: { end: () => true, write: () => true, rememberOutlived: () => undefined },
    commit: {
      now: () => marker.createdAt,
      backupExclusion: createFakeBackupExclusion(),
      isExclusionUnavailable: () => false,
      loadLatch: runtime.loadLatch,
      markerFiles: runtime.markerFiles,
    },
    files: stepFiles,
    signal,
    onStuck: () => undefined,
    onCommitting: () => undefined,
    report: (entry) => reports.push(entry),
    scope,
    resetCountersOfReplacedData: () => undefined,
    renewDataAccess: () => undefined,
    swap: {
      files,
      source,
      removeDocumentCopies: () => undefined,
      createDatabase,
      asOpenedDatabase: ({ database }) => {
        runtime.handOver();
        return connectionOf(database);
      },
      startDeps: {
        files: createFakeDatabaseFiles(),
        syncDeps: { clock: { now: () => new Date(DEVICE_NOW) }, newId: () => 'unused' },
      },
      startDatabase: () => runtime.startDatabase(),
    },
  });
  const outcome = await running;
  const ended = runtime.hasEnded();
  const locksHeld = lock.isBusy() || lock.writesBlocked() || !guard.startRestore().started;
  return {
    ended,
    outcome: ended ? null : outcome,
    started: ended ? undefined : heldDatabase(scope),
    locksHeld,
    steps: runtime.steps,
    violations: runtime.violations,
    changes: runtime.changes,
    after: runtime.state(),
  };
}

function startedOn(connection: OpenedDatabase): StartedDatabase {
  return {
    status: {
      kind: 'ready',
      database: connection.database as MigratedDatabase,
      deviceId: '017f22e2-79b0-7cc3-98c4-dc0c0c07398f' as DeviceId,
      snapshotPath: null,
    },
    connection,
    dataFolder: 'ready',
  };
}

/** Each file of a staged backup with its size, `home.db` first, as R2 writes them. */
function stagedFiles(): (readonly [string, number])[] {
  const template = createFakeSwapFiles();
  setUpRestore(template);
  const prefix = real(`${STAGING}/`);
  const found = template.fileStat
    .snapshot()
    .flatMap(([path, entry]): (readonly [string, number])[] =>
      entry.type === 'file' && path.startsWith(prefix)
        ? [[`${STAGING}/${path.slice(prefix.length)}`, entry.size]]
        : [],
    );
  return databaseFirst(found, ([path]) => path);
}

function databaseFirst<T>(items: readonly T[], pathOf: (item: T) => string): T[] {
  const isDatabase = (item: T): boolean => pathOf(item).includes('/home.db');
  return [...items.filter(isDatabase), ...items.filter((item) => !isDatabase(item))];
}

/**
 * `files` whose `removeDirectory` deletes each file in the folder with a step of its own, then the rest.
 * `backup-work/` goes at once: it holds nothing but a copy.
 */
function deletingEntryByEntry(
  files: FakeSwapFiles,
  deletesFirst: 'database' | 'files',
): FakeSwapFiles {
  return {
    ...files,
    removeDirectory: (path) => {
      const prefix = real(`${path}/`);
      const below = files.fileStat
        .snapshot()
        .flatMap(([stored, entry]) =>
          entry.type === 'file' && stored.startsWith(prefix)
            ? [`${path}/${stored.slice(prefix.length)}`]
            : [],
        );
      const ordered = databaseFirst(below, (entry) => entry);
      if (deletesFirst === 'files') ordered.reverse();
      if (path !== BACKUP_WORK) for (const entry of ordered) files.removeFile(entry);
      files.removeDirectory(path);
    },
  };
}
