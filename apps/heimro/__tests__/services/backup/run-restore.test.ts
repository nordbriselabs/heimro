// What follows the marker of a restore (#364, ADR-0012 §4, R10 to R12 and the hand-over). R0, R9, R10,
// R11 to P3, the hand-over and "Erneut versuchen" are the real ones over a fake document directory
// (`test-support/fake-restore-swap.ts`); R1–R7, R8 and SQLite are fakes. The same over the device
// adapters is in `restore-to-marker-device.test.ts`. Synthetic data.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  ensureDeviceId,
  runMigrations,
  type DeviceId,
  type MigratedDatabase,
} from '@nordbrise/home-core';

import type { BackupReport, BackupStepFiles } from '../../../services/backup/backup-service';
import { createDataLock, type DataLock } from '../../../services/backup/data-lock';
import type { RestoreRecoveryScope } from '../../../services/backup/restore-recovery-slot';
import type { RestoreMarkerFiles } from '../../../services/backup/restore-marker';
import type { RestoredDatabase } from '../../../services/backup/restore-swap';
import {
  runRestore,
  type RestoreOutcome,
  type RunRestoreOptions,
} from '../../../services/backup/run-restore';
import {
  retryRestoreRecovery,
  runRestoreRecovery,
  type RunRestoreRecoveryOptions,
} from '../../../services/backup/run-restore-recovery';
import { RestoredConnectionNotClosedError } from '../../../services/database/close-confirmed';
import {
  heldDatabase,
  holdDatabase,
  type SlotScope,
} from '../../../services/database/live-database-slot';
import { restoreRecoveryNeed } from '../../../services/database/restore-recovery-need';
import type {
  OpenedDatabase,
  StartedDatabase,
  SyncDatabase,
} from '../../../services/database/start-database';
import { createFileSaveGuard } from '../../../services/files/file-save-guard';
import { createFakeBackupExclusion } from '../../../test-support/fake-backup-exclusion';
import { createFakeDatabaseFiles } from '../../../test-support/fake-database-files';
import { createFakeGuardFile } from '../../../test-support/fake-guard-file';
import {
  createFakeRestoreLatchProcess,
  type FakeRestoreLatchProcess,
} from '../../../test-support/fake-restore-latch';
import {
  CHECK_STARTED,
  createFakeDatabase,
  createFakeSwapFiles,
  CREATED_AT,
  DATA,
  dataSetAt,
  DISCARD,
  DOCUMENT,
  leftoverFilesOf,
  MARKER,
  markerFor,
  PENDING,
  PREVIOUS,
  real,
  ROLLBACK,
  setUpRestore,
  STAGING,
  type FakeConnection,
  type FakeDatabaseBehaviour,
  type FakeSwapFiles,
} from '../../../test-support/fake-restore-swap';
import { createFakeRuntimeCountProcess } from '../../../test-support/fake-runtime-count';

jest.mock('@nordbrise/home-core', () => ({
  ...jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core'),
  setUpConnection: jest.fn(),
  runMigrations: jest.fn(),
  ensureDeviceId: jest.fn(),
}));

/** R12's connection: the fake's, with the database that setup and hand-over have to share. */
interface Connection extends FakeConnection {
  readonly database: SyncDatabase;
}
type Options = RunRestoreOptions<Connection>;

const DEVICE_ID = '019a0000-0000-7000-8000-0000000000aa' as DeviceId;
/** A path as a driver error can carry it, in the `message` and even in the `name`. */
const SECRET = '/secret/path/home.db';
const PROTECTION = { missingFiles: 0, protectedFolders: [], warnings: [] };
const NEEDS_RESTART = {
  kind: 'failed',
  reason: 'restore-recovery-failed',
  restartRequired: true,
};
const REPAIR_MAY_GO_ON = { ...NEEDS_RESTART, restartRequired: false };

let files: FakeSwapFiles;
let scope: SlotScope & RestoreRecoveryScope;
let lock: DataLock;
let latch: FakeRestoreLatchProcess;
let abort: AbortController;
let reports: BackupReport[];
let behaviour: FakeDatabaseBehaviour;
/** What closing the connection of the start, and the one of R8, throws. */
let liveCloseError: Error | null;
let ownConnection: OpenedDatabase | null;
let endNote: jest.Mock<() => boolean>;
let startDatabase: jest.Mock<() => StartedDatabase>;
/**
 * What the run did for the screens: `counters reset`, or what the slot held at a renewal and whether
 * the data lock still blocked writes.
 */
let screens: ('counters reset' | { readonly held: unknown; readonly blocked: boolean })[];
/** The parts a test replaces. */
let changes: Partial<Options>;
let swapChanges: Partial<Options['swap']>;

