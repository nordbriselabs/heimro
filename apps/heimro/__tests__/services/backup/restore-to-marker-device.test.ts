// A restore from R0 to the marker over the device adapters (#363), on real files and real SQLite in a
// temp folder (`test-support/node-expo-platform.ts`): only the platform modules are replaced. Each
// step fails once and is cancelled once, and the whole document directory is compared. The order of
// the steps and every other end are in `restore-to-marker.test.ts`. The last part goes on to R12 and the
// hand-over (#364); every other end of that is in `run-restore.test.ts`. Synthetic data.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { sql } from 'drizzle-orm';

import type { BackupReport } from '../../../services/backup/backup-service';
import { createDataLock, type DataLock } from '../../../services/backup/data-lock';
import { runLeftoverCleanup } from '../../../services/backup/leftover-cleanup';
import { encodeRestoreMarker } from '../../../services/backup/restore-marker';
import type { PrepareRestoreOptions } from '../../../services/backup/restore-preparation';
import {
  runRestoreToMarker,
  type RestoreToMarkerOptions,
  type RestoreToMarkerOutcome,
} from '../../../services/backup/restore-to-marker';
import { runRestore, type RunRestoreOptions } from '../../../services/backup/run-restore';
import { createNobleSha256 } from '../../../services/backup/sha256';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import {
  heldDatabase,
  holdDatabase,
  releaseDatabase,
} from '../../../services/database/live-database-slot';
import { createFileSaveGuard } from '../../../services/files/file-save-guard';
import { craftBackup, inWalMode } from '../../../test-support/crafted-backup';
import { createFakeRuntimeCountProcess } from '../../../test-support/fake-runtime-count';
import {
  makeFolder,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';
import { storedZip } from '../../../test-support/stored-zip';

type Platform = typeof import('../../../test-support/node-expo-platform');
type NodeClient = ReturnType<ReturnType<Platform['createNodeSqlite']>['openDatabaseSync']>;

/**
 * The container of the running test, what runs before each call of the platform, and whether SQLite
 * says that `data/home.db` is no database when R8 opens it. The module mocks below read them on every
 * call.
 */
const mockCurrent: {
  container: NodeContainer | null;
  beforeCall: (call: string) => void;
  unreadableForR8: boolean;
} = { container: null, beforeCall: () => undefined, unreadableForR8: false };

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name !== 'StoredFileStat' && name !== 'BackupExclusion') {
        return actual.requireNativeModule(name);
      }
      const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
      if (mockCurrent.container === null) throw new Error('test: no container');
      return platform.createNodeNativeModules(mockCurrent.container)(name);
    },
  };
});
jest.mock('expo-file-system', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  return platform.createNodeFileSystem(mockCurrent.container);
});
jest.mock('expo-sqlite', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  const sqlite = platform.createNodeSqlite(mockCurrent.container);
  /** `client`, whose statements are calls of the platform too: `sql <folder> <statement>`. */
  const watched = (client: NodeClient, directory = ''): NodeClient => {
    const folder = directory.slice(directory.lastIndexOf('/') + 1);
    const noted = (source: string): string => {
      mockCurrent.beforeCall(`sql ${folder} ${source}`);
      if (mockCurrent.unreadableForR8 && folder === 'data' && source.includes('journal_mode')) {
        throw platform.expoSqliteError(26, 'test: file is not a database');
      }
      return source;
    };
    return {
      ...client,
      prepareSync: (source) => client.prepareSync(noted(source)),
      runAsync: async (source) => client.runAsync(noted(source)),
      getFirstAsync: async (source) => client.getFirstAsync(noted(source)),
      getAllAsync: async (source) => client.getAllAsync(noted(source)),
    };
  };
  return {
    openDatabaseSync: (...args: Parameters<typeof sqlite.openDatabaseSync>) =>
      watched(sqlite.openDatabaseSync(...args), args[2]),
    openDatabaseAsync: async (...args: Parameters<typeof sqlite.openDatabaseAsync>) =>
      watched(await sqlite.openDatabaseAsync(...args), args[2]),
  };
});
jest.mock('expo-crypto', () => ({
  getRandomValues: (array: Uint8Array) => array.fill(0x5a),
}));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1.4.0' } },
}));

const { File, FileMode, Paths } =
  jest.requireMock<ReturnType<Platform['createNodeFileSystem']>>('expo-file-system');
const { openDatabaseSync } =
  jest.requireMock<ReturnType<Platform['createNodeSqlite']>>('expo-sqlite');
const { createHomeDatabaseStart, startLiveDatabase } = jest.requireActual<
  typeof import('../../../services/database/live-database')
