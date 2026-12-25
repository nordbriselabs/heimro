import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  ensureDeviceId,
  runMigrations,
  setUpConnection,
  type DatabaseErrorDetail,
  type DeviceId,
  type MigratedDatabase,
  type MigrationRun,
  type RunMigrationsOptions,
  type SyncDeps,
} from '@nordbrise/home-core';

import {
  startDatabase,
  UnsupportedDocumentPathError,
  type OpenedDatabase,
  type StartDatabaseDeps,
  type SyncDatabase,
} from '../../../services/database/start-database';
import {
  keepSnapshotsUntilReady,
  type SnapshotKeepingScope,
} from '../../../services/database/snapshot-keeping';
import { SnapshotRemovalFailedError } from '../../../services/database/snapshot-retention';
import {
  createFakeDatabaseFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeDatabaseFiles,
} from '../../../test-support/fake-database-files';

// The home-core steps are replaced: they run on real SQLite in home-core's own tests. Here only
// the order, the arguments and the mapping of their errors count. `DatabaseError` stays real.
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
const DEVICE_ID = '017f22e2-79b0-7cc3-98c4-dc0c0c07398f' as DeviceId;
const DATA_DIRECTORY = `${FAKE_DOCUMENT_DIRECTORY}/data`;
const SNAPSHOTS_DIRECTORY = `${FAKE_DOCUMENT_DIRECTORY}/snapshots`;

// A stand-in object: the home-core steps that would use it are mocked.
const database = { fake: 'database' } as unknown as SyncDatabase;
const migrated = database as MigratedDatabase;

const syncDeps: SyncDeps = {
  clock: { now: () => new Date(NOW) },
  newId: () => DEVICE_ID,
};

function migrationRun(overrides: Partial<MigrationRun> = {}): MigrationRun {
  return {
    fromVersion: 0,
    toVersion: 1,
    appliedVersions: [1],
    snapshotPath: `${SNAPSHOTS_DIRECTORY}/pre-migration-0-1-${NOW}.db`,
    database: migrated,
    ...overrides,
  };
}

/** A `DatabaseError` as home-core throws it, optionally with a hidden `cleanupError`. */
function databaseError(detail: DatabaseErrorDetail, cleanupError?: unknown): DatabaseError {
  const options = cleanupError === undefined ? { cause: new Error('driver') } : { cleanupError };
  return new DatabaseError(detail, options);
}

const migrationFailedDetail: DatabaseErrorDetail = {
  code: 'migration-failed',
  step: 'statement',
  version: 1,
  statementIndex: 0,
  reason: 'error',
};