const log = (): string[] => files.log;
const has = (path: string): boolean => files.fileStat.lstat(path) !== null;
const secretError = (): Error => Object.assign(new Error(SECRET), { name: SECRET });

function connectionOf(name: string, closeError: () => Error | null): OpenedDatabase {
  return {
    database: { name } as unknown as SyncDatabase,
    close: () => {
      log().push(`close ${name}`);
      const error = closeError();
      if (error !== null) throw error;
    },
  };
}

function ready(connection: OpenedDatabase): StartedDatabase {
  return {
    status: {
      kind: 'ready',
      database: connection.database as MigratedDatabase,
      deviceId: DEVICE_ID,
      snapshotPath: null,
    },
    connection,
    dataFolder: 'ready',
  };
}

/** A start that opened `data/home.db` next to the restore, against every rule. */
const intruder = (): StartedDatabase => ready(connectionOf('intruder', () => null));

/** `scope` holds `started` now, whatever it held. */
function putIntoSlot(started: StartedDatabase): void {
  scope.__nordbriseWalloryLiveDatabase = started;
}

/** The swap's delete of `target` lands and reports an error all the same; `then` runs in between. */
function deleteAndFail(target: string, then: () => void = () => undefined): void {
  const { removeFile } = files;
  swapChanges = {
    files: {
      ...files,
      removeFile: (path) => {
        removeFile(path);
        if (path !== target) return;
        then();
        throw secretError();
      },
    },
  };
}

function markerFiles(): RestoreMarkerFiles {
  return {
    documentDirectory: DOCUMENT,
    fileStat: files.fileStat,
    createNew: (path) => {
      files.fileStat.addFile(real(path), 0);
      return {
        writeBytes: (content) => {
          files.fileStat.addFile(real(path), content.length);
          return Promise.resolve();
        },
        close: () => undefined,
      };
    },
    openForReading: () => {
      throw new Error('fake: R9 never reads the marker');
    },
    rename: files.rename,
    removeFile: files.removeFile,
  };
}

/** R12's database: the fake of the swap, with the setup of the run on each connection. */
function createDatabase(setUp: (database: SyncDatabase) => void): RestoredDatabase<Connection> {
  const fake = createFakeDatabase(files, behaviour);
  return {
    ...fake,
    open: async () => {
      const opened = { ...(await fake.open()), database: {} as SyncDatabase };
      setUp(opened.database);
      return opened;
    },
  };
}

/** Where the entries are kept that the restore makes itself, outside the document directory. */
const PARKED = '/parked';

function options(): Options {
  const leftoverFiles = leftoverFilesOf(files);
  const { files: storedFiles, missingFiles } = markerFor('zip');
  return {
    start: {
      guard: createFileSaveGuard(),
      lock,
      cleanup: {
        files: leftoverFiles,
        now: () => 1_000,
        reportError: () => undefined,
        snapshotWritesSettled: () => true,
      },
      loadRuntimeCount: createFakeRuntimeCountProcess().load,
      loadLatch: latch.load,
      onWaitingForSave: () => undefined,
    },
    prepare: async () => {
      log().push('R1-R7');
      files.fileStat.move(`${PARKED}/staging`, real(STAGING));
      return { status: 'prepared', files: storedFiles, missingFiles };
    },
    safetyBackup: async () => {
      log().push('R8');
      files.fileStat.move(`${PARKED}/pending`, real(PENDING));
      return {
        status: 'done',
        zipPath: PENDING,
        missingFiles: 0,
        protectedFolders: [],
        warnings: [],
        safetyBackupConnection: ownConnection,
      };
    },
    questions: {
      'no-handle': async () => true,
      unreadable: async () => true,
    },
    blockedNote: { end: endNote, write: () => true, rememberOutlived: () => undefined },
    commit: {
      now: () => CREATED_AT,
      backupExclusion: createFakeBackupExclusion(),
      isExclusionUnavailable: () => false,
      loadLatch: latch.load,
      markerFiles: markerFiles(),
    },
    files: leftoverFiles as unknown as BackupStepFiles,
    signal: abort.signal,
    onStuck: () => undefined,
    onCommitting: () => undefined,
    report: (entry) => reports.push(entry),
    scope,
    resetCountersOfReplacedData: () => screens.push('counters reset'),
    renewDataAccess: () =>
      screens.push({ held: heldDatabase(scope)?.status, blocked: lock.writesBlocked() }),
    swap: {
      files,
      source: 'other',
      removeDocumentCopies: () => undefined,
      createDatabase,
      asOpenedDatabase: ({ id, database }) => ({
        database,
        close: () => {
          log().push(`close ${id}`);
          if (behaviour.closeError !== undefined) throw behaviour.closeError;
        },
      }),
      startDeps: {
        files: createFakeDatabaseFiles(),
        syncDeps: { clock: { now: () => new Date(0) }, newId: () => DEVICE_ID },
      },
      startDatabase,
      ...swapChanges,
    },
    ...changes,
  };
}

