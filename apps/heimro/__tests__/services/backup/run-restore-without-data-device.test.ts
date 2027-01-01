// The running restore without existing data (ADR-0057) as it is wired for the device: real files in a temp
// folder and real SQLite with the app's own migrations (`test-support/node-expo-platform.ts`). The app
// ends, a step fails and the user cancels at every call of the platform, and `backups/` and `snapshots/`
// are compared byte for byte. The start after it is in `restore-without-data-device.test.ts`. Synthetic
// data only.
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
import { sql } from 'drizzle-orm';

import { i18n } from '../../../i18n';
import type { LiveRestoreResult } from '../../../services/backup/expo-restore';
import type { LiveRestoreWithoutDataRequest } from '../../../services/backup/expo-restore-without-data';
import { runLeftoverCleanup } from '../../../services/backup/leftover-cleanup';
import { restoreResultMessage } from '../../../services/backup/restore-result-message';
import { shownRestore } from '../../../services/backup/shown-restore';
import { CONNECTION_CALL_TIMEOUT_MS } from '../../../services/backup/stuck-call';
import { heldDatabase } from '../../../services/database/live-database-slot';
import { craftBackup, inWalMode } from '../../../test-support/crafted-backup';
import {
  makeFolder,
  makeLink,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';
import { storedZip } from '../../../test-support/stored-zip';

type Platform = typeof import('../../../test-support/node-expo-platform');
type NodeClient = ReturnType<ReturnType<Platform['createNodeSqlite']>['openDatabaseSync']>;

/** What the tests change of our native modules; only `BackupExclusion` has it. */
interface NativeModule {
  isExcludedFromBackup(path: string): boolean;
}

/** The container, and what the module mocks below ask on every call. */
const mockCurrent: {
  container: NodeContainer | null;
  /** Runs before every call of the platform; the call fails if it throws. */
  beforeCall: (call: string) => void;
  /** The iOS attribute of `restore-staging/` cannot be cleared. */
  staysExcluded: boolean;
  /** The next open of `restore-staging/home.db` with this number, from 1, never ends. */
  hangsAtOpen: number;
} = {
  container: null,
  beforeCall: () => undefined,
  staysExcluded: false,
  hangsAtOpen: -1,
};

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
      const native = platform.createNodeNativeModules(mockCurrent.container)(name) as NativeModule;
      return {
        ...native,
        countJavaScriptRuntimes: () => 1,
        isExcludedFromBackup: (path: string) => {
          mockCurrent.beforeCall('read attribute');
          return mockCurrent.staysExcluded || native.isExcludedFromBackup(path);
        },
      };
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
  /** `client`, whose statements are calls of the platform too: `sql <folder> <statement>`. */
  const watched = (client: NodeClient, directory = ''): NodeClient => {
    const folder = directory.slice(directory.lastIndexOf('/') + 1);
    const noted = (source: string): string => {
      mockCurrent.beforeCall(`sql ${folder} ${source}`);
      return source;
    };
    return {
      ...client,
      prepareSync: (source) => client.prepareSync(noted(source)),
      runAsync: async (source) => client.runAsync(noted(source)),
      getFirstAsync: async (source) => client.getFirstAsync(noted(source)),
      getAllAsync: async (source) => client.getAllAsync(noted(source)),
    };
  };
  return {
    openDatabaseSync: (...args: Parameters<typeof sqlite.openDatabaseSync>) =>
      watched(sqlite.openDatabaseSync(...args), args[2]),
    openDatabaseAsync: async (...args: Parameters<typeof sqlite.openDatabaseAsync>) => {
      if (args[2]?.endsWith('/restore-staging') === true) mockCurrent.hangsAtOpen -= 1;
      if (mockCurrent.hangsAtOpen === 0) return new Promise<never>(() => undefined);
      return watched(await sqlite.openDatabaseAsync(...args), args[2]);
    },
  };
});
jest.mock('expo-crypto', () => ({
  getRandomValues: (array: Uint8Array) => array.fill(0x5a),
}));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1.4.0' }, platform: { ios: { buildNumber: '12' } } },
}));

const { liveRestoreWithoutDataIsOffered, runLiveRestoreWithoutData, startLiveRestoreWithoutData } =
  jest.requireActual<typeof import('../../../services/backup/expo-restore-without-data')>(
    '../../../services/backup/expo-restore-without-data',
  );
const { runLiveRestore } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore')
>('../../../services/backup/expo-restore');
const { retryLiveRestoreRecovery, runLiveRestoreRecovery } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-recovery')
>('../../../services/backup/expo-restore-recovery');
const { createLiveManualBackup } = jest.requireActual<
  typeof import('../../../services/backup/expo-manual-backup')
