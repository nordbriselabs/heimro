// The start repair as it is wired for the device, over real files in a temp folder and real SQLite
// (`test-support/node-expo-platform.ts`). Only the platform modules are replaced. Synthetic data.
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
import { writeRestoreNumber } from '@nordbrise/home-core';

import { encodeRestoreMarker } from '../../../services/backup/restore-marker';
import type { RestoreRecoveryRunResult } from '../../../services/backup/run-restore-recovery';
import { heldDatabase } from '../../../services/database/live-database-slot';
import { guardRecord } from '../../../test-support/fake-guard-file';
import {
  makeFolder,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';

type Platform = typeof import('../../../test-support/node-expo-platform');

/** The container of the tests; the module mocks below read it on every call. */
const mockCurrent: { container: NodeContainer | null } = { container: null };
/** Every native module of ours that was loaded, in order. */
const mockLoaded: string[] = [];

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
      mockCurrent.container.beforeCall(`load ${name}`);
      mockLoaded.push(name);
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
  return platform.createNodeSqlite(mockCurrent.container);
});
jest.mock('expo-crypto', () => ({ getRandomValues: (array: Uint8Array) => array.fill(7) }));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    expoConfig: { version: '1.4.0' },
    platform: { ios: { buildNumber: '12' } },
  },
}));

const { retryLiveRestoreRecovery, runLiveRestoreRecovery } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-recovery')
>('../../../services/backup/expo-restore-recovery');
const { markFirstScreenShown, onInterruptedRestoreNotice, requestStartCleanup } =
  jest.requireActual<typeof import('../../../services/backup/expo-start-cleanup')>(
    '../../../services/backup/expo-start-cleanup',
  );
const { createExpoDatabaseFiles } = jest.requireActual<
  typeof import('../../../services/database/expo-database-files')
>('../../../services/database/expo-database-files');
const { startLiveDatabase } = jest.requireActual<
  typeof import('../../../services/database/live-database')
>('../../../services/database/live-database');
const { restoreRecoveryNeed } = jest.requireActual<
  typeof import('../../../services/database/restore-recovery-need')
>('../../../services/database/restore-recovery-need');

/** What importing the wiring, and all it imports, had loaded. */
const loadedByImport = [...mockLoaded];

const BUILD = '1.4.0+12';
const GUARD = 'restore-recovery.started';
const OLD_PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789aa.jpg';
const NEW_PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const PHOTO_BYTES = new Uint8Array([1, 2, 3]);
const CREATED_AT = 1_798_761_600_000;

/**
 * A migrated `home.db`, as the app's own start creates it and R5 leaves it, and the same with the
 * number that R12 writes once the check has passed (ADR-0055 §1).
 */
let databases: Readonly<Record<'plain' | 'numbered', Uint8Array>>;
/** Every call of the platform in this start. */
let calls: string[];
let warnings: ReturnType<typeof jest.spyOn>;

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const path = (name: string): string => `${container().documents}/${name}`;
const asBytes = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));
const entries = (): string[] => container().documentEntries();
const guardText = (): string | null =>
  entries().includes(GUARD) ? String.fromCharCode(...readBytesOf(path(GUARD))) : null;

/** Whether the held connection's own database has a number, through SQL; null if none is ready. */
function heldIsNumbered(): boolean | null {
  const status = heldDatabase()?.status;
  if (status?.kind !== 'ready') return null;
  const [row] = status.database.all<{ application_id: number }>('PRAGMA application_id');
  return row?.application_id !== 0;
}

/** The status of the held start, which has to be ready. */
function readyStatus() {
  const status = heldDatabase()?.status;
  if (status?.kind !== 'ready') throw new Error('test: the database is not ready');
  return status;
}

/** The process ends: connections close, the latch is free, `globalThis` is new. */
function endProcess(): void {
  container().beforeCall = () => undefined;
  for (const close of [...container().connections]) close();
  container().latchHeld = false;
  newRuntime();
}

/** A JavaScript reload: only `globalThis` is new. */
function newRuntime(): void {
  globalThis.__nordbriseWalloryLiveDatabase = undefined;
  globalThis.__nordbriseWalloryDataLock = undefined;
  globalThis.__nordbriseHeimroRestoreRecovery = undefined;
  globalThis.__nordbriseHeimroStartCleanup = undefined;
  globalThis.__nordbriseHeimroRestoreNotice = undefined;
}

