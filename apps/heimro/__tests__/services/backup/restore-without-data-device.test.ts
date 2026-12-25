// The start after a restore without existing data (ADR-0057), as it is wired for the device: real files
// in a temp folder and real SQLite with the app's own migrations (`test-support/node-expo-platform.ts`).
// The copies in `snapshots/` (section 5) and power loss (section 7). Synthetic data only.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import {
  runMigrations,
  setUpConnection,
  systemClock,
  writeRestoreNumber,
  type SyncDatabase,
} from '@nordbrise/home-core';

import { appDataLock } from '../../../services/backup/data-lock';
import { runLeftoverCleanup } from '../../../services/backup/leftover-cleanup';
import type { RestoreRecoveryRunResult } from '../../../services/backup/run-restore-recovery';
import { stagingMayHoldEntries } from '../../../services/backup/staging-entries';
import { heldDatabase } from '../../../services/database/live-database-slot';
import type { DatabaseStartRetryOutcome } from '../../../services/database/retry-database-start';
import {
  expoSqliteError,
  makeFolder,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';

type Platform = typeof import('../../../test-support/node-expo-platform');

/** The container of the tests; the module mocks below read it on every call. */
const mockCurrent: {
  container: NodeContainer | null;
  /** Called with every SQL text of Drizzle before it runs; a test that throws from it fails it. */
  beforeSql: (source: string) => void;
} = { container: null, beforeSql: () => undefined };

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name !== 'StoredFileStat') return actual.requireNativeModule(name);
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
  return {
    ...sqlite,
    openDatabaseSync: (...args: Parameters<typeof sqlite.openDatabaseSync>) => {
      const database = sqlite.openDatabaseSync(...args);
      return {
        ...database,
        prepareSync: (source: string) => {
          mockCurrent.beforeSql(source);
          return database.prepareSync(source);
        },
      };
    },
  };
});
jest.mock('expo-crypto', () => ({ getRandomValues: (array: Uint8Array) => array.fill(7) }));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    expoConfig: { version: '1.4.0' },
    platform: { ios: { buildNumber: '12' } },
  },
}));

// Loaded here, not imported: it loads expo-sqlite, whose mock needs `mockCurrent`.
const { drizzle } =
  jest.requireActual<typeof import('drizzle-orm/expo-sqlite')>('drizzle-orm/expo-sqlite');