>('../../../services/backup/expo-manual-backup');
const { createExpoLeftoverFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-leftover-files')
>('../../../services/backup/expo-leftover-files');
const { liveRestoreRecoveryNeed, startLiveDatabase } = jest.requireActual<
  typeof import('../../../services/database/live-database')
>('../../../services/database/live-database');
const { liveDataAccess } = jest.requireActual<
  typeof import('../../../services/data-access/live-data-access')
>('../../../services/data-access/live-data-access');
const { loadStoredFileStat } = jest.requireActual<
  typeof import('../../../modules/stored-file-stat')
>('../../../modules/stored-file-stat');
const { Directory, File, FileMode, Paths } =
  jest.requireMock<ReturnType<Platform['createNodeFileSystem']>>('expo-file-system');
const { openDatabaseSync } =
  jest.requireMock<ReturnType<Platform['createNodeSqlite']>>('expo-sqlite');

const PROPERTY_ID = '01900000-0000-7000-8000-0000000000a1';
const PHOTO = 'photo/01900000-0000-7000-8000-0000000000c1.jpg';
const PHOTO_ID = PHOTO.slice('photo/'.length, -'.jpg'.length);
const NAME = 'Synthetic house';
const PICKED = 'picked.zip';
const STAGING = 'restore-staging';
const RENAME = `rename ${STAGING} data`;
const CHECKPOINT = `sql ${STAGING} PRAGMA wal_checkpoint(TRUNCATE)`;
const DAMAGED = 'data.damaged-5';
const MANUAL = 'backups/manual/1700000000000';

const bytesOf = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));

/** What is on the device before the restore, besides the lost `data/`. */
const EARLIER: readonly (readonly [string, Uint8Array | null])[] = [
  ['snapshots', null],
  // More copies than the retention keeps, all of them old.
  ...[1, 2, 3, 4, 5].map(
    (at) => [`snapshots/pre-migration-1-2-${at}.db`, bytesOf(`copy ${at}`)] as const,
  ),
  // What the leftover cleanup would delete, rename or judge.
  ['snapshots/pre-migration-1-2-6.db.partial', bytesOf('cut')],
  ['backups', null],
  ['backups/safety', null],
  ['backups/safety/safety.zip', storedZip()],
  ['backups/safety/pending.zip', storedZip({ files: [PHOTO] })],
  ['backups/safety/pending.zip.partial', bytesOf('cut short')],
  ['backups/manual', null],
  [MANUAL, null],
  [`${MANUAL}/Heimro-Backup-2023-11-14.zip`, storedZip()],
  [`${MANUAL}/normal-mode.mark`, bytesOf('')],
  [DAMAGED, null],
  [`${DAMAGED}/home.db`, bytesOf('older data')],
  ['data.damaged-6-unused', null],
  ['data.damaged-7-unread', null],
];

/** The backup the user picks. */
let picked: Uint8Array;
let logged: unknown[][];

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const inDocuments = (path: string): string => `${container().documents}/${path}`;
const topEntries = (): string[] =>
  container()
    .documentEntries()
    .filter((path) => !path.includes('/'));

type Documents = ReadonlyMap<string, Uint8Array | null>;

/** Every entry of the document directory with its bytes, null for a folder; without `-shm`. */
function documents(): Documents {
  // The hook must not see or stop this look.
  const hook = mockCurrent.beforeCall;
  mockCurrent.beforeCall = () => undefined;
  const found = container()
    .documentEntries()
    .filter((path) => !path.endsWith('-shm'))
    .map((path): [string, Uint8Array | null] => {
      const isFile = loadStoredFileStat().lstat(inDocuments(path))?.type === 'file';
      return [path, isFile ? readBytesOf(inDocuments(path)) : null];
    });
  mockCurrent.beforeCall = hook;
  return new Map(found);
}

const below = (entries: Documents, folders: readonly string[]): Documents =>
  new Map([...entries].filter(([path]) => folders.includes(path.split('/')[0] ?? '')));

/** The whole look is one string, so a comparison of many runs stays fast. */
const textOf = (entries: Documents): string =>
  [...entries]
    .map(([path, bytes]) => `${path}: ${bytes === null ? 'folder' : bytes.join()}`)
    .sort()
    .join('\n');

const KEPT = ['backups', 'snapshots'];

function put(entries: Iterable<readonly [string, Uint8Array | null]>): void {
  for (const [path, bytes] of entries) {
    if (bytes === null) makeFolder(inDocuments(path));
    else writeBytes(inDocuments(path), bytes);
  }
}

function clear(): void {
  for (const name of topEntries()) removeTree(inDocuments(name));
}

/** Memory and connections of the process are gone. */
function endProcess(): void {
  mockCurrent.beforeCall = () => undefined;
  for (const close of [...container().connections]) close();
  container().latchHeld = false;
  container().excluded.length = 0;
  globalThis.__nordbriseWalloryLiveDatabase = undefined;
  globalThis.__nordbriseWalloryDataLock = undefined;
  globalThis.__nordbriseHeimroDataAccess = undefined;
  globalThis.__nordbriseHeimroFileSaveGuard = undefined;
  globalThis.__nordbriseHeimroRestoreRecovery = undefined;
  globalThis.__nordbriseHeimroSnapshotKeeping = undefined;
  globalThis.__nordbriseHeimroStuckCheck = undefined;
  globalThis.__nordbriseHeimroShownRestore = undefined;
  globalThis.__nordbriseHeimroAppStart = undefined;
}

/** The system kills the process: closing a connection would still bring its log into the file. */
function killProcess(): void {
  const left = documents();
  endProcess();
  clear();
  put([...left].sort(([one], [other]) => (one < other ? -1 : 1)));
}

/** A new process on the device as it was before the restore, with the database start behind it. */
function arrange(): void {
  endProcess();
  clear();
  put(EARLIER);
  startLiveDatabase();
  expect(heldDatabase()?.status).toMatchObject({ reason: 'data-folder-unexpected' });
}