function clearDocuments(): void {
  for (const name of entries().filter((entry) => !entry.includes('/'))) removeTree(path(name));
}

/**
 * Old data in `oldData`, restored data in `restore-staging/`, and the marker: as between R11's
 * renames, or with `data` before them. If the restore `passed`, a power loss has undone the later ones.
 */
function arrangeInterruptedRestore(
  passed = true,
  oldData: 'data.previous' | 'data' = 'data.previous',
): void {
  clearDocuments();
  for (const folder of [
    oldData,
    `${oldData}/files`,
    `${oldData}/files/photo`,
    'snapshots',
    'restore-staging',
    'restore-staging/files',
    'restore-staging/files/photo',
    'backups',
    'backups/safety',
  ]) {
    makeFolder(path(folder));
  }
  writeBytes(path(`${oldData}/home.db`), databases.plain);
  writeBytes(path(`${oldData}/files/${OLD_PHOTO}`), PHOTO_BYTES);
  writeBytes(path('restore-staging/home.db'), databases[passed ? 'numbered' : 'plain']);
  writeBytes(path(`restore-staging/files/${NEW_PHOTO}`), PHOTO_BYTES);
  writeBytes(path('backups/safety/pending.zip'), PHOTO_BYTES);
  writeBytes(
    path('restore.json'),
    encodeRestoreMarker({
      createdAt: CREATED_AT,
      safety: 'zip',
      files: [{ path: NEW_PHOTO, size: PHOTO_BYTES.length }],
      missingFiles: [],
    }),
  );
}

/** A start of the app as #304 will do it. */
async function startApp(): Promise<RestoreRecoveryRunResult | null> {
  const files = createExpoDatabaseFiles();
  const need = restoreRecoveryNeed({ files, reportError: () => undefined });
  if (need === 'needed') return runLiveRestoreRecovery(Promise.resolve());
  startLiveDatabase();
  return null;
}

/** Which complete data set is open in the app, by its database and its photo. */
function openData(): 'old' | 'restored' {
  const photos = entries().filter((entry) => entry.startsWith('data/files/photo/'));
  if (heldIsNumbered() === false) {
    expect(photos).toEqual([`data/files/${OLD_PHOTO}`]);
    return 'old';
  }
  expect(heldIsNumbered()).toBe(true);
  expect(photos).toEqual([`data/files/${NEW_PHOTO}`]);
  return 'restored';
}

beforeAll(() => {
  const createDatabase = (number: number | null): Uint8Array => {
    clearDocuments();
    startLiveDatabase();
    const status = heldDatabase()?.status;
    if (status?.kind !== 'ready') throw new Error('test: the database did not start');
    if (number !== null) writeRestoreNumber(status.database, number);
    endProcess();
    return readBytesOf(path('data/home.db'));
  };
  databases = { plain: createDatabase(null), numbered: createDatabase(CREATED_AT) };
});

beforeEach(() => {
  warnings = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  arrangeInterruptedRestore();
  calls = [];
  mockLoaded.length = 0;
  container().beforeCall = (call) => void calls.push(call);
});

afterEach(() => {
  endProcess();
  jest.restoreAllMocks();
});

afterAll(() => container().remove());

describe('loading the native module', () => {
  it('does not happen when the file is imported, nor on a normal start', async () => {
    expect(loadedByImport).toEqual([]);

    clearDocuments();
    expect(await startApp()).toBeNull();

    expect(heldDatabase()?.status.kind).toBe('ready');
    expect(mockLoaded).toEqual([]);
  });

  it('happens only once the guard file holds the count of this build', async () => {
    let guardAtLoad: string | null | undefined;
    container().beforeCall = (call) => {
      calls.push(call);
      if (call.startsWith('load ')) guardAtLoad ??= guardText();
    };

    await startApp();

    expect(guardAtLoad).toBe(guardRecord(BUILD, 1));
    expect(calls.slice(0, 4)).toEqual([
      `create ${GUARD}`,
      `write ${GUARD}`,
      'load StoredFileStat',
      'acquire latch',
    ]);
  });

  it('does not happen at the limit; "Erneut versuchen" then repairs', async () => {
    writeBytes(path(GUARD), asBytes(guardRecord(BUILD, 3)));
    const before = entries();

    expect(await startApp()).toMatchObject({ failure: 'crash-guard', stoppedByGuard: true });
    expect(mockLoaded).toEqual([]);
    expect(calls).toEqual([]);
    expect(entries()).toEqual(before);

    expect((await retryLiveRestoreRecovery(Promise.resolve())).status).toBe('restored');
    expect(openData()).toBe('restored');
    expect(guardText()).toBeNull();
  });
});