const run = (): Promise<RestoreOutcome> => runRestore(options());

/** What the slot holds at the moment the data lock is free, by a caller that waits for it. */
async function runAndLookWhenFree(): Promise<{ outcome: RestoreOutcome; held: unknown }> {
  const outcome = run();
  await Promise.resolve();
  let held: unknown;
  const next = lock.runExclusive(
    async () => {
      held = heldDatabase(scope)?.status;
    },
    { blocksWrites: false },
  );
  const [ended] = await Promise.all([outcome, next]);
  return { outcome: ended, held };
}

function repairOptions(): RunRestoreRecoveryOptions {
  return {
    lock,
    noticeDrawn: Promise.resolve(),
    guardFile: createFakeGuardFile(),
    build: () => '1.4.0',
    loadLatch: () => latch.load(),
    loadRepair: () => ({
      files,
      readMarker: async () => ({ status: 'valid', marker: markerFor('zip') }),
      now: () => CREATED_AT + 1,
      keepSnapshots: () => undefined,
    }),
    startDatabase,
    endBlockedNote: () => undefined,
    reportDatabaseError: () => undefined,
    report: () => undefined,
    scope,
  };
}

/** Whether the next start asks for the repair, by the names on the device. */
const needAtNextStart = () =>
  restoreRecoveryNeed({ files: leftoverFilesOf(files), reportError: () => undefined });

/**
 * This process opens `data/home.db` no more: not by a repair, a retry or a new restore, and not after a
 * JavaScript reload either, where only the latch and a name on the device are left.
 */
async function expectClosedUntilRestart(): Promise<void> {
  expect(heldDatabase(scope)?.status).toMatchObject({ restartRequired: true });
  expect(latch.held).toBe(true);
  expect(reports.map(({ step }) => step)).not.toContain('release-latch');
  const starts = startDatabase.mock.calls.length;
  const before = files.fileStat.snapshot();

  expect(await retryRestoreRecovery(repairOptions())).toMatchObject({ reason: 'restart-required' });
  expect(await run()).toEqual({ status: 'refused', reason: 'restart-required' });

  latch.reload();
  scope = {};
  expect(needAtNextStart()).toBe('needed');
  expect(await runRestoreRecovery(repairOptions())).toMatchObject({
    status: 'failed',
    failure: 'latch-held',
    restartRequired: true,
  });
  expect(startDatabase).toHaveBeenCalledTimes(starts);
  expect(files.fileStat.snapshot()).toEqual(before);
}

/** After a real restart the repair, if a name asks for it, opens `data` and says `status`. */
async function expectNextStart(status: string, data: 'old' | 'restored'): Promise<void> {
  latch.restart();
  scope = {};
  startDatabase.mockImplementation(() => ready(connectionOf('next start', () => null)));
  expect(await runRestoreRecovery(repairOptions())).toMatchObject({
    status,
    started: { status: { kind: 'ready' } },
  });
  expect(dataSetAt(files.fileStat, DATA)).toBe(data);
}

beforeEach(() => {
  files = createFakeSwapFiles();
  setUpRestore(files);
  // The state before R0: what the restore makes itself waits outside the document directory.
  files.fileStat.move(real(STAGING), `${PARKED}/staging`);
  files.fileStat.move(real(PENDING), `${PARKED}/pending`);
  files.fileStat.remove(real(MARKER));
  scope = {};
  lock = createDataLock();
  latch = createFakeRestoreLatchProcess(files.log);
  abort = new AbortController();
  reports = [];
  screens = [];
  behaviour = {};
  liveCloseError = null;
  ownConnection = null;
  endNote = jest.fn(() => {
    log().push('end note');
    return true;
  });
  startDatabase = jest.fn(() => {
    log().push('normal start');
    return ready(connectionOf('old data', () => null));
  });
  changes = {};
  swapChanges = {};
  holdDatabase(ready(connectionOf('live', () => liveCloseError)), scope);
  jest.mocked(runMigrations).mockImplementation((database) => ({
    fromVersion: 2,
    toVersion: 2,
    appliedVersions: [],
    snapshotPath: null,
    database: database as MigratedDatabase,
  }));
  jest.mocked(ensureDeviceId).mockReset().mockReturnValue(DEVICE_ID);
});

