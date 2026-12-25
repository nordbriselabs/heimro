import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  ensureDeviceId,
  runMigrations,
  setUpConnection,
  type DatabaseErrorDetail,
  type DeviceId,
  type MigratedDatabase,
  type SyncDeps,
} from '@nordbrise/home-core';

import { holdRestoreRecoveryFailed } from '../../../services/database/hold-restore-recovery-failed';
import {
  heldDatabase,
  startDatabaseOnce,
  type SlotScope,
} from '../../../services/database/live-database-slot';
import {
  areSnapshotsKept,
  keepSnapshotsUntilReady,
  type SnapshotKeepingScope,
} from '../../../services/database/snapshot-keeping';
import { SnapshotRemovalFailedError } from '../../../services/database/snapshot-retention';
import {
  createRestoredDatabaseStart,
  RestoredDatabaseNotSetUpError,
  SnapshotsFolderUnexpectedError,
  startDatabaseAfterRestore,
  type RestoredDatabaseStart,
  type StartAfterRestoreResult,
} from '../../../services/database/start-after-restore';
import {
  NoMigratedDatabaseError,
  startDatabase,
  type OpenedDatabase,
  type StartDatabaseDeps,
  type StartedDatabase,
  type StartFailureReason,
  type SyncDatabase,
} from '../../../services/database/start-database';
import {
  createFakeDatabaseFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeDatabaseFiles,
} from '../../../test-support/fake-database-files';

// As in start-database.test.ts: the home-core steps run on real SQLite in home-core's own tests.
jest.mock('@nordbrise/home-core', () => ({
  ...jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core'),
  setUpConnection: jest.fn(),
  runMigrations: jest.fn(),
  ensureDeviceId: jest.fn(),
}));

const mockedSetUp = jest.mocked(setUpConnection);
const mockedRun = jest.mocked(runMigrations);
const mockedEnsureDeviceId = jest.mocked(ensureDeviceId);

const NOW = 1795107600000;
const DAY = 86_400_000;
const DEVICE_ID = '017f22e2-79b0-7cc3-98c4-dc0c0c07398f' as DeviceId;
const DATA_DIRECTORY = `${FAKE_DOCUMENT_DIRECTORY}/data`;
const SNAPSHOTS_DIRECTORY = `${FAKE_DOCUMENT_DIRECTORY}/snapshots`;
const COPY = `${SNAPSHOTS_DIRECTORY}/pre-migration-1-2-${NOW}.db`;
const COPIES = [undefined, 1, 2, 3].map((days) =>
  days === undefined ? COPY : `${SNAPSHOTS_DIRECTORY}/pre-migration-1-2-${NOW - days * DAY}.db`,
);

const syncDeps: SyncDeps = { clock: { now: () => new Date(NOW) }, newId: () => DEVICE_ID };

let files: FakeDatabaseFiles;
let scope: SlotScope & SnapshotKeepingScope;
let reportError: jest.Mock<(error: unknown) => void>;
/** How many connections were ever opened, and how many are open now. */
let opened: number;
let open: number;

/** Opens a counted fake connection; `closeError` makes its close fail and leaves it open. */
function openConnection(closeError?: Error): OpenedDatabase {
  opened += 1;
  open += 1;
  let isOpen = true;
  return {
    database: { connection: opened } as unknown as SyncDatabase,
    close: () => {
      if (closeError !== undefined) throw closeError;
      if (!isOpen) throw new Error('already closed');
      isOpen = false;
      open -= 1;
    },
  };
}

function deps(): Omit<StartDatabaseDeps, 'open'> & { scope: SlotScope } {
  return { files, syncDeps, reportError, scope };
}

/** The normal start over the same fakes; `closeError` makes the close of its connection fail. */
function normalStart(closeError?: Error): () => StartedDatabase {
  return () => startDatabase({ ...deps(), open: () => openConnection(closeError) });
}

function migrationTakes(copyPath: string | null): void {
  mockedRun.mockImplementation((database) => {
    if (copyPath !== null) files.addFile(copyPath);
    return {
      fromVersion: 1,
      toVersion: 2,
      appliedVersions: copyPath === null ? [] : [2],
      snapshotPath: copyPath,
      database: database as MigratedDatabase,
    };
  });
}

