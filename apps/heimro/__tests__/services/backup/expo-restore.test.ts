// The restore as it is wired for the device (#366), over real files and real SQLite in a temp folder
// (`test-support/node-expo-platform.ts`). Only the platform modules are replaced. What each step does
// is in the tests of the steps and in `restore-to-marker-device.test.ts`. Synthetic data.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { sql } from 'drizzle-orm';

import type { RepairResult } from '../../../services/app-start/app-start';
import type { CancelSignal } from '../../../services/backup/backup-service';
import { appDataLock } from '../../../services/backup/data-lock';
import type { LiveRestoreRequest } from '../../../services/backup/expo-restore';
import { raiseInterruptedRestoreNotice } from '../../../services/backup/restore-notice';
import {
  cancelShownRestore,
  onShownRestoreChanged,
  shownRestore,
} from '../../../services/backup/shown-restore';
import { CONNECTION_CALL_TIMEOUT_MS } from '../../../services/backup/stuck-call';
import { markCheckStuck } from '../../../services/backup/stuck-check';
import { onDataAccessRenewed } from '../../../services/data-access/data-access-slot';
import {
  heldDatabase,
  holdDatabase,
  releaseDatabase,
} from '../../../services/database/live-database-slot';
import type { DatabaseStatus } from '../../../services/database/start-database';
import { appFileSaveGuard } from '../../../services/files/file-save-guard';
import { sessionWalCheckpointMisses } from '../../../services/housekeeping/wal-checkpoint-misses';
import { craftBackup, inWalMode } from '../../../test-support/crafted-backup';
import {
  makeFolder,
  makeLink,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';

type Platform = typeof import('../../../test-support/node-expo-platform');

/**
 * The container of the tests, the folder in which opening a database never ends, and every native
 * module of ours that was loaded. The module mocks below read them on every call.
 */
const mockCurrent: {
  container: NodeContainer | null;
  hangsIn: string | null;
  readonly loaded: string[];
} = { container: null, hangsIn: null, loaded: [] };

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
      mockCurrent.loaded.push(name);
      mockCurrent.container.beforeCall(`load ${name}`);
      const native = platform.createNodeNativeModules(mockCurrent.container)(name);
      return { ...(native as object), countJavaScriptRuntimes: () => 1 };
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
    openDatabaseAsync: async (...args: Parameters<typeof sqlite.openDatabaseAsync>) => {
      const folder = args[2] ?? '';
      if (mockCurrent.hangsIn !== null && folder.endsWith(`/${mockCurrent.hangsIn}`)) {
        return new Promise<never>(() => undefined);
      }
      const client = await sqlite.openDatabaseAsync(...args);
      return {
        ...client,
        getAllAsync: async (source: string) => {
          mockCurrent.container?.beforeCall(source);
          return client.getAllAsync(source);
        },
      };
    },
  };
});
jest.mock('expo-crypto', () => ({
  getRandomValues: (array: Uint8Array) => array.fill(0x5a),
}));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1.4.0' } },
}));

const { runLiveRestore, startLiveRestore } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore')
>('../../../services/backup/expo-restore');
/** What importing the wiring, and all it imports, had loaded and opened. */
const afterImport = {
  loaded: [...mockCurrent.loaded],
  connections: mockCurrent.container?.connections.size,
  entries: mockCurrent.container?.documentEntries(),
};

const { File, FileMode, Paths } =
  jest.requireMock<ReturnType<Platform['createNodeFileSystem']>>('expo-file-system');
const { startLiveDatabase } = jest.requireActual<
  typeof import('../../../services/database/live-database')
>('../../../services/database/live-database');
const { liveDataAccess } = jest.requireActual<
  typeof import('../../../services/data-access/live-data-access')
>('../../../services/data-access/live-data-access');
const { createLiveManualBackup, liveNoBackupReason } = jest.requireActual<
  typeof import('../../../services/backup/expo-manual-backup')
>('../../../services/backup/expo-manual-backup');