describe('a restore that passes', () => {
  it('hands over the connection of R12 as the one of the app', async () => {
    const { outcome, held } = await runAndLookWhenFree();

    expect(outcome).toEqual({
      status: 'restored',
      missingFiles: 1,
      started: heldDatabase(scope),
      protection: PROTECTION,
    });
    expect(heldDatabase(scope)?.status).toMatchObject({ kind: 'ready', deviceId: DEVICE_ID });
    // Already in the slot when the data lock is free.
    expect(held).toBe(heldDatabase(scope)?.status);
    expect(startDatabase).not.toHaveBeenCalled();
    expect(log().filter((call) => call === 'open')).toHaveLength(1);
    expect(log()).not.toContain('close 1');
    expect(dataSetAt(files.fileStat, DATA)).toBe('restored');
    expect([has(MARKER), has(CHECK_STARTED), latch.held]).toEqual([false, false, false]);
    expect(reports).toEqual([]);
  });

  it('runs the steps in the order of ADR-0012 §4 and gives the latch back last', async () => {
    await run();

    const from = log().indexOf('rename restore.json.partial restore.json');
    expect(log().slice(0, from)).toEqual([
      'load latch',
      'acquire latch',
      'release latch',
      'R1-R7',
      'R8',
      'load latch',
      'acquire latch',
    ]);
    expect(log().slice(from)).toEqual([
      'rename restore.json.partial restore.json',
      'close live',
      'rename data data.previous',
      'rename restore-staging data',
      'createEmptyFile restore-check.started',
      'open',
      'quick-check 1',
      `write-number 1 ${CREATED_AT}`,
      'rename data.previous data.discard',
      'removeFile backups/safety/safety.zip',
      'rename backups/safety/pending.zip backups/safety/safety.zip',
      'removeFile restore.json',
      'removeFile restore-check.started',
      'end note',
      'release latch',
    ]);
  });

  it('renames data/ in the same synchronous step as it closes the connection', async () => {
    const seen: string[] = [];
    const live = heldDatabase(scope)?.connection;
    putIntoSlot(
      ready({
        database: live?.database as SyncDatabase,
        close: () => {
          seen.push(`close, writes blocked: ${lock.writesBlocked()}`);
          void Promise.resolve().then(() => seen.push('any other code'));
        },
      }),
    );
    swapChanges = {
      files: {
        ...files,
        rename: (from, to) => {
          if (from === DATA || from === STAGING) seen.push('rename');
          files.rename(from, to);
        },
      },
    };

    await run();

    expect(seen).toEqual(['close, writes blocked: true', 'rename', 'rename', 'any other code']);
  });

  it('closes the connection that R8 opened only for itself, too', async () => {
    ownConnection = connectionOf('safety backup', () => null);

    expect((await run()).status).toBe('restored');

    expect(log().indexOf('close safety backup')).toBeGreaterThan(-1);
    expect(log().indexOf('close safety backup')).toBeLessThan(
      log().indexOf('rename data data.previous'),
    );
  });

  it('is not cancelled any more once the marker is written', async () => {
    changes = { onCommitting: () => abort.abort() };

    expect((await run()).status).toBe('restored');
  });

  it('says that the database is not open if the device ID cannot be ensured', async () => {
    jest.mocked(ensureDeviceId).mockImplementation(() => {
      throw secretError();
    });

    const outcome = await run();

    expect(outcome).toMatchObject({
      status: 'restored',
      started: { status: { kind: 'failed', reason: 'unexpected', restartRequired: false } },
    });
    // The one connection is named in the slot, so safe mode can close it.
    expect(heldDatabase(scope)?.connection).not.toBeNull();
    expect(latch.held).toBe(false);
    expect(has(CHECK_STARTED)).toBe(false);
  });

  it('only reports a latch that cannot be released, and an error of the note', async () => {
    endNote.mockImplementation(() => {
      throw secretError();
    });
    const load = latch.load;
    const failing = {
      load: () => {
        const port = load();
        return {
          acquire: () => port.acquire(),
          release: () => {
            throw secretError();
          },
        };
      },
    };
    const base = options();
    changes = { commit: { ...base.commit, loadLatch: failing.load } };

    expect((await run()).status).toBe('restored');

    expect(reports).toEqual([{ name: 'Error', code: 'error', step: 'release-latch' }]);
    expect(latch.held).toBe(true);
  });

  it('uses the globalThis slot when no scope is given', async () => {
    const started = heldDatabase(scope);
    globalThis.__nordbriseWalloryLiveDatabase = started;
    try {
      const { scope: _scope, ...withoutScope } = options();
      expect((await runRestore(withoutScope)).status).toBe('restored');
      expect(globalThis.__nordbriseWalloryLiveDatabase).not.toBe(started);
    } finally {
      globalThis.__nordbriseWalloryLiveDatabase = undefined;
      globalThis.__nordbriseHeimroRestoreRecovery = undefined;
    }
  });
});