function deviceIdFails(detail: DatabaseErrorDetail): DatabaseError {
  const error = new DatabaseError(detail, { cause: new Error('driver') });
  mockedEnsureDeviceId.mockImplementation(() => {
    throw error;
  });
  return error;
}

function failed(
  reason: StartFailureReason,
  connection: OpenedDatabase | null,
  restartRequired = false,
): StartedDatabase {
  return {
    status: { kind: 'failed', reason, restartRequired, storageFull: false, bytesNeeded: null },
    connection,
    dataFolder: 'ready',
  };
}

function ready(connection: OpenedDatabase, snapshotPath: string | null): StartedDatabase {
  return {
    status: {
      kind: 'ready',
      database: connection.database as MigratedDatabase,
      deviceId: DEVICE_ID,
      snapshotPath,
    },
    connection,
    dataFolder: 'ready',
  };
}

const ROLLBACK_FAILED: DatabaseErrorDetail = { code: 'rollback-failed' };

beforeEach(() => {
  jest.resetAllMocks();
  files = createFakeDatabaseFiles();
  files.addFile(`${DATA_DIRECTORY}/home.db`);
  scope = {};
  opened = 0;
  open = 0;
  reportError = jest.fn<(error: unknown) => void>();
  migrationTakes(null);
  mockedEnsureDeviceId.mockReturnValue(DEVICE_ID);
});

afterEach(() => {
  globalThis.__nordbriseWalloryLiveDatabase = undefined;
});