const PROPERTY_ID = '01900000-0000-7000-8000-0000000000a1';
const PHOTO = 'photo/01900000-0000-7000-8000-0000000000c1.jpg';
const PHOTO_ID = PHOTO.slice('photo/'.length, -'.jpg'.length);
const BACKUP_NAME = 'Synthetic house';
const LIVE_NAME = 'Synthetic house, changed since';
const PICKED = 'picked.zip';
const CHECK_STUCK = { status: 'refused', reason: 'check-stuck' };

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const inDocuments = (path: string): string => `${container().documents}/${path}`;
const bytesOf = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));

/** Live data with a photo, and a backup of it in the cache from before the name was changed. */
function arrange(): void {
  startLiveDatabase();
  const live = heldDatabase()?.connection?.database;
  if (live === undefined) throw new Error('test: no connection');
  live.all(
    sql`INSERT INTO property (id, name, created_at, updated_at) VALUES (${PROPERTY_ID}, ${BACKUP_NAME}, 1, 1)`,
  );
  live.all(
    sql`INSERT INTO photo (id, property_id, file_path, width_px, height_px, stage, taken_at, created_at, updated_at) VALUES (${PHOTO_ID}, ${PROPERTY_ID}, ${PHOTO}, 4, 3, 'shell', 1, 1, 1)`,
  );
  const [row] = live.all<{ version: number }>(
    sql`SELECT max(version) AS version FROM schema_migration`,
  );
  const copy = `${container().root}/copy.db`;
  live.all(sql`VACUUM INTO ${copy}`);
  const backup = craftBackup(
    [
      { name: 'database.sqlite', data: inWalMode(readBytesOf(copy)) },
      { name: `files/${PHOTO}`, data: bytesOf('photo in the backup') },
    ],
    { schemaVersion: row?.version ?? 0 },
  );
  removeTree(copy);
  writeBytes(`${container().caches}/${PICKED}`, backup);
  live.all(sql`UPDATE property SET name = ${LIVE_NAME}`);
  makeFolder(inDocuments('data/files'));
  makeFolder(inDocuments('data/files/photo'));
  writeBytes(inDocuments(`data/files/${PHOTO}`), bytesOf('photo of the live data'));
}

function request(overrides: Partial<LiveRestoreRequest> = {}) {
  return {
    picked: { open: () => new File(Paths.cache, PICKED).open(FileMode.ReadOnly) as never },
    source: 'other' as const,
    signal: new AbortController().signal,
    questions: {
      'no-handle': () => Promise.resolve(false),
      unreadable: () => Promise.resolve(false),
    },
    onWaitingForSave: jest.fn<() => void>(),
    onProgress: () => undefined,
    onCommitting: jest.fn<() => void>(),
    onStuck: jest.fn<() => void>(),
    ...overrides,
  };
}

/** `request` for `startLiveRestore`, which makes the questions once it has the signal of the cancel. */
function startRequest() {
  const { picked, source, questions } = request();
  return { picked, source, questions: () => questions };
}

const backupRequest = () => ({
  signal: { aborted: false },
  onPhase: () => undefined,
  onStuck: jest.fn<() => void>(),
  ask: () => {
    throw new Error('test: no dialog expected');
  },
});

/** Every line the app logged. */
let logged: unknown[][];

/** Runs `action` right before each call of the platform that is one of `calls`. */
function before(calls: readonly string[], action: () => void): void {
  container().beforeCall = (call) => {
    if (calls.includes(call)) action();
  };
}

/** An error of the platform whose every text holds a path. */
function failWithPath(): never {
  throw Object.assign(new Error('EIO at /secret/home.db'), { name: '/secret/home.db' });
}

/** Holds a failed start in place of the open one, with its connection or closed. */
function failStart(
  reason: Extract<DatabaseStatus, { readonly kind: 'failed' }>['reason'],
  keepConnection: boolean,
): void {
  const held = releaseDatabase();
  if (held === undefined) throw new Error('test: no start');
  if (!keepConnection) held.connection?.close();
  holdDatabase({
    status: {
      kind: 'failed',
      reason,
      restartRequired: false,
      storageFull: false,
      bytesNeeded: null,
    },
    connection: keepConnection ? held.connection : null,
    dataFolder: 'ready',
  });
}