>('../../../services/database/live-database');
const { createExpoOpenCheckCopy, openExpoScratchDatabase, readDatabaseHeader } = jest.requireActual<
  typeof import('../../../services/backup/expo-check-copy')
>('../../../services/backup/expo-check-copy');
const { createExpoStagingFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-staging-files')
>('../../../services/backup/expo-staging-files');
const { createExpoLeftoverFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-leftover-files')
>('../../../services/backup/expo-leftover-files');
const { createExpoSupportDataFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-support-data')
>('../../../services/backup/expo-support-data');
const { createExpoManualBackupFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-backup-steps')
>('../../../services/backup/expo-backup-steps');
const { createExpoRestoreMarkerFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-marker-files')
>('../../../services/backup/expo-restore-marker-files');
const { createLiveBlockedNote } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-blocked-note')
>('../../../services/backup/expo-restore-blocked-note');
const { runLiveRestoreSafetyBackup } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-safety-backup')
>('../../../services/backup/expo-restore-safety-backup');
const { asOpenedDatabase, createExpoRestoredDatabase } = jest.requireActual<
  typeof import('../../../services/backup/expo-restored-database')
>('../../../services/backup/expo-restored-database');
const { createExpoRestoreSwapFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-swap-files')
>('../../../services/backup/expo-restore-swap-files');
const { runLiveRestoreRecovery } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-recovery')
>('../../../services/backup/expo-restore-recovery');
const { createDeviceBackupExclusion, isBackupExclusionUnavailable } = jest.requireActual<
  typeof import('../../../services/files/expo-backup-exclusion')
>('../../../services/files/expo-backup-exclusion');
const { loadRestoreLatch, loadStoredFileStat } = jest.requireActual<
  typeof import('../../../modules/stored-file-stat')
>('../../../modules/stored-file-stat');

const { liveDataAccess, renewLiveDataAccess } = jest.requireActual<
  typeof import('../../../services/data-access/live-data-access')
>('../../../services/data-access/live-data-access');

const PROPERTY_ID = '01900000-0000-7000-8000-0000000000a1';
const PHOTO = 'photo/01900000-0000-7000-8000-0000000000c1.jpg';
const PHOTO_ID = PHOTO.slice('photo/'.length, -'.jpg'.length);
/** In the backup, but no row names it: R6 deletes it from the staging. */
const UNREFERENCED_NAME = '01900000-0000-7000-8000-0000000000c4.jpg';
const PICKED = 'picked.zip';
/** A leftover that R0 deletes. */
const LEFTOVER = 'restore-check.started';

const LIVE_NAME = 'Synthetic house, changed since';
const STAGING = 'restore-staging';
const SAFETY_ZIP = 'backups/safety/safety.zip';
const PENDING_ZIP = 'backups/safety/pending.zip';
const MARKER = 'restore.json';

const bytesOf = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const inDocuments = (path: string): string => `${container().documents}/${path}`;

type Outcome = RestoreToMarkerOutcome<string>;

let abort: AbortController;
let lock: DataLock;
let reports: BackupReport[];

/**
 * Every entry of the document directory with its bytes. Without `-shm`, which holds only the read marks
 * of SQLite.
 */
function documents(): ReadonlyMap<string, string> {
  const paths = container()
    .documentEntries()
    .filter((path) => !path.endsWith('-shm'));
  return new Map(
    paths.map((path) => {
      const isFile = loadStoredFileStat().lstat(inDocuments(path))?.type === 'file';
      return [path, isFile ? readBytesOf(inDocuments(path)).join() : 'folder'];
    }),
  );
}

/**
 * Puts a backup of the live data into the cache, as the file the user picked. It is one schema version
 * older, so R5 migrates it, and holds a file no row names, so R6 deletes that. `sha256` replaces the
 * digest its manifest states for the photo.
 */
function pickBackup(sha256?: string): void {
  const live = heldDatabase()?.connection?.database;
  if (live === undefined) throw new Error('test: no connection');
  const copy = `${container().root}/copy.db`;
  live.all(sql`VACUUM INTO ${copy}`);
  const older = openDatabaseSync('copy.db', undefined, container().root);
  const rows = older
    .prepareSync('SELECT max(version) AS version FROM schema_migration')
    .executeSync()
    .getAllSync() as { readonly version: number }[];
  const latest = rows[0]?.version ?? 0;
  older.prepareSync(`DELETE FROM schema_migration WHERE version = ${latest}`).executeSync();
  // Undo what the latest migration (0007, `document.kind`) did to the schema, or R4 (c) refuses the
  // copy: its schema must be the one of the version it states. A later migration that changes the
  // schema needs its own undo here.
  older.prepareSync('ALTER TABLE document DROP COLUMN kind').executeSync();
  older.closeSync();
  const photo = { name: `files/${PHOTO}`, data: bytesOf('photo in the backup') };
  const backup = craftBackup(
    [
      { name: 'database.sqlite', data: inWalMode(readBytesOf(copy)) },
      sha256 === undefined ? photo : { ...photo, sha256 },
      { name: `files/photo/${UNREFERENCED_NAME}`, data: bytesOf('no row names this one') },
    ],
    { schemaVersion: latest - 1 },
  );
  removeTree(copy);
  const picked = `${container().caches}/${PICKED}`;
  if (container().cacheEntries().includes(PICKED)) removeTree(picked);
  writeBytes(picked, backup);
}

/** Live data, an earlier safety backup, a manual backup, a leftover for R0, and the picked file. */
function arrange(): void {
  startLiveDatabase();
  const live = heldDatabase()?.connection?.database;
  if (live === undefined) throw new Error('test: no connection');
  live.all(
    sql`INSERT INTO property (id, name, created_at, updated_at) VALUES (${PROPERTY_ID}, 'Synthetic house', 1, 1)`,
  );
  live.all(
    sql`INSERT INTO photo (id, property_id, file_path, width_px, height_px, stage, taken_at, created_at, updated_at) VALUES (${PHOTO_ID}, ${PROPERTY_ID}, ${PHOTO}, 4, 3, 'shell', 1, 1, 1)`,
  );
  pickBackup();
  // After the backup, so the live data is not what the backup holds.
  live.all(sql`UPDATE property SET name = ${LIVE_NAME}`);
  for (const folder of [
    'data/files',
    'data/files/photo',
    'backups',
    'backups/safety',
    'backups/manual',
    'backups/manual/1700000000000',
  ]) {
    makeFolder(inDocuments(folder));
  }
  writeBytes(inDocuments(`data/files/${PHOTO}`), bytesOf('photo of the live data'));
  writeBytes(inDocuments(SAFETY_ZIP), storedZip());
  writeBytes(
    inDocuments('backups/manual/1700000000000/Heimro-Backup-2023-11-14.zip'),
    storedZip({ files: [PHOTO] }),
  );
  writeBytes(inDocuments(LEFTOVER), new Uint8Array(0));
}

function options(): RestoreToMarkerOptions<string> {
  const fileStat = loadStoredFileStat();
  const leftoverFiles = createExpoLeftoverFiles(loadStoredFileStat);
  // R2 and R9 share one instance (ADR-0039 §3).
  const backupExclusion = createDeviceBackupExclusion();
  const report = (entry: BackupReport): void => void reports.push(entry);
  const preparation: Omit<PrepareRestoreOptions, 'signal' | 'onStuck'> = {
    picked: { open: () => new File(Paths.cache, PICKED).open(FileMode.ReadOnly) as never },
    stagingFiles: createExpoStagingFiles(fileStat),
    cleanupFiles: leftoverFiles,
    dataFiles: createExpoSupportDataFiles(() => fileStat),
    createSha256: () => {
      const hash = createNobleSha256();
      return {
        update: (chunk) => hash.update(chunk),
        digestHex: () => {
          mockCurrent.beforeCall('digest');
          return hash.digestHex();
        },
      };
    },
    availableDiskSpace: () => container().freeBytes,
    backupExclusion,
    liveDatabase: () => heldDatabase()?.connection?.database ?? null,
    readStagedHeader: readDatabaseHeader,
    createOpenCheckCopy: createExpoOpenCheckCopy,
    openScratchDatabase: openExpoScratchDatabase,
    clock: { now: () => new Date(1_700_000_000_000) },
    report,
  };
  const { prepareRestore } = jest.requireActual<
    typeof import('../../../services/backup/restore-preparation')
  >('../../../services/backup/restore-preparation');
  return {
    start: {
      guard: createFileSaveGuard(),
      lock,
      cleanup: {
        files: leftoverFiles,
        now: () => Date.now(),
        reportError: () => undefined,
        snapshotWritesSettled: () => true,
      },
      loadRuntimeCount: createFakeRuntimeCountProcess().load,
      loadLatch: loadRestoreLatch,
      onWaitingForSave: () => undefined,
    },
    prepare: (request) => prepareRestore({ ...preparation, ...request }),
    safetyBackup: runLiveRestoreSafetyBackup,
    questions: {
      'no-handle': () => Promise.resolve(true),
      unreadable: () => Promise.resolve(true),
    },
    blockedNote: createLiveBlockedNote('1.4.0'),
    commit: {
      now: () => 1_796_083_200_000,
      backupExclusion,
      isExclusionUnavailable: isBackupExclusionUnavailable,
      loadLatch: loadRestoreLatch,
      markerFiles: createExpoRestoreMarkerFiles(fileStat, leftoverFiles),
    },
    files: createExpoManualBackupFiles(),
    signal: abort.signal,
    onStuck: () => {
      throw new Error('test: no stuck check expected');
    },
    onCommitting: () => undefined,
    afterMarker: () => Promise.resolve('after the marker'),
    report,
  };
}

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  abort = new AbortController();
  lock = createDataLock();
  reports = [];
  container().beforeCall = (call) => mockCurrent.beforeCall(call);
  container().beforeHandleCall = (call) => mockCurrent.beforeCall(call);
  arrange();
});

afterEach(() => {
  mockCurrent.beforeCall = () => undefined;
  mockCurrent.unreadableForR8 = false;
  releaseDatabase();
  globalThis.__nordbriseHeimroDataAccess = undefined;
  for (const close of [...container().connections]) close();
  container().latchHeld = false;
  container().excluded.length = 0;
  for (const name of container().documentEntries()) {
    if (!name.includes('/')) removeTree(inDocuments(name));
  }
  for (const name of container().cacheEntries()) removeTree(`${container().caches}/${name}`);
  jest.restoreAllMocks();
});

afterAll(() => container().remove());

/** A call of the platform by the start of its name, and which one of several, from 1. */
type Call = readonly [prefix: string, nth?: number];

/** Runs `action` right before `call`, once; returns whether it did. */
function before([prefix, nth = 1]: Call, action: () => void): () => boolean {
  let made = 0;
  mockCurrent.beforeCall = (call) => {
    if (!call.startsWith(prefix)) return;
    made += 1;
    if (made === nth) action();
  };
  return () => made >= nth;
}

const failing = (): never => {
  throw new Error('test: EIO at /secret/path');
};

/** The connection of the start is closed, and the slot holds a start that failed to open the data. */
function failedToOpen(): void {
  releaseDatabase()?.connection?.close();
  holdDatabase({
    status: {
      kind: 'failed',
      reason: 'unexpected',
      restartRequired: false,
      storageFull: false,
      bytesNeeded: null,
    },
    connection: null,
    dataFolder: 'ready',
  });
}

/**
 * Runs the restore and checks what holds after every end without a restart: no connection, lock or
 * latch is left, and while the staging is deleted no connection but the app's is open.
 */
async function run(overrides: Partial<RestoreToMarkerOptions<string>> = {}): Promise<Outcome> {
  const open = container().connections.size;
  const openAtDelete: number[] = [];
  const hook = mockCurrent.beforeCall;
  mockCurrent.beforeCall = (call) => {
    if (call === `delete ${STAGING}`) openAtDelete.push(container().connections.size);
    hook(call);
  };

  const outcome = await runRestoreToMarker({ ...options(), ...overrides });

  mockCurrent.beforeCall = () => undefined;
  expect(openAtDelete.every((count) => count === open)).toBe(true);
  expect(container().connections.size).toBe(open);
  expect([lock.isBusy(), lock.writesBlocked()]).toEqual([false, false]);
  expect(JSON.stringify([outcome.status, reports])).not.toContain('secret');
  return outcome;
}

/** `documents` without the leftover that R0 deletes. */
function withoutLeftover(entries: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
  return new Map([...entries].filter(([path]) => path !== LEFTOVER));
}

const UNREFERENCED = `unlink ${UNREFERENCED_NAME}`;
const VACUUM = 'sql data VACUUM INTO';
const RENAME_PENDING = 'rename pending.zip.partial pending.zip';

/** `step` of the preparation failed. */
const inPreparation = (failure: object): object => ({
  status: 'failed',
  step: 'R1-R7',
  failure: expect.objectContaining(failure),
});
const inBackup = (failure: object): object => ({
  status: 'failed',
  step: 'R8',
  failure: expect.objectContaining(failure),
});
const IN_R9 = { status: 'failed', step: 'R9' };

/** R3 fails without a call of the platform; its row is a test of its own below. */
const FAILURES: readonly (readonly [string, Call, object])[] = [
  ['R1', ['read picked.zip'], inPreparation({ step: 'R1', source: 'picked-file' })],
  ['R2: the staging', [`create ${STAGING}`], inPreparation({ step: 'R2', source: 'staging' })],
  ['R2: an entry', ['write home.db'], inPreparation({ step: 'R2', source: 'staging' })],
  ['R4', ['sql restore-staging PRAGMA integrity_check'], inPreparation({ step: 'R4' })],
  [
    'R5',
    ['sql restore-staging INSERT INTO schema_migration'],
    inPreparation({ code: 'backup-migration-failed' }),
  ],
  ['R6: a check', ['sql restore-staging SELECT substr(fk.'], inPreparation({ step: 'R6' })],
  ['R6: a file without a row', [UNREFERENCED], inPreparation({ step: 'R6' })],
  ['R7', ['sql restore-staging insert into "device_local"'], inPreparation({ step: 'R7' })],
  ['R8: the copy', [VACUUM], inBackup({ step: 'B2' })],
  ['R8: the check', ['sql backup-work PRAGMA integrity_check'], inBackup({ step: 'B3' })],
  ['R8: the archive', ['write pending.zip.partial'], inBackup({ step: 'B7' })],
  ['R8: the rename', [RENAME_PENDING], inBackup({ step: 'B8' })],
  ['R9: a new marker', ['create restore.json.partial'], IN_R9],
  ['R9: its text', ['write restore.json.partial'], IN_R9],
  ['R9: its rename', ['rename restore.json.partial restore.json'], IN_R9],
];

const CANCELS: readonly (readonly [string, Call])[] = [
  ['R0', [`unlink ${LEFTOVER}`]],
  ['R1', ['open picked.zip']],
  ['R2', ['write home.db']],
  ['R3', ['digest', 3]],
  ['R4', ['sql restore-staging PRAGMA integrity_check']],
  ['R5', ['sql restore-staging INSERT INTO schema_migration']],
  ['R6: a check', ['sql restore-staging SELECT substr(fk.']],
  ['R6: a file without a row', [UNREFERENCED]],
  ['R7', ['sql restore-staging insert into "device_local"']],
  ['R8: the copy', [VACUUM]],
  ['R8: the archive', ['write pending.zip.partial']],
  ['R8: the rename', [RENAME_PENDING]],
  ['R8: after the rename', ['delete backup-work']],
];

describe('each step over the device adapters', () => {
  it('reaches the marker if nothing fails, and leaves data/ and the backups as they were', async () => {
    const earlier = withoutLeftover(documents());

    expect(await run()).toMatchObject({ status: 'marker-written' });

    const now = documents();
    const added = [...now.keys()].filter((path) => !earlier.has(path));
    expect(added).toEqual(
      [
        PENDING_ZIP,
        STAGING,
        `${STAGING}/files`,
        `${STAGING}/files/photo`,
        `${STAGING}/files/${PHOTO}`,
        `${STAGING}/home.db`,
        MARKER,
      ].sort(),
    );
    expect(new Map([...now].filter(([path]) => earlier.has(path)))).toEqual(earlier);
    expect(reports).toEqual([]);
  });

  it('leaves everything as it was, the leftover too, if R0 fails', async () => {
    const earlier = documents();
    const failed = before([`unlink ${LEFTOVER}`], failing);

    expect(await run()).toMatchObject({ status: 'refused', reason: 'cleanup-failed' });

    expect(failed()).toBe(true);
    expect(documents()).toEqual(earlier);
  });

  it('leaves the document directory as it was if R3 fails', async () => {
    pickBackup('f'.repeat(64));
    const earlier = withoutLeftover(documents());

    expect(await run()).toMatchObject(inPreparation({ code: 'backup-corrupted', reason: 'hash' }));

    expect(documents()).toEqual(earlier);
    expect(container().latchHeld).toBe(false);
  });

  describe.each([
    ['with the connection of the start', () => undefined],
    ['with a connection that R8 opens itself', failedToOpen],
  ])('%s', (_label, prepareSlot) => {
    // R7 has rows to insert only with a connection of the start.
    const applies = ([step]: readonly [string, ...unknown[]]): boolean =>
      prepareSlot !== failedToOpen || step !== 'R7';

    it.each(FAILURES.filter(applies))(
      'leaves the document directory as it was if a step fails: %s',
      async (_step, call, expected) => {
        prepareSlot();
        const earlier = withoutLeftover(documents());
        const failed = before(call, failing);

        expect(await run()).toMatchObject(expected);

        expect(failed()).toBe(true);
        expect(documents()).toEqual(earlier);
        expect(container().latchHeld).toBe(false);
      },
    );

    it.each(CANCELS.filter(applies))(
      'leaves the document directory as it was if it is cancelled in a step: %s',
      async (_step, call) => {
        prepareSlot();
        const earlier = withoutLeftover(documents());
        const cancelled = before(call, () => abort.abort());

        expect(await run()).toEqual({ status: 'cancelled' });

        expect(cancelled()).toBe(true);
        expect(documents()).toEqual(earlier);
        expect(container().latchHeld).toBe(false);
      },
    );
  });

  // R9 deletes its partial file only once it is shown to be its own (`restore-marker.ts`).
  it('leaves at most an empty restore.json.partial, which R0 of the next run deletes', async () => {
    const earlier = withoutLeftover(documents());
    const failed = before(['open restore.json.partial'], failing);

    expect(await run()).toMatchObject(IN_R9);

    expect(failed()).toBe(true);
    expect(documents()).toEqual(new Map([...earlier, [`${MARKER}.partial`, '']]));

    expect(await run()).toMatchObject({ status: 'marker-written' });
    expect(documents().has(`${MARKER}.partial`)).toBe(false);
  });

  it('goes on to the marker if the cancel comes in R9', async () => {
    const earlier = withoutLeftover(documents());
    const cancelled = before(['create restore.json.partial'], () => abort.abort());

    expect(await run()).toMatchObject({ status: 'marker-written' });

    expect(cancelled()).toBe(true);
    const now = documents();
    expect([...earlier].filter(([path, content]) => now.get(path) !== content)).toEqual([]);
    expect(now.has(MARKER)).toBe(true);
  });

  it.each([
    ['says no', () => false, 'folder-fallback-declined'],
    [
      'cancels',
      () => {
        abort.abort();
        return true;
      },
      'cancelled',
    ],
  ])(
    'leaves the document directory as it was if the user %s at the folder fallback',
    async (_label, answer, status) => {
      failedToOpen();
      mockCurrent.unreadableForR8 = true;
      const earlier = withoutLeftover(documents());
      const ask = jest.fn(() => Promise.resolve(answer()));

      const outcome = await run({ questions: { 'no-handle': ask, unreadable: ask } });

      expect(outcome.status).toBe(status);
      expect(ask).toHaveBeenCalledTimes(1);
      expect(documents()).toEqual(earlier);
    },
  );
});

describe('from R0 to R12 and the open database (#364)', () => {
  type Connection = Parameters<typeof asOpenedDatabase>[0];

  const NOTE = 'restore-blocked.json';

  function restoreOptions(): RunRestoreOptions<Connection> {
    const { afterMarker: _afterMarker, ...toMarker } = options();
    const fileStat = loadStoredFileStat();
    const { deps, start } = createHomeDatabaseStart(() => undefined);
    return {
      ...toMarker,
      blockedNote: createLiveBlockedNote('1.4.0'),
      resetCountersOfReplacedData: () => undefined,
      renewDataAccess: renewLiveDataAccess,
      swap: {
        files: createExpoRestoreSwapFiles(fileStat, createExpoLeftoverFiles(loadStoredFileStat)),
        source: 'other',
        removeDocumentCopies: () => undefined,
        createDatabase: (setUp) =>
          createExpoRestoredDatabase({ fileStat, setUp, onStuck: toMarker.onStuck }),
        asOpenedDatabase,
        startDeps: deps,
        startDatabase: start,
      },
    };
  }

  /** The repositories the screens hold now, over the real slot (#365). */
  function screenRepositories(): Repositories {
    const access = liveDataAccess();
    if (access.kind !== 'ready') throw new Error('test: expected a ready data access');
    return access.repositories;
  }

  /** The names of the errors that every method of `repositories` throws; `none` for one that runs. */
  function refusals(repositories: Repositories): string[] {
    const names = Object.values(repositories).flatMap((repository: object) =>
      Object.values(repository).map((method: () => unknown) => {
        try {
          method();
          return 'none';
        } catch (error) {
          return error instanceof Error ? error.name : 'none';
        }
      }),
    );
    return [...new Set(names)];
  }

  /** Runs `runRestore` and asks the old repositories at each call of the platform after R10. */
  async function runUnderScreens(): Promise<{ old: Repositories; atSteps: Set<string> }> {
    const old = screenRepositories();
    const hook = mockCurrent.beforeCall;
    const atSteps = new Set<string>();
    let swaps = false;
    mockCurrent.beforeCall = (call) => {
      swaps ||= call === 'rename data data.previous';
      if (swaps) for (const name of refusals(old)) atSteps.add(name);
      hook(call);
    };
    await runRestore(restoreOptions());
    mockCurrent.beforeCall = () => undefined;
    return { old, atSteps };
  }

  it.each<[string, () => void, string]>([
    ['restored', () => undefined, 'Synthetic house'],
    ['undone by the check', () => void before(['sql data PRAGMA quick_check'], failing), LIVE_NAME],
    [
      'undone before the swap',
      () => void before(['rename data data.previous'], failing),
      LIVE_NAME,
    ],
  ])(
    'refuses every old repository from R10 on, and the screens read the data in place: %s',
    async (_label, arrangeFailure, name) => {
      arrangeFailure();

      const { old, atSteps } = await runUnderScreens();

      expect([...atSteps]).toEqual(['DataReplacedError']);
      expect(refusals(old)).toEqual(['DataReplacedError']);
      expect(screenRepositories()).not.toBe(old);
      expect(
        screenRepositories()
          .property.list()
          .map((property) => property.name),
      ).toEqual([name]);
    },
  );

  it('refuses them after a swap that got stuck too, and the screens lose the data access', async () => {
    mockCurrent.beforeCall = (call) => {
      if (call === 'rename data data.previous' || call === 'unlink restore.json') failing();
    };

    const { old, atSteps } = await runUnderScreens();

    expect([...atSteps]).toEqual(['DataReplacedError']);
    expect(refusals(old)).toEqual(['DataReplacedError']);
    expect(liveDataAccess()).toEqual({ kind: 'unavailable', reason: 'restore-recovery-failed' });
  });

  it('keeps the repositories of the screens if it ends before R10', async () => {
    const old = screenRepositories();
    const cancelled = before([RENAME_PENDING], () => abort.abort());

    expect(await runRestore(restoreOptions())).toEqual({ status: 'cancelled' });

    expect(cancelled()).toBe(true);
    expect(screenRepositories()).toBe(old);
    expect(old.property.list().map((property) => property.name)).toEqual([LIVE_NAME]);
  });

  const propertyNames = (): unknown =>
    heldDatabase()?.connection?.database.all(sql`SELECT name FROM property`);
  const photoText = (): string | undefined => documents().get(`data/files/${PHOTO}`);

  /** `data/`, `backups/` and everything next to them, without what is inside. */
  const topEntries = (): string[] =>
    [...documents().keys()].filter((path) => !path.includes('/')).sort();

  it('runs the steps in order and opens the restored data on one connection', async () => {
    const MARKED = 'rename restore.json.partial restore.json';
    const order = [
      // R0: the look at the latch gives it back, then the cleanup.
      'release latch',
      `unlink ${LEFTOVER}`,
      `create ${STAGING}`,
      RENAME_PENDING,
      MARKED,
      'close home.db',
      'rename data data.previous',
      `rename ${STAGING} data`,
      `create ${LEFTOVER}`,
      'sql data PRAGMA quick_check',
      'rename data.previous data.discard',
      'rename pending.zip safety.zip',
      'unlink restore.json',
      `unlink ${LEFTOVER}`,
      'release latch',
    ];
    const calls: string[] = [];
    mockCurrent.beforeCall = (call) => {
      // The checks of R4 to R8 close connections of their own before the marker.
      const isCheck = call === 'close home.db' && !calls.includes(MARKED);
      if (order.includes(call) && !isCheck) calls.push(call);
      // A power loss brings the note back that was deleted before R9; it speaks of the old data.
      if (call === 'rename data.previous data.discard') {
        const note = JSON.stringify({ kind: 'stored-files', build: '1.4.0' });
        writeBytes(`${container().caches}/${NOTE}`, bytesOf(note));
      }
    };

    const outcome = await runRestore(restoreOptions());

    mockCurrent.beforeCall = () => undefined;
    expect(outcome).toMatchObject({
      status: 'restored',
      missingFiles: 0,
      started: { status: { kind: 'ready' } },
    });
    expect(calls).toEqual(order);
    expect(propertyNames()).toEqual([{ name: 'Synthetic house' }]);
    expect(photoText()).toBe(bytesOf('photo in the backup').join());
    expect(topEntries()).toEqual(['backups', 'data', 'data.discard', 'snapshots']);
    expect(container().cacheEntries()).not.toContain(NOTE);
    expect([container().connections.size, container().latchHeld]).toEqual([1, false]);
    expect(reports).toEqual([]);
  });

  it('opens the old data again if data/ cannot be renamed', async () => {
    const failed = before(['rename data data.previous'], failing);

    const outcome = await runRestore(restoreOptions());

    expect(failed()).toBe(true);
    expect(outcome).toMatchObject({
      status: 'undone',
      check: null,
      started: { status: { kind: 'ready' } },
    });
    expect(propertyNames()).toEqual([{ name: LIVE_NAME }]);
    expect(photoText()).toBe(bytesOf('photo of the live data').join());
    expect(topEntries()).toEqual(['backups', 'data', 'snapshots']);
    expect([container().connections.size, container().latchHeld]).toEqual([1, false]);
    expect(JSON.stringify(reports)).not.toContain('secret');
  });

  it('rolls back and opens the old data again if the check fails', async () => {
    const failed = before(['sql data PRAGMA quick_check'], failing);

    const outcome = await runRestore(restoreOptions());

    expect(failed()).toBe(true);
    expect(outcome).toMatchObject({ status: 'undone', check: 'quick-check' });
    expect(propertyNames()).toEqual([{ name: LIVE_NAME }]);
    expect(topEntries()).toEqual(['backups', 'data', 'snapshots']);
    expect([container().connections.size, container().latchHeld]).toEqual([1, false]);
  });
});

/** The process ends: connections close, the latch is free, and nothing in memory is left. */
function endProcess(): void {
  mockCurrent.beforeCall = () => undefined;
  for (const close of [...container().connections]) close();
  container().latchHeld = false;
  globalThis.__nordbriseWalloryLiveDatabase = undefined;
  globalThis.__nordbriseWalloryDataLock = undefined;
  globalThis.__nordbriseHeimroRestoreRecovery = undefined;
}

describe('next to the marker of an earlier restore, which R0 rules out', () => {
  const EARLIER_MARKER = encodeRestoreMarker({
    createdAt: 1_795_000_000_000,
    safety: 'zip',
    files: [],
    missingFiles: [],
  });
  /**
   * A run that meets the marker in R9 and takes its files back. The app ends right before the delete
   * number `endsAt`, from 0: that call and every later one fails and changes nothing. Returns the
   * deletes it made or tried.
   */
  async function runUntil(endsAt: number): Promise<string[]> {
    const deletes: string[] = [];
    let meetsMarker = false;
    let hasEnded = false;
    mockCurrent.beforeCall = (call) => {
      if (hasEnded) throw new Error('the app has ended');
      if (call === 'lstat restore.json') meetsMarker = true;
      if (call.startsWith(VACUUM)) writeBytes(inDocuments(MARKER), EARLIER_MARKER);
      // `unlink` is the delete of a file, `delete` that of an empty folder.
      const isDelete = call.startsWith('unlink ') || call.startsWith('delete ');
      if (!meetsMarker || !isDelete) return;
      hasEnded = deletes.length === endsAt;
      deletes.push(call);
      if (hasEnded) throw new Error('the app has ended');
    };
    const outcome = await runRestoreToMarker(options());
    expect(outcome).toMatchObject({ status: 'restart-required', cause: 'earlier-restore' });
    endProcess();
    return deletes;
  }

  /** The next start of the app: the marker asks for the repair, and the cleanup runs after it. */
  async function startApp() {
    const result = await runLiveRestoreRecovery(Promise.resolve());
    const cleanup = runLeftoverCleanup({
      files: createExpoLeftoverFiles(loadStoredFileStat),
      now: () => 1_797_000_000_000,
      reportError: failing,
      snapshotWritesSettled: () => true,
      toleratedMarkers: heldDatabase()?.toleratedMarkers ?? [],
    });
    expect(cleanup).toBe('done');
    return result;
  }

  /** Starts anew for another end of the app. */
  function arrangeAgain(): void {
    endProcess();
    for (const name of container().documentEntries()) {
      if (!name.includes('/')) removeTree(inDocuments(name));
    }
    removeTree(`${container().caches}/${PICKED}`);
    lock = createDataLock();
    arrange();
  }

  it('deletes the staging first, and the next start opens the live data wherever the app ended', async () => {
    const deletes = await runUntil(Infinity);
    expect(deletes.at(-1)).toBe('unlink pending.zip');
    expect(deletes.at(-2)).toBe(`delete ${STAGING}`);
    const statuses: string[] = [];
    // The adapter deletes file by file, so the staging is also met half deleted.
    let halfDeleted = 0;

    for (let endsAt = 0; endsAt <= deletes.length; endsAt += 1) {
      arrangeAgain();
      const safety = documents().get(SAFETY_ZIP);
      await runUntil(endsAt);
      const left = documents();
      const pending = left.get(PENDING_ZIP);
      expect(left.has(MARKER)).toBe(true);
      const inStaging = [`${STAGING}/home.db`, `${STAGING}/files/${PHOTO}`];
      const isWhole = inStaging.every((path) => left.has(path));
      if (left.has(STAGING) && !isWhole) halfDeleted += 1;
      expect([left.has(STAGING), pending !== undefined]).toEqual([
        endsAt < deletes.length - 1,
        endsAt < deletes.length,
      ]);

      const result = await startApp();

      statuses.push(result.status);
      const database = heldDatabase()?.connection?.database;
      expect(database?.all(sql`SELECT name FROM property`)).toEqual([{ name: LIVE_NAME }]);
      const now = documents();
      expect(now.get(`data/files/${PHOTO}`)).toBe(bytesOf('photo of the live data').join());
      expect(now.get(SAFETY_ZIP)).toBe(safety);
      expect([now.has(MARKER), now.has(STAGING), now.has(PENDING_ZIP)]).toEqual([
        false,
        false,
        false,
      ]);
      // The safety backup of the run that ended is kept, never put in the place of safety.zip.
      expect(now.get('backups/safety/kept-1797000000000.zip')).toBe(pending);
    }

    expect(halfDeleted).toBeGreaterThan(1);
    // Never "restored": the live data has no number.
    expect(new Set(statuses)).toEqual(new Set(['undone', 'repaired']));
  });
});