describe('the notice next to a restore-staging/ that cannot be moved (#524)', () => {
  /** The app start with its cleanup; what the notice about an interrupted restore says. */
  async function startAndClean(): Promise<{ status: string | null; told: string[] }> {
    container().beforeCall = (call) => {
      if (call.startsWith('rename restore-staging ')) throw new Error('test: EIO');
    };
    const result = await startApp();
    const told: string[] = [];
    const unsubscribe = onInterruptedRestoreNotice((notice) => void told.push(notice));
    markFirstScreenShown();
    await requestStartCleanup();
    unsubscribe();
    return { status: result?.status ?? null, told };
  }

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    // A staging without a number and without a log next to `data/`.
    arrangeInterruptedRestore(false, 'data');
  });

  it.each([
    ['restored data', 'after a repair', 'numbered', 'repaired', 'unclear'],
    ['restored data', 'at a start without a marker', 'numbered', null, 'unclear'],
    ['data that was never restored', 'at a start without a marker', 'plain', null, 'unchanged'],
  ] as const)('over %s %s is told once', async (_data, _start, database, status, notice) => {
    removeTree(path('data/home.db'));
    writeBytes(path('data/home.db'), databases[database]);
    const marker = readBytesOf(path('restore.json'));
    removeTree(path('restore.json'));
    // The marker of the restore that is open, so the repair has nothing to tell.
    if (status !== null) writeBytes(path('restore-rollback.json'), marker);

    expect(await startAndClean()).toEqual({ status, told: [notice] });

    expect(heldIsNumbered()).toBe(database === 'numbered');
    expect(entries()).toContain('restore-staging/home.db');
    expect(entries().filter((name) => name.startsWith('data.'))).toEqual([]);
    endProcess();
    expect(await startAndClean()).toEqual({ status: null, told: [] });
  });
});