describe('a restore that is undone', () => {
  it.each<[string, () => void, string | null]>([
    ['the check fails', () => (behaviour.quickCheck = false), 'quick-check'],
    ['data/ cannot be renamed', () => files.failOn('rename', DATA), null],
    ['restore-staging/ cannot be renamed', () => files.failOn('rename', STAGING), null],
  ])('starts the old data once if %s', async (_label, arrange, check) => {
    arrange();

    const { outcome, held } = await runAndLookWhenFree();

    expect(outcome).toEqual({
      status: 'undone',
      check,
      started: heldDatabase(scope),
      protection: PROTECTION,
    });
    expect(startDatabase).toHaveBeenCalledTimes(1);
    expect(heldDatabase(scope)?.status.kind).toBe('ready');
    expect(held).toBe(heldDatabase(scope)?.status);
    expect(log().slice(-2)).toEqual(['normal start', 'release latch']);
    expect(dataSetAt(files.fileStat, DATA)).toBe('old');
    expect([MARKER, ROLLBACK, STAGING, PENDING, CHECK_STARTED].filter(has)).toEqual([]);
    // The note, if any, speaks of the data that is in place again.
    expect(endNote).not.toHaveBeenCalled();
    expect(needAtNextStart()).toBe('not-needed');
  });

  it('deletes the copy of the restored data before the normal start (#353)', async () => {
    const databaseFiles = createFakeDatabaseFiles();
    const copy = `${databaseFiles.documentDirectory}/snapshots/pre-migration-1-2-1795107600000.db`;
    databaseFiles.addFile(`${databaseFiles.documentDirectory}/data/home.db`);
    jest.mocked(runMigrations).mockImplementation((database) => {
      databaseFiles.addFile(copy);
      return {
        fromVersion: 1,
        toVersion: 2,
        appliedVersions: [2],
        snapshotPath: copy,
        database: database as MigratedDatabase,
      };
    });
    behaviour.quickCheck = false;
    let copyAtStart: boolean | null = null;
    startDatabase.mockImplementation(() => {
      copyAtStart = databaseFiles.exists(copy);
      return ready(connectionOf('old data', () => null));
    });
    const { startDeps } = options().swap;
    swapChanges = { startDeps: { ...startDeps, files: databaseFiles } };

    expect((await run()).status).toBe('undone');

    expect(runMigrations).toHaveBeenCalled();
    expect(copyAtStart).toBe(false);
  });

  it('says so too if the normal start fails, or throws', async () => {
    behaviour.quickCheck = false;
    startDatabase.mockImplementation(() => {
      throw secretError();
    });

    expect(await run()).toMatchObject({
      status: 'undone',
      started: { status: { kind: 'failed', reason: 'unexpected', restartRequired: false } },
    });

    expect(latch.held).toBe(false);
    expect(reports.at(-1)).toEqual({ name: 'Error', code: 'error', step: 'database-start' });
  });
});