/** A start of the app. */
async function startApp(): Promise<string | null> {
  if (liveRestoreRecoveryNeed() === 'needed') {
    return (await runLiveRestoreRecovery(Promise.resolve())).status;
  }
  startLiveDatabase();
  return null;
}

function request(
  overrides: Partial<LiveRestoreWithoutDataRequest> = {},
): LiveRestoreWithoutDataRequest {
  return {
    picked: { open: () => new File(Paths.cache, PICKED).open(FileMode.ReadOnly) as never },
    signal: new AbortController().signal,
    onWaitingForSave: () => undefined,
    onProgress: () => undefined,
    onCommitting: () => undefined,
    onStuck: () => undefined,
    ...overrides,
  };
}

const restore = (overrides?: Partial<LiveRestoreWithoutDataRequest>): Promise<LiveRestoreResult> =>
  runLiveRestoreWithoutData(request(overrides));

/** The property names the screens read. */
function shownNames(): string[] {
  const access = liveDataAccess();
  if (access.kind !== 'ready') throw new Error('test: expected a ready data access');
  return access.repositories.property.list().map(({ name }) => name);
}

/** Runs `action` before each call `matches` accepts. */
function before(matches: string | ((call: string) => boolean), action: () => void): void {
  mockCurrent.beforeCall = (call) => {
    if (typeof matches === 'string' ? call === matches : matches(call)) action();
  };
}

/** An error of the platform whose every text holds a path. */
function failWithPath(): never {
  throw Object.assign(new Error('EIO at /secret/home.db'), { name: '/secret/home.db' });
}

/** Runs `action` once, before the first call `matches` accepts. */
function once(matches: string | ((call: string) => boolean), action: () => void): () => boolean {
  let done = false;
  before(matches, () => {
    if (done) return;
    done = true;
    action();
  });
  return () => done;
}

/** The number in the header of `<folder>/home.db`: true if there is one. */
function hasNumber(entries: Documents, folder: string): boolean {
  const header = entries.get(`${folder}/home.db`)?.slice(60, 72);
  return (
    header !== undefined && [...header.slice(0, 4), ...header.slice(8)].some((byte) => byte !== 0)
  );
}

/** `data/` is missing, or it is the whole restored data with its number: never empty, never unchecked. */
function expectNoUnfinishedData(entries: Documents): boolean {
  if (!entries.has('data')) return false;
  expect(hasNumber(entries, 'data')).toBe(true);
  expect(entries.get(`data/files/${PHOTO}`)).toEqual(bytesOf('photo in the backup'));
  return true;
}

beforeAll(() => {
  container().beforeCall = (call) => mockCurrent.beforeCall(call);
  container().beforeHandleCall = (call) => mockCurrent.beforeCall(call);
  startLiveDatabase();
  const live = heldDatabase()?.connection?.database;
  if (live === undefined) throw new Error('test: no connection');
  live.all(
    sql`INSERT INTO property (id, name, created_at, updated_at) VALUES (${PROPERTY_ID}, ${NAME}, 1, 1)`,
  );
  live.all(
    sql`INSERT INTO photo (id, property_id, file_path, width_px, height_px, stage, taken_at, created_at, updated_at) VALUES (${PHOTO_ID}, ${PROPERTY_ID}, ${PHOTO}, 4, 3, 'shell', 1, 1, 1)`,
  );
  const [row] = live.all<{ version: number }>(
    sql`SELECT max(version) AS version FROM schema_migration`,
  );
  const copy = `${container().root}/copy.db`;
  live.all(sql`VACUUM INTO ${copy}`);
  picked = craftBackup(
    [
      { name: 'database.sqlite', data: inWalMode(readBytesOf(copy)) },
      { name: `files/${PHOTO}`, data: bytesOf('photo in the backup') },
    ],
    { schemaVersion: row?.version ?? 0 },
  );
  writeBytes(`${container().caches}/${PICKED}`, picked);
});

beforeEach(() => {
  logged = [];
  for (const method of ['warn', 'error'] as const) {
    jest.spyOn(console, method).mockImplementation((...line: unknown[]) => void logged.push(line));
  }
  arrange();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  mockCurrent.staysExcluded = false;
  mockCurrent.hangsAtOpen = -1;
  endProcess();
});

afterAll(() => container().remove());