describe('startDatabase', () => {
  let files: FakeDatabaseFiles;
  let close: jest.Mock<() => void>;
  let open: jest.Mock<(directory: string) => OpenedDatabase>;
  let reportError: jest.Mock<(error: unknown) => void>;
  let deps: StartDatabaseDeps;

  beforeEach(() => {
    jest.resetAllMocks();
    files = createFakeDatabaseFiles();
    close = jest.fn<() => void>();
    open = jest.fn((_directory: string) => ({ database, close }));
    reportError = jest.fn<(error: unknown) => void>();
    deps = { open, files, syncDeps, reportError };
    mockedRun.mockReturnValue(migrationRun());
    mockedEnsureDeviceId.mockReturnValue(DEVICE_ID);
  });

  describe('when everything succeeds', () => {
    it('is ready with the migrated database, the device ID and the copy', () => {
      const started = startDatabase(deps);

      expect(started.status).toEqual({
        kind: 'ready',
        database: migrated,
        deviceId: DEVICE_ID,
        snapshotPath: `${SNAPSHOTS_DIRECTORY}/pre-migration-0-1-${NOW}.db`,
      });
      expect(started.connection).toEqual({ database, close });
      expect(reportError).not.toHaveBeenCalled();
    });

    it('creates data/ and snapshots/ on a first start, then opens home.db in data/', () => {
      startDatabase(deps);

      expect(files.entries()).toEqual(['data', 'snapshots']);
      expect(open).toHaveBeenCalledWith(DATA_DIRECTORY);
    });

    it('sets up the connection, migrates, then ensures the device ID, in this order', () => {
      const calls: string[] = [];
      mockedSetUp.mockImplementation(() => calls.push('setUpConnection'));
      mockedRun.mockImplementation(() => {
        calls.push('runMigrations');
        return migrationRun();
      });
      mockedEnsureDeviceId.mockImplementation(() => {
        calls.push('ensureDeviceId');
        return DEVICE_ID;
      });

      startDatabase(deps);

      expect(calls).toEqual(['setUpConnection', 'runMigrations', 'ensureDeviceId']);
      expect(mockedSetUp).toHaveBeenCalledWith(database);
      expect(mockedEnsureDeviceId).toHaveBeenCalledWith(migrated, syncDeps.newId);
    });

    it('migrates the live database with a VACUUM INTO copy into snapshots/', () => {
      startDatabase(deps);

      const [db, options] = mockedRun.mock.calls[0] as [SyncDatabase, RunMigrationsOptions];
      expect(db).toBe(database);
      expect(options.clock).toBe(syncDeps.clock);
      const copy = options.copyBeforeMigrating;
      if (copy.kind !== 'vacuum-into') throw new Error('expected a vacuum-into copy');
      expect(copy.files).toBe(files);
      expect(copy.pathFor({ fromVersion: 2, toVersion: 5 })).toBe(
        `${SNAPSHOTS_DIRECTORY}/pre-migration-2-5-${NOW}.db`,
      );
    });

    it('passes a run without a copy through as snapshotPath null', () => {
      mockedRun.mockReturnValue(migrationRun({ snapshotPath: null, appliedVersions: [] }));

      const { status } = startDatabase(deps);

      expect(status).toMatchObject({ kind: 'ready', snapshotPath: null });
    });
  });

  describe('retention of old copies', () => {
    const DAY = 86_400_000;
    const NEW_COPY = `pre-migration-1-2-${NOW}.db`;
    const newCopyPath = `${SNAPSHOTS_DIRECTORY}/${NEW_COPY}`;

    function addCopies(...ages: number[]): string[] {
      const names = ages.map((days) => `pre-migration-1-2-${NOW - days * DAY}.db`);
      for (const name of names) files.addFile(`${SNAPSHOTS_DIRECTORY}/${name}`);
      return names;
    }

    function snapshotEntries(): readonly string[] {
      return files.entries().filter((entry) => entry.startsWith('snapshots/'));
    }

    beforeEach(() => {
      files.addFile(`${DATA_DIRECTORY}/home.db`);
      files.addFile(newCopyPath);
      mockedRun.mockReturnValue(
        migrationRun({
          fromVersion: 1,
          toVersion: 2,
          appliedVersions: [2],
          snapshotPath: newCopyPath,
        }),
      );
    });

    it('keeps the newest three copies after a migration that took one', () => {
      const [oneDay, twoDays, threeDays] = addCopies(1, 2, 3);

      const { status } = startDatabase(deps);

      expect(status).toMatchObject({ kind: 'ready', snapshotPath: newCopyPath });
      expect(snapshotEntries()).toEqual(
        [NEW_COPY, oneDay, twoDays].map((name) => `snapshots/${name}`).sort(),
      );
      expect(files.exists(`${SNAPSHOTS_DIRECTORY}/${threeDays}`)).toBe(false);
      expect(reportError).not.toHaveBeenCalled();
    });

    it('deletes nothing when the run took no copy, even old ones', () => {
      mockedRun.mockReturnValue(migrationRun({ snapshotPath: null, appliedVersions: [] }));
      addCopies(200, 300, 400, 500, 600);
      const before = files.entries();

      expect(startDatabase(deps).status).toMatchObject({ kind: 'ready', snapshotPath: null });
      expect(files.entries()).toEqual(before);
    });

    it.each([
      ['migration-failed', databaseError(migrationFailedDetail)],
      [
        'migration-failed with the copy kept',
        databaseError({
          ...migrationFailedDetail,
          snapshotPath: newCopyPath,
          snapshotKept: 'commit-uncertain',
        }),
      ],
    ])('deletes nothing when runMigrations throws %s', (_label, error) => {
      mockedRun.mockImplementation(() => {
        throw error;
      });
      addCopies(1, 2, 3, 400);
      const before = files.entries();

      expect(startDatabase(deps).status).toMatchObject({ kind: 'failed' });
      expect(files.entries()).toEqual(before);
    });

    it('deletes nothing when ensureDeviceId throws', () => {
      mockedEnsureDeviceId.mockImplementation(() => {
        throw databaseError({ code: 'device-id-invalid' });
      });
      addCopies(1, 2, 3, 400);
      const before = files.entries();

      expect(startDatabase(deps).status).toMatchObject({ kind: 'failed' });
      expect(files.entries()).toEqual(before);
    });

    describe('after a restore without existing data (ADR-0057 §5)', () => {
      let scope: SnapshotKeepingScope;
      const start = () => startDatabase({ ...deps, scope });

      beforeEach(() => {
        scope = {};
        keepSnapshotsUntilReady(scope);
        addCopies(1, 2, 3, 400);
      });

      it('deletes nothing at the first ready, and prunes again after it', () => {
        const before = files.entries();

        expect(start().status).toMatchObject({ kind: 'ready', snapshotPath: newCopyPath });
        expect(files.entries()).toEqual(before);

        expect(start().status).toMatchObject({ kind: 'ready' });
        expect(snapshotEntries()).toHaveLength(3);
      });

      it('goes on through every failed start', () => {
        const before = files.entries();
        mockedRun.mockImplementationOnce(() => {
          throw databaseError(migrationFailedDetail);
        });
        expect(start().status.kind).toBe('failed');
        mockedEnsureDeviceId.mockImplementationOnce(() => {
          throw databaseError({ code: 'device-id-invalid' });
        });
        expect(start().status.kind).toBe('failed');

        expect(start().status.kind).toBe('ready');
        expect(files.entries()).toEqual(before);
      });

      it('ends with a ready start that migrated nothing', () => {
        mockedRun.mockReturnValueOnce(migrationRun({ snapshotPath: null, appliedVersions: [] }));

        start();
        start();

        expect(snapshotEntries()).toHaveLength(3);
      });

      it('is kept in globalThis unless a test says otherwise', () => {
        const before = files.entries();
        keepSnapshotsUntilReady();
        expect(globalThis.__nordbriseHeimroSnapshotKeeping).toBe(true);

        startDatabase(deps);

        expect(files.entries()).toEqual(before);
        expect(globalThis.__nordbriseHeimroSnapshotKeeping).toBeUndefined();
      });
    });

    it('stays ready and reports it when an old copy cannot be deleted', () => {
      addCopies(1, 2, 3);
      const removeError = new Error('remove');
      const failingFiles = {
        ...files,
        remove: () => {
          throw removeError;
        },
      };

      const { status } = startDatabase({ ...deps, files: failingFiles });

      expect(status).toEqual({
        kind: 'ready',
        database: migrated,
        deviceId: DEVICE_ID,
        snapshotPath: newCopyPath,
      });
      expect(reportError).toHaveBeenCalledWith(expect.any(SnapshotRemovalFailedError));
      expect(reportError.mock.calls[0]?.[0]).toMatchObject({ cause: removeError });
    });

    it('stays ready and reports it when snapshots/ cannot be listed after the migration', () => {
      addCopies(1, 2, 3);
      const listError = new Error('io');
      const failingFiles = {
        ...files,
        list: (path: string) => {
          if (path === SNAPSHOTS_DIRECTORY) throw listError;
          return files.list(path);
        },
      };

      const { status } = startDatabase({ ...deps, files: failingFiles });

      expect(status).toMatchObject({ kind: 'ready', snapshotPath: newCopyPath });
      expect(reportError).toHaveBeenCalledWith(expect.any(SnapshotRemovalFailedError));
      expect(snapshotEntries()).toHaveLength(4);
    });
  });

  describe('when the data folder is in an unexpected state', () => {
    it('fails without opening, creating or deleting anything', () => {
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore.json`);
      files.addFile(`${DATA_DIRECTORY}/home.db`);

      const started = startDatabase(deps);

      expect(started).toEqual({
        status: {
          kind: 'failed',
          reason: 'data-folder-unexpected',
          restartRequired: false,
          storageFull: false,
          bytesNeeded: null,
        },
        connection: null,
        dataFolder: 'unexpected',
      });
      expect(open).not.toHaveBeenCalled();
      expect(files.entries()).toEqual(['data', 'data/home.db', 'restore.json']);
    });

    it('creates no database in an empty data/ next to earlier data (#400)', () => {
      files.addDirectory(DATA_DIRECTORY);
      files.addFile(`${SNAPSHOTS_DIRECTORY}/pre-migration-1-2-1.db`);
      const before = files.entries();

      const { status, dataFolder } = startDatabase(deps);

      expect(status).toMatchObject({ kind: 'failed', reason: 'data-folder-unexpected' });
      expect(dataFolder).toBe('unexpected');
      expect(open).not.toHaveBeenCalled();
      expect(files.entries()).toEqual(before);
    });

    it('fails without opening when a file sits where snapshots/ belongs', () => {
      files.addFile(`${DATA_DIRECTORY}/home.db`);
      files.addFile(SNAPSHOTS_DIRECTORY);

      const { status } = startDatabase(deps);

      expect(status).toMatchObject({ kind: 'failed', reason: 'data-folder-unexpected' });
      expect(open).not.toHaveBeenCalled();
    });
  });

  describe('the recorded data-folder check (ADR-0025 §1)', () => {
    it('records ready on a normal start and on a first start', () => {
      expect(startDatabase(deps).dataFolder).toBe('ready');

      const normal = createFakeDatabaseFiles();
      normal.addFile(`${DATA_DIRECTORY}/home.db`);
      expect(startDatabase({ ...deps, files: normal }).dataFolder).toBe('ready');
    });

    it.each([
      ['home.db', () => files.addFile(`${DATA_DIRECTORY}/home.db`)],
      ['an empty data/', () => files.addDirectory(DATA_DIRECTORY)],
    ])(
      'records unexpected when a file sits at snapshots/ next to %s, so nothing is cleaned up (#342)',
      (_label, addData) => {
        addData();
        files.addFile(SNAPSHOTS_DIRECTORY);

        expect(startDatabase(deps).dataFolder).toBe('unexpected');
      },
    );

    it('records null when snapshots/ could not be checked', () => {
      files.addFile(`${DATA_DIRECTORY}/home.db`);
      const kind = (path: string) => {
        if (path === SNAPSHOTS_DIRECTORY) throw new Error('io');
        return files.kind(path);
      };

      const { status, dataFolder } = startDatabase({ ...deps, files: { ...files, kind } });

      expect(status).toMatchObject({ kind: 'failed', reason: 'unexpected' });
      expect(dataFolder).toBeNull();
    });

    it('records ready when a later step fails', () => {
      mockedRun.mockImplementation(() => {
        throw databaseError(migrationFailedDetail);
      });

      expect(startDatabase(deps).dataFolder).toBe('ready');
    });

    it.each([
      ['a restore marker', ['restore.json', 'data/home.db']],
      ['data/ without home.db', ['data/photo.jpg']],
      ['data.previous/ without a marker', ['data/home.db', 'data.previous/home.db']],
      ['no data/ but a data.failed/', ['data.failed/home.db']],
      ['no data/ but a restore-staging/', ['restore-staging/manifest.json']],
    ])('records unexpected for %s', (_label, entries) => {
      for (const entry of entries) files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${entry}`);

      expect(startDatabase(deps).dataFolder).toBe('unexpected');
    });

    it('names the tolerated markers only if the data folder passed the check (#430)', () => {
      const toleratedMarkers = ['restore.json'];
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore.json`);
      const closed = startDatabase({ ...deps, toleratedMarkers });
      expect(closed.status).toMatchObject({ reason: 'data-folder-unexpected' });
      expect(closed).not.toHaveProperty('toleratedMarkers');

      files.addFile(`${DATA_DIRECTORY}/home.db`);
      expect(startDatabase({ ...deps, toleratedMarkers })).toMatchObject({
        status: { kind: 'ready' },
        toleratedMarkers,
      });
      expect(startDatabase({ ...deps, toleratedMarkers: [] })).not.toHaveProperty(
        'toleratedMarkers',
      );

      // Also in safe mode, whose backup has to run.
      mockedRun.mockImplementation(() => {
        throw databaseError(migrationFailedDetail);
      });
      expect(startDatabase({ ...deps, toleratedMarkers })).toMatchObject({
        status: { kind: 'failed' },
        toleratedMarkers,
      });
    });

    it('records null when the start ended before the check returned', () => {
      const failingFiles = {
        ...files,
        list: () => {
          throw new Error('io');
        },
      };

      expect(startDatabase({ ...deps, files: failingFiles }).dataFolder).toBeNull();
    });
  });

  describe('when a step throws', () => {
    it('reports a failing open as unexpected, with no connection', () => {
      const error = new Error('cannot open');
      open.mockImplementation(() => {
        throw error;
      });

      const started = startDatabase(deps);

      expect(started).toEqual({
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
      expect(reportError).toHaveBeenCalledWith(error);
    });

    it('reports a file system error before the open as unexpected', () => {
      const failingFiles = {
        ...files,
        list: () => {
          throw new Error('io');
        },
      };

      const { status } = startDatabase({ ...deps, files: failingFiles });

      expect(status).toMatchObject({ kind: 'failed', reason: 'unexpected' });
      expect(open).not.toHaveBeenCalled();
    });

    it('reports a document directory it cannot read as unexpected', () => {
      const unreadable = Object.defineProperty({ ...files }, 'documentDirectory', {
        get: () => {
          throw new Error('bad uri');
        },
      });

      const { status } = startDatabase({ ...deps, files: unreadable });

      expect(status).toMatchObject({ kind: 'failed', reason: 'unexpected' });
    });

    it.each(['%', '#', '?'])(
      'rejects a document path with %s before opening or creating anything',
      (character) => {
        const odd = { ...files, documentDirectory: `/fake/Doc${character}uments` };

        const { status } = startDatabase({ ...deps, files: odd });

        expect(status).toMatchObject({ kind: 'failed', reason: 'unexpected' });
        expect(reportError).toHaveBeenCalledWith(expect.any(UnsupportedDocumentPathError));
        expect(open).not.toHaveBeenCalled();
        expect(files.entries()).toEqual([]);
      },
    );

    it('names the document path error by code, without the path', () => {
      const error = new UnsupportedDocumentPathError();

      expect(error.code).toBe('unsupportedDocumentPath');
      expect(error.message).not.toContain('/');
    });

    // Only R8 of a restore reads the result code (ADR-0052); the start stays as it was.
    it.each([
      { reason: 'journal-mode', actual: 'delete' },
      { reason: 'error', resultCode: 'SQLITE_FULL' },
    ] as const)('maps a failed setup to its code, connection open: $reason', (failure) => {
      const error = databaseError({ code: 'connection-setup-failed', ...failure });
      mockedSetUp.mockImplementation(() => {
        throw error;
      });

      const started = startDatabase(deps);

      expect(started.status).toEqual({
        kind: 'failed',
        reason: 'connection-setup-failed',
        restartRequired: false,
        storageFull: false,
        bytesNeeded: null,
      });
      expect(started.connection).toEqual({ database, close });
      expect(close).not.toHaveBeenCalled();
      expect(reportError).toHaveBeenCalledWith(error);
      expect(mockedRun).not.toHaveBeenCalled();
    });

    it('keeps no raw error text in the status', () => {
      open.mockImplementation(() => {
        throw new Error('SQLITE_CORRUPT: secret row value');
      });

      expect(JSON.stringify(startDatabase(deps).status)).not.toContain('secret');
    });

    it('never runs ensureDeviceId after a failed migration', () => {
      mockedRun.mockImplementation(() => {
        throw databaseError(migrationFailedDetail);
      });

      const { status } = startDatabase(deps);

      expect(status).toMatchObject({ kind: 'failed', reason: 'migration-failed' });
      expect(mockedEnsureDeviceId).not.toHaveBeenCalled();
    });

    it('treats a run without a migrated database as unexpected', () => {
      mockedRun.mockReturnValue(migrationRun({ database: null }));

      const { status } = startDatabase(deps);

      expect(status).toMatchObject({ kind: 'failed', reason: 'unexpected' });
      expect(mockedEnsureDeviceId).not.toHaveBeenCalled();
    });
  });

  describe('storage full', () => {
    it.each<[string, DatabaseErrorDetail, 'run' | 'deviceId', number | null]>([
      [
        'snapshot-failed',
        { code: 'snapshot-failed', reason: 'storage-full', bytesNeeded: 10 },
        'run',
        10,
      ],
      [
        'migration-failed',
        {
          ...migrationFailedDetail,
          reason: 'storage-full',
          bytesNeeded: 2_500_000,
        } as DatabaseErrorDetail,
        'run',
        2_500_000,
      ],
      [
        'write-failed',
        { code: 'write-failed', step: 'statement', reason: 'storage-full', entity: null },
        'deviceId',
        null,
      ],
    ])(
      'marks %s with storage-full as storageFull and carries the bytes it needs',
      (code, detail, step, bytesNeeded) => {
        const fail = () => {
          throw databaseError(detail);
        };
        if (step === 'run') mockedRun.mockImplementation(fail);
        else mockedEnsureDeviceId.mockImplementation(fail);

        const { status } = startDatabase(deps);

        expect(status).toEqual({
          kind: 'failed',
          reason: code,
          restartRequired: false,
          storageFull: true,
          bytesNeeded,
        });
      },
    );

    it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
      'carries no bytes when the estimate is %p, so no message names it',
      (bytesNeeded) => {
        mockedRun.mockImplementation(() => {
          throw databaseError({ code: 'snapshot-failed', reason: 'storage-full', bytesNeeded });
        });

        expect(startDatabase(deps).status).toMatchObject({
          reason: 'snapshot-failed',
          storageFull: true,
          bytesNeeded: null,
        });
      },
    );

    it('does not mark another write failure as storageFull', () => {
      mockedEnsureDeviceId.mockImplementation(() => {
        throw databaseError({
          code: 'write-failed',
          step: 'commit',
          reason: 'error',
          entity: null,
        });
      });

      expect(startDatabase(deps).status).toMatchObject({
        reason: 'write-failed',
        storageFull: false,
        bytesNeeded: null,
      });
    });
  });

  describe('after a failed ROLLBACK', () => {
    const rollbackError = new Error('rollback');

    it.each<[string, DatabaseErrorDetail, unknown]>([
      [
        'migration-failed, copy kept as rollback-failed',
        { ...migrationFailedDetail, snapshotPath: '/s', snapshotKept: 'rollback-failed' },
        rollbackError,
      ],
      [
        'migration-failed, commit-uncertain with a cleanupError',
        {
          ...migrationFailedDetail,
          step: 'commit',
          snapshotPath: '/s',
          snapshotKept: 'commit-uncertain',
        },
        rollbackError,
      ],
      [
        'migration-failed without a copy (first migration) and a cleanupError',
        migrationFailedDetail,
        rollbackError,
      ],
    ])('requires a restart and closes the connection: %s', (_label, detail, cleanupError) => {
      mockedRun.mockImplementation(() => {
        throw databaseError(detail, cleanupError);
      });

      const started = startDatabase(deps);

      expect(started.status).toMatchObject({
        kind: 'failed',
        reason: 'migration-failed',
        restartRequired: true,
      });
      expect(close).toHaveBeenCalledTimes(1);
      expect(started.connection).toBeNull();
    });

    it('requires a restart after rollback-failed from ensureDeviceId', () => {
      mockedEnsureDeviceId.mockImplementation(() => {
        throw databaseError({ code: 'rollback-failed' }, rollbackError);
      });

      const started = startDatabase(deps);

      expect(started.status).toEqual({
        kind: 'failed',
        reason: 'rollback-failed',
        restartRequired: true,
        storageFull: false,
        bytesNeeded: null,
      });
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('keeps the connection in the result if closing fails too, and reports both errors', () => {
      const closeError = new Error('close');
      close.mockImplementation(() => {
        throw closeError;
      });
      const error = databaseError({ code: 'rollback-failed' }, rollbackError);
      mockedEnsureDeviceId.mockImplementation(() => {
        throw error;
      });

      const started = startDatabase(deps);

      expect(started.status).toMatchObject({ restartRequired: true });
      expect(started.connection).toEqual({ database, close });
      expect(reportError.mock.calls).toEqual([[error], [closeError]]);
    });

    it.each<[string, DatabaseErrorDetail, unknown]>([
      [
        'commit-uncertain without a cleanupError',
        {
          ...migrationFailedDetail,
          step: 'commit',
          snapshotPath: '/s',
          snapshotKept: 'commit-uncertain',
        },
        undefined,
      ],
      [
        'remove-failed, whose cleanupError is the copy removal',
        { ...migrationFailedDetail, snapshotPath: '/s', snapshotKept: 'remove-failed' },
        new Error('remove'),
      ],
      ['migration-failed after a successful ROLLBACK', migrationFailedDetail, undefined],
    ])('needs no restart for %s', (_label, detail, cleanupError) => {
      mockedRun.mockImplementation(() => {
        throw databaseError(detail, cleanupError);
      });

      const started = startDatabase(deps);

      expect(started.status).toMatchObject({ kind: 'failed', restartRequired: false });
      expect(close).not.toHaveBeenCalled();
      expect(started.connection).not.toBeNull();
    });

    it('needs no restart for snapshot-failed with a cleanupError (partial copy left)', () => {
      mockedRun.mockImplementation(() => {
        throw databaseError(
          { code: 'snapshot-failed', reason: 'error' },
          new Error('remove partial'),
        );
      });

      expect(startDatabase(deps).status).toMatchObject({
        reason: 'snapshot-failed',
        restartRequired: false,
      });
    });
  });

  describe('when reportError itself throws (#361)', () => {
    const loggerError = new Error('logger');
    const rollbackFailed = (): DatabaseError =>
      databaseError({ code: 'rollback-failed' }, new Error('rollback'));

    beforeEach(() => {
      reportError.mockImplementation(() => {
        throw loggerError;
      });
    });

    it('still closes the connection after a failed ROLLBACK, before reporting', () => {
      const order: string[] = [];
      close.mockImplementation(() => order.push('close'));
      reportError.mockImplementation(() => {
        order.push('report');
        throw loggerError;
      });
      const error = rollbackFailed();
      mockedEnsureDeviceId.mockImplementation(() => {
        throw error;
      });

      const started = startDatabase(deps);

      expect(started).toEqual({
        status: {
          kind: 'failed',
          reason: 'rollback-failed',
          restartRequired: true,
          storageFull: false,
          bytesNeeded: null,
        },
        connection: null,
        dataFolder: 'ready',
      });
      expect(order).toEqual(['close', 'report']);
      expect(reportError).toHaveBeenCalledWith(error);
    });

    it('returns the connection and reports both errors when closing fails too', () => {
      const closeError = new Error('close');
      close.mockImplementation(() => {
        throw closeError;
      });
      const error = rollbackFailed();
      mockedEnsureDeviceId.mockImplementation(() => {
        throw error;
      });

      const started = startDatabase(deps);

      expect(started.status).toMatchObject({ kind: 'failed', restartRequired: true });
      expect(started.connection).toEqual({ database, close });
      expect(reportError.mock.calls).toEqual([[error], [closeError]]);
    });

    it('returns the open connection when no restart is required', () => {
      const error = databaseError(migrationFailedDetail);
      mockedRun.mockImplementation(() => {
        throw error;
      });

      const started = startDatabase(deps);

      expect(started.status).toEqual({
        kind: 'failed',
        reason: 'migration-failed',
        restartRequired: false,
        storageFull: false,
        bytesNeeded: null,
      });
      expect(started.connection).toEqual({ database, close });
      expect(close).not.toHaveBeenCalled();
      expect(reportError).toHaveBeenCalledWith(error);
    });

    it('fails without a connection when opening fails', () => {
      open.mockImplementation(() => {
        throw new Error('cannot open');
      });

      const started = startDatabase(deps);

      expect(started.status).toMatchObject({ kind: 'failed', reason: 'unexpected' });
      expect(started.connection).toBeNull();
      expect(reportError).toHaveBeenCalledTimes(1);
    });

    it('stays ready when reporting a failed deletion of an old copy throws', () => {
      const newCopyPath = `${SNAPSHOTS_DIRECTORY}/pre-migration-1-2-${NOW}.db`;
      files.addFile(`${DATA_DIRECTORY}/home.db`);
      files.addFile(newCopyPath);
      mockedRun.mockReturnValue(migrationRun({ snapshotPath: newCopyPath }));
      for (const days of [1, 2, 3]) {
        files.addFile(`${SNAPSHOTS_DIRECTORY}/pre-migration-0-1-${NOW - days * 86_400_000}.db`);
      }
      const failingFiles = {
        ...files,
        remove: () => {
          throw new Error('remove');
        },
      };

      const started = startDatabase({ ...deps, files: failingFiles });

      expect(started).toEqual({
        status: {
          kind: 'ready',
          database: migrated,
          deviceId: DEVICE_ID,
          snapshotPath: newCopyPath,
        },
        connection: { database, close },
        dataFolder: 'ready',
      });
      expect(close).not.toHaveBeenCalled();
      expect(reportError).toHaveBeenCalledWith(expect.any(SnapshotRemovalFailedError));
    });
  });
});