describe('createRestoredDatabaseStart', () => {
  /** R12 passed: a connection that `setUp` prepared, while the slot holds the placeholder. */
  function checkedConnection(closeError?: Error): {
    start: RestoredDatabaseStart;
    connection: OpenedDatabase;
  } {
    holdRestoreRecoveryFailed({ restartRequired: false, scope });
    const start = createRestoredDatabaseStart(deps());
    const connection = openConnection(closeError);
    start.setUp(connection.database);
    return { start, connection };
  }

  describe('setUp', () => {
    it('sets up and migrates like the normal start, and leaves the rest to the handover', () => {
      const { connection } = checkedConnection();
      const placeholder = heldDatabase(scope);

      expect(mockedSetUp).toHaveBeenCalledWith(connection.database);
      const options = mockedRun.mock.calls[0]?.[1];
      if (options?.copyBeforeMigrating.kind !== 'vacuum-into') throw new Error('expected a copy');
      expect(options.clock).toBe(syncDeps.clock);
      expect(options.copyBeforeMigrating.files).toBe(files);
      expect(options.copyBeforeMigrating.pathFor({ fromVersion: 1, toVersion: 2 })).toBe(COPY);
      expect(mockedSetUp.mock.invocationCallOrder[0]).toBeLessThan(
        mockedRun.mock.invocationCallOrder[0] ?? 0,
      );
      expect(mockedEnsureDeviceId).not.toHaveBeenCalled();
      expect(heldDatabase(scope)).toBe(placeholder);
      expect(files.kind(SNAPSHOTS_DIRECTORY)).toBe('directory');
    });

    it('deletes no old copy, because the restore can still fail', () => {
      for (const path of COPIES) files.addFile(path);
      migrationTakes(COPY);

      checkedConnection();

      expect(files.list(SNAPSHOTS_DIRECTORY)).toHaveLength(4);
    });

    it('throws before the connection is touched when a file sits at snapshots/', () => {
      files.addFile(SNAPSHOTS_DIRECTORY);

      expect(() => checkedConnection()).toThrow(SnapshotsFolderUnexpectedError);
      expect(mockedSetUp).not.toHaveBeenCalled();
      expect(files.kind(SNAPSHOTS_DIRECTORY)).toBe('file');
      expect(new SnapshotsFolderUnexpectedError().code).toBe('snapshotsFolderUnexpected');
    });

    it('throws what home-core throws, and closes nothing itself', () => {
      const error = new Error('migration-failed');
      mockedRun.mockImplementation(() => {
        throw error;
      });

      expect(() => checkedConnection()).toThrow(error);
      expect(open).toBe(1);
    });

    it('throws when the migration returns no database', () => {
      mockedRun.mockReturnValue({
        fromVersion: 1,
        toVersion: 1,
        appliedVersions: [],
        snapshotPath: null,
        database: null,
      });

      expect(() => checkedConnection()).toThrow(NoMigratedDatabaseError);
    });
  });

  describe('deleteCopyAfterUndo', () => {
    const OLD_COPIES = COPIES.slice(1);

    beforeEach(() => {
      for (const path of OLD_COPIES) files.addFile(path);
    });

    const allCopies = (): string[] => COPIES.filter((path) => files.exists(path));

    it('deletes exactly the copy this setUp took', () => {
      migrationTakes(COPY);
      const { start } = checkedConnection();
      expect(allCopies()).toEqual(COPIES);

      start.deleteCopyAfterUndo();

      expect(allCopies()).toEqual(OLD_COPIES);
      expect(reportError).not.toHaveBeenCalled();
    });

    it('deletes nothing if setUp took no copy or never ran', () => {
      const { start } = checkedConnection();
      const before = files.entries();

      start.deleteCopyAfterUndo();
      createRestoredDatabaseStart(deps()).deleteCopyAfterUndo();

      expect(files.entries()).toEqual(before);
      expect(reportError).not.toHaveBeenCalled();
    });

    it('deletes no copy that an earlier run took', () => {
      migrationTakes(COPY);
      checkedConnection();

      createRestoredDatabaseStart(deps()).deleteCopyAfterUndo();

      expect(allCopies()).toEqual(COPIES);
    });

    /** `setUp` fails like home-core's runner with `detail`, after a copy was taken. */
    function setUpFails(detail: DatabaseErrorDetail): RestoredDatabaseStart {
      mockedRun.mockImplementation(() => {
        files.addFile(COPY);
        throw new DatabaseError(detail);
      });
      const start = createRestoredDatabaseStart(deps());
      expect(() => start.setUp(openConnection().database)).toThrow(DatabaseError);
      return start;
    }

    it.each(['commit-uncertain', 'rollback-failed', 'remove-failed'] as const)(
      'deletes the copy a failed migration kept: %s',
      (snapshotKept) => {
        const start = setUpFails({
          code: 'migration-failed',
          step: 'commit',
          version: 2,
          statementIndex: null,
          reason: 'error',
          snapshotPath: COPY,
          snapshotKept,
        });

        start.deleteCopyAfterUndo();

        expect(allCopies()).toEqual(OLD_COPIES);
      },
    );

    it('keeps a file that sat at the path before, so no copy was taken', () => {
      const start = setUpFails({ code: 'snapshot-failed', reason: 'target-exists' });

      start.deleteCopyAfterUndo();

      expect(allCopies()).toEqual(COPIES);
    });

    it('tries only once, and only reports a failure', () => {
      migrationTakes(COPY);
      const remove = jest.fn(() => {
        throw new Error('remove');
      });
      const real = files;
      files = { ...files, remove };
      reportError.mockImplementation(() => {
        throw new Error('logger');
      });
      const { start } = checkedConnection();

      start.deleteCopyAfterUndo();
      start.deleteCopyAfterUndo();

      expect(remove.mock.calls).toEqual([[COPY]]);
      expect(reportError.mock.calls).toEqual([[expect.any(SnapshotRemovalFailedError)]]);
      expect(real.exists(COPY)).toBe(true);
    });

    it('keeps the copy once the restore passed', () => {
      migrationTakes(COPY);
      const { start, connection } = checkedConnection();
      start.handOver(connection);

      start.deleteCopyAfterUndo();

      expect(files.exists(COPY)).toBe(true);
    });
  });

  describe('handOver', () => {
    it.each([
      ['with a copy', COPY],
      ['without a copy', null],
    ])('puts the connection into the slot as ready, %s, and opens nothing', (_label, copyPath) => {
      migrationTakes(copyPath);
      const { start, connection } = checkedConnection();

      const result = start.handOver(connection);

      expect(result).toEqual({
        outcome: 'held',
        started: ready(connection, copyPath),
        strayConnection: false,
      });
      expect(heldDatabase(scope)).toBe(result.started);
      expect(result.started.connection).toBe(connection);
      expect(mockedEnsureDeviceId).toHaveBeenCalledWith(
        connection.database as MigratedDatabase,
        syncDeps.newId,
      );
      expect([opened, open]).toEqual([1, 1]);
      expect(reportError).not.toHaveBeenCalled();
    });

    it('holds the same start as a normal start with a copy', () => {
      migrationTakes(COPY);
      const { start, connection } = checkedConnection();
      const handedOver = start.handOver(connection).started;

      const normal = normalStart()();

      const comparable = ({ status, dataFolder }: StartedDatabase) => ({
        status: { ...status, database: null },
        dataFolder,
      });
      expect(comparable(handedOver)).toEqual(comparable(normal));
    });

    it('fills an empty slot', () => {
      const { start, connection } = checkedConnection();
      scope.__nordbriseWalloryLiveDatabase = undefined;

      expect(start.handOver(connection).outcome).toBe('held');
      expect(heldDatabase(scope)?.connection).toBe(connection);
    });

    it('keeps the slot filled while it works, so nothing else opens home.db', () => {
      const { start, connection } = checkedConnection();
      const placeholder = heldDatabase(scope);
      const other = jest.fn(normalStart());
      mockedEnsureDeviceId.mockImplementation(() => {
        expect(startDatabaseOnce(other, scope)).toBe(placeholder);
        return DEVICE_ID;
      });

      start.handOver(connection);

      expect(mockedEnsureDeviceId).toHaveBeenCalledTimes(1);
      expect(other).not.toHaveBeenCalled();
    });

    it('deletes old copies only now, and only if one was taken', () => {
      for (const path of COPIES) files.addFile(path);
      const withoutCopy = checkedConnection();
      withoutCopy.start.handOver(withoutCopy.connection);
      expect(files.list(SNAPSHOTS_DIRECTORY)).toHaveLength(4);

      scope = {};
      migrationTakes(COPY);
      const withCopy = checkedConnection();
      withCopy.start.handOver(withCopy.connection);

      expect(files.list(SNAPSHOTS_DIRECTORY)).toHaveLength(3);
      expect(files.exists(COPY)).toBe(true);
    });

    it('deletes none if it is the first ready after a restore without data (ADR-0057 §5)', () => {
      for (const path of COPIES) files.addFile(path);
      keepSnapshotsUntilReady(scope);
      migrationTakes(COPY);
      const { start, connection } = checkedConnection();

      start.handOver(connection);

      expect(files.list(SNAPSHOTS_DIRECTORY)).toHaveLength(4);
      expect(areSnapshotsKept(scope)).toBe(false);
    });

    it('stays ready when an old copy cannot be deleted, also with a throwing logger', () => {
      for (const path of COPIES) files.addFile(path);
      migrationTakes(COPY);
      files = {
        ...files,
        remove: () => {
          throw new Error('remove');
        },
      };
      reportError.mockImplementation(() => {
        throw new Error('logger');
      });
      const { start, connection } = checkedConnection();

      expect(start.handOver(connection)).toMatchObject({
        outcome: 'held',
        started: { status: { kind: 'ready', snapshotPath: COPY } },
        strayConnection: false,
      });
      expect(reportError).toHaveBeenCalledWith(expect.any(SnapshotRemovalFailedError));
    });

    it.each([
      ['with a copy', COPY],
      ['without a copy', null],
    ])('holds a failed start with the connection if the device ID fails, %s', (_l, copyPath) => {
      for (const path of COPIES) files.addFile(path);
      migrationTakes(copyPath);
      const { start, connection } = checkedConnection();
      const error = deviceIdFails({ code: 'device-id-invalid' });
      const before = files.entries();

      const result = start.handOver(connection);

      expect(result).toEqual({
        outcome: 'held',
        started: failed('device-id-invalid', connection),
        strayConnection: false,
      });
      expect(heldDatabase(scope)).toBe(result.started);
      expect(reportError.mock.calls).toEqual([[error]]);
      // The restored data and every copy stay.
      expect(files.entries()).toEqual(before);
      expect([opened, open]).toEqual([1, 1]);
    });

    it('closes the connection and requires a restart after a failed ROLLBACK', () => {
      const { start, connection } = checkedConnection();
      deviceIdFails(ROLLBACK_FAILED);

      const result = start.handOver(connection);

      expect(result).toEqual({
        outcome: 'held',
        started: failed('rollback-failed', null, true),
        strayConnection: false,
      });
      expect(heldDatabase(scope)).toBe(result.started);
      expect([opened, open]).toEqual([1, 0]);
    });

    it('says so when that connection could not be closed, and keeps it named', () => {
      const closeError = new Error('close');
      const { start, connection } = checkedConnection(closeError);
      const error = deviceIdFails(ROLLBACK_FAILED);

      const result = start.handOver(connection);

      expect(result).toEqual({
        outcome: 'held',
        started: failed('rollback-failed', connection, true),
        strayConnection: true,
      });
      expect(heldDatabase(scope)).toBe(result.started);
      expect(reportError.mock.calls).toEqual([[error], [closeError]]);
      expect(open).toBe(1);
    });

    it('never calls a connection ready that setUp did not prepare', () => {
      const { start } = checkedConnection();
      const other = openConnection();

      const result = start.handOver(other);

      expect(result).toEqual({
        outcome: 'held',
        started: failed('unexpected', other),
        strayConnection: false,
      });
      expect(heldDatabase(scope)).toBe(result.started);
      expect(mockedEnsureDeviceId).not.toHaveBeenCalled();
      expect(reportError).toHaveBeenCalledWith(expect.any(RestoredDatabaseNotSetUpError));
      expect(new RestoredDatabaseNotSetUpError().code).toBe('restoredDatabaseNotSetUp');
    });

    it('uses the globalThis slot when no scope is given', () => {
      const start = createRestoredDatabaseStart({ files, syncDeps, reportError });
      const connection = openConnection();
      start.setUp(connection.database);

      const { started } = start.handOver(connection);

      expect(globalThis.__nordbriseWalloryLiveDatabase).toBe(started);
    });

    describe('when the slot must not be replaced', () => {
      function handOverInto(held: StartedDatabase, closeError?: Error): StartAfterRestoreResult {
        const { start, connection } = checkedConnection(closeError);
        scope.__nordbriseWalloryLiveDatabase = held;
        const result = start.handOver(connection);
        expect(result.outcome).toBe('refused');
        expect(result.started).toBe(held);
        expect(heldDatabase(scope)).toBe(held);
        expect(mockedEnsureDeviceId).not.toHaveBeenCalled();
        return result;
      }

      it('closes the new connection next to a ready database', () => {
        expect(handOverInto(ready(openConnection(), null)).strayConnection).toBe(false);
        expect([opened, open]).toEqual([2, 1]);
      });

      it('closes the new connection next to a failed start with a connection', () => {
        const held = failed('migration-failed', openConnection());
        expect(handOverInto(held).strayConnection).toBe(false);
        expect(open).toBe(1);
      });

      it.each([
        ['with a connection', true],
        ['without a connection', false],
      ])('leaves restore-recovery-failed with restartRequired, %s', (_label, named) => {
        const held = failed('restore-recovery-failed', named ? openConnection() : null, true);
        expect(handOverInto(held).strayConnection).toBe(true);
        expect(open).toBe(named ? 1 : 0);
      });

      it('says so when the new connection could not be closed', () => {
        const closeError = new Error('close');
        const held = ready(openConnection(), null);

        expect(handOverInto(held, closeError).strayConnection).toBe(true);
        expect(open).toBe(2);
        expect(reportError).toHaveBeenCalledWith(closeError);
      });

      it('never closes the live connection when it is handed over twice', () => {
        const { start, connection } = checkedConnection();
        const { started } = start.handOver(connection);

        const again = start.handOver({ ...connection });

        expect(again).toEqual({ outcome: 'refused', started, strayConnection: false });
        expect(open).toBe(1);
      });
    });
  });
});

