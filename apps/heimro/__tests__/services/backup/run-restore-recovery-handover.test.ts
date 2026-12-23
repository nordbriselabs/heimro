/**
 * The start repair with the app's own database adapter: R12's connection of
 * `createExpoRestoredDatabase` goes through `asOpenedDatabase` into the handover. If setup and
 * handover saw different databases, the start would end as `unexpected`.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  ensureDeviceId,
  runMigrations,
  type DeviceId,
  type MigratedDatabase,
} from '@nordbrise/home-core';

import { createDataLock } from '../../../services/backup/data-lock';
import {
  asOpenedDatabase,
  createExpoRestoredDatabase,
} from '../../../services/backup/expo-restored-database';
import {
  runRestoreRecovery,
  type RestoreRecoveryRunResult,
} from '../../../services/backup/run-restore-recovery';
import { heldDatabase, type SlotScope } from '../../../services/database/live-database-slot';
import { createFakeDatabaseFiles } from '../../../test-support/fake-database-files';
import { createFakeGuardFile } from '../../../test-support/fake-guard-file';
import {
  createFakeRestoreLatchProcess,
  type FakeRestoreLatchProcess,
} from '../../../test-support/fake-restore-latch';
import {
  createFakeSwapFiles,
  DATA,
  dataSetAt,
  DOCUMENT,
  markerFor,
  setUpRestore,
  type FakeSwapFiles,
} from '../../../test-support/fake-restore-swap';

/** The calls of the fake expo-sqlite, and whether closing works. */
interface FakeSqlite {
  readonly calls: string[];
  open: number;
  closes: boolean;
}

jest.mock('expo-sqlite', () => {
  const fake: FakeSqlite = { calls: [], open: 0, closes: true };
  return {
    __fake: fake,
    openDatabaseAsync: async () => {
      fake.calls.push('open');
      fake.open += 1;
      let closed = false;
      return {
        getAllAsync: async () => [{ quick_check: 'ok' }],
        closeSync: () => {
          fake.calls.push('close');
          if (!fake.closes) return;
          closed = true;
          fake.open -= 1;
        },
        isInTransactionSync: () => {
          if (closed) throw new Error('Access to closed resource');
          return false;
        },
      };
    },
  };
});
jest.mock('expo-file-system', () => ({ Paths: { document: { uri: 'file:///var/doc/' } } }));
jest.mock('drizzle-orm/expo-sqlite', () => ({ drizzle: (client: unknown) => ({ client }) }));
jest.mock('@nordbrise/home-core', () => ({
  ...jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core'),
  setUpConnection: jest.fn(),
  runMigrations: jest.fn(),
  ensureDeviceId: jest.fn(),
}));

const sqlite = jest.requireMock<{ __fake: FakeSqlite }>('expo-sqlite').__fake;
const DEVICE_ID = '017f22e2-79b0-7cc3-98c4-dc0c0c07398f' as DeviceId;

let files: FakeSwapFiles;
let latch: FakeRestoreLatchProcess;
let scope: SlotScope;

function run(): Promise<RestoreRecoveryRunResult> {
  return runRestoreRecovery({
    lock: createDataLock(),
    noticeDrawn: Promise.resolve(),
    guardFile: createFakeGuardFile(),
    build: () => '1.4.0',
    loadLatch: () => latch.load(),
    loadRepair: (setUp) => ({
      files,
      database: createExpoRestoredDatabase({ fileStat: files.fileStat, setUp }),
      readMarker: async () => ({ status: 'valid', marker: markerFor('zip') }),
      now: () => 0,
    }),
    asOpenedDatabase,
    databaseStart: {
      files: createFakeDatabaseFiles(),
      syncDeps: { clock: { now: () => new Date(0) }, newId: () => DEVICE_ID },
      reportError: () => undefined,
    },
    startDatabase: () => {
      throw new Error('home.db must not be opened a second time');
    },
    report: () => undefined,
    scope,
  });
}

beforeEach(() => {
  expect(DOCUMENT).toBe('/var/doc');
  sqlite.calls.length = 0;
  sqlite.open = 0;
  sqlite.closes = true;
  jest.mocked(runMigrations).mockImplementation((database) => ({
    fromVersion: 2,
    toVersion: 2,
    appliedVersions: [],
    snapshotPath: null,
    database: database as MigratedDatabase,
  }));
  jest.mocked(ensureDeviceId).mockReset().mockReturnValue(DEVICE_ID);
  files = createFakeSwapFiles();
  setUpRestore(files, { row: 'R11-second' });
  latch = createFakeRestoreLatchProcess();
  scope = {};
});

describe('the connection of R12 in the start repair', () => {
  it('becomes the one ready connection of the app', async () => {
    const result = await run();

    expect(result).toMatchObject({ status: 'restored', started: { status: { kind: 'ready' } } });
    expect(sqlite.calls).toEqual(['open']);
    expect(dataSetAt(files.fileStat, DATA)).toBe('restored');
    expect(latch.held).toBe(false);

    heldDatabase(scope)?.connection?.close();
    expect(sqlite.open).toBe(0);
  });

  it.each([
    ['closes', true],
    ['does not close', false],
  ])('keeps the latch only if it %s after a failed ROLLBACK', async (_label, closes) => {
    sqlite.closes = closes;
    jest.mocked(ensureDeviceId).mockImplementation(() => {
      throw new DatabaseError({ code: 'rollback-failed' });
    });

    const result = await run();

    expect(result).toMatchObject({
      status: 'restored',
      started: { status: { kind: 'failed', reason: 'rollback-failed', restartRequired: true } },
    });
    expect(result.started.connection === null).toBe(closes);
    expect(latch.held).toBe(!closes);
  });
});