describe('a restore without existing data', () => {
  it('opens the backup on every screen without a restart, and touches nothing else', async () => {
    const earlier = documents();
    expect(liveDataAccess().kind).toBe('unavailable');
    const changesBefore = container().changes.length;

    const { outcome, database } = await restore();

    expect(outcome).toMatchObject({
      status: 'restored',
      missingFiles: 0,
      protection: { missingFiles: null, protectedFolders: [], warnings: [] },
    });
    expect(database).toBe(heldDatabase());
    expect(shownNames()).toEqual([NAME]);
    const now = documents();
    expect(expectNoUnfinishedData(now)).toBe(true);
    expect(new Map([...now].filter(([path]) => path.split('/')[0] !== 'data'))).toEqual(earlier);
    // No marker, no check file, no copy and nothing in backups/, also not for a moment.
    const changed = container()
      .changes.slice(changesBefore)
      .map((path) => path.slice(container().documents.length + 1).split('/')[0]);
    expect([...new Set(changed)].sort()).toEqual(['data', STAGING]);
    expect([container().connections.size, container().latchHeld]).toEqual([1, false]);
    expect(globalThis.__nordbriseWalloryDataLock?.isBusy()).toBe(false);
    expect(logged).toEqual([]);

    endProcess();
    expect(await startApp()).toBeNull();
    expect(shownNames()).toEqual([NAME]);
  });

  it('runs the steps in the order of the ADR', async () => {
    const calls: string[] = [];
    const steps = [
      'read attribute',
      'acquire latch',
      'list Documents',
      `sql ${STAGING} PRAGMA quick_check`,
      'committing',
      CHECKPOINT,
      'close home.db',
      RENAME,
      'open home.db',
      'release latch',
    ];
    let hasBegun = false;
    mockCurrent.beforeCall = (call) => {
      // Before it, R0 looks at the state and the latch, and R4 to R7 close a connection.
      hasBegun ||= call === 'read attribute';
      if (hasBegun && steps.includes(call)) calls.push(call);
    };

    await restore({ onCommitting: () => void calls.push('committing') });

    expect(calls).toEqual([
      'read attribute',
      'acquire latch',
      'list Documents',
      'open home.db',
      `sql ${STAGING} PRAGMA quick_check`,
      'list Documents',
      'committing',
      CHECKPOINT,
      'close home.db',
      // The header, read as a file.
      'open home.db',
      'list Documents',
      RENAME,
      'open home.db',
      'release latch',
    ]);
  });

  it('keeps the earlier backups at the next cleanup and the next manual backup', async () => {
    const earlier = below(documents(), ['backups']);
    expect((await restore()).outcome.status).toBe('restored');

    const errors: unknown[] = [];
    const cleaned = runLeftoverCleanup({
      files: createExpoLeftoverFiles(loadStoredFileStat),
      now: () => 1_797_000_000_000,
      reportError: (error) => errors.push(error),
      snapshotWritesSettled: () => true,
    });
    const backup = await createLiveManualBackup({
      signal: { aborted: false },
      onPhase: () => undefined,
      onStuck: () => undefined,
      ask: () => {
        throw new Error('test: no dialog expected');
      },
    });

    expect([cleaned, errors]).toEqual(['done', []]);
    expect(backup.status).toBe('created');
    const now = documents();
    expect(now.get('backups/safety/kept-1797000000000.zip')).toEqual(
      earlier.get('backups/safety/pending.zip'),
    );
    for (const path of [
      'backups/safety/safety.zip',
      `${MANUAL}/Heimro-Backup-2023-11-14.zip`,
      ...EARLIER.map(([name]) => name).filter((name) => /^snapshots\/.*\.db$/.test(name)),
    ]) {
      expect(now.get(path)).toEqual(new Map(EARLIER).get(path));
    }
  });

  it('is shown over the screens like every restore', async () => {
    const result = await startLiveRestoreWithoutData(request(), {});

    expect(result?.outcome.status).toBe('restored');
    expect(shownRestore()).toMatchObject({ kind: 'ended', result, withoutData: true });
  });
});