describe('a connection that cannot be shown closed', () => {
  it.each([
    ['of the start', () => (liveCloseError = secretError())],
    [
      'of the safety backup',
      () => (ownConnection = connectionOf('safety backup', () => secretError())),
    ],
  ])('in R10, %s: renames nothing and keeps the marker and the latch', async (_label, arrange) => {
    arrange();

    const { outcome, held } = await runAndLookWhenFree();

    expect(outcome).toEqual({
      status: 'restart-required',
      cause: 'live-connection',
      restored: false,
      repairCanGoOn: false,
      protection: PROTECTION,
    });
    expect(held).toMatchObject(NEEDS_RESTART);
    expect(log().at(-1)).toMatch(/^close /);
    expect([DATA, STAGING].map((path) => dataSetAt(files.fileStat, path))).toEqual([
      'old',
      'restored',
    ]);
    expect([has(MARKER), has(PENDING), has(CHECK_STARTED)]).toEqual([true, true, false]);
    expect(reports).toEqual([{ name: 'Error', code: 'error', step: 'R10' }]);
    await expectClosedUntilRestart();
    // Not forward from R11: the message has to say that the old data stays (addendum on #396).
    await expectNextStart('undone', 'old');
  });

  it('in the rollback: only a restart goes on', async () => {
    behaviour.quickCheck = false;
    behaviour.closeError = new RestoredConnectionNotClosedError();

    expect(await run()).toMatchObject({
      status: 'restart-required',
      cause: 'rollback-close',
      restored: false,
      repairCanGoOn: false,
    });

    expect(startDatabase).not.toHaveBeenCalled();
    await expectClosedUntilRestart();
    await expectNextStart('undone', 'old');
  });

  it('after a last step failed: the restored data is final, and only a restart goes on', async () => {
    files.failOn('rename', PREVIOUS);
    behaviour.closeError = new RestoredConnectionNotClosedError();

    expect(await run()).toMatchObject({
      status: 'restart-required',
      cause: 'P1',
      restored: true,
      repairCanGoOn: false,
    });

    await expectClosedUntilRestart();
  });

  it.each<[string, () => void, string, boolean, 'old' | 'restored']>([
    [
      'P3, on R12’s connection',
      () => {
        deleteAndFail(CHECK_STARTED);
        behaviour.closeError = new RestoredConnectionNotClosedError();
      },
      'P3',
      true,
      'restored',
    ],
    [
      'the undo of R11, next to another start',
      () => {
        files.failOn('rename', DATA);
        deleteAndFail(MARKER, () => putIntoSlot(intruder()));
      },
      'R11-previous',
      false,
      'old',
    ],
  ])(
    'after a delete that landed but reported an error, a name is left for a reload: %s',
    async (_label, arrange, cause, restored, data) => {
      arrange();

      expect(await run()).toMatchObject({
        status: 'restart-required',
        cause,
        restored,
        repairCanGoOn: false,
      });

      expect([has(MARKER), has(CHECK_STARTED)]).toEqual([false, true]);
      await expectClosedUntilRestart();
      await expectNextStart('not-needed', data);
    },
  );

  it('at the hand-over: a name on the device keeps a reload from opening home.db (#351)', async () => {
    // The device ID fails on a connection whose ROLLBACK failed, after P3 deleted every marker.
    jest.mocked(ensureDeviceId).mockImplementation(() => {
      throw new DatabaseError({ code: 'rollback-failed' });
    });
    behaviour.closeError = new RestoredConnectionNotClosedError();

    expect(await run()).toMatchObject({
      status: 'restored',
      started: { status: { reason: 'rollback-failed', restartRequired: true } },
    });

    expect([has(MARKER), has(CHECK_STARTED)]).toEqual([false, true]);
    await expectClosedUntilRestart();
    await expectNextStart('not-needed', 'restored');
  });

  it('at the normal start after the undo: the same', async () => {
    behaviour.quickCheck = false;
    const stray = connectionOf('old data', () => null);
    startDatabase.mockImplementation(() => ({
      status: {
        kind: 'failed',
        reason: 'rollback-failed',
        restartRequired: true,
        storageFull: false,
        bytesNeeded: null,
      },
      connection: stray,
      dataFolder: 'ready',
    }));

    expect(await run()).toMatchObject({
      status: 'undone',
      started: { status: { restartRequired: true } },
    });

    expect(has(CHECK_STARTED)).toBe(true);
    await expectClosedUntilRestart();
    await expectNextStart('not-needed', 'old');
  });
});

describe('a slot that refuses the start', () => {
  /** Another start gets into the slot when the last step of the swap runs. */
  function intrudeAt(last: string): void {
    const removeFile = files.removeFile;
    swapChanges = {
      files: {
        ...files,
        removeFile: (path) => {
          removeFile(path);
          if (path === last) putIntoSlot(intruder());
        },
      },
    };
  }

  it.each<[string, () => void, boolean, 'old' | 'restored']>([
    ['hand-over', () => intrudeAt(CHECK_STARTED), true, 'restored'],
    [
      'normal start',
      () => {
        behaviour.quickCheck = false;
        intrudeAt(ROLLBACK);
      },
      false,
      'old',
    ],
  ])('at the %s is never a success', async (_label, arrange, restored, data) => {
    arrange();

    const { outcome, held } = await runAndLookWhenFree();

    expect(outcome).toEqual({
      status: 'restart-required',
      cause: 'start-refused',
      restored,
      repairCanGoOn: false,
      protection: PROTECTION,
    });
    // Its connection can write into the data that was moved away: nobody may use it any more.
    expect(held).toMatchObject(NEEDS_RESTART);
    expect(heldDatabase(scope)?.connection?.database).toEqual({ name: 'intruder' });
    expect(startDatabase).not.toHaveBeenCalled();
    expect(reports.at(-1)).toEqual({
      name: 'RestoreStartRefused',
      code: 'restoreStartRefused',
      step: 'hand-over',
    });
    await expectClosedUntilRestart();
    await expectNextStart('not-needed', data);
  });

  it('only reports a name for the reload that cannot be created', async () => {
    intrudeAt(CHECK_STARTED);
    const createEmptyFile = files.createEmptyFile;
    let created = 0;
    swapChanges = {
      files: {
        ...(swapChanges.files ?? files),
        createEmptyFile: (path) => {
          created += 1;
          if (created > 1) throw secretError();
          createEmptyFile(path);
        },
      },
    };

    expect(await run()).toMatchObject({ cause: 'start-refused', restored: true });

    expect(reports.at(-1)).toEqual({ name: 'Error', code: 'error', step: 'name-for-reload' });
    expect(latch.held).toBe(true);
  });
});