/** The property names the screens read. */
function shownNames(): string[] {
  const access = liveDataAccess();
  if (access.kind !== 'ready') throw new Error('test: expected a ready data access');
  return access.repositories.property.list().map(({ name }) => name);
}

beforeEach(() => {
  logged = [];
  for (const method of ['warn', 'error'] as const) {
    jest.spyOn(console, method).mockImplementation((...line: unknown[]) => void logged.push(line));
  }
  arrange();
  mockCurrent.loaded.length = 0;
});

// The process ends: connections close, and nothing in memory is left.
afterEach(() => {
  jest.useRealTimers();
  mockCurrent.hangsIn = null;
  container().beforeCall = () => undefined;
  for (const close of [...container().connections]) close();
  container().latchHeld = false;
  container().excluded.length = 0;
  globalThis.__nordbriseWalloryLiveDatabase = undefined;
  globalThis.__nordbriseWalloryDataLock = undefined;
  globalThis.__nordbriseHeimroDataAccess = undefined;
  globalThis.__nordbriseHeimroFileSaveGuard = undefined;
  globalThis.__nordbriseHeimroRestoreRecovery = undefined;
  globalThis.__nordbriseHeimroStuckCheck = undefined;
  sessionWalCheckpointMisses.reset();
  for (const name of container().documentEntries()) {
    if (!name.includes('/')) removeTree(inDocuments(name));
  }
  for (const name of container().cacheEntries()) removeTree(`${container().caches}/${name}`);
  jest.restoreAllMocks();
});

afterAll(() => container().remove());

describe('loading', () => {
  it('opens nothing and loads no native module when the file is imported', () => {
    expect(afterImport).toEqual({ loaded: [], connections: 0, entries: [] });
  });

  it('loads none either if the database slot refuses the restore', async () => {
    failStart('restore-recovery-failed', false);

    const { outcome } = await runLiveRestore(request());

    expect(outcome).toEqual({ status: 'refused', reason: 'restore-recovery-failed' });
    expect(mockCurrent.loaded).toEqual([]);
  });
});