describe('the repair with the real adapters', () => {
  it('finishes the restore by its number, opens it once, and touches no ZIP', async () => {
    const result = await startApp();

    expect(result?.status).toBe('restored');
    expect(result?.started).toBe(heldDatabase());
    expect(openData()).toBe('restored');
    expect(calls.filter((call) => call === 'open home.db')).toHaveLength(1);
    expect(calls.slice(-2)).toEqual(['release latch', `delete ${GUARD}`]);
    expect([container().connections.size, container().latchHeld]).toEqual([1, false]);
    const top = entries().filter((entry) => !entry.includes('/'));
    expect(top).toEqual([
      'backups',
      'data',
      expect.stringMatching(/^data.damaged-[0-9]+$/),
      'snapshots',
    ]);
    expect(entries()).toContain(`${top[2]}/files/${OLD_PHOTO}`);
    expect(entries().filter((entry) => entry.endsWith('.zip'))).toEqual([
      'backups/safety/pending.zip',
    ]);
    expect(warnings).not.toHaveBeenCalled();
  });

  it('puts the old data back without a number, and sets the restored data aside', async () => {
    arrangeInterruptedRestore(false);

    expect(await startApp()).toMatchObject({ status: 'undone', entriesAside: false });

    expect(openData()).toBe('old');
    expect(container().connections.size).toBe(1);
    expect(entries().filter((entry) => entry.endsWith(NEW_PHOTO))).toEqual([
      expect.stringMatching(/^data.damaged-/),
    ]);
  });

  it('opens the old data under the lock and the latch if data/ was never moved (#396)', async () => {
    arrangeInterruptedRestore(false, 'data');
    const locked: Record<string, boolean | undefined> = {};
    container().beforeCall = (call) => {
      calls.push(call);
      locked[call] = globalThis.__nordbriseWalloryDataLock?.isBusy();
    };

    expect((await startApp())?.status).toBe('undone');

    expect(openData()).toBe('old');
    expect(calls.filter((call) => call.startsWith('rename data'))).toEqual([]);
    expect(container().connections.size).toBe(1);
    const order = ['unlink restore.json', 'open home.db', 'release latch'];
    expect(calls.filter((call) => order.includes(call))).toEqual(order);
    expect(locked).toMatchObject({ 'open home.db': true, 'release latch': true });
    expect(globalThis.__nordbriseWalloryDataLock?.isBusy()).toBe(false);
    // The staging is set aside, out of the cleanup's reach.
    const top = entries().filter((entry) => !entry.includes('/'));
    expect(top).toEqual([
      'backups',
      'data',
      expect.stringMatching(/^data.damaged-[0-9]+$/),
      'snapshots',
    ]);
    expect(entries()).toContain(`${top[2]}/files/${NEW_PHOTO}`);
    expect(entries()).toContain('backups/safety/pending.zip');
  });

  it('goes forward with an unreadable marker too, and names the old data by the clock', async () => {
    arrangeInterruptedRestore(true, 'data');
    removeTree(path('restore.json'));
    writeBytes(path('restore.json'), asBytes('{"marker_ver'));
    jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);

    expect((await startApp())?.status).toBe('repaired');

    expect(openData()).toBe('restored');
    expect(entries()).toContain(`data.damaged-1800000000000/files/${OLD_PHOTO}`);
  });

  it('says that entries may be aside if the restored data has a log', async () => {
    arrangeInterruptedRestore(false);
    writeBytes(path('restore-staging/home.db-wal'), PHOTO_BYTES);

    expect(await startApp()).toMatchObject({ status: 'undone', entriesAside: true });
  });

  it('says that entries may be aside if an earlier run set a staging aside unread (#441)', async () => {
    arrangeInterruptedRestore(false);
    removeTree(path('restore-staging'));
    makeFolder(path('data.damaged-1700000000000-unread'));
    writeBytes(path('data.damaged-1700000000000-unread/home.db'), databases.plain);

    expect(await startApp()).toMatchObject({ status: 'undone', entriesAside: true });

    expect(openData()).toBe('old');
    const aside = entries().filter((name) => name.startsWith('data.damaged-'));
    expect(aside).toEqual([
      expect.stringMatching(/^data.damaged-[0-9]+$/),
      expect.stringMatching(/^data.damaged-[0-9]+[/]home.db$/),
    ]);
    expect(readBytesOf(path(aside[1] ?? ''))).toEqual(databases.plain);
  });

  it('opens at "Erneut versuchen" although the native list never reads the names (#441)', async () => {
    arrangeInterruptedRestore(false);
    container().beforeCall = (call) => {
      if (call.startsWith('list ')) throw new Error('EILSEQ');
    };
    const before = entries().filter((name) => name.startsWith('data'));

    expect(await startApp()).toMatchObject({ status: 'failed', failure: 'read-state' });
    expect(entries().filter((name) => name.startsWith('data'))).toEqual(before);

    const retry = await retryLiveRestoreRecovery(Promise.resolve());
    expect(retry).toMatchObject({ status: 'undone', entriesAside: true });
    expect(openData()).toBe('old');
  });

  it('asks for a restart after a reload that left the latch held', async () => {
    container().latchHeld = true;
    const before = entries();

    expect(await startApp()).toMatchObject({ failure: 'latch-held', restartRequired: true });

    expect(entries()).toEqual(before);
    expect(calls).not.toContain('open home.db');
    expect(container().latchHeld).toBe(true);
  });

  // ADR-0052, addendum point 4. The start cleanup may have run already when the user tries again.
  // A finished restore ends every note: it speaks of the data that was replaced (#364).
  it.each([
    ['ends', 'open', 'restored', 'nothing', []],
    ['ends', 'open', 'restored', 'open home.db', []],
    ['ends', 'stored-files', 'restored', 'nothing', []],
    ['ends', 'open', 'undone', 'nothing', []],
    ['keeps', 'open', 'undone', 'open home.db', ['restore-blocked.json']],
    ['keeps', 'stored-files', 'undone', 'nothing', ['restore-blocked.json']],
  ])('%s a note of kind %s after %s if %s fails', async (_label, kind, status, failing, left) => {
    arrangeInterruptedRestore(status === 'restored');
    const back = status === 'restored' ? 'restore-staging' : 'data.previous';
    const note = `${container().caches}/restore-blocked.json`;
    writeBytes(note, asBytes(JSON.stringify({ kind, build: BUILD })));
    // The first run fails and leaves the note alone; the user tries again.
    container().beforeCall = (call) => {
      if (call === `rename ${back} data`) throw new Error('test: EIO');
    };
    expect(await startApp()).toMatchObject({ status: 'failed' });
    expect(container().cacheEntries()).toEqual(['restore-blocked.json']);
    let guardAtDelete: string | null = null;
    container().beforeCall = (call) => {
      if (call === failing) throw new Error('test: EIO');
      if (call === 'unlink restore-blocked.json') guardAtDelete = guardText();
    };

    expect((await retryLiveRestoreRecovery(Promise.resolve())).status).toBe(status);

    expect(container().cacheEntries()).toEqual(left);
    // A native crash in the delete would still be counted.
    expect(guardAtDelete).toBe(left.length === 0 ? guardRecord(BUILD, 1) : null);
    if (left.length > 0) removeTree(note);
  });

  it.each([
    ['restored', true],
    ['old', false],
  ])(
    'opens the right data at every start although the marker cannot be deleted (#430): %s',
    async (data, passed) => {
      arrangeInterruptedRestore(passed);
      const statuses: (string | undefined)[] = [];
      for (let start = 0; start < 4; start += 1) {
        container().beforeCall = (call) => {
          if (call === 'unlink restore.json') throw new Error('test: EPERM');
        };
        statuses.push((await startApp())?.status);

        expect(openData()).toBe(data);
        expect(heldDatabase()?.toleratedMarkers).toEqual(['restore.json']);
        expect(entries()).toContain('restore.json');
        expect([container().connections.size, container().latchHeld]).toEqual([1, false]);
        const { database } = readyStatus();
        // What the user wrote at the starts before is still there.
        if (start === 0) database.run('CREATE TABLE test_entry (start INTEGER)');
        database.run(`INSERT INTO test_entry VALUES (${start})`);
        expect(database.all('SELECT start FROM test_entry')).toHaveLength(start + 1);
        endProcess();
      }
      const first = passed ? 'restored' : 'undone';
      expect(statuses).toEqual([first, 'repaired', 'repaired', 'repaired']);

      await startApp();
      expect(entries()).not.toContain('restore.json');
      expect(heldDatabase()?.toleratedMarkers).toBeUndefined();
      expect(readyStatus().database.all('SELECT start FROM test_entry')).toHaveLength(4);
    },
  );

  it.each([
    ['alone', ['data.previous']],
    ['with the marker', ['data.previous', 'restore.json']],
  ])(
    'opens the restored data at every start although data.previous/ cannot be set aside (#430), %s',
    async (_label, left) => {
      const statuses: (string | undefined)[] = [];
      for (let start = 0; start < 4; start += 1) {
        container().beforeCall = (call) => {
          const isStuck = left.some(
            (name) =>
              call === `delete ${name}` ||
              call === `unlink ${name}` ||
              call.startsWith(`rename ${name} `),
          );
          if (isStuck) throw new Error('test: EPERM');
        };
        statuses.push((await startApp())?.status);

        expect(openData()).toBe('restored');
        expect(heldDatabase()?.toleratedMarkers).toEqual(left);
        expect(entries()).toEqual(expect.arrayContaining(left));
        expect(readBytesOf(path('data.previous/home.db'))).toEqual(databases.plain);
        expect([container().connections.size, container().latchHeld]).toEqual([1, false]);
        const { database } = readyStatus();
        if (start === 0) database.run('CREATE TABLE test_entry (start INTEGER)');
        database.run(`INSERT INTO test_entry VALUES (${start})`);
        expect(database.all('SELECT start FROM test_entry')).toHaveLength(start + 1);
        endProcess();
      }
      expect(statuses).toEqual(['restored', 'repaired', 'repaired', 'repaired']);

      await startApp();
      expect(entries()).not.toContain('data.previous');
      expect(heldDatabase()?.toleratedMarkers).toBeUndefined();
      expect(readyStatus().database.all('SELECT start FROM test_entry')).toHaveLength(4);
      expect(entries().filter((entry) => entry.endsWith(OLD_PHOTO))).toEqual([
        expect.stringMatching(/^data.damaged-/),
      ]);
    },
  );

  it('requests neither the start cleanup nor any lock beyond its own', async () => {
    await startApp();

    expect(globalThis.__nordbriseHeimroStartCleanup).toBeUndefined();
    expect(globalThis.__nordbriseWalloryDataLock?.isBusy()).toBe(false);
  });
});