describe('at every call of the platform', () => {
  /** The calls of a restore that passes, and which of them come before the number. */
  let calls: string[];

  beforeAll(async () => {
    arrange();
    calls = [];
    mockCurrent.beforeCall = (call) => void calls.push(call);
    await restore();
    endProcess();
  });

  /**
   * The calls to stop at. R4 to R6 read hundreds of rows, so of the statements that only read the first of
   * each kind stands for all. `changes` leaves out the looks at single files too: nothing changes at them,
   * so the device is the same as at the next call.
   */
  function stops(which: 'all' | 'changes'): number[] {
    const reads = /^sql \S* (SELECT|PRAGMA (table|index|foreign|page))/i;
    return calls.flatMap((call, index) => {
      if (which === 'changes' && /^(lstat|realpath) /.test(call)) return [];
      if (!reads.test(call)) return [index];
      const kind = call.slice(0, 30);
      const isFirst = calls.findIndex((other) => other.startsWith(kind)) === index;
      return isFirst ? [index] : [];
    });
  }

  /** Runs a restore with `atStop` at the call number `index`; `atStop` gets each call from then on. */
  async function stopAt(
    index: number,
    atStop: (isFirst: boolean) => void,
    signal?: AbortSignal,
  ): Promise<LiveRestoreResult> {
    arrange();
    let made = -1;
    mockCurrent.beforeCall = () => {
      made += 1;
      if (made >= index) atStop(made === index);
    };
    const result = await restore(signal === undefined ? {} : { signal });
    expect(made).toBeGreaterThanOrEqual(index);
    mockCurrent.beforeCall = () => undefined;
    return result;
  }

  const kept = textOf(below(new Map(EARLIER), KEPT));

  function expectKept(entries: Documents, index: number): void {
    if (textOf(below(entries, KEPT)) !== kept) {
      throw new Error(`test: backups/ or snapshots/ changed at ${index}: ${calls[index]}`);
    }
    expect(entries.get(`${DAMAGED}/home.db`)).toEqual(bytesOf('older data'));
    expect(entries.has('restore.json') || entries.has('restore-check.started')).toBe(false);
  }

  it('the app ends: the next start finds the data whole or the state from before', async () => {
    const ends = new Set<string>();
    for (const index of stops('changes')) {
      await stopAt(index, () => {
        throw new Error('the app has ended');
      });
      killProcess();
      const left = documents();
      expectKept(left, index);
      expectNoUnfinishedData(left);

      const repair = await startApp();

      const now = documents();
      expectKept(now, index);
      const isRestored = expectNoUnfinishedData(now);
      expect(isRestored).toBe(hasNumber(left, STAGING) || hasNumber(left, 'data'));
      expect(now.has(STAGING)).toBe(false);
      if (isRestored) expect(shownNames()).toEqual([NAME]);
      else expect(heldDatabase()?.status).toMatchObject({ reason: 'data-folder-unexpected' });
      ends.add(`${isRestored ? 'restored' : 'before'}, repair: ${repair}`);
    }
    // Each kind of end was met, also the start that finishes the restore.
    expect([...ends].sort()).toEqual([
      'before, repair: null',
      'before, repair: undone',
      'restored, repair: null',
      'restored, repair: restored',
    ]);
  }, 120_000);

  it('it fails once: nothing is lost, and the next start finishes or finds the state from before', async () => {
    const earlier = textOf(new Map(EARLIER));
    const statuses = new Set<string>();
    for (const index of stops('all')) {
      const { outcome } = await stopAt(index, (isFirst) => {
        if (isFirst) failWithPath();
      });
      statuses.add(outcome.status);
      const left = documents();
      expectKept(left, index);
      const isInPlace = expectNoUnfinishedData(left);
      if (outcome.status === 'restored') expect(isInPlace).toBe(true);
      else if (outcome.status !== 'restart-required' && !left.has(STAGING)) {
        // Failed, undone or refused: exactly the state from before.
        expect(textOf(left)).toBe(earlier);
        // Only a release that failed itself leaves it held: the next run asks for a restart.
        expect(container().latchHeld).toBe(calls[index] === 'release latch');
      }
      const isNumbered = isInPlace || hasNumber(left, STAGING);
      if (outcome.status === 'restart-required' && outcome.restored) expect(isNumbered).toBe(true);
      killProcess();

      await startApp();

      const now = documents();
      expectKept(now, index);
      expect(expectNoUnfinishedData(now)).toBe(isNumbered);
    }
    expect(statuses).toEqual(
      new Set(['refused', 'failed', 'undone', 'restart-required', 'restored']),
    );
    expect(JSON.stringify(logged)).not.toContain('secret');
  }, 120_000);

  it('it is cancelled: the state is the one from before, until right before the number', async () => {
    const earlier = textOf(new Map(EARLIER));
    const cancelled: number[] = [];
    for (const index of stops('changes')) {
      const abort = new AbortController();
      const { outcome } = await stopAt(
        index,
        (isFirst) => {
          if (isFirst) abort.abort();
        },
        abort.signal,
      );
      const now = documents();
      expectKept(now, index);
      if (outcome.status === 'cancelled') {
        cancelled.push(index);
        expect(textOf(now)).toBe(earlier);
        expect([container().connections.size, container().latchHeld]).toEqual([0, false]);
      } else {
        expect(outcome.status).toBe('restored');
        expect(expectNoUnfinishedData(now)).toBe(true);
      }
    }
    // Every cancel counts up to the last look at the state, and none after it.
    const quickCheck = calls.indexOf(`sql ${STAGING} PRAGMA quick_check`);
    const lastLook = calls.indexOf('list Documents', quickCheck);
    expect([quickCheck, lastLook]).not.toContain(-1);
    expect(cancelled).toEqual(stops('changes').filter((index) => index <= lastLook));
  }, 120_000);
});

describe('the state it runs in', () => {
  it.each([
    'data',
    'data.previous',
    'data.failed',
    'data.discard',
    'restore.json',
    'restore-rollback.json',
    STAGING,
  ])('refuses at the first look next to %s, and touches nothing', async (name) => {
    makeFolder(inDocuments(name));
    const earlier = documents();

    const { outcome } = await restore();

    expect(outcome.status).toBe('refused');
    expect(documents()).toEqual(earlier);
  });

  it.each(['data', 'data.previous', 'data.failed', 'data.discard', 'restore.json'])(
    'takes only its own staging back if %s is there at the second look',
    async (name) => {
      const earlier = documents();
      let acquired = 0;
      before('acquire latch', () => {
        acquired += 1;
        // The first is the look of R0.
        if (acquired === 2) makeFolder(inDocuments(name));
      });

      const { outcome } = await restore();

      expect(outcome).toMatchObject({ status: 'failed', step: 'R9' });
      expect(documents()).toEqual(new Map([...earlier, [name, null]]));
      expect(container().latchHeld).toBe(false);
    },
  );

  it('takes its staging back if the state changes during the check', async () => {
    const earlier = documents();
    once(`sql ${STAGING} PRAGMA quick_check`, () => makeFolder(inDocuments('data')));

    const { outcome } = await restore();

    expect(outcome).toMatchObject({ status: 'failed', step: 'R9' });
    expect(documents()).toEqual(new Map([...earlier, ['data', null]]));
  });

  it('refuses a link at snapshots/', async () => {
    removeTree(inDocuments('snapshots'));
    makeFolder(`${container().root}/elsewhere`);
    makeLink(inDocuments('snapshots'), `${container().root}/elsewhere`);

    expect((await restore()).outcome).toEqual({
      status: 'refused',
      reason: 'data-folder-unexpected',
    });
    removeTree(`${container().root}/elsewhere`);
  });

  it('refuses over an open database, and the normal restore refuses this state', async () => {
    expect(
      (await runLiveRestore({ ...request(), source: 'other', questions: {} as never })).outcome,
    ).toEqual({
      status: 'refused',
      reason: 'data-folder-unexpected',
    });
    expect((await restore()).outcome.status).toBe('restored');
    const earlier = documents();

    expect((await restore()).outcome).toEqual({ status: 'refused', reason: 'data-not-missing' });
    expect(documents()).toEqual(earlier);
  });
});