describe('a restore on the device', () => {
  it('restores the picked backup and hands the screens the restored data', async () => {
    const earlier = shownNames();
    sessionWalCheckpointMisses.record('blocked', 1);
    const onProgress = jest.fn<LiveRestoreRequest['onProgress']>();
    const asked = request({ onProgress });

    const { outcome, database } = await runLiveRestore(asked);

    expect(outcome).toMatchObject({ status: 'restored', missingFiles: 0 });
    expect(database).toBe(heldDatabase());
    expect(database?.status.kind).toBe('ready');
    expect([earlier, shownNames()]).toEqual([[LIVE_NAME], [BACKUP_NAME]]);
    expect(readBytesOf(inDocuments(`data/files/${PHOTO}`))).toEqual(bytesOf('photo in the backup'));
    expect(container().documentEntries()).toContain('backups/safety/safety.zip');
    expect(sessionWalCheckpointMisses.read().blocked.count).toBe(0);
    expect([container().connections.size, container().latchHeld]).toEqual([1, false]);
    expect(asked.onCommitting).toHaveBeenCalledTimes(1);
    const [copied, total] = onProgress.mock.calls.at(-1) ?? [];
    expect(copied).toBe(total);
    expect(asked.onStuck).not.toHaveBeenCalled();
    expect(globalThis.__nordbriseWalloryDataLock?.isBusy()).toBe(false);
    expect(logged).toEqual([]);
  });

  // ADR-0039 §3: R9 of another instance could not load the module either, take that for "never
  // loaded", and let the excluded staging become `data/`.
  it('gives R2 and R9 the same BackupExclusion', async () => {
    let atSwap: readonly string[] | null = null;
    container().beforeCall = (call) => {
      const loads = mockCurrent.loaded.filter((name) => name === 'BackupExclusion').length;
      if (call === 'load BackupExclusion' && loads > 1) throw new Error('test: does not load');
      if (call === 'rename restore-staging data') atSwap = [...container().excluded];
    };

    const { outcome } = await runLiveRestore(request());

    expect(outcome.status).toBe('restored');
    expect(atSwap).toEqual([]);
    // R8 asked for the module too, with an instance of its own.
    expect(mockCurrent.loaded.filter((name) => name === 'BackupExclusion')).toHaveLength(2);
  });

  describe('the document copies in <cache>/document-out/ (ADR-0060 §8, guard 8)', () => {
    const COPIES = 'document-out';
    const COPY = `${'1'.repeat(32)}/Heimro-Rechnung.pdf`;

    /** Puts one copy into the folder `at`. */
    function putCopy(at: string): void {
      makeFolder(at);
      makeFolder(`${at}/${'1'.repeat(32)}`);
      writeBytes(`${at}/${COPY}`, bytesOf('copy of a document of the replaced data'));
    }

    it('are deleted while the restore holds the data lock', async () => {
      putCopy(`${container().caches}/${COPIES}`);
      const locked: (boolean | undefined)[] = [];
      container().beforeCall = () => {
        const isThere = container().cacheEntries().includes(`${COPIES}/${COPY}`);
        if (!isThere) locked.push(globalThis.__nordbriseWalloryDataLock?.writesBlocked());
      };

      const { outcome } = await runLiveRestore(request());

      expect(outcome.status).toBe('restored');
      expect(container().cacheEntries()).not.toContain(COPIES);
      expect(locked[0]).toBe(true);
      expect(logged).toEqual([]);
    });

    it('are never deleted through a link, which fails no restore', async () => {
      const elsewhere = `${container().root}/elsewhere`;
      putCopy(elsewhere);
      makeLink(`${container().caches}/${COPIES}`, elsewhere);

      const { outcome } = await runLiveRestore(request());

      expect(outcome.status).toBe('restored');
      expect(shownNames()).toEqual([BACKUP_NAME]);
      expect(readBytesOf(`${elsewhere}/${COPY}`)).toEqual(
        bytesOf('copy of a document of the replaced data'),
      );
      expect(logged).toEqual([
        [
          'Restore step reported',
          {
            name: 'DocumentCopiesCleanupFailedError',
            code: 'documentCopiesCleanupFailed',
            step: 'document-out',
          },
        ],
      ]);
      removeTree(elsewhere);
    });
  });

  it('starts the old data again after an undo, with the normal start of the app', async () => {
    before(['rename data data.previous'], failWithPath);
    sessionWalCheckpointMisses.record('blocked', 1);

    const { outcome, database } = await runLiveRestore(request());

    expect(outcome).toMatchObject({ status: 'undone', check: null });
    expect(database?.status.kind).toBe('ready');
    expect(shownNames()).toEqual([LIVE_NAME]);
    expect(sessionWalCheckpointMisses.read().blocked.count).toBe(1);
  });

  it('goes on if a folder in data/ cannot be listed for the estimate (#397)', async () => {
    let isFirst = true;
    before(['list files'], () => {
      if (!isFirst) return;
      isFirst = false;
      failWithPath();
    });

    expect((await runLiveRestore(request())).outcome.status).toBe('restored');

    expect(logged).toEqual([
      [
        'Restore step reported',
        { name: 'SafetyBackupEstimateIncomplete', code: 'estimate-incomplete', step: 'R1' },
      ],
    ]);
  });

  // R8 closes the connection of such a start to open `data/home.db` anew (ADR-0052).
  it('returns what the slot holds after R8 closed the connection of the start', async () => {
    failStart('connection-setup-failed', true);
    expect(heldDatabase()?.connection).not.toBeNull();
    before(['create backup-work'], failWithPath);

    const { outcome, database } = await runLiveRestore(request());

    expect(outcome).toMatchObject({ status: 'failed', step: 'R8' });
    expect(database).toBe(heldDatabase());
    expect(database).toMatchObject({ status: { kind: 'failed' }, connection: null });
    expect(container().connections.size).toBe(0);
  });
});