describe('startDatabaseAfterRestore', () => {
  it.each([
    ['with a copy', COPY],
    ['without a copy', null],
  ])('runs the normal start once instead of the placeholder, %s', (_label, copyPath) => {
    migrationTakes(copyPath);
    const placeholder = holdRestoreRecoveryFailed({ restartRequired: false, scope });
    const other = jest.fn(normalStart());
    const start = jest.fn(() => {
      // Nothing else can open home.db while the start runs.
      expect(startDatabaseOnce(other, scope)).toBe(placeholder);
      return normalStart()();
    });

    const result = startDatabaseAfterRestore({ start, reportError, scope });

    expect(result).toMatchObject({
      outcome: 'held',
      started: { status: { kind: 'ready', snapshotPath: copyPath }, dataFolder: 'ready' },
      strayConnection: false,
    });
    expect(heldDatabase(scope)).toBe(result.started);
    expect(start).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    expect([opened, open]).toEqual([1, 1]);
  });

  it('runs the start on an empty slot', () => {
    expect(startDatabaseAfterRestore({ start: normalStart(), reportError, scope }).outcome).toBe(
      'held',
    );
    expect(heldDatabase(scope)?.status.kind).toBe('ready');
  });

  it('keeps a failure as a normal failure of safe mode', () => {
    holdRestoreRecoveryFailed({ restartRequired: false, scope });
    deviceIdFails({ code: 'device-id-invalid' });

    const result = startDatabaseAfterRestore({ start: normalStart(), reportError, scope });

    expect(result).toMatchObject({
      outcome: 'held',
      started: { status: { reason: 'device-id-invalid', restartRequired: false } },
      strayConnection: false,
    });
    expect(heldDatabase(scope)).toBe(result.started);
    expect(open).toBe(1);
  });

  it.each([
    ['closed', undefined, 0],
    ['not closed', new Error('close'), 1],
  ])('passes on a failed ROLLBACK, connection %s', (_label, closeError, stillOpen) => {
    holdRestoreRecoveryFailed({ restartRequired: false, scope });
    deviceIdFails(ROLLBACK_FAILED);

    const start = normalStart(closeError);
    const result = startDatabaseAfterRestore({ start, reportError, scope });

    expect(result).toMatchObject({
      outcome: 'held',
      started: { status: { reason: 'rollback-failed', restartRequired: true } },
      strayConnection: stillOpen === 1,
    });
    expect(open).toBe(stillOpen);
  });

  it('holds a failed unexpected start if the start throws, also with a throwing logger', () => {
    const placeholder = holdRestoreRecoveryFailed({ restartRequired: false, scope });
    const error = new Error('wiring');
    let heldWhileReporting: StartedDatabase | undefined;
    reportError.mockImplementation(() => {
      heldWhileReporting = heldDatabase(scope);
      throw new Error('logger');
    });
    const start = () => {
      expect(heldDatabase(scope)).toBe(placeholder);
      throw error;
    };

    const result = startDatabaseAfterRestore({ start, reportError, scope });

    expect(result).toEqual({
      outcome: 'held',
      started: { ...failed('unexpected', null), dataFolder: null },
      strayConnection: false,
    });
    expect(heldDatabase(scope)).toBe(result.started);
    expect(heldWhileReporting).toBe(result.started);
    expect(reportError).toHaveBeenCalledWith(error);
    expect(opened).toBe(0);
  });

  it.each<[string, () => StartedDatabase, boolean]>([
    ['a ready database', () => ready(openConnection(), null), false],
    ['a failed start with a connection', () => failed('migration-failed', openConnection()), false],
    ['a restart without a connection', () => failed('restore-recovery-failed', null, true), true],
    [
      'a restart with a connection',
      () => failed('restore-recovery-failed', openConnection(), true),
      true,
    ],
  ])('starts nothing while the slot holds %s', (_label, createHeld, strayConnection) => {
    const held = createHeld();
    const openBefore = open;
    scope.__nordbriseWalloryLiveDatabase = held;
    const start = jest.fn(normalStart());

    const result = startDatabaseAfterRestore({ start, reportError, scope });

    expect(result).toEqual({ outcome: 'refused', started: held, strayConnection });
    expect(heldDatabase(scope)).toBe(held);
    expect(start).not.toHaveBeenCalled();
    expect(open).toBe(openBefore);
  });

  it('uses the globalThis slot when no scope is given', () => {
    const { started } = startDatabaseAfterRestore({ start: normalStart(), reportError });

    expect(globalThis.__nordbriseWalloryLiveDatabase).toBe(started);
  });
});