const { retryLiveRestoreRecovery, runLiveRestoreRecovery } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-recovery')
>('../../../services/backup/expo-restore-recovery');
const { createExpoLeftoverFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-leftover-files')
>('../../../services/backup/expo-leftover-files');
const { createExpoDatabaseFiles } = jest.requireActual<
  typeof import('../../../services/database/expo-database-files')
>('../../../services/database/expo-database-files');
const { createLiveDatabaseStartRetry, liveRestoreRecoveryNeed, startLiveDatabase } =
  jest.requireActual<typeof import('../../../services/database/live-database')>(
    '../../../services/database/live-database',
  );
const { loadStoredFileStat } = jest.requireActual<
  typeof import('../../../modules/stored-file-stat')
>('../../../modules/stored-file-stat');
const { Directory } =
  jest.requireMock<ReturnType<Platform['createNodeFileSystem']>>('expo-file-system');
const { openDatabaseSync } =
  jest.requireMock<Pick<typeof import('expo-sqlite'), 'openDatabaseSync'>>('expo-sqlite');

const CREATED_AT = 1_798_761_600_000;
const DAY = 86_400_000;
const PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const PHOTO_BYTES = new Uint8Array([1, 2, 3]);
/** More copies than the retention keeps, one of them older than 180 days. */
const COPIES = [1, 2, 3, 4, 200].map(
  (days) => `snapshots/pre-migration-1-2-${CREATED_AT - days * DAY}.db`,
);

/** The app's latest schema version. */
let latest: number;
/**
 * A `home.db` with an entry in `test_entry`: `restored` with the number of a passed restore, `outdated`
 * the same from the app version before the last migration, `old` the data that was missing.
 */
let databases: Readonly<Record<'restored' | 'outdated' | 'old', Uint8Array>>;

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const path = (name: string): string => `${container().documents}/${name}`;
const entries = (): string[] => container().documentEntries();
const entriesIn = (folder: string): string[] =>
  entries().filter((name) => name.startsWith(`${folder}/`));
const topEntries = (): string[] => entries().filter((name) => !name.includes('/'));

function clearDocuments(): void {
  for (const name of topEntries()) removeTree(path(name));
}

/** The process ends: connections close, the latch is free, `globalThis` is new. */
function endProcess(): void {
  container().beforeCall = () => undefined;
  mockCurrent.beforeSql = () => undefined;
  for (const close of [...container().connections]) close();
  container().latchHeld = false;
  globalThis.__nordbriseWalloryLiveDatabase = undefined;
  globalThis.__nordbriseWalloryDataLock = undefined;
  globalThis.__nordbriseHeimroRestoreRecovery = undefined;
  globalThis.__nordbriseHeimroSnapshotKeeping = undefined;
}

/** What a restore without existing data leaves after its number: no `data/` and no marker. */
function arrangeNumbered(database: Uint8Array, copies: readonly string[] = COPIES): void {
  clearDocuments();
  for (const folder of ['snapshots', 'restore-staging', 'restore-staging/files']) {
    makeFolder(path(folder));
  }
  makeFolder(path('restore-staging/files/photo'));
  writeBytes(path('restore-staging/home.db'), database);
  writeBytes(path(`restore-staging/files/${PHOTO}`), PHOTO_BYTES);
  for (const copy of copies) writeBytes(path(copy), PHOTO_BYTES);
}

/** A start of the app: the repair if the names ask for it, else the database. */
async function startApp(): Promise<RestoreRecoveryRunResult | null> {
  if (liveRestoreRecoveryNeed() === 'needed') return runLiveRestoreRecovery(Promise.resolve());
  startLiveDatabase();
  return null;
}

/** "Erneut versuchen" of safe mode. */
const retryStart = (): Promise<DatabaseStartRetryOutcome> =>
  createLiveDatabaseStartRetry(appDataLock())();

/** The held start, which has to be ready. */
function readyStatus() {
  const status = heldDatabase()?.status;
  if (status?.kind !== 'ready') throw new Error('test: the database is not ready');
  return status;
}

const addEntry = (text: string): unknown =>
  readyStatus().database.run(`INSERT INTO test_entry VALUES ('${text}')`);
const readEntries = (): string[] =>
  readyStatus()
    .database.all<{ entry: string }>('SELECT entry FROM test_entry ORDER BY entry')
    .map(({ entry }) => entry);

/** The leftover cleanup of a normal start, over the adapters of the device. */
function cleanUp(): void {
  const errors: unknown[] = [];
  const result = runLeftoverCleanup({
    files: createExpoLeftoverFiles(loadStoredFileStat),
    now: () => Date.now(),
    reportError: (error) => errors.push(error),
    snapshotWritesSettled: () => heldDatabase() !== undefined,
  });
  expect([result, errors]).toEqual(['done', []]);
}

/** SQLite has no storage left for the statements `matches` accepts, `times` times. */
function fillStorage(matches: (source: string) => boolean, times = Number.POSITIVE_INFINITY): void {
  let left = times;
  mockCurrent.beforeSql = (source) => {
    if (!matches(source) || left === 0) return;
    left -= 1;
    throw expoSqliteError(13, 'database or disk is full');
  };
}

const isCopy = (source: string): boolean => source.startsWith('VACUUM INTO');
const isHistoryEntry = (source: string): boolean =>
  source.toLowerCase().startsWith('insert into') && source.includes('schema_migration');

beforeAll(() => {
  makeFolder(path('data'));
  const createDatabase = (entry: string, number: number | null, version?: number): Uint8Array => {
    const client = openDatabaseSync('home.db', undefined, path('data'));
    const database: SyncDatabase = drizzle(client);
    setUpConnection(database);
    const { toVersion } = runMigrations(database, {
      clock: systemClock,
      copyBeforeMigrating: { kind: 'none' },
      ...(version === undefined ? {} : { targetVersion: version }),
    });
    if (toVersion === null) throw new Error('test: no migrations');
    latest = Math.max(latest ?? 0, toVersion);
    database.all('CREATE TABLE test_entry (entry TEXT)');
    database.all(`INSERT INTO test_entry VALUES ('${entry}')`);
    if (number !== null) writeRestoreNumber(database, number);
    client.closeSync();
    const bytes = readBytesOf(path('data/home.db'));
    removeTree(path('data/home.db'));
    return bytes;
  };
  const restored = createDatabase('from the backup', CREATED_AT);
  databases = {
    restored,
    old: createDatabase('old', null),
    outdated: createDatabase('from the backup', CREATED_AT, latest - 1),
  };
});

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  endProcess();
  jest.restoreAllMocks();
});

afterAll(() => container().remove());