describe('a restore started for the screens (#367)', () => {
  afterEach(() => {
    globalThis.__nordbriseHeimroShownRestore = undefined;
    globalThis.__nordbriseHeimroAppStart = undefined;
    globalThis.__nordbriseHeimroRestoreNotice = undefined;
  });

  /** Leaves an untold result of the start repair behind, as after a database that did not open. */
  const untoldRepair = (repairResult: RepairResult = 'undone') => {
    globalThis.__nordbriseHeimroAppStart = {
      begun: true,
      phase: { kind: 'started' },
      repair: null,
      repairFailure: null,
      repairResult,
      restoreSinceResult: false,
      restartRequired: false,
      listeners: new Set(),
    };
    return globalThis.__nordbriseHeimroAppStart;
  };

  it('is shown from its start until after the screens got the restored data', async () => {
    shownNames();
    const seen: string[] = [];
    let atRenewal: unknown;
    onShownRestoreChanged(() => {
      const shown = shownRestore();
      const next = shown?.kind === 'running' ? shown.step : (shown?.kind ?? 'none');
      if (seen.at(-1) !== next) seen.push(next);
    });
    onDataAccessRenewed(() => (atRenewal = shownRestore()));

    const result = await startLiveRestore(startRequest(), {});

    expect(result?.outcome.status).toBe('restored');
    // The copy of a small file ends with its first chunk.
    expect(seen).toEqual(['starting', 'copying', 'checking', 'swapping', 'ended']);
    expect(atRenewal).toMatchObject({ kind: 'running', step: 'swapping', canCancel: false });
    expect(shownRestore()).toMatchObject({ kind: 'ended', result, withoutData: false });
    expect(shownNames()).toEqual([BACKUP_NAME]);
  });

  it.each<[string, readonly string[], string | null]>([
    ['restored', [], null],
    ['restored, but the marker stays', ['unlink restore.json'], null],
    // The data are the ones that result speaks of.
    ['undone', ['rename data data.previous'], 'undone'],
    ['failed before the marker', ['create restore.json.partial'], 'undone'],
  ])(
    'drops an untold result of the start repair only once its data is replaced: %s',
    async (_label, failing, left) => {
      const appStart = untoldRepair();
      if (failing.length > 0) before(failing, failWithPath);

      const result = await startLiveRestore(startRequest(), {});

      const { outcome } = result ?? {};
      const isFinal = outcome !== undefined && 'restored' in outcome && outcome.restored;
      expect(outcome?.status === 'restored' || isFinal).toBe(left === null);
      expect(appStart.repairResult).toBe(left);
    },
  );

  // The user would take it for the backup just picked, and might delete that file.
  it.each<[string, readonly string[]]>([
    ['undone', ['rename data data.previous']],
    ['failed', ['create restore.json.partial']],
  ])('drops an untold "restored" of an earlier backup also if it ends %s', async (end, failing) => {
    const appStart = untoldRepair('restored');
    before(failing, failWithPath);

    const result = await startLiveRestore(startRequest(), {});

    expect(result?.outcome.status).toBe(end);
    expect(appStart.repairResult).toBeNull();
  });

  it.each([
    ['unchanged', [], null],
    ['entries-aside', [], 'earlier-entries-aside'],
    ['unclear', [], 'earlier-entries-aside'],
    ['unchanged', ['rename data data.previous'], 'unchanged'],
    ['entries-aside', ['rename data data.previous'], 'entries-aside'],
    ['unclear', ['rename data data.previous'], 'unclear'],
  ] as const)(
    'keeps the waiting notice "%s" true, with failing steps %j',
    async (notice, failing, left) => {
      raiseInterruptedRestoreNotice(notice);
      if (failing.length > 0) before(failing, failWithPath);

      await startLiveRestore(startRequest(), {});

      expect(globalThis.__nordbriseHeimroRestoreNotice?.pending).toBe(left);
    },
  );

  it('ends without any change if the user cancels while it waits for the data lock (#512)', async () => {
    let release: () => void = () => undefined;
    const holder = appDataLock().runExclusive(
      () => new Promise<void>((resolve) => (release = resolve)),
      { blocksWrites: false },
    );
    const entries = container().documentEntries();
    const isSettled = jest.fn();
    const ended = startLiveRestore(startRequest(), {});
    void ended?.then(isSettled);
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 5));
    expect(isSettled).not.toHaveBeenCalled();
    expect(shownRestore()).toMatchObject({ step: 'starting', canCancel: true });

    cancelShownRestore();

    // At once, although the lock is still held.
    expect((await ended)?.outcome).toEqual({ status: 'cancelled' });
    release();
    await holder;
    // Its turn in the queue does nothing any more.
    await appDataLock().runExclusive(async () => undefined, { blocksWrites: false });
    expect(container().documentEntries()).toEqual(entries);
    expect(mockCurrent.loaded).toEqual([]);
    expect(shownNames()).toEqual([LIVE_NAME]);
  });

  // Without it, a dialog with "Trotzdem ersetzen" could still come after "Abbrechen", and the data lock
  // would stay held until it is closed.
  it('gives the second question the signal of its own cancel', async () => {
    failStart('unexpected', false);
    // R8 finds no database in it, so it offers the folder fallback.
    removeTree(inDocuments('data/home.db'));
    writeBytes(inDocuments('data/home.db'), bytesOf('no database'.repeat(100)));
    const entries = container().documentEntries();
    const signals: CancelSignal[] = [];
    const seen: boolean[] = [];
    const ask = () => {
      seen.push(...signals.map(({ aborted }) => aborted));
      cancelShownRestore();
      seen.push(...signals.map(({ aborted }) => aborted));
      return Promise.resolve(true);
    };
    const questions = (signal: CancelSignal) => {
      signals.push(signal);
      return { 'no-handle': ask, unreadable: ask };
    };

    const result = await startLiveRestore({ ...startRequest(), questions }, {});

    expect(seen).toEqual([false, true]);
    expect(result?.outcome).toEqual({ status: 'cancelled' });
    expect(container().documentEntries()).toEqual(entries);
  });

  it('does not start while the start repair runs behind its notice', () => {
    const appStart = untoldRepair('restored');
    appStart.phase = { kind: 'repairing', noticeDrawn: () => undefined };

    expect(startLiveRestore(startRequest(), {})).toBeNull();

    expect(shownRestore()).toBeNull();
    expect(appStart.repairResult).toBe('restored');
    expect(mockCurrent.loaded).toEqual([]);
  });

  it('ends without a result after a wiring error, and logs only fixed names', async () => {
    const documents = jest.replaceProperty(Paths, 'document', {
      uri: '/secret/no-file-uri',
    } as never);

    expect(await startLiveRestore(startRequest(), {})).toBeNull();

    documents.restore();
    expect(shownRestore()).toMatchObject({ kind: 'ended', result: null });
    expect(logged).toEqual([
      [
        'Restore step reported',
        { name: 'RestoreStepUnexpectedError', code: 'restoreStepUnexpected', step: 'start' },
      ],
    ]);
    expect(shownNames()).toEqual([LIVE_NAME]);
  });
});

