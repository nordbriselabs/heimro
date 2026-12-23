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
/** Stored in each database file, so a test sees which one is open. */
const VERSION_OF = { old: 1, restored: 2 } as const;

/** A migrated `home.db` per data set, as the app's own start creates it. */
let databases: Readonly<Record<keyof typeof VERSION_OF, Uint8Array>>;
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

/** The held connection's own database, through SQL. */
function heldVersion(): unknown {
  const status = heldDatabase()?.status;
  if (status?.kind !== 'ready') return null;
  return status.database.all<{ user_version: number }>('PRAGMA user_version')[0]?.user_version;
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
}

function clearDocuments(): void {
  for (const name of entries().filter((entry) => !entry.includes('/'))) removeTree(path(name));
}

/**
 * Old data in `oldData`, restored data in `restore-staging/`, and the marker: between R11's renames,
 * or with `data` before them.
 */
function arrangeInterruptedRestore(
  newPhotoSize = PHOTO_BYTES.length,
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
  writeBytes(path(`${oldData}/home.db`), databases.old);
  writeBytes(path(`${oldData}/files/${OLD_PHOTO}`), PHOTO_BYTES);
  writeBytes(path('restore-staging/home.db'), databases.restored);
  writeBytes(path(`restore-staging/files/${NEW_PHOTO}`), PHOTO_BYTES);
  writeBytes(path('backups/safety/pending.zip'), PHOTO_BYTES);
  writeBytes(
    path('restore.json'),
    encodeRestoreMarker({
      createdAt: 1_798_761_600_000,
      safety: 'zip',
      files: [{ path: NEW_PHOTO, size: newPhotoSize }],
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
  const version = heldVersion();
  const photos = entries().filter((entry) => entry.startsWith('data/files/photo/'));
  if (version === VERSION_OF.old) {
    expect(photos).toEqual([`data/files/${OLD_PHOTO}`]);
    return 'old';
  }
  expect(version).toBe(VERSION_OF.restored);
  expect(photos).toEqual([`data/files/${NEW_PHOTO}`]);
  return 'restored';
}

beforeAll(() => {
  const createDatabase = (version: number): Uint8Array => {
    clearDocuments();
    startLiveDatabase();
    const status = heldDatabase()?.status;
    if (status?.kind !== 'ready') throw new Error('test: the database did not start');
    status.database.run(`PRAGMA user_version = ${version}`);
    endProcess();
    return readBytesOf(path('data/home.db'));
  };
  databases = {
    old: createDatabase(VERSION_OF.old),
    restored: createDatabase(VERSION_OF.restored),
  };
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

describe('the repair with the real adapters', () => {
  it('finishes the restore on one connection and leaves nothing behind', async () => {
    const result = await startApp();

    expect(result?.status).toBe('restored');
    expect(result?.started).toBe(heldDatabase());
    expect(openData()).toBe('restored');
    expect(calls.filter((call) => call === 'open home.db')).toHaveLength(1);
    expect(calls.slice(-2)).toEqual(['release latch', `delete ${GUARD}`]);
    expect([container().connections.size, container().latchHeld]).toEqual([1, false]);
    const top = entries().filter((entry) => !entry.includes('/'));
    expect(top).toEqual(['backups', 'data', 'data.discard', 'snapshots']);
    expect(entries()).toContain('backups/safety/safety.zip');
    expect(warnings).not.toHaveBeenCalled();
  });

  it('puts the old data back if a restored file is missing, and opens it normally', async () => {
    arrangeInterruptedRestore(PHOTO_BYTES.length + 1);

    expect((await startApp())?.status).toBe('undone');

    expect(openData()).toBe('old');
    expect(container().connections.size).toBe(1);
    expect(entries()).not.toContain('data.failed');
  });

  it('opens the old data under the lock and the latch if data/ was never moved (#396)', async () => {
    arrangeInterruptedRestore(undefined, 'data');
    const locked: Record<string, boolean | undefined> = {};
    container().beforeCall = (call) => {
      calls.push(call);
      locked[call] = globalThis.__nordbriseWalloryDataLock?.isBusy();
    };

    expect((await startApp())?.status).toBe('undone');

    expect(openData()).toBe('old');
    expect(calls.filter((call) => call.startsWith('rename data'))).toEqual([]);
    expect(container().connections.size).toBe(1);
    const order = ['delete restore-rollback.json', 'open home.db', 'release latch'];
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
    expect(entries()).not.toContain('backups/safety/pending.zip');
  });

  it('names the kept old data by the clock if the marker is unreadable', async () => {
    // P1 is done and there is no safety backup: the old data must not be left to the cleanup.
    arrangeInterruptedRestore(undefined, 'data');
    removeTree(path('restore-staging'));
    removeTree(path('backups/safety/pending.zip'));
    removeTree(path('restore.json'));
    writeBytes(path('restore.json'), asBytes('{"marker_ver'));
    makeFolder(path('data.discard'));
    jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);

    expect((await startApp())?.status).toBe('restored');

    expect(entries()).toContain('data.damaged-1800000000000');
    expect(entries()).not.toContain('data.discard');
  });

  it('asks for a restart after a reload that left the latch held', async () => {
    container().latchHeld = true;
    const before = entries();

    expect(await startApp()).toMatchObject({ failure: 'latch-held', restartRequired: true });

    expect(entries()).toEqual(before);
    expect(calls).not.toContain('open home.db');
    expect(container().latchHeld).toBe(true);
  });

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

  it('share the memory of a restore that only had restore-check.started left', async () => {
    container().beforeCall = (call) => {
      if (call === 'delete restore-check.started') throw new Error('EIO');
    };
    expect(await startApp()).toMatchObject({ status: 'failed', failure: 'P3' });
    container().beforeCall = () => undefined;

    expect((await retryLiveRestoreRecovery(Promise.resolve())).status).toBe('restored');
    expect(openData()).toBe('restored');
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
    ['a step of the swap', 'rename restore-staging data', 'restoreSwapStepFailed', 'R11-staging'],
    ['the check', 'open home.db', 'open', 'R12'],
  ])('holds only fixed identifiers when %s fails', async (_label, call, code, step) => {
    failOn(call);

    await startApp();

    expect(warnings).toHaveBeenCalledWith('Start repair reported', { name: 'Error', code, step });
    expect(JSON.stringify(jest.mocked(console.warn).mock.calls)).not.toContain('secret');
  });

  it('maps an error of the database start too', async () => {
    arrangeInterruptedRestore(undefined, 'data');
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
    ['restored', PHOTO_BYTES.length],
    ['rolled back', PHOTO_BYTES.length + 1],
  ])(
    'while the data is %s: the next start opens complete data',
    async (_label, newPhotoSize) => {
      arrangeInterruptedRestore(newPhotoSize);
      await startApp();
      const total = calls.length;
      expect(total).toBeGreaterThan(50);
      const opened = new Set<string>();

      for (let end = 0; end < total; end += 1) {
        endProcess();
        arrangeInterruptedRestore(newPhotoSize);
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
      if (newPhotoSize > PHOTO_BYTES.length) expect([...opened]).toEqual(['old']);
      else expect([...opened].sort()).toEqual(['old', 'restored']);
    },
    60_000,
  );
});