describe('the copies in snapshots/ after an update between the number and the start (ADR-0057 §5)', () => {
  /** Every copy of the lost data is there, and `added` more. */
  const expectCopiesKept = (added: number): void => {
    expect(entriesIn('snapshots')).toEqual(expect.arrayContaining(COPIES));
    expect(entriesIn('snapshots')).toHaveLength(COPIES.length + added);
  };

  beforeEach(() => arrangeNumbered(databases.outdated));

  it('deletes none in the start that finishes the restore and migrates', async () => {
    expect((await startApp())?.status).toBe('restored');

    expect(readyStatus().snapshotPath).toContain(`pre-migration-${latest - 1}-${latest}-`);
    expect(readEntries()).toEqual(['from the backup']);
    expectCopiesKept(1);
  });

  // What an earlier restore left, or a power loss brought back (section 7).
  it.each<[string, () => void]>([
    ['restore.json', () => writeBytes(path('restore.json'), PHOTO_BYTES)],
    ['restore-rollback.json', () => writeBytes(path('restore-rollback.json'), PHOTO_BYTES)],
    ['data.failed/', () => addDataFolder('data.failed')],
    ['data.discard/', () => addDataFolder('data.discard')],
  ])('deletes none for a numbered staging beside %s, without data/', async (_label, arrange) => {
    arrange();

    await startApp();

    expect(readyStatus().snapshotPath).not.toBeNull();
    expect(readEntries()).toEqual(['from the backup']);
    expectCopiesKept(1);
  });

  function addDataFolder(folder: string): void {
    makeFolder(path(folder));
    writeBytes(path(`${folder}/home.db`), databases.old);
  }

  it('prunes as always at the next migration', async () => {
    await startApp();
    endProcess();
    // The next update, by an outdated database at the same place.
    removeTree(path('data'));
    makeFolder(path('data'));
    writeBytes(path('data/home.db'), databases.outdated);

    expect(await startApp()).toBeNull();

    expect(readyStatus().snapshotPath).not.toBeNull();
    expect(entriesIn('snapshots')).toHaveLength(3);
  });

  it.each([
    ['the copy', isCopy, 'snapshot-failed', 1],
    ['the migration', isHistoryEntry, 'migration-failed', 1],
    ['the copy', isCopy, 'snapshot-failed', 3],
    ['the migration', isHistoryEntry, 'migration-failed', 3],
  ])(
    'deletes none if %s fails on full storage and "Erneut versuchen" then works (%#)',
    async (_label, matches, reason, failures) => {
      fillStorage(matches, failures);

      expect((await startApp())?.started.status).toMatchObject({ reason, storageFull: true });
      expectCopiesKept(0);
      for (let failure = 1; failure < failures; failure += 1) {
        expect(await retryStart()).toMatchObject({ failure: { status: { reason } } });
        expectCopiesKept(0);
      }

      expect(await retryStart()).toEqual({ kind: 'retried', failure: null });
      expect(readEntries()).toEqual(['from the backup']);
      expectCopiesKept(1);
    },
  );

  it('deletes none if the rename landed although it reported a failure', async () => {
    container().beforeCall = (call) => {
      if (call !== 'rename restore-staging data') return;
      container().beforeCall = () => undefined;
      new Directory(path('restore-staging')).rename('data');
      throw new Error('test: EIO');
    };
    fillStorage(isHistoryEntry, 1);

    expect(await startApp()).toMatchObject({ status: 'failed', failure: 'staging-to-data' });
    expect(topEntries()).toEqual(['data', 'snapshots']);
    expect((await retryLiveRestoreRecovery(Promise.resolve())).started?.status).toMatchObject({
      reason: 'migration-failed',
    });
    expect(await retryStart()).toEqual({ kind: 'retried', failure: null });

    expectCopiesKept(1);
  });
});

/** Ends the process as a power loss does right after a write: its entries are still in the log. */
function losePower(): { readonly database: Uint8Array; readonly log: Uint8Array } {
  const written = {
    database: readBytesOf(path('data/home.db')),
    log: readBytesOf(path('data/home.db-wal')),
  };
  expect(written.log.length).toBeGreaterThan(0);
  endProcess();
  for (const name of entriesIn('data').filter((entry) => entry.startsWith('data/home.db'))) {
    removeTree(path(name));
  }
  writeBytes(path('data/home.db'), written.database);
  writeBytes(path('data/home.db-wal'), written.log);
  return written;
}

/** The rename to `data/` never reached the disk. */
const undoRename = (): void => new Directory(path('data')).rename('restore-staging');

/** What the notice of the start about an interrupted restore goes by. */
const mayHoldEntries = (): Promise<boolean> =>
  stagingMayHoldEntries({
    ...createExpoDatabaseFiles(),
    readHeader: async (file) => readBytesOf(file).slice(0, 100),
  });