describe('the development log', () => {
  it.each([
    ['R0', ['unlink restore-check.started']],
    ['R2', ['create restore-staging']],
    ['R8: the working folder', ['create backup-work']],
    ['R8: the rename', ['rename pending.zip.partial pending.zip']],
    ['R9', ['create restore.json.partial']],
    ['R11', ['rename data data.previous']],
    ['R12', ['PRAGMA quick_check']],
    ['the start after an undo', ['rename data data.previous', 'open home.db']],
    ['the latch', ['rename data data.previous', 'release latch']],
  ])('holds only fixed names, whatever a failure carries: %s', async (_step, calls) => {
    writeBytes(inDocuments('restore-check.started'), new Uint8Array(0));
    let hasFailed = false;
    // The first call fails; the ones after it fail only once it did.
    container().beforeCall = (call) => {
      if (!calls.includes(call) || (call !== calls[0] && !hasFailed)) return;
      hasFailed = true;
      failWithPath();
    };

    const { outcome } = await runLiveRestore(request());

    expect(hasFailed).toBe(true);
    expect(outcome.status).not.toBe('restored');
    expect(logged.length).toBeGreaterThan(0);
    expect(JSON.stringify(logged)).not.toContain('secret');
    expect(new Set(logged.map(([title]) => title))).toEqual(new Set(['Restore step reported']));
  });
});