describe('a step of the swap that fails with no connection open', () => {
  it.each<[string, () => void, string, boolean, string, 'old' | 'restored']>([
    [
      'R11, with the marker in place',
      () => {
        files.failOn('rename', DATA);
        files.failOn('removeFile', MARKER);
      },
      'R11-previous',
      false,
      'undone',
      'old',
    ],
    [
      'R11, renamed all the same',
      () => {
        const { rename } = files;
        const renameAndFail: typeof rename = (from, to) => {
          rename(from, to);
          if (from === DATA) throw secretError();
        };
        swapChanges = { files: { ...files, rename: renameAndFail } };
      },
      'R11-previous',
      false,
      'undone',
      'old',
    ],
    [
      'the rollback',
      () => {
        behaviour.quickCheck = false;
        files.failOn('rename', PREVIOUS);
      },
      'rollback-previous',
      false,
      'undone',
      'old',
    ],
    ['P1', () => files.failOn('rename', PREVIOUS), 'P1', true, 'restored', 'restored'],
    ['P2', () => files.failOn('rename', PENDING), 'P2', true, 'restored', 'restored'],
    [
      'P3, the marker',
      () => files.failOn('removeFile', MARKER),
      'P3',
      true,
      'restored',
      'restored',
    ],
    [
      'P3, only restore-check.started',
      () => files.failOn('removeFile', CHECK_STARTED),
      'P3',
      true,
      'restored',
      'restored',
    ],
  ])(
    'lets "Erneut versuchen" finish in this process: %s',
    async (_label, arrange, cause, restored, retried, data) => {
      const intact = files;
      // Faults that pass: the retry works on the same entries without them.
      files = createFakeSwapFiles();
      files.fileStat.restore(intact.fileStat.snapshot());
      const failing = files;
      latch = createFakeRestoreLatchProcess(files.log);
      arrange();

      const { outcome, held } = await runAndLookWhenFree();

      expect(outcome).toEqual({
        status: 'restart-required',
        cause,
        restored,
        repairCanGoOn: true,
        protection: PROTECTION,
      });
      expect(held).toMatchObject(REPAIR_MAY_GO_ON);
      expect(heldDatabase(scope)?.connection).toBeNull();
      expect(latch.held).toBe(false);
      expect(startDatabase).not.toHaveBeenCalled();
      expect(endNote).toHaveBeenCalledTimes(restored ? 1 : 0);

      files = createFakeSwapFiles();
      files.fileStat.restore(failing.fileStat.snapshot());
      const result = await retryRestoreRecovery(repairOptions());

      expect(result).toMatchObject({ status: retried, started: { status: { kind: 'ready' } } });
      expect(startDatabase).toHaveBeenCalledTimes(1);
      expect(dataSetAt(files.fileStat, DATA)).toBe(data);
    },
  );
});

