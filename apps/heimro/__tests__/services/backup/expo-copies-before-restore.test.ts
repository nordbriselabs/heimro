// The copies from before a restore as they are found and packed into support data on the device (ADR-0061
// §1, §3): real files in a temp folder and real SQLite. Every copy is made by the app's own start with its
// own migrations (`test-support/node-expo-platform.ts`). Each row of the table in the ADR, also with a clock
// set back, with two restores in a row and after a power loss. Synthetic data only.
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
  storedRestoreNumberOf,
  systemClock,
  writeRestoreNumber,
  type SyncDatabase,
} from '@nordbrise/home-core';

import type { CopyBeforeRestore } from '../../../services/backup/copies-before-restore';
import { appDataLock } from '../../../services/backup/data-lock';
import { runLeftoverCleanup } from '../../../services/backup/leftover-cleanup';
import { createNobleSha256 } from '../../../services/backup/sha256';
import { markCheckStuck } from '../../../services/backup/stuck-check';
import { SupportDataError, type WrittenSupportData } from '../../../services/backup/support-data';
import { heldDatabase } from '../../../services/database/live-database-slot';
import { parseSnapshotName } from '../../../services/database/paths';
import {
  expoSqliteError,
  makeFolder,
  makeLink,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';
import { entriesOf } from '../../../test-support/zip-entries';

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
const { listLiveCopiesBeforeRestore, liveCopiesBeforeRestore } = jest.requireActual<
  typeof import('../../../services/backup/expo-copies-before-restore')
>('../../../services/backup/expo-copies-before-restore');
const { deleteLiveCopiesBeforeRestore } = jest.requireActual<
  typeof import('../../../services/backup/expo-copies-before-restore-deletion')
>('../../../services/backup/expo-copies-before-restore-deletion');
const { runLiveRestoreRecovery } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-recovery')
>('../../../services/backup/expo-restore-recovery');
const { discardLiveSupportData, writeLiveSupportData } = jest.requireActual<
  typeof import('../../../services/backup/expo-support-data')
>('../../../services/backup/expo-support-data');
const { createExpoLeftoverFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-leftover-files')
>('../../../services/backup/expo-leftover-files');
const { liveRestoreRecoveryNeed, startLiveDatabase } = jest.requireActual<
  typeof import('../../../services/database/live-database')
>('../../../services/database/live-database');
const { loadStoredFileStat } = jest.requireActual<
  typeof import('../../../modules/stored-file-stat')
>('../../../modules/stored-file-stat');
const { Directory } =
  jest.requireMock<ReturnType<Platform['createNodeFileSystem']>>('expo-file-system');
const { openDatabaseSync } =
  jest.requireMock<Pick<typeof import('expo-sqlite'), 'openDatabaseSync'>>('expo-sqlite');

/** A `home.db` without a number, from the app version before the last migration. */
let outdated: Uint8Array;

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const path = (name: string): string => `${container().documents}/${name}`;
const topEntries = (): string[] =>
  container()
    .documentEntries()
    .filter((name) => !name.includes('/'));
const rename = (from: string, to: string): void => new Directory(path(from)).rename(to);

/** The names of the finished copies in `snapshots/` by their time. */
const copies = (): ReadonlyMap<number, string> =>
  new Map(
    container()
      .documentEntries()
      .filter((entry) => entry.startsWith('snapshots/'))
      .map((entry) => entry.slice('snapshots/'.length))
      .flatMap((name) => {
        const parsed = parseSnapshotName(name);
        return parsed === null ? [] : [[parsed.takenAt, name] as const];
      }),
  );

/** The path of the copy taken at `takenAt`. */
function copyAt(takenAt: number): string {
  const name = copies().get(takenAt);
  if (name === undefined) throw new Error('test: no such copy');
  return path(`snapshots/${name}`);
}

/** The number in the copy taken at `takenAt`, or null for none. */
function numberInCopy(takenAt: number): number | null {
  const stored = storedRestoreNumberOf(readBytesOf(copyAt(takenAt)).slice(0, 100));
  return stored?.status === 'number' ? stored.number : null;
}

/** Sets the clock of the device; timers stay real. */
function setClock(now: number): void {
  jest.useFakeTimers({
    now,
    doNotFake: [
      'clearImmediate',
      'clearInterval',
      'clearTimeout',
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'setInterval',
      'setTimeout',
    ],
  });
}

/** The process ends: connections close, the latch is free, `globalThis` is new. */
function endProcess(): void {
  mockCurrent.beforeSql = () => undefined;
  for (const close of [...container().connections]) close();
  container().latchHeld = false;
  globalThis.__nordbriseWalloryLiveDatabase = undefined;
  globalThis.__nordbriseWalloryDataLock = undefined;
  globalThis.__nordbriseHeimroRestoreRecovery = undefined;
  globalThis.__nordbriseHeimroSnapshotKeeping = undefined;
}

/** Runs `work` on the database in `folder`, with no app open. */
function onDatabaseIn(folder: string, work: (database: SyncDatabase) => void): void {
  const client = openDatabaseSync('home.db', undefined, path(folder));
  const database: SyncDatabase = drizzle(client);
  setUpConnection(database);
  work(database);
  client.closeSync();
}

/** Puts data into the new `folder` that the next start has to migrate, with a restore's `number`. */
function putOutdatedData(folder: string, number: number | null): void {
  makeFolder(path(folder));
  writeBytes(path(`${folder}/home.db`), outdated);
  if (number !== null) onDatabaseIn(folder, (database) => writeRestoreNumber(database, number));
}

const addEntry = (text: string): void =>
  onDatabaseIn('data', (database) => database.all(`INSERT INTO test_entry VALUES ('${text}')`));

/** A start of the app at `now`: the repair if the names ask for it, else the database. */
async function startApp(now: number): Promise<void> {
  setClock(now);
  if (liveRestoreRecoveryNeed() === 'needed') await runLiveRestoreRecovery(Promise.resolve());
  else startLiveDatabase();
}

/** The leftover cleanup of a start, which sets the other data folders aside. */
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

/** A passed restore with `number` over `data/`, then an update: its start takes a copy at `updatedAt`. */
async function restoreAndUpdate(number: number, updatedAt: number): Promise<void> {
  endProcess();
  if (topEntries().includes('data')) rename('data', 'data.discard');
  putOutdatedData('data', number);
  addEntry(`entry after restore ${number}`);
  await startApp(updatedAt);
  cleanUp();
  expect(numberInCopy(updatedAt)).toBe(number);
}

/** The one data folder set aside. */
function folderAside(): string {
  const [folder = '', ...others] = topEntries().filter((name) => name.startsWith('data.'));
  expect(others).toEqual([]);
  expect(folder).toMatch(/^data[.]damaged-[0-9]+$/);
  return folder;
}

/**
 * ADR-0055 §6, case E: a power loss undoes the renames of the last restore, but not the delete of its
 * marker. The next start opens the data from before it.
 */
async function undoLastRestore(now: number): Promise<void> {
  endProcess();
  const before = folderAside();
  rename('data', 'restore-staging');
  rename(before, 'data');
  await startApp(now);
}

/** The times of the copies the app offers, after a check that the look changed nothing. */
async function offered(): Promise<readonly number[]> {
  const before = container().documentEntries();
  const changes = container().changes.length;
  const result = await liveCopiesBeforeRestore();
  expect(container().documentEntries()).toEqual(before);
  expect(container().changes).toHaveLength(changes);
  if (result.status !== 'read') throw new Error('test: expected a list');
  // What the user can share is the same (ADR-0061 §3).
  await expectShared(result.copies.map(({ name }) => name));
  expect(container().documentEntries()).toEqual(before);
  return result.copies.map(({ takenAt }) => takenAt);
}

/** Writes the support data with the copies from before a restore; null if there is nothing to pack. */
async function writeCopies(): Promise<WrittenSupportData | null> {
  try {
    return await writeLiveSupportData('copies-before-restore');
  } catch (error) {
    if (!(error instanceof SupportDataError)) throw error;
    expect(error.detail.code).toBe('support-data-failed');
    expect(container().cacheEntries()).toEqual([]);
    return null;
  }
}

/** Checks that the support data holds exactly the copies `names`, byte for byte, and no data folder. */
async function expectShared(names: readonly string[]): Promise<void> {
  const written = await writeCopies();
  const entries = written === null ? new Map() : entriesOf(readBytesOf(written.path));
  const expected = [...names].sort().map((name) => `snapshots/${name}`);
  expect([...entries.keys()]).toEqual(names.length === 0 ? [] : ['manifest.json', ...expected]);
  for (const name of expected) {
    const original = readBytesOf(path(name));
    const packed: Uint8Array = entries.get(name) ?? new Uint8Array(0);
    expect(packed).toHaveLength(original.length);
    expect(original.every((byte, index) => byte === packed[index])).toBe(true);
  }
}

beforeAll(() => {
  makeFolder(path('data'));
  let latest = 0;
  const create = (targetVersion?: number): void =>
    onDatabaseIn('data', (database) => {
      const { toVersion } = runMigrations(database, {
        clock: systemClock,
        copyBeforeMigrating: { kind: 'none' },
        ...(targetVersion === undefined ? {} : { targetVersion }),
      });
      latest = Math.max(latest, toVersion ?? 0);
      database.all('CREATE TABLE test_entry (entry TEXT)');
    });
  create();
  removeTree(path('data/home.db'));
  create(latest - 1);
  outdated = readBytesOf(path('data/home.db'));
});

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  for (const name of topEntries()) removeTree(path(name));
  if (container().cacheEntries().includes('support')) removeTree(`${container().caches}/support`);
});