describe('a power loss after a restore without existing data (ADR-0057 §7)', () => {
  /** The restore is finished and used: an entry and a photo are new, then the power fails. */
  async function useRestored(copies?: readonly string[]) {
    arrangeNumbered(databases.restored, copies);
    expect((await startApp())?.status).toBe('restored');
    addEntry('new entry');
    writeBytes(path('data/files/photo/new.jpg'), PHOTO_BYTES);
    return losePower();
  }

  /** The restored data with everything since is whole in `folder`. */
  function expectWholeIn(folder: string, written: Awaited<ReturnType<typeof useRestored>>): void {
    expect(readBytesOf(path(`${folder}/home.db`))).toEqual(written.database);
    expect(readBytesOf(path(`${folder}/home.db-wal`))).toEqual(written.log);
    expect(entriesIn(folder)).toEqual(
      expect.arrayContaining([`${folder}/files/${PHOTO}`, `${folder}/files/photo/new.jpg`]),
    );
  }

  /** The one folder that was set aside. */
  function asideFolder(): string {
    const [folder = '', ...others] = topEntries().filter((name) => name.startsWith('data.'));
    expect(others).toEqual([]);
    expect(folder).toMatch(/^data\.damaged-[0-9]+$/);
    return folder;
  }

  it('takes the rename back: the start makes it data/ again, with the new entries', async () => {
    for (const copies of [COPIES, []]) {
      await useRestored(copies);
      for (let loss = 0; loss < 3; loss += 1) {
        undoRename();

        expect((await startApp())?.status).toBe('restored');

        expect(readEntries()).toEqual(['from the backup', 'new entry'].concat(added(loss)));
        expect(entriesIn('data')).toContain('data/files/photo/new.jpg');
        expect(topEntries()).toEqual(['data', 'snapshots']);
        expect(entriesIn('snapshots').sort()).toEqual([...copies].sort());
        addEntry(`new entry ${loss}`);
        losePower();
      }
      endProcess();
    }
  });

  const added = (loss: number): string[] =>
    Array.from({ length: loss }, (_unused, index) => `new entry ${index}`);

  it('brings the missing data/ back as well: it opens, and the restored data goes aside', async () => {
    const written = await useRestored();
    undoRename();
    makeFolder(path('data'));
    writeBytes(path('data/home.db'), databases.old);

    expect(await startApp()).toBeNull();
    expect(readEntries()).toEqual(['old']);
    // The notice then says that entries may be missing.
    expect(await mayHoldEntries()).toBe(true);
    expectWholeIn('restore-staging', written);
    cleanUp();

    expectWholeIn(asideFolder(), written);
    expect(entriesIn('snapshots').sort()).toEqual([...COPIES].sort());
    endProcess();
    expect(await startApp()).toBeNull();
    expect(readEntries()).toEqual(['old']);
    expectWholeIn(asideFolder(), written);
  });

  it('touches nothing if the data/ that came back has lost its home.db', async () => {
    const written = await useRestored();
    undoRename();
    makeFolder(path('data'));
    writeBytes(path('data/photo.jpg'), PHOTO_BYTES);
    const before = entries();

    expect(await startApp()).toBeNull();

    expect(heldDatabase()?.status).toMatchObject({ reason: 'data-folder-unexpected' });
    expect(entries()).toEqual(before);
    expectWholeIn('restore-staging', written);
  });

  describe.each<[string, () => void]>([
    ['an empty data/', () => undefined],
    ['a data/ with an empty home.db', () => writeBytes(path('data/home.db'), new Uint8Array(0))],
  ])('and %s comes back', (_label, fill) => {
    it('opens an empty database if snapshots/ is empty too, and deletes nothing', async () => {
      const written = await useRestored([]);
      undoRename();
      makeFolder(path('data'));
      fill();

      expect(await startApp()).toBeNull();

      const tables = readyStatus().database.all(
        "SELECT name FROM sqlite_master WHERE name = 'test_entry'",
      );
      expect(tables).toEqual([]);
      expect(await mayHoldEntries()).toBe(true);
      expectWholeIn('restore-staging', written);
      cleanUp();
      expectWholeIn(asideFolder(), written);

      // The next start stays with it: `data/` has a database now.
      endProcess();
      expect(await startApp()).toBeNull();
      expect(readyStatus().kind).toBe('ready');
      expectWholeIn(asideFolder(), written);
    });

    it('stays closed and touches nothing if snapshots/ has a copy', async () => {
      const written = await useRestored();
      undoRename();
      makeFolder(path('data'));
      fill();
      const before = entries();

      expect(await startApp()).toBeNull();

      expect(heldDatabase()?.status).toMatchObject({ reason: 'data-folder-unexpected' });
      expect(entries()).toEqual(before);
      expectWholeIn('restore-staging', written);
    });
  });
});