describe('the two ways to start a run', () => {
  it('share one run', async () => {
    const automatic = runLiveRestoreRecovery(Promise.resolve());
    const requested = retryLiveRestoreRecovery(Promise.resolve());

    expect(await requested).toBe(await automatic);
    expect(calls.filter((call) => call === 'acquire latch')).toHaveLength(1);
  });

  it('wait each for its own notice', async () => {
    writeBytes(path(GUARD), asBytes(guardRecord(BUILD, 3)));
    await startApp();
    let draw: () => void = () => undefined;

    const retry = retryLiveRestoreRecovery(new Promise<void>((resolve) => (draw = resolve)));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual([]);

    draw();
    expect((await retry).status).toBe('restored');
  });

  it('share the memory of what a failed run had done', async () => {
    arrangeInterruptedRestore(false);
    let isUnclear = false;
    container().beforeCall = (call) => {
      // Nobody knows what is there after the failed delete, so the repair cannot go on.
      if (call === 'unlink restore.json') isUnclear = true;
      if (call === 'unlink restore.json' || (isUnclear && call === 'lstat data')) {
        throw new Error('EIO');
      }
    };
    expect(await startApp()).toMatchObject({ status: 'failed', failure: 'delete-marker' });
    container().beforeCall = () => undefined;

    expect((await retryLiveRestoreRecovery(Promise.resolve())).status).toBe('undone');
    expect(openData()).toBe('old');
  });
});