describe('an end that is not a success', () => {
  /** The next start and "Erneut versuchen" both finish or undo it; `how` picks one. */
  async function goOn(how: 'restart' | 'retry'): Promise<string | null> {
    if (how === 'retry') return (await retryLiveRestoreRecovery(Promise.resolve())).status;
    killProcess();
    return startApp();
  }

  it.each(['restart', 'retry'] as const)('finishes after a failed rename: %s', async (how) => {
    once(RENAME, failWithPath);

    const { outcome } = await restore();

    expect(outcome).toMatchObject({
      status: 'restart-required',
      cause: 'R11-staging',
      restored: true,
      repairCanGoOn: true,
    });
    expect(liveDataAccess()).toEqual({ kind: 'unavailable', reason: 'restore-recovery-failed' });
    expect(topEntries()).not.toContain('data');
    expect(container().latchHeld).toBe(false);

    expect(await goOn(how)).toBe('restored');
    expect(heldDatabase()?.status.kind).toBe('ready');
  });

  it.each([
    ['restart', null],
    ['retry', 'restored'],
  ] as const)(
    'finishes if the rename landed although it reported an error: %s',
    async (how, told) => {
      once(RENAME, () => {
        new Directory(inDocuments(STAGING)).rename('data');
        failWithPath();
      });

      expect((await restore()).outcome).toMatchObject({
        status: 'restart-required',
        cause: 'R11-staging',
        restored: true,
        repairCanGoOn: true,
      });
      expect(topEntries()).not.toContain(STAGING);
      expect(expectNoUnfinishedData(documents())).toBe(true);
      expect(container().latchHeld).toBe(false);

      // After a restart it is a normal start, with nothing to tell.
      expect(await goOn(how)).toBe(told);
      expect(heldDatabase()?.status.kind).toBe('ready');
    },
  );

  it.each(['restart', 'retry'] as const)(
    'finishes if the number landed although the write failed: %s',
    async (how) => {
      once(CHECKPOINT, failWithPath);

      const { outcome } = await restore();

      // The close brings the number into the file, so the restore is not undone.
      expect(outcome).toMatchObject({
        status: 'restart-required',
        cause: 'R12-number',
        restored: false,
        repairCanGoOn: true,
      });
      expect(await goOn(how)).toBe('restored');
    },
  );

  it.each<[string, string, object]>([
    ['the number', `sql ${STAGING} PRAGMA application_id = `, { check: 'number' }],
    ['quick_check', `sql ${STAGING} PRAGMA quick_check`, { check: 'quick-check' }],
  ])('is undone if %s fails, and another restore can start at once', async (_step, call, end) => {
    const earlier = documents();
    once((made) => made.startsWith(call), failWithPath);

    const { outcome, database } = await restore();

    expect(outcome).toMatchObject({ status: 'undone', ...end });
    expect(database?.status).toMatchObject({ reason: 'data-folder-unexpected' });
    expect(documents()).toEqual(earlier);
    expect([container().connections.size, container().latchHeld]).toEqual([0, false]);

    expect((await restore()).outcome.status).toBe('restored');
  });

  // #726: "Erneut versuchen" and the backup screen must not be a dead end then.
  it('asks for a restart if the staging of an undone one could not be deleted, which clears it', async () => {
    let isChecked = false;
    mockCurrent.beforeCall = (call) => {
      const isCheck = call === `sql ${STAGING} PRAGMA quick_check`;
      if ((isCheck && !isChecked) || call === `delete ${STAGING}`) failWithPath();
      isChecked ||= isCheck;
    };
    const actions: string[] = [];
    let last: Awaited<ReturnType<typeof restore>>['outcome'] | null = null;
    const end = async (): Promise<string> => {
      const { outcome } = await restore();
      last = outcome;
      const { lines, actions: shown } = restoreResultMessage(
        {
          kind: 'ended',
          result: { outcome, database: heldDatabase() },
          withoutData: true,
          actions: {},
          failures: null,
        },
        { t: i18n.t, formatNumber: String, formatMoment: String },
      );
      actions.splice(0, actions.length, ...shown.map(({ action }) => action));
      return `${outcome.status}: ${lines.join(' ')}`;
    };

    expect(await end()).toMatch(/^undone: /);
    expect(actions).toContain('retry');
    expect(topEntries()).toContain(STAGING);
    expect(liveRestoreWithoutDataIsOffered()).toBe(false);

    expect(await end()).toMatch(
      /^refused: .*beim nächsten Start.*Heimro ganz schließen.*Wiederherstellung erneut starten/,
    );
    // `restore-marker` has the same text.
    expect(last).toMatchObject({ reason: 'restore-recovery-needed' });
    expect(actions).not.toContain('retry');

    killProcess();
    expect(await startApp()).toBe('undone');
    expect(topEntries()).not.toContain(STAGING);
    expect(liveRestoreWithoutDataIsOffered()).toBe(true);
    expect((await restore()).outcome.status).toBe('restored');
  });

  it('is undone if a stored file is gone or cut short', async () => {
    const earlier = documents();
    once(`sql ${STAGING} PRAGMA quick_check`, () => {
      removeTree(inDocuments(`${STAGING}/files/${PHOTO}`));
      writeBytes(inDocuments(`${STAGING}/files/${PHOTO}`), bytesOf('cut'));
    });

    expect((await restore()).outcome).toMatchObject({ status: 'undone', check: 'files' });
    expect(documents()).toEqual(earlier);
  });

  it('is undone if the staged schema is not the latest, and migrates nothing', async () => {
    const earlier = documents();
    once('read attribute', () => {
      const other = openDatabaseSync('home.db', undefined, inDocuments(STAGING));
      other
        .prepareSync(
          'DELETE FROM schema_migration WHERE version = (SELECT max(version) FROM schema_migration)',
        )
        .executeSync();
      other.closeSync();
    });

    expect((await restore()).outcome).toMatchObject({ status: 'undone', check: 'open' });
    expect(JSON.stringify(logged)).toContain('StagedSchemaNotLatestError');
    expect(documents()).toEqual(earlier);
  });

  it('is cancelled if the user cancels during a check that fails', async () => {
    const earlier = documents();
    const abort = new AbortController();
    once(`sql ${STAGING} PRAGMA quick_check`, () => {
      abort.abort();
      failWithPath();
    });

    expect((await restore({ signal: abort.signal })).outcome).toEqual({ status: 'cancelled' });
    expect(documents()).toEqual(earlier);
  });

  it('renames nothing if the closed file does not hold the number, and never calls it restored', async () => {
    let isClosed = false;
    let isCut = false;
    mockCurrent.beforeCall = (call) => {
      isClosed ||= call === CHECKPOINT;
      // The first look at the closed file.
      if (!isClosed || isCut || call !== 'open home.db') return;
      isCut = true;
      const file = inDocuments(`${STAGING}/home.db`);
      const bytes = readBytesOf(file);
      bytes.fill(0, 60, 64).fill(0, 68, 72);
      removeTree(file);
      writeBytes(file, bytes);
    };

    expect((await restore()).outcome).toMatchObject({
      status: 'restart-required',
      cause: 'R11-staging',
      restored: false,
      repairCanGoOn: true,
    });
    expect(topEntries()).not.toContain('data');
    expect(await goOn('restart')).toBe('undone');
  });

  it('deletes and renames nothing while the connection may be open, and a reload finds the latch', async () => {
    let isChecked = false;
    mockCurrent.beforeCall = (call) => {
      isChecked ||= call === `sql ${STAGING} PRAGMA quick_check`;
      if (isChecked && call === 'close home.db') failWithPath();
    };

    const { outcome } = await restore();

    expect(outcome).toMatchObject({
      status: 'restart-required',
      cause: 'rollback-close',
      restored: true,
      repairCanGoOn: false,
    });
    expect(topEntries()).toContain(STAGING);
    expect(topEntries()).not.toContain('data');
    expect(container().latchHeld).toBe(true);

    // A JavaScript reload: the memory of the runtime is gone, the latch is not.
    globalThis.__nordbriseWalloryLiveDatabase = undefined;
    globalThis.__nordbriseWalloryDataLock = undefined;
    const left = documents();
    expect(await runLiveRestoreRecovery(Promise.resolve())).toMatchObject({
      status: 'failed',
      failure: 'latch-held',
    });
    expect(documents()).toEqual(left);

    killProcess();
    expect(await startApp()).toBe('restored');
  });

  it('keeps the staging if the check fails and the connection stays open', async () => {
    let isChecked = false;
    mockCurrent.beforeCall = (call) => {
      isChecked ||= call === `sql ${STAGING} PRAGMA quick_check`;
      if (isChecked && !call.startsWith('lstat')) failWithPath();
    };

    expect((await restore()).outcome).toMatchObject({
      status: 'restart-required',
      restored: false,
      repairCanGoOn: false,
    });
    expect(topEntries()).toContain(STAGING);
    killProcess();
    expect(await startApp()).toBe('undone');
    // The folder set aside does not keep the user from trying again.
    expect((await restore()).outcome.status).toBe('restored');
    expect(textOf(below(documents(), KEPT))).toBe(textOf(below(new Map(EARLIER), KEPT)));
  });

  it('asks for a restart if an earlier run holds the latch', async () => {
    const earlier = documents();
    once('read attribute', () => void (container().latchHeld = true));

    expect((await restore()).outcome).toMatchObject({
      status: 'restart-required',
      cause: 'earlier-restore',
      restored: false,
      repairCanGoOn: false,
    });
    expect(documents()).toEqual(earlier);
    expect(container().latchHeld).toBe(true);
    expect((await restore()).outcome).toEqual({ status: 'refused', reason: 'restart-required' });
  });

  it('ends before the latch if the folder stays out of the device backup', async () => {
    const earlier = documents();
    mockCurrent.staysExcluded = true;

    expect((await restore()).outcome).toMatchObject({ status: 'failed', step: 'R9' });
    expect(documents()).toEqual(earlier);
  });

  it('locks the slot after an error no contract names, and deletes nothing', async () => {
    const onCommitting = (): void => {
      jest.spyOn(Date, 'now').mockImplementationOnce(() => {
        throw new Error('test: no clock');
      });
    };

    expect((await restore({ onCommitting })).outcome).toMatchObject({
      status: 'restart-required',
      cause: 'unexpected',
      restored: false,
      repairCanGoOn: false,
    });
    expect(topEntries()).toContain(STAGING);
    expect(container().latchHeld).toBe(true);
    // The staging without data/ is the name that leads to the latch.
    expect(topEntries()).not.toContain('restore-check.started');
  });

  /** A JavaScript reload: the next runtime must ask for the latch, and open nothing. */
  async function expectReloadAsksForLatch(): Promise<void> {
    expect(container().latchHeld).toBe(true);
    expect(topEntries()).toContain('restore-check.started');
    globalThis.__nordbriseWalloryLiveDatabase = undefined;
    globalThis.__nordbriseWalloryDataLock = undefined;
    const left = documents();
    expect(liveRestoreRecoveryNeed()).toBe('needed');
    expect(await runLiveRestoreRecovery(Promise.resolve())).toMatchObject({
      status: 'failed',
      failure: 'latch-held',
    });
    expect(documents()).toEqual(left);
  }

  it('leaves a name if an error no contract names finds data/ in place', async () => {
    const onCommitting = (): void => {
      new Directory(inDocuments(STAGING)).rename('data');
      jest.spyOn(Date, 'now').mockImplementationOnce(() => {
        throw new Error('test: no clock');
      });
    };

    expect((await restore({ onCommitting })).outcome).toMatchObject({ cause: 'unexpected' });

    expect(topEntries()).not.toContain(STAGING);
    await expectReloadAsksForLatch();
  });

  it.each<[string, () => void]>([
    ['data/ is there too', () => makeFolder(inDocuments('data'))],
    ['the state cannot be read', () => undefined],
  ])('leaves a name if the connection may be open and %s', async (label, change) => {
    let isChecked = false;
    let isClosing = false;
    mockCurrent.beforeCall = (call) => {
      isChecked ||= call === `sql ${STAGING} PRAGMA quick_check`;
      if (isClosing && label.startsWith('the state') && call === `lstat ${STAGING}`) failWithPath();
      if (!isChecked || call !== 'close home.db') return;
      isClosing = true;
      change();
      failWithPath();
    };

    expect((await restore()).outcome).toMatchObject({ cause: 'rollback-close', restored: true });

    mockCurrent.beforeCall = () => undefined;
    expect(topEntries()).toContain(STAGING);
    await expectReloadAsksForLatch();
  });

  it('never takes the latch if R4 to R7 cannot close their connection', async () => {
    let isInCheck = false;
    mockCurrent.beforeCall = (call) => {
      isInCheck ||= call === `sql ${STAGING} PRAGMA integrity_check`;
      if (isInCheck && call === 'close home.db') failWithPath();
    };

    expect((await restore()).outcome).toMatchObject({
      status: 'restart-required',
      cause: 'check-connection',
      repairCanGoOn: false,
    });
    expect(container().latchHeld).toBe(false);
    expect(topEntries()).toContain(STAGING);
    expect(topEntries()).not.toContain('restore-check.started');
  });

  it('keeps the latch and leaves a name if the new start cannot close its connection', async () => {
    let isInPlace = false;
    let isInvalid = false;
    mockCurrent.beforeCall = (call) => {
      isInPlace ||= call === RENAME;
      if (call === `sql ${STAGING} PRAGMA quick_check` && !isInvalid) {
        isInvalid = true;
        // The start replaces an invalid ID in a transaction, which then fails.
        const other = openDatabaseSync('home.db', undefined, inDocuments(STAGING));
        other
          .prepareSync("INSERT INTO device_local (key, value) VALUES ('device_id', 'invalid')")
          .executeSync();
        other.closeSync();
      }
      if (isInPlace && /^(sql data (COMMIT|ROLLBACK)|close home\.db)/i.test(call)) failWithPath();
    };

    const { outcome } = await restore();

    expect(outcome).toMatchObject({
      status: 'restored',
      started: { status: { kind: 'failed', restartRequired: true } },
    });
    expect(container().latchHeld).toBe(true);
    expect(topEntries()).toContain('restore-check.started');
    killProcess();
    expect(await startApp()).toBe('not-needed');
    expect(shownNames()).toEqual([NAME]);
  });

  it('never calls it a success if another start took the slot', async () => {
    once(RENAME, () => {
      const held = heldDatabase();
      if (held === undefined) throw new Error('test: no start');
      const connection = { database: {} as never, close: () => undefined };
      globalThis.__nordbriseWalloryLiveDatabase = { ...held, connection };
    });

    expect((await restore()).outcome).toMatchObject({
      status: 'restart-required',
      cause: 'start-refused',
      restored: true,
      repairCanGoOn: false,
    });
    expect(container().latchHeld).toBe(true);
    expect(topEntries()).toContain('restore-check.started');
  });

  it('tells the user and keeps the lock if the check hangs', async () => {
    jest.useFakeTimers();
    // The first is the check connection of R4 to R7.
    mockCurrent.hangsAtOpen = 2;
    const onStuck = jest.fn();
    const settled = jest.fn();
    void restore({ onStuck }).then(settled, settled);

    await jest.advanceTimersByTimeAsync(CONNECTION_CALL_TIMEOUT_MS);

    expect(onStuck).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();
    expect((await restore()).outcome).toEqual({ status: 'refused', reason: 'check-stuck' });
  });
});