describe('a backup or restore that hangs for good', () => {
  /** Lets `running` get to the call that hangs, then waits until the app gives up on it. */
  const hang = (): Promise<void> => jest.advanceTimersByTimeAsync(CONNECTION_CALL_TIMEOUT_MS);

  /** Nothing starts any more, and the data lock stays held. */
  async function expectAllRefused(): Promise<void> {
    const entries = container().documentEntries();
    expect((await runLiveRestore(request())).outcome).toEqual(CHECK_STUCK);
    expect(liveNoBackupReason()).toBe('check-stuck');
    expect(await createLiveManualBackup(backupRequest())).toEqual({
      status: 'unavailable',
      reason: 'check-stuck',
    });
    expect(container().documentEntries()).toEqual(entries);
    expect(globalThis.__nordbriseWalloryDataLock?.isBusy()).toBe(true);
  }

  it.each([
    ['R4', 'restore-staging', () => undefined],
    ['R8: the check of the copy', 'backup-work', () => undefined],
    ['R8: its own connection', 'data', () => failStart('unexpected', false)],
    ['R12', 'data', () => undefined],
  ])('refuses both after a restore that hangs in %s', async (_step, folder, prepareSlot) => {
    jest.useFakeTimers();
    prepareSlot();
    mockCurrent.hangsIn = folder;
    const running = request();
    const settled = jest.fn();
    void runLiveRestore(running).then(settled, settled);

    await hang();

    expect(running.onStuck).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();
    await expectAllRefused();
  });

  it('tells a manual backup that waits for a restore that hangs', async () => {
    jest.useFakeTimers();
    mockCurrent.hangsIn = 'restore-staging';
    const waiting = backupRequest();
    const settled = jest.fn();
    void runLiveRestore(request()).then(settled, settled);
    // The user left the screen and started a backup, which waits for the lock.
    await jest.advanceTimersByTimeAsync(1);
    void createLiveManualBackup(waiting).then(settled, settled);

    await hang();

    expect(waiting.onStuck).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();
  });

  it('refuses both after a manual backup that hangs, and tells a restore that waits', async () => {
    jest.useFakeTimers();
    mockCurrent.hangsIn = 'backup-work';
    const running = backupRequest();
    const waiting = request();
    const settled = jest.fn();
    void createLiveManualBackup(running).then(settled, settled);
    await jest.advanceTimersByTimeAsync(1);
    void runLiveRestore(waiting).then(settled, settled);

    await hang();

    expect(running.onStuck).toHaveBeenCalledTimes(1);
    expect(waiting.onStuck).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();
    await expectAllRefused();
  });

  // So the text that then asks to close the app has to name the photo as well (#747).
  it('is the reason also while a photo is not saved yet', async () => {
    const endHold = appFileSaveGuard().holdUnsavedPhoto();
    expect((await runLiveRestore(request())).outcome).toEqual({
      status: 'refused',
      reason: 'photo-save-open',
    });

    markCheckStuck();

    expect((await runLiveRestore(request())).outcome).toEqual(CHECK_STUCK);
    endHold();
  });
});
