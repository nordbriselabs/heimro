// Every way that writes or ends `<cache>/restore-blocked.json` as it is wired for the device (#388;
// ADR-0052, addendum point 4): R8, the manual backup, the start cleanup and the retry of safe mode,
// over real files and real SQLite in a temp folder. Synthetic data.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { STORAGE_RESERVE_BYTES } from '@nordbrise/home-core';
import { sql } from 'drizzle-orm';
import Constants from 'expo-constants';

import { appDataLock } from '../../../services/backup/data-lock';
import { heldDatabase, releaseDatabase } from '../../../services/database/live-database-slot';
import {
  makeFolder,
  makeLink,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';

type Platform = typeof import('../../../test-support/node-expo-platform');

const mockCurrent: { container: NodeContainer | null } = { container: null };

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
  return platform.createNodeSqlite(mockCurrent.container);
});
jest.mock('expo-crypto', () => ({
  getRandomValues: (array: Uint8Array) => array.fill(0x5a),
}));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1.4.0' } },
}));

const { startLiveDatabase, createLiveDatabaseStartRetry } = jest.requireActual<
  typeof import('../../../services/database/live-database')
>('../../../services/database/live-database');
const { runLiveRestoreSafetyBackup } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-safety-backup')
>('../../../services/backup/expo-restore-safety-backup');
const { createLiveManualBackup } = jest.requireActual<
  typeof import('../../../services/backup/expo-manual-backup')
>('../../../services/backup/expo-manual-backup');
const { markFirstScreenShown, requestStartCleanup } = jest.requireActual<
  typeof import('../../../services/backup/expo-start-cleanup')
>('../../../services/backup/expo-start-cleanup');

const PROPERTY_ID = '01900000-0000-7000-8000-0000000000a1';
const PHOTO_ID = '01900000-0000-7000-8000-0000000000c1';
const PHOTO = `${PHOTO_ID}.jpg`;
const OPEN_HOME = 'open home.db';
const FREE = 9_000_000_000;
const OFFERED = { status: 'folder-fallback-offered', reason: 'unreadable' };
const constants = Constants as unknown as { expoConfig: { version: string } };

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const inDocuments = (path: string): string => `${container().documents}/${path}`;
const notePath = (): string => `${container().caches}/restore-blocked.json`;

/** What the note holds, or null if there is none. */
function note(): unknown {
  if (!container().cacheEntries().includes('restore-blocked.json')) return null;
  return JSON.parse(String.fromCharCode(...readBytesOf(notePath())));
}

/** The names and bytes of the files in `data/`, without SQLite's `-shm`, which holds no data. */
const dataOnDisk = () => {
  const paths = container()
    .documentEntries()
    .filter((path) => path.startsWith('data/') && path !== 'data/home.db-shm');
  return paths
    .filter((path) => !paths.some((other) => other.startsWith(`${path}/`)))
    .map((path) => [path, readBytesOf(inDocuments(path))]);
};

/** Makes `call` fail from now on; null lets everything work again. */
function fail(call: string | null): void {
  const hook = (made: string): void => {
    if (made === call) throw new Error('test: /secret/path');
  };
  container().beforeCall = hook;
  container().beforeHandleCall = hook;
}

function forgetRuntime(): void {
  releaseDatabase();
  for (const close of [...container().connections]) close();
  delete globalThis.__nordbriseHeimroRestoreBlockedLooked;
  delete globalThis.__nordbriseHeimroRestoreBlockedOutlived;
  delete globalThis.__nordbriseHeimroStartCleanup;
}

/** The app is closed and started again while `failing` fails. */
function restart(failing: string | null): void {
  fail(null);
  forgetRuntime();
  fail(failing);
  startLiveDatabase();
}

const runR8 = (signal: { readonly aborted: boolean } = { aborted: false }) =>
  runLiveRestoreSafetyBackup({ signal, onStuck: () => undefined });

/** An R8 that ended because `home.db` could not be opened, and its note. */
async function blockedByOpen(): Promise<void> {
  restart(OPEN_HOME);
  expect(await runR8()).toMatchObject({ unreadable: { kind: 'open' }, restartFirst: true });
  expect(note()).toEqual({ kind: 'open', build: '1.4.0' });
}

/** An R8 that ended because a photo could not be read, and its note. */
async function blockedByPhoto(): Promise<void> {
  restart(`read ${PHOTO}`);
  expect(await runR8()).toMatchObject({
    unreadable: { kind: 'stored-files' },
    restartFirst: true,
  });
  expect(note()).toEqual({ kind: 'stored-files', build: '1.4.0' });
}

const manualBackup = () =>
  createLiveManualBackup({
    signal: { aborted: false },
    onPhase: () => undefined,
    onStuck: () => undefined,
    ask: async (dialog) => dialog.dismissChoice,
  });