describe('the log', () => {
  /** An error as a driver or the platform may throw it: text and name hold what must not be seen. */
  class ForeignError extends Error {
    override readonly name = '/private/secret/home.db';
  }
  const failOn = (failing: string): void => {
    container().beforeCall = (call) => {
      if (call === failing) throw new ForeignError('INSERT INTO property VALUES (secret)');
    };
  };

  it.each([
    ['a rename', 'rename restore-staging data', 'restoreSwapStepFailed', 'staging-to-data'],
    ['the database start', 'open home.db', 'error', 'database-start'],
  ])('holds only fixed identifiers when %s fails', async (_label, call, code, step) => {
    failOn(call);

    await startApp();

    expect(warnings).toHaveBeenCalledWith('Start repair reported', { name: 'Error', code, step });
    expect(JSON.stringify(jest.mocked(console.warn).mock.calls)).not.toContain('secret');
  });

  it('maps an error of the database start too', async () => {
    arrangeInterruptedRestore(false, 'data');
    removeTree(path('restore-staging'));
    removeTree(path('restore.json'));
    writeBytes(path('restore-check.started'), new Uint8Array());
    failOn('open home.db');

    const result = await startApp();

    expect(result).toMatchObject({ status: 'not-needed', started: { status: { kind: 'failed' } } });
    expect(jest.mocked(console.warn).mock.calls).toEqual([
      ['Start repair reported', { name: 'Error', code: 'error', step: 'database-start' }],
    ]);
  });

  it('is empty in a release build', async () => {
    const scope = globalThis as unknown as { __DEV__: boolean };
    const wasDevelopment = scope.__DEV__;
    scope.__DEV__ = false;
    try {
      failOn('rename restore-staging data');
      expect((await startApp())?.status).toBe('failed');
      expect(warnings).not.toHaveBeenCalled();
    } finally {
      scope.__DEV__ = wasDevelopment;
    }
  });
});

describe('the app ends at any call to the platform', () => {
  it.each([
    ['restored', true],
    ['old', false],
  ])(
    'the next start opens the complete data that has to win: %s',
    async (data, passed) => {
      arrangeInterruptedRestore(passed);
      await startApp();
      const total = calls.length;
      expect(total).toBeGreaterThan(50);
      const opened = new Set<string>();

      for (let end = 0; end < total; end += 1) {
        endProcess();
        arrangeInterruptedRestore(passed);
        let made = 0;
        container().beforeCall = () => {
          made += 1;
          if (made > end) throw new Error('the app has ended');
        };
        await startApp();
        endProcess();

        await startApp();

        opened.add(openData());
        expect(container().connections.size).toBe(1);
        expect(container().latchHeld).toBe(false);
      }
      expect([...opened]).toEqual([data]);
    },
    60_000,
  );
});