afterEach(() => {
  container().beforeCall = () => undefined;
  delete globalThis.__nordbriseHeimroStuckCheck;
  endProcess();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

afterAll(() => container().remove());

describe('data that was never restored', () => {
  it('has no copy from before a restore', async () => {
    putOutdatedData('data', null);
    await startApp(100);

    expect(heldDatabase()?.status.kind).toBe('ready');
    expect(numberInCopy(100)).toBeNull();
    expect(await offered()).toEqual([]);
  });
});

describe('after a restore', () => {
  beforeEach(async () => {
    putOutdatedData('data', null);
    await startApp(100);
    await restoreAndUpdate(2000, 2100);
  });

  it('offers the copy of the data from before it, never the one of the open data', async () => {
    expect([...copies().keys()].sort()).toEqual([100, 2100]);

    expect(await liveCopiesBeforeRestore()).toEqual({
      status: 'read',
      copies: [
        {
          name: copies().get(100),
          takenAt: 100,
          sizeInBytes: readBytesOf(copyAt(100)).length,
          modifiedAt: 0,
        },
      ],
    });
  });

  it('offers the copy of the open data never, also if the clock was set back before the update', async () => {
    endProcess();
    removeTree(path('data'));
    putOutdatedData('data', 2000);
    await startApp(50);

    expect(numberInCopy(50)).toBe(2000);
    expect(await offered()).toEqual([100]);
  });

  it('offers nothing in safe mode, and afterwards never the copy the failed migration kept', async () => {
    endProcess();
    removeTree(path('data'));
    putOutdatedData('data', 2000);
    mockCurrent.beforeSql = (source) => {
      if (source.toUpperCase() !== 'COMMIT') return;
      throw expoSqliteError(10, 'disk I/O error');
    };
    await startApp(2200);
    expect(heldDatabase()?.status).toMatchObject({ reason: 'migration-failed' });
    expect(numberInCopy(2200)).toBe(2000);
    expect(await offered()).toEqual([]);

    endProcess();
    // The next update keeps three copies, and the one from 100 is too old for that.
    writeBytes(path('snapshots/pre-migration-1-2-2250.db'), readBytesOf(copyAt(100)));
    await startApp(2300);

    expect(heldDatabase()?.status.kind).toBe('ready');
    expect(numberInCopy(2200)).toBe(2000);
    expect([...copies().keys()].sort()).toEqual([2200, 2250, 2300]);
    expect(await offered()).toEqual([2250]);
  });

  it('offers nothing if the data folder looks unexpected', async () => {
    endProcess();
    removeTree(path('data'));
    await startApp(2200);

    expect(heldDatabase()?.status).toMatchObject({ reason: 'data-folder-unexpected' });
    expect(await offered()).toEqual([]);
  });

  it('says that snapshots/ cannot be listed', async () => {
    container().beforeCall = (call) => {
      if (call === 'list snapshots') throw new Error('EACCES');
    };

    expect(await liveCopiesBeforeRestore()).toEqual({ status: 'unreadable' });
    container().beforeCall = () => undefined;
  });

  it('reads again for the screen if another start takes the slot during the read', async () => {
    const shown = await liveCopiesBeforeRestore();
    let reads = 0;
    let isSwitched = false;
    container().beforeCall = (call) => {
      if (call === 'list snapshots') reads += 1;
      const held = heldDatabase();
      if (isSwitched || held === undefined || !call.startsWith('lstat pre-migration-')) return;
      isSwitched = true;
      globalThis.__nordbriseWalloryLiveDatabase = { ...held };
    };
    expect(await liveCopiesBeforeRestore()).toEqual({ status: 'read', copies: [] });

    reads = 0;
    isSwitched = false;
    expect(await listLiveCopiesBeforeRestore()).toEqual(shown);
    expect(reads).toBe(2);
  });

  it('leaves out a link, a folder, a `.partial` and a cut copy', async () => {
    const bytes = readBytesOf(copyAt(100));
    const name = (takenAt: number): string => path(`snapshots/pre-migration-1-2-${takenAt}.db`);
    makeLink(name(1), copyAt(100));
    makeFolder(name(2));
    writeBytes(`${name(3)}.partial`, bytes);
    writeBytes(name(4), bytes.slice(0, 99));
    writeBytes(name(5), new Uint8Array(0));
    writeBytes(name(6), bytes.slice(0, 100));

    expect(await offered()).toEqual([100, 6]);
    // The link, the folder and the two cut copies; not the `.partial` and the copy of the open data.
    expect((await writeCopies())?.missing).toEqual({
      databaseFiles: 4,
      walFiles: 0,
      storedFiles: 0,
      folders: 0,
    });
  });

  it('writes support data for these copies that says so, and deletes it again (ADR-0061 §3)', async () => {
    const written = await writeCopies();
    if (written === null) throw new Error('test: expected a file');
    const manifest = entriesOf(readBytesOf(written.path)).get('manifest.json') ?? [];

    expect(JSON.parse(String.fromCharCode(...manifest))).toMatchObject({
      format: 'nordbrise-home-support-data',
      format_version: 1,
      state: 'copies-before-restore',
      wal_checkpoint: 'truncated',
      missing: { database_files: 0, wal_files: 0, stored_files: 0, folders: 0 },
    });
    expect(container().cacheEntries()).toHaveLength(3);

    await discardLiveSupportData();
    expect(container().cacheEntries()).toEqual([]);
  });

  it('says that nothing was found only if no copy is missing', async () => {
    removeTree(copyAt(100));
    await expect(writeLiveSupportData('copies-before-restore')).rejects.toMatchObject({
      detail: { reason: 'nothing-found' },
    });

    writeBytes(path('snapshots/pre-migration-1-2-4.db'), new Uint8Array(99));
    await expect(writeLiveSupportData('copies-before-restore')).rejects.toMatchObject({
      detail: { reason: 'error' },
    });
  });
});

describe('the delete (ADR-0061 §2)', () => {
  const DONE = { status: 'done', remains: 'nothing' };
  const KEPT = { status: 'done', remains: 'copies' };
  const RELOAD = { status: 'reload' };

  async function shownNow(): Promise<readonly CopyBeforeRestore[]> {
    const list = await liveCopiesBeforeRestore();
    if (list.status !== 'read') throw new Error('test: expected a list');
    return list.copies;
  }

  const remove = (shown: readonly CopyBeforeRestore[], signal = { aborted: false }) =>
    deleteLiveCopiesBeforeRestore({ shown, signal });

  /** Every entry with a hash of its bytes, but the copies taken at `without`. */
  function everythingBut(without: readonly number[]): ReadonlyMap<string, string> {
    const hashOf = (bytes: Uint8Array): string => {
      const hash = createNobleSha256();
      hash.update(bytes);
      return hash.digestHex();
    };
    const left = without.map((takenAt) => `snapshots/${copies().get(takenAt) ?? ''}`);
    return new Map(
      container()
        .documentEntries()
        .filter((entry) => !left.includes(entry))
        .map((entry) => {
          const isFile = loadStoredFileStat().lstat(path(entry))?.type === 'file';
          return [entry, isFile ? hashOf(readBytesOf(path(entry))) : ''] as const;
        }),
    );
  }

  /** Holds the app's data lock until the returned function is called. */
  function holdLock(): () => Promise<void> {
    let release: () => void = () => undefined;
    const held = appDataLock().runExclusive(
      () => new Promise<void>((resolve) => (release = resolve)),
      { blocksWrites: false },
    );
    return () => {
      release();
      return held;
    };
  }

  const turn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  /** Three copies from before the restore, next to the app's own and everything unclear. */
  beforeEach(async () => {
    putOutdatedData('data', null);
    await startApp(100);
    await restoreAndUpdate(2000, 2100);
    const old = readBytesOf(copyAt(100));
    const name = (takenAt: number): string => path(`snapshots/pre-migration-1-2-${takenAt}.db`);
    writeBytes(name(101), old);
    writeBytes(name(102), old);
    makeLink(name(1), copyAt(100));
    makeFolder(name(2));
    writeBytes(`${name(3)}.partial`, old);
    writeBytes(name(4), old.slice(0, 99));
  });

  it('removes exactly the copies shown', async () => {
    const rest = everythingBut([100, 101, 102]);

    await expect(remove(await shownNow())).resolves.toEqual(DONE);

    expect(everythingBut([])).toEqual(rest);
    expect(await offered()).toEqual([]);
  });

  it.each([1, 2, 3])(
    'goes on where the app ended after %i files, and a later update takes its copy and prunes',
    async (deletedBefore) => {
      // Also the bytes of the copies that are still to go.
      const rest = everythingBut([102, 101, 100].slice(0, deletedBefore));
      const shown = await shownNow();
      let unlinked = 0;
      let isRunning = true;
      container().beforeCall = (call) => {
        if (call.startsWith('unlink ')) unlinked += 1;
        if (unlinked > deletedBefore) isRunning = false;
        // After the last file the app ends before it looks whether all are gone.
        if (unlinked === 3 && call.startsWith('lstat ')) isRunning = false;
        if (!isRunning) throw new Error('test: the app ended');
      };
      await expect(remove(shown)).resolves.toEqual(KEPT);
      expect(isRunning).toBe(false);
      container().beforeCall = () => undefined;
      const left = [102, 101, 100].slice(deletedBefore);
      expect(everythingBut([])).toEqual(rest);

      endProcess();
      await startApp(2200);
      expect(await offered()).toEqual(left);
      // The end of the process closed the log of the open database.
      const restAfterStart = everythingBut(left);
      if (left.length > 0) await expect(remove(await shownNow())).resolves.toEqual(DONE);
      expect(everythingBut([])).toEqual(restAfterStart);

      for (const now of [2300, 2400, 2500]) {
        endProcess();
        removeTree(path('data'));
        putOutdatedData('data', 2000);
        await startApp(now);
        expect(heldDatabase()?.status.kind).toBe('ready');
        expect(numberInCopy(now)).toBe(2000);
      }
      // The newest three stay, as after every update.
      expect([2100, 2300, 2400, 2500].filter((takenAt) => copies().has(takenAt))).toEqual([
        2300, 2400, 2500,
      ]);
    },
  );

  it('reads the list again under the lock, with the number of the data open then', async () => {
    const shown = await shownNow();
    const release = holdLock();
    const deletion = remove(shown);
    await turn();
    // Now data without a number is open, so the same copies may be the app's own.
    for (const close of [...container().connections]) close();
    globalThis.__nordbriseWalloryLiveDatabase = undefined;
    removeTree(path('data'));
    putOutdatedData('data', null);
    await startApp(2200);
    const before = everythingBut([]);
    await release();

    await expect(deletion).resolves.toEqual(RELOAD);
    expect(everythingBut([])).toEqual(before);
  });

  it('deletes nothing if a data folder with the number of a copy turns up after the list was shown', async () => {
    removeTree(path(folderAside()));
    await restoreAndUpdate(3000, 3100);
    const aside = folderAside();
    const withNumber = readBytesOf(path(`${aside}/home.db`));
    removeTree(path(aside));
    const shown = await shownNow();
    expect(shown.map(({ takenAt }) => takenAt)).toContain(2100);
    makeFolder(path(aside));
    writeBytes(path(`${aside}/home.db`), withNumber);
    const before = everythingBut([]);

    await expect(remove(shown)).resolves.toEqual(RELOAD);

    expect(everythingBut([])).toEqual(before);
    expect(await offered()).not.toContain(2100);
  });

  it('deletes nothing once it was called off, or if a backup or restore hangs', async () => {
    const shown = await shownNow();
    const before = everythingBut([]);
    await expect(remove(shown, { aborted: true })).resolves.toEqual({ status: 'cancelled' });

    const release = holdLock();
    const waiting = remove(shown);
    markCheckStuck();
    await expect(waiting).resolves.toEqual({ status: 'check-stuck' });
    await release();
    await turn();
    expect(everythingBut([])).toEqual(before);
  });
});

describe('a start that finishes a restore without existing data after an update (ADR-0057 §5)', () => {
  it('takes a copy that is never offered, next to the ones of the lost data', async () => {
    putOutdatedData('data', null);
    await startApp(100);
    endProcess();
    removeTree(path('data'));
    putOutdatedData('restore-staging', 2000);

    await startApp(2100);

    expect(heldDatabase()?.status.kind).toBe('ready');
    expect(numberInCopy(2100)).toBe(2000);
    expect(await offered()).toEqual([100]);
  });
});

describe('two restores in a row', () => {
  it('offers the copy with the earlier number once the folder set aside is deleted', async () => {
    putOutdatedData('data', null);
    await startApp(100);
    await restoreAndUpdate(2000, 2100);
    removeTree(path(folderAside()));
    await restoreAndUpdate(3000, 3100);
    expect([...copies().keys()].sort()).toEqual([100, 2100, 3100]);

    expect(await offered()).toEqual([100]);

    removeTree(path(folderAside()));
    expect(await offered()).toEqual([2100, 100]);
  });

  it('never offers the copy with the earlier number if the clock was set back in between', async () => {
    await restoreAndUpdate(2000, 2100);
    await restoreAndUpdate(1000, 1100);

    expect(await offered()).toEqual([]);

    removeTree(path(folderAside()));
    expect(await offered()).toEqual([]);
  });
});

describe('a restore that a power loss took out of the app (ADR-0055 §6, case E)', () => {
  it('leaves copies with a higher number, which are never offered', async () => {
    await restoreAndUpdate(1000, 1100);
    await restoreAndUpdate(2000, 2100);

    await undoLastRestore(2200);

    expect(numberInCopy(2100)).toBe(2000);
    expect(await offered()).toEqual([]);
    cleanUp();
    removeTree(path(folderAside()));
    expect(await offered()).toEqual([]);
  });

  it('with a clock set back in between holds the copy with the newer entries back while its folder is there', async () => {
    await restoreAndUpdate(2000, 2100);
    await restoreAndUpdate(1000, 1100);

    await undoLastRestore(1200);

    // The open data has the higher number, but the copy has the newer entries.
    expect(heldDatabase()?.status.kind).toBe('ready');
    expect(numberInCopy(1100)).toBe(1000);
    expect(topEntries()).toEqual(['data', 'restore-staging', 'snapshots']);
    expect(await offered()).toEqual([]);

    cleanUp();
    expect(folderAside()).toBe('data.damaged-1200');
    expect(await offered()).toEqual([]);

    // Limit 5: nothing on the device tells the copy from an old one any more.
    removeTree(path(folderAside()));
    expect(await offered()).toEqual([1100]);
  });

  it('holds the copy back too if only the log of the folder still has the number', async () => {
    await restoreAndUpdate(2000, 2100);
    await restoreAndUpdate(1000, 1100);
    await undoLastRestore(1200);
    cleanUp();
    const database = path(`${folderAside()}/home.db`);
    const withoutNumber = readBytesOf(database).fill(0, 60, 64).fill(0, 68, 72);
    removeTree(database);
    writeBytes(database, withoutNumber);
    expect(await offered()).toEqual([1100]);

    writeBytes(`${database}-wal`, new Uint8Array([1]));
    expect(await offered()).toEqual([]);

    removeTree(database);
    expect(await offered()).toEqual([]);
  });
});