function cleanUpAtStart(): Promise<unknown> {
  const run = requestStartCleanup();
  markFirstScreenShown();
  return run;
}

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  container().freeBytes = FREE;
  constants.expoConfig.version = '1.4.0';
  expect(startLiveDatabase().kind).toBe('ready');
  const database = heldDatabase()?.connection?.database;
  database?.all(
    sql`INSERT INTO property (id, name, created_at, updated_at) VALUES (${PROPERTY_ID}, 'Synthetic house', 1, 1)`,
  );
  database?.all(
    sql`INSERT INTO photo (id, property_id, file_path, width_px, height_px, stage, taken_at, created_at, updated_at) VALUES (${PHOTO_ID}, ${PROPERTY_ID}, ${`photo/${PHOTO}`}, 4, 3, 'shell', 1, 1, 1)`,
  );
  makeFolder(inDocuments('data/files'));
  makeFolder(inDocuments('data/files/photo'));
  writeBytes(inDocuments(`data/files/photo/${PHOTO}`), Uint8Array.from([1, 2, 3, 4]));
});

afterEach(() => {
  fail(null);
  forgetRuntime();
  for (const name of container()
    .documentEntries()
    .filter((path) => !path.includes('/'))) {
    removeTree(inDocuments(name));
  }
  for (const name of container()
    .cacheEntries()
    .filter((path) => !path.includes('/'))) {
    removeTree(`${container().caches}/${name}`);
  }
  jest.restoreAllMocks();
});

afterAll(() => container().remove());

describe('R8 and the note of the last one', () => {
  it.each([
    ['home.db cannot be opened', OPEN_HOME],
    ['a photo cannot be read', `read ${PHOTO}`],
  ])('says after a restart that %s again, and leaves data/ as it is', async (_label, failing) => {
    restart(failing);
    const before = dataOnDisk();
    expect(await runR8()).toHaveProperty('restartFirst', true);
    // Trying again without a restart says nothing new.
    expect(await runR8()).toHaveProperty('restartFirst', true);
    expect(dataOnDisk()).toEqual(before);

    restart(failing);
    const afterRestart = dataOnDisk();
    expect(await runR8()).toMatchObject(OFFERED);
    expect(dataOnDisk()).toEqual(afterRestart);
    // Written anew for the next process.
    expect(note()).not.toBeNull();
  });

  it.each<[string, () => Promise<unknown>]>([
    [
      'an R8 without a fault',
      async () => {
        fail(null);
        expect(await runR8()).toHaveProperty('status', 'done');
        removeTree(inDocuments('backups/safety/pending.zip'));
      },
    ],
    ['a cancelled R8', () => runR8({ aborted: true })],
    [
      'an R8 with too little storage',
      async () => {
        // B2 needs more than the reserve, so the storage runs out only later.
        container().beforeHandleCall = (call) => {
          if (call !== `read ${PHOTO}`) return;
          container().freeBytes = STORAGE_RESERVE_BYTES - 1;
          throw new Error('test: EIO');
        };
        expect(await runR8()).toHaveProperty('restartFirst', false);
        container().freeBytes = FREE;
      },
    ],
    [
      'a manual backup',
      async () => {
        fail(null);
        expect(await manualBackup()).toHaveProperty('status', 'created');
      },
    ],
  ])('offers nothing again in the same process after %s in between', async (_label, between) => {
    await blockedByPhoto();
    restart(`read ${PHOTO}`);
    expect(await runR8()).toMatchObject(OFFERED);
    await between();
    fail(`read ${PHOTO}`);

    expect(await runR8()).toMatchObject({ status: 'failed', restartFirst: true });
  });

  it('offers nothing again after a retry of safe mode that opened home.db', async () => {
    await blockedByOpen();
    restart(OPEN_HOME);
    expect(await runR8()).toMatchObject(OFFERED);
    fail(null);
    expect(await createLiveDatabaseStartRetry(appDataLock())()).toEqual({
      kind: 'retried',
      failure: null,
    });
    // The slot of a start that could not open it, without a new process.
    releaseDatabase();
    for (const close of [...container().connections]) close();
    fail(OPEN_HOME);
    startLiveDatabase();

    expect(await runR8()).toMatchObject({ status: 'failed', restartFirst: true });
  });

  it('replaces the note of another kind', async () => {
    await blockedByOpen();
    restart(OPEN_HOME);
    fail('lstat home.db');

    expect(await runR8()).toMatchObject({
      unreadable: { kind: 'file-facts' },
      restartFirst: true,
    });
    expect(note()).toEqual({ kind: 'file-facts', build: '1.4.0' });
  });

  it('replaces the note of another build', async () => {
    await blockedByOpen();
    constants.expoConfig.version = '1.4.1';
    restart(OPEN_HOME);

    expect(await runR8()).toHaveProperty('restartFirst', true);
    expect(note()).toEqual({ kind: 'open', build: '1.4.1' });
  });

  it('promises nothing from a restart if the note cannot be written', async () => {
    restart(OPEN_HOME);
    container().beforeCall = (call) => {
      if (call === OPEN_HOME || call === 'create restore-blocked.json')
        throw new Error('test: EIO');
    };

    expect(await runR8()).toMatchObject({ status: 'failed', restartFirst: false });
    expect(note()).toBeNull();
  });

  it('promises nothing from a restart if the build is unknown', async () => {
    constants.expoConfig.version = 'unknown';
    restart(OPEN_HOME);
    expect(await runR8()).toMatchObject({ status: 'failed', restartFirst: false });
    restart(OPEN_HOME);

    expect(await runR8()).toMatchObject({ status: 'failed', restartFirst: false });
  });

  it('still offers after the restart if the new note cannot be written', async () => {
    await blockedByOpen();
    restart(OPEN_HOME);
    container().beforeCall = (call) => {
      if (call === OPEN_HOME || call === 'create restore-blocked.json')
        throw new Error('test: EIO');
    };

    expect(await runR8()).toMatchObject(OFFERED);
  });

  it.each([
    ['too little', STORAGE_RESERVE_BYTES - 1],
    ['unknown', null],
  ])('deletes the note and writes none with %s free storage', async (_label, freeBytes) => {
    await blockedByOpen();
    restart(OPEN_HOME);
    container().freeBytes = freeBytes;

    expect(await runR8()).toMatchObject({ unreadable: { kind: 'open' }, restartFirst: false });
    expect(note()).toBeNull();
  });

  it('deletes the note and writes none if data/ is a link by then', async () => {
    await blockedByOpen();
    restart(OPEN_HOME);
    const elsewhere = `${container().caches}/elsewhere`;
    makeFolder(elsewhere);
    container().beforeCall = (call) => {
      if (call !== OPEN_HOME) return;
      removeTree(inDocuments('data'));
      makeLink(inDocuments('data'), elsewhere);
      throw new Error('test: EIO');
    };

    expect(await runR8()).toMatchObject({ unreadable: { kind: 'open' }, restartFirst: false });
    expect(note()).toBeNull();
  });

  it('deletes the note and writes none if data/ cannot be looked up', async () => {
    await blockedByOpen();
    restart(OPEN_HOME);
    container().beforeCall = (call) => {
      if (call === OPEN_HOME || call === 'lstat data') throw new Error('test: EIO');
    };

    expect(await runR8()).toHaveProperty('restartFirst', false);
    expect(note()).toBeNull();
  });

  it.each([
    ['done', false],
    ['cancelled', true],
  ])('deletes the note after an R8 that ends %s', async (status, aborted) => {
    await blockedByPhoto();
    restart(null);

    expect((await runR8({ aborted })).status).toBe(status);
    expect(note()).toBeNull();
  });

  it('deletes the note after a failure that says nothing about the data', async () => {
    await blockedByPhoto();
    restart('create backup-work');

    expect(await runR8()).not.toHaveProperty('unreadable');
    expect(note()).toBeNull();
  });

  it('never counts a note it cannot delete', async () => {
    await blockedByOpen();
    restart(OPEN_HOME);
    const failing = [OPEN_HOME, 'unlink restore-blocked.json'];
    container().beforeCall = (call) => {
      if (failing.includes(call)) throw new Error('test: EIO');
    };
    expect(await runR8()).toHaveProperty('restartFirst', false);

    fail(OPEN_HOME);
    expect(await runR8()).toHaveProperty('restartFirst', true);
  });
});