describe('the screens and the counters (#365)', () => {
  const failsHandOver = (): void => {
    swapChanges = {
      asOpenedDatabase: () => {
        throw secretError();
      },
    };
  };

  it.each<[string, () => void, string, 'old' | 'restored']>([
    ['restored', () => undefined, 'ready', 'restored'],
    ['undone', () => (behaviour.quickCheck = false), 'ready', 'old'],
    ['undone, data/ never renamed', () => files.failOn('rename', DATA), 'ready', 'old'],
    ['R10 not shown closed', () => (liveCloseError = secretError()), 'failed', 'old'],
    [
      'the rollback failed',
      () => {
        behaviour.quickCheck = false;
        files.failOn('rename', PREVIOUS);
      },
      'failed',
      'old',
    ],
    ['P1 failed', () => files.failOn('rename', PREVIOUS), 'failed', 'restored'],
    ['an error no contract names', failsHandOver, 'failed', 'restored'],
  ])(
    'renews the screens once, over what the slot then holds: %s',
    async (_label, arrange, kind, data) => {
      arrange();

      await run();

      const held = heldDatabase(scope)?.status;
      expect(held?.kind).toBe(kind);
      // The counters first: a screen built anew takes the pending note at once.
      const renewal = { held, blocked: true };
      expect(screens).toEqual(data === 'restored' ? ['counters reset', renewal] : [renewal]);
    },
  );

  it.each<[string, () => void, string]>([
    ['refused', () => (scope = {}), 'refused'],
    ['cancelled', () => abort.abort(), 'cancelled'],
    [
      'a step before the marker failed',
      () => (changes = { safetyBackup: () => Promise.reject(secretError()) }),
      'restart-required',
    ],
    [
      'cancelled right before the marker',
      () => {
        const { safetyBackup } = options();
        changes = {
          safetyBackup: (request) => {
            abort.abort();
            return safetyBackup(request);
          },
        };
      },
      'cancelled',
    ],
  ])('renews nothing and keeps the counters before R10: %s', async (_label, arrange, status) => {
    arrange();

    expect((await run()).status).toBe(status);

    expect(screens).toEqual([]);
  });

  it('only reports a reset and a renewal that throw, without their text', async () => {
    const throwing = (): never => {
      throw secretError();
    };
    changes = { resetCountersOfReplacedData: throwing, renewDataAccess: throwing };

    expect((await run()).status).toBe('restored');

    expect(reports).toEqual([
      { name: 'Error', code: 'error', step: 'reset-counters' },
      { name: 'Error', code: 'error', step: 'renew-data-access' },
    ]);
    expect(latch.held).toBe(false);
  });
});

describe('an end before the swap', () => {
  it('keeps what R0 to R9 say, and moves nothing', async () => {
    abort.abort();
    expect(await run()).toEqual({ status: 'cancelled' });

    abort = new AbortController();
    const failure = { code: 'restore-staging-failed', step: 'R2', source: 'picked-file' } as const;
    changes = {
      prepare: async () => ({ status: 'failed', failure, connectionMayBeOpen: false }),
    };
    expect(await run()).toEqual({ status: 'failed', step: 'R1-R7', failure });

    changes = {
      prepare: async () => ({ status: 'failed', failure, connectionMayBeOpen: true }),
    };
    expect(await run()).toEqual({
      status: 'restart-required',
      cause: 'check-connection',
      restored: false,
      repairCanGoOn: false,
      protection: null,
    });
    expect(dataSetAt(files.fileStat, DATA)).toBe('old');
    expect(log().filter((call) => call.startsWith('rename data'))).toEqual([]);
    expect(has(DISCARD)).toBe(false);
  });

  it('rejects before R0 if the database adapter cannot be built', async () => {
    const error = new Error('test: wiring');
    swapChanges = {
      createDatabase: () => {
        throw error;
      },
    };

    await expect(run()).rejects.toBe(error);

    expect(log()).toEqual([]);
    expect(lock.isBusy()).toBe(false);
  });
});

it.each<[string, () => void, boolean, string, 'old' | 'restored']>([
  [
    'after the swap, with the restored data final',
    () => {
      swapChanges = {
        asOpenedDatabase: () => {
          throw secretError();
        },
      };
    },
    true,
    'not-needed',
    'restored',
  ],
  [
    'in the swap, before anything was renamed',
    () => {
      const { documentDirectory } = files;
      let reads = 0;
      const swapFiles = { ...files };
      Object.defineProperty(swapFiles, 'documentDirectory', {
        get: () => {
          reads += 1;
          if (reads === 1) throw secretError();
          return documentDirectory;
        },
      });
      swapChanges = { files: swapFiles };
    },
    false,
    'undone',
    'old',
  ],
])(
  'locks everything after an error no contract names, and never shows its text: %s',
  async (_label, arrange, restored, status, data) => {
    arrange();

    const { outcome, held } = await runAndLookWhenFree();

    expect(outcome).toEqual({
      status: 'restart-required',
      cause: 'unexpected',
      restored,
      repairCanGoOn: false,
      protection: PROTECTION,
    });
    expect(held).toMatchObject(NEEDS_RESTART);
    expect(endNote).toHaveBeenCalledTimes(restored ? 1 : 0);
    expect(reports).toEqual([
      { name: 'RestoreStepUnexpectedError', code: 'restoreStepUnexpected', step: 'R10-R12' },
    ]);
    expect(JSON.stringify([outcome, reports])).not.toContain('secret');
    await expectClosedUntilRestart();
    await expectNextStart(status, data);
  },
);

it('lets no name of a foreign error of the swap through', async () => {
  behaviour.openError = secretError();

  expect((await run()).status).toBe('undone');

  expect(reports).toEqual([{ name: 'Error', code: 'open', step: 'R12' }]);
});