describe('what else ends the note', () => {
  it('a manual backup that read every file, also if it fails after that', async () => {
    await blockedByPhoto();
    restart(null);
    let reads = 0;
    container().beforeHandleCall = (call) => {
      if (!call.startsWith('open ') || !call.endsWith('.zip.partial')) return;
      reads += 1;
      // B7 writes the archive through its first handle, B8 reads it back through the next one.
      if (reads === 2) throw new Error('test: EIO');
    };

    expect(await manualBackup()).toMatchObject({ status: 'failed', failure: { step: 'B8' } });
    expect(note()).toBeNull();
  });

  it('not a manual backup that cannot read a file', async () => {
    await blockedByPhoto();
    restart(`read ${PHOTO}`);

    expect(await manualBackup()).toMatchObject({ status: 'failed' });
    expect(note()).not.toBeNull();
    expect(await runR8()).toMatchObject(OFFERED);
  });

  it('the start cleanup of a start that opened home.db', async () => {
    await blockedByOpen();
    restart(null);

    await cleanUpAtStart();

    expect(note()).toBeNull();
  });

  it('not the start cleanup, if home.db did not open or the note is about stored files', async () => {
    await blockedByOpen();
    restart(OPEN_HOME);
    await cleanUpAtStart();
    expect(note()).toEqual({ kind: 'open', build: '1.4.0' });

    await blockedByPhoto();
    restart(null);
    await cleanUpAtStart();
    expect(note()).toEqual({ kind: 'stored-files', build: '1.4.0' });
  });

  it('a retry of safe mode that opened home.db, after the start cleanup ran', async () => {
    await blockedByOpen();
    restart(OPEN_HOME);
    await cleanUpAtStart();
    const retry = createLiveDatabaseStartRetry(appDataLock());
    await retry();
    expect(note()).not.toBeNull();

    fail(null);
    expect(await retry()).toEqual({ kind: 'retried', failure: null });

    expect(note()).toBeNull();
  });
});
