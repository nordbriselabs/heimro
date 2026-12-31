// The app from its real root layout when the start finds an interrupted restore (#304, ADR-0012 §5,
// ADR-0046), with the real repair, database start, start cleanup and housekeeping over real files
// and real SQLite in a temp folder (`test-support/node-expo-platform.ts`). Only the platform modules
// are replaced. Synthetic data.
//
// Each start is a new runtime: `globalThis` is new, and the root layout's module runs again. The
// tests draw the layout loaded first, which reads its state from `globalThis` like after Fast
// Refresh.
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
import { sql } from 'drizzle-orm';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { useEffect } from 'react';
import { AccessibilityInfo, Alert, AppState, Linking } from 'react-native';

import * as nativeIntent from '../../app/+native-intent';
import type { LiveRestoreResult } from '../../services/backup/expo-restore';
import { encodeRestoreMarker } from '../../services/backup/restore-marker';
import { runShownRestore } from '../../services/backup/shown-restore';
import { heldDatabase } from '../../services/database/live-database-slot';
import { guardRecord } from '../../test-support/fake-guard-file';
import {
  makeFolder,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../test-support/node-expo-platform';

type Platform = typeof import('../../test-support/node-expo-platform');

/** The container, what happened in it and on the screen, and whether listing a folder fails. */
const mockRun: { container: NodeContainer | null; events: string[]; listFails: boolean } = {
  container: null,
  events: [],
  listFails: false,
};
/** The listeners of Android's back button; the newest is asked first. */
const mockBackListeners: (() => boolean | null | undefined)[] = [];

/** A foreign error whose name and text hold what no log may show. */
class MockForeignError extends Error {
  override readonly name = '/private/secret/Documents';
}

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name !== 'StoredFileStat' && name !== 'BackupExclusion') {
        return actual.requireNativeModule(name);
      }
      const platform = jest.requireActual<Platform>('../../test-support/node-expo-platform');
      if (mockRun.container === null) throw new Error('test: no container');
      mockRun.events.push(`load ${name}`);
      return platform.createNodeNativeModules(mockRun.container)(name);
    },
  };
});
jest.mock('expo-file-system', () => {
  const platform = jest.requireActual<Platform>('../../test-support/node-expo-platform');
  mockRun.container ??= platform.createNodeContainer();
  const fileSystem = platform.createNodeFileSystem(mockRun.container);
  class Directory extends fileSystem.Directory {
    override list() {
      if (mockRun.listFails) throw new MockForeignError('EIO /private/secret');
      return super.list();
    }
  }
  return { ...fileSystem, Directory };
});
jest.mock('expo-sqlite', () => {
  const platform = jest.requireActual<Platform>('../../test-support/node-expo-platform');
  mockRun.container ??= platform.createNodeContainer();
  return platform.createNodeSqlite(mockRun.container);
});
jest.mock('expo-crypto', () => ({ getRandomValues: (array: Uint8Array) => array.fill(7) }));
jest.mock('expo-constants', () => ({
  ...jest.requireActual<typeof import('expo-constants')>('expo-constants'),
  __esModule: true,
  default: {
    expoConfig: { version: '1.4.0' },
    platform: { ios: { buildNumber: '12' } },
  },
}));
jest.mock('expo-dev-client', () => ({
  registerDevMenuItems: jest.fn(() => Promise.resolve()),
}));
// The tests run as iOS, where React Native's own `BackHandler` does nothing.
jest.mock('react-native/Libraries/Utilities/BackHandler', () => ({
  __esModule: true,
  default: {
    exitApp: () => undefined,
    addEventListener: (_event: string, listener: () => boolean | null | undefined) => {
      mockBackListeners.push(listener);
      return { remove: () => mockBackListeners.splice(mockBackListeners.indexOf(listener), 1) };
    },
  },
}));

// The layout that the tests draw. The app counts as started, so loading it starts nothing yet.
globalThis.__nordbriseHeimroAppStart = {
  begun: true,
  phase: { kind: 'started' },
  repair: null,
  repairFailure: null,
  repairResult: null,
  restoreSinceResult: false,
  restartRequired: false,
  listeners: new Set(),
};
const RootLayout =
  jest.requireActual<typeof import('../../app/_layout')>('../../app/_layout').default;
const HomeScreen = jest.requireActual<typeof import('../../app/(tabs)/(home)/index')>(
  '../../app/(tabs)/(home)/index',
).default;
const EditPropertyRoute = jest.requireActual<
  typeof import('../../app/(tabs)/(home)/property/edit')
>('../../app/(tabs)/(home)/property/edit').default;
const BackupRoute = jest.requireActual<typeof import('../../app/(tabs)/more/backup')>(
  '../../app/(tabs)/more/backup',
).default;
const { retryLiveRepair, retryLiveStart } = jest.requireActual<
  typeof import('../../services/app-start/live-app-start')
>('../../services/app-start/live-app-start');
const { startLiveDatabase } = jest.requireActual<
  typeof import('../../services/database/live-database')
>('../../services/database/live-database');

/** Home, which notes when it is mounted and whether the housekeeping was requested before. */
function ObservedHome() {
  useEffect(() => {
    const requested = globalThis.__nordbriseHeimroStartHousekeeping !== undefined;
    mockRun.events.push(`showed Home, housekeeping ${requested ? 'requested' : 'not requested'}`);
  }, []);
  return <HomeScreen />;
}

const ROUTES = {
  _layout: RootLayout,
  index: ObservedHome,
  'property/edit': EditPropertyRoute,
  'more/backup': BackupRoute,
  '+native-intent': nativeIntent,
};

let onLink: (event: { url: string }) => void = () => {
  throw new Error('test: the router listens to no links');
};
// Expo Router's test library mocks the module. Set before the first render, since the router keeps it.
jest.requireMock<{ addEventListener: unknown }>('expo-linking').addEventListener = (
  _type: 'url',
  listener: typeof onLink,
) => {
  onLink = listener;
  return { remove: () => undefined };
};

/** The system hands the running app a link. */
const openLink = (url: string) => act(async () => onLink({ url }));

const NOTICE = 'Wiederherstellung wird abgeschlossen';
const NOT_LOADED = 'Daten nicht geladen';
const REPAIR_FAILED = 'Wiederherstellung nicht abgeschlossen';
const RESTART_REQUIRED = 'Bitte Heimro neu starten';
const RETRY = 'Erneut versuchen';
const SUPPORT = 'Support kontaktieren';
const REPAIR_GUARD = 'restore-recovery.started';
const PROPERTY_ID = '01900000-0000-7000-8000-0000000000a1';
const PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const PHOTO_BYTES = new Uint8Array([1, 2, 3]);
const CREATED_AT = 1_798_761_600_000;
/** `restored` has the number of a passed check in its header, `unchecked` has none (ADR-0055 §1). */
const NAME_OF = {
  old: 'Haus Muster',
  restored: 'Haus aus dem Backup',
  unchecked: 'Haus aus einem ungeprüften Backup',
} as const;
type DataSet = keyof typeof NAME_OF;

/** A migrated `home.db` per data set, as the app's own start creates it. */
let databases: Readonly<Record<DataSet, Uint8Array>>;
let errors: ReturnType<typeof jest.spyOn>;
let alert: ReturnType<typeof jest.spyOn>;

function container(): NodeContainer {
  if (mockRun.container === null) throw new Error('test: no container');
  return mockRun.container;
}

const path = (name: string): string => `${container().documents}/${name}`;
const entries = (): string[] => container().documentEntries();
const asBytes = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));
const happened = (event: string): number =>
  mockRun.events.filter((other) => other === event).length;
const cleanupRun = () => globalThis.__nordbriseHeimroStartCleanup?.run ?? null;

/** The process ends: connections close, the latch is free, `globalThis` is new. */
function endProcess(): void {
  container().beforeCall = () => undefined;
  for (const close of [...container().connections]) close();
  container().latchHeld = false;
  mockRun.listFails = false;
  globalThis.__nordbriseWalloryLiveDatabase = undefined;
  globalThis.__nordbriseWalloryDataLock = undefined;
  globalThis.__nordbriseHeimroRestoreRecovery = undefined;
  globalThis.__nordbriseHeimroDataAccess = undefined;
  globalThis.__nordbriseHeimroStartCleanup = undefined;
  globalThis.__nordbriseHeimroStartHousekeeping = undefined;
  globalThis.__nordbriseHeimroRestoreNotice = undefined;
  globalThis.__nordbriseHeimroAppStart = undefined;
  globalThis.__nordbriseHeimroShownRestore = undefined;
}

function clearDocuments(): void {
  for (const name of entries().filter((entry) => !entry.includes('/'))) removeTree(path(name));
}

/** Puts the complete data set `data` into `folder`. */
function putData(folder: string, data: DataSet): void {
  for (const name of [folder, `${folder}/files`, `${folder}/files/photo`]) makeFolder(path(name));
  writeBytes(path(`${folder}/home.db`), databases[data]);
  writeBytes(path(`${folder}/files/${PHOTO}`), PHOTO_BYTES);
}

/** An empty device after `app` was used once: every start leaves `snapshots/` behind. */
function usedDevice(): void {
  clearDocuments();
  for (const folder of ['snapshots', 'backups', 'backups/safety']) makeFolder(path(folder));
}

const putPendingZip = (): void => writeBytes(path('backups/safety/pending.zip'), PHOTO_BYTES);

function putMarker(): void {
  const files = [{ path: PHOTO, size: PHOTO_BYTES.length }];
  const marker = { createdAt: CREATED_AT, safety: 'zip', files, missingFiles: [] } as const;
  writeBytes(path('restore.json'), encodeRestoreMarker(marker));
}

/** Before R11: the old data in place, the restored data staged. */
function beforeSwap(): void {
  usedDevice();
  putData('data', 'old');
  putData('restore-staging', 'unchecked');
  putPendingZip();
  putMarker();
}

/** The restore had passed, then a power loss undid the renames after R11's first one. */
function interruptedRestore(): void {
  usedDevice();
  putData('data.previous', 'old');
  putData('restore-staging', 'restored');
  putPendingZip();
  putMarker();
}

/** Runs the app's start as a new runtime does; Fast Refresh does the same without the new runtime. */
function loadApp(): void {
  jest.isolateModules(() => void jest.requireActual('../../app/_layout'));
}

const openApp = async (initialUrl = '/') => {
  loadApp();
  return renderRouter(ROUTES, { initialUrl });
};

/** The view around the notice's texts. */
function noticeView() {
  let view = screen.getByText(NOTICE).parent;
  while (view !== null && view.props.accessibilityRole !== 'alert') view = view.parent;
  if (view === null) throw new Error('test: no notice');
  return view;
}

/** The system draws the notice; the repair runs to its end. */
async function drawNotice(): Promise<void> {
  const repair = globalThis.__nordbriseHeimroAppStart?.repair;
  if (repair == null) throw new Error('test: no repair');
  await fireEvent(noticeView(), 'layout');
  await act(async () => void (await repair));
}

/** Lets the start cleanup and the housekeeping round end. */
async function settle(): Promise<void> {
  await act(async () => {
    await globalThis.__nordbriseHeimroStartCleanup?.run;
    await globalThis.__nordbriseHeimroStartHousekeeping;
  });
}

/** Only the notice is there, and nothing was touched, opened, loaded or requested. */
function expectOnlyNotice(): void {
  expect(screen.getByRole('header', { name: NOTICE })).toBeOnTheScreen();
  expect(screen.queryAllByRole('button')).toEqual([]);
  expect(mockRun.events).toEqual([]);
  expect(heldDatabase()?.connection).toBeNull();
  expect(cleanupRun()).toBeNull();
  expect(globalThis.__nordbriseHeimroStartHousekeeping).toBeUndefined();
}

function expectHomeShows(data: DataSet): void {
  expect(screen.getByRole('header', { name: NAME_OF[data] })).toBeOnTheScreen();
  expect(screen.queryByText(NOTICE)).toBeNull();
  expect(container().connections.size).toBe(1);
}

beforeAll(() => {
  const createDatabase = (data: DataSet): Uint8Array => {
    endProcess();
    clearDocuments();
    startLiveDatabase();
    heldDatabase()?.connection?.database.all(
      sql`INSERT INTO property (id, name, created_at, updated_at) VALUES (${PROPERTY_ID}, ${NAME_OF[data]}, 1, 1)`,
    );
    const status = heldDatabase()?.status;
    if (status?.kind !== 'ready') throw new Error('test: the database did not start');
    if (data === 'restored') writeRestoreNumber(status.database, CREATED_AT);
    endProcess();
    return readBytesOf(path('data/home.db'));
  };
  databases = {
    old: createDatabase('old'),
    restored: createDatabase('restored'),
    unchecked: createDatabase('unchecked'),
  };
});

// Every start loads the root layout's modules anew.
jest.setTimeout(30_000);

beforeEach(() => {
  // As `renderRouter` does; here already, so the start's own timers belong to them too.
  jest.useFakeTimers();
  errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  endProcess();
  container().excluded.length = 0;
  mockRun.events = [];
  container().beforeCall = (call) => void mockRun.events.push(call);
});

afterEach(async () => {
  await settle();
  jest.restoreAllMocks();
});

afterAll(() => {
  endProcess();
  container().remove();
});

describe('what an interrupted restore can leave (ADR-0055 §3)', () => {
  it.each<[string, () => void, DataSet]>([
    [
      'restore.json with data.previous/ and a staging that has passed',
      interruptedRestore,
      'restored',
    ],
    [
      'restore.json with data.previous/ and a staging without a number',
      () => {
        usedDevice();
        putData('data.previous', 'old');
        putData('restore-staging', 'unchecked');
        putPendingZip();
        putMarker();
      },
      'old',
    ],
    [
      'a check that crashed: restore.json, data.previous/ and data/ without a number',
      () => {
        usedDevice();
        putData('data.previous', 'old');
        putData('data', 'unchecked');
        putMarker();
        writeBytes(path('restore-check.started'), new Uint8Array());
      },
      'old',
    ],
    [
      'both markers',
      () => {
        interruptedRestore();
        writeBytes(path('restore-rollback.json'), new Uint8Array());
      },
      'restored',
    ],
    [
      'data.failed/ without a marker',
      () => {
        usedDevice();
        putData('data', 'old');
        putData('data.failed', 'unchecked');
      },
      'old',
    ],
    [
      'restore.json with data/ and data.previous/: P1 is missing',
      () => {
        usedDevice();
        putData('data.previous', 'old');
        putData('data', 'restored');
        putPendingZip();
        putMarker();
      },
      'restored',
    ],
    [
      'restore.json with data/ only: finish the pass',
      () => {
        usedDevice();
        putData('data.discard', 'old');
        putData('data', 'restored');
        putPendingZip();
        putMarker();
      },
      'restored',
    ],
    [
      'restore-rollback.json with data/ and data.previous/: the rollback from its first rename',
      () => {
        usedDevice();
        putData('data', 'unchecked');
        putData('data.previous', 'old');
        writeBytes(path('restore-rollback.json'), new Uint8Array());
      },
      'old',
    ],
    [
      'restore-rollback.json with data.previous/ only: the second rename of the rollback',
      () => {
        usedDevice();
        putData('data.failed', 'unchecked');
        putData('data.previous', 'old');
        writeBytes(path('restore-rollback.json'), new Uint8Array());
      },
      'old',
    ],
    [
      'restore-rollback.json with data/ only: finish the rollback',
      () => {
        usedDevice();
        putData('data.failed', 'unchecked');
        putData('data', 'old');
        writeBytes(path('restore-rollback.json'), new Uint8Array());
      },
      'old',
    ],
    [
      'restore-check.started without a marker (ADR-0046 §1)',
      () => {
        usedDevice();
        putData('data', 'restored');
        writeBytes(path('restore-check.started'), new Uint8Array());
      },
      'restored',
    ],
  ])('%s', async (_label, arrange, data) => {
    arrange();

    await openApp();
    expectOnlyNotice();
    // The repair waits for the drawn notice.
    await act(() => jest.advanceTimersByTimeAsync(100));
    expectOnlyNotice();

    await drawNotice();
    expectHomeShows(data);
    await settle();

    // Repair, one opened database, the first screen, and only then the cleanup.
    const { events } = mockRun;
    const inOrder = [
      `create ${REPAIR_GUARD}`,
      'acquire latch',
      'open home.db',
      `delete ${REPAIR_GUARD}`,
      'showed Home, housekeeping requested',
      'create start-cleanup.started',
    ];
    expect(events.filter((event) => inOrder.includes(event))).toEqual(inOrder);
    expect(await cleanupRun()).toBe('done');
    expect(await globalThis.__nordbriseHeimroStartHousekeeping).not.toMatchObject({
      kind: 'not-requested',
    });

    // The next start is a normal one with the same data.
    await screen.unmount();
    endProcess();
    await openApp();
    expectHomeShows(data);
  });

  it.each<[string, () => void]>([
    [
      'no data set is left',
      () => {
        usedDevice();
        putData('data.failed', 'unchecked');
        putData('restore-staging', 'unchecked');
        putMarker();
      },
    ],
    [
      'a file where a folder belongs',
      () => {
        interruptedRestore();
        writeBytes(path('data.failed'), new Uint8Array());
      },
    ],
  ])('what a start refuses, it neither opens nor changes: %s', async (_label, arrange) => {
    arrange();
    const before = entries();

    await openApp();
    expectOnlyNotice();
    await drawNotice();

    expect(screen.getByRole('header', { name: REPAIR_FAILED })).toBeOnTheScreen();
    await settle();
    expect(happened('open home.db')).toBe(0);
    expect(entries()).toEqual(before);
    // Only the steps every start owes ran (ADR-0039 §3, step 3), no cleanup of leftovers and no
    // housekeeping.
    expect(await cleanupRun()).toBe('not-a-normal-start');
    expect(container().excluded).toContain(path('backups'));
    expect(globalThis.__nordbriseHeimroStartHousekeeping).toBeUndefined();
  });

  it.each<[string, DataSet, boolean, RegExp]>([
    ['with a number', 'restored', false, /^(?!.*unverändert).*können fehlen.*Backup-Bildschirm/],
    ['with a log', 'unchecked', true, /^(?!.*unverändert).*können fehlen.*Backup-Bildschirm/],
    ['with neither', 'unchecked', false, /Die Daten sind unverändert/],
  ])(
    'no marker, but restore-staging/ %s: a normal start, which sets it aside and says what happened',
    async (_label, staged, hasLog, text) => {
      usedDevice();
      putData('data', 'old');
      putData('restore-staging', staged);
      if (hasLog) writeBytes(path('restore-staging/home.db-wal'), PHOTO_BYTES);

      await openApp();

      expectHomeShows('old');
      await settle();
      expect(happened('acquire latch')).toBe(0);
      expect(alert).toHaveBeenCalledTimes(1);
      expect(alert).toHaveBeenCalledWith(
        'Wiederherstellung wurde unterbrochen',
        expect.stringMatching(text),
        [{ text: 'OK' }],
      );
      const top = entries().filter((entry) => !entry.includes('/'));
      expect(top).toEqual([
        'backups',
        'data',
        // Only the one that surely holds no entries says so in its name (ADR-0053, addendum).
        expect.stringMatching(
          staged === 'restored' || hasLog
            ? /^data.damaged-[0-9]+$/
            : /^data.damaged-[0-9]+-unused$/,
        ),
        'snapshots',
      ]);
      expect(readBytesOf(path(`${top[2]}/home.db`))).toEqual(databases[staged]);
      expect(readBytesOf(path(`${top[2]}/files/${PHOTO}`))).toEqual(PHOTO_BYTES);
    },
  );

  // A power loss undid R11 of a passed restore, and the delete of an earlier restore's notice file.
  it('no marker, restore-staging/ with a number and an old notice file: says it once all the same', async () => {
    usedDevice();
    putData('data', 'old');
    putData('restore-staging', 'restored');
    writeBytes(path('restore-interrupted.noticed'), new Uint8Array());

    await openApp();
    await settle();

    expectHomeShows('old');
    expect(entries()).not.toContain('restore-staging');
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(
      'Wiederherstellung wurde unterbrochen',
      expect.stringMatching(/können fehlen.*Backup-Bildschirm/),
      [{ text: 'OK' }],
    );

    await screen.unmount();
    endProcess();
    await openApp();
    await settle();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(entries()).not.toContain('restore-interrupted.noticed');
  });

  it('no marker and no data: a first start', async () => {
    clearDocuments();

    await openApp();

    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(heldDatabase()?.status.kind).toBe('ready');
    await settle();
    expect(happened('acquire latch')).toBe(0);
  });

  it('keeps the old data if the safety backup is gone, also on the next start (ADR-0029 §8)', async () => {
    usedDevice();
    putData('data.discard', 'old');
    putData('data', 'restored');
    // An older safety backup must not be taken for this restore's.
    writeBytes(path('backups/safety/safety.zip'), PHOTO_BYTES);
    putMarker();

    await openApp();
    await drawNotice();
    await settle();
    expectHomeShows('restored');
    const kept = entries().find((name) => /^data.damaged-[0-9]+$/.test(name)) ?? 'none';
    expect(readBytesOf(path(`${kept}/home.db`))).toEqual(databases.old);

    await screen.unmount();
    endProcess();
    await openApp();
    await settle();
    expectHomeShows('restored');
    expect(readBytesOf(path(`${kept}/home.db`))).toEqual(databases.old);
    expect(entries()).toContain(`${kept}/files/${PHOTO}`);
    expect(entries()).toContain('backups/safety/safety.zip');
  });
});

// The database never got its first page, for example because storage was full, and then a restore was
// interrupted (ADR-0053, addendum).
describe('an interrupted restore on a new device with an empty home.db (#419)', () => {
  /** A new device whose `home.db` stayed empty, with a `restore-staging/` that holds `staged`. */
  function newDevice(staged: DataSet): void {
    usedDevice();
    makeFolder(path('data'));
    writeBytes(path('data/home.db'), new Uint8Array());
    putData('restore-staging', staged);
  }

  /** A start of a new process; the database opens only if `opens`. */
  async function start({ opens }: { readonly opens: boolean }): Promise<void> {
    endProcess();
    mockRun.events = [];
    container().beforeCall = (call) => {
      mockRun.events.push(call);
      if (!opens && call === 'open home.db') throw new MockForeignError('full');
    };
    await openApp();
    await settle();
  }

  const failure = () => {
    const status = heldDatabase()?.status;
    return status?.kind === 'failed' ? status.reason : null;
  };
  const topFolders = () => entries().filter((entry) => !entry.includes('/'));
  const aside = () => topFolders().filter((name) => name.startsWith('data.'));

  it('does not lock the app, however often it happens', async () => {
    newDevice('unchecked');
    for (const attempt of [1, 2, 3]) {
      if (attempt > 1) putData('restore-staging', 'unchecked');
      await start({ opens: false });
      expect(failure()).toBe('unexpected');
      expect(await cleanupRun()).toBe('done');
      expect(topFolders()).not.toContain('restore-staging');
      expect(aside()).toHaveLength(attempt);
      await screen.unmount();
    }

    await start({ opens: true });

    expect(heldDatabase()?.status.kind).toBe('ready');
    // Nothing was deleted for it (ADR-0055 §4).
    expect(aside()).toHaveLength(3);
    for (const folder of aside()) {
      expect(readBytesOf(path(`${folder}/home.db`))).toEqual(databases.unchecked);
      expect(readBytesOf(path(`${folder}/files/${PHOTO}`))).toEqual(PHOTO_BYTES);
    }
  });

  it.each<[string, () => void]>([
    ['with a number', () => newDevice('restored')],
    [
      'with a log',
      () => {
        newDevice('unchecked');
        writeBytes(path('restore-staging/home.db-wal'), PHOTO_BYTES);
      },
    ],
  ])('still opens no empty database if the staging may have been used: %s', async (_label, put) => {
    put();
    await start({ opens: false });
    await screen.unmount();
    const before = entries();

    await start({ opens: true });

    expect(failure()).toBe('data-folder-unexpected');
    expect(happened('open home.db')).toBe(0);
    expect(aside()).toEqual([expect.stringMatching(/^data.damaged-[0-9]+$/)]);
    expect(entries()).toEqual(before);
  });
});

describe('the notice', () => {
  it('stays through the back button', async () => {
    interruptedRestore();

    await openApp();
    await act(() => {
      expect([...mockBackListeners].reverse().some((listener) => listener() === true)).toBe(true);
    });
    expectOnlyNotice();

    await drawNotice();
    expectHomeShows('restored');
  });

  // Expo Router draws its page for an unknown route in place of the root layout (#487).
  describe.each([
    ['a known route', `property/edit?propertyId=${PROPERTY_ID}`],
    ['an unknown route', 'gibtsnicht'],
  ])('and a link to %s', (_label, link) => {
    it('stays if the link arrives meanwhile, and the app is at Home afterwards', async () => {
      interruptedRestore();
      const app = await openApp();

      await openLink(`heimro://${link}`);
      expectOnlyNotice();
      expect(app.getPathname()).toBe('/');

      await drawNotice();
      expectHomeShows('restored');
      expect(app.getPathname()).toBe('/');
      await openLink('heimro://more/backup');
      expect(app.getPathname()).toBe('/more/backup');
    });

    it('is shown if the app was started with the link, and the app is at Home afterwards', async () => {
      interruptedRestore();

      const app = await openApp(`/${link}`);
      expectOnlyNotice();

      await drawNotice();
      expectHomeShows('restored');
      expect(app.getPathname()).toBe('/');
      await openLink('heimro://more/backup');
      expect(app.getPathname()).toBe('/more/backup');
    });

    it('changes nothing about the link without a repair', async () => {
      usedDevice();
      putData('data', 'old');
      const pathname = `/${link}`.replace(/[?].*$/, '');

      const started = await openApp(`/${link}`);
      expect(started.getPathname()).toBe(pathname);
      await screen.unmount();

      const app = await openApp();
      expectHomeShows('old');
      await openLink(`heimro://${link}`);
      expect(app.getPathname()).toBe(pathname);
    });
  });

  it('is read out, and names what to do', async () => {
    // React Native's own Jest setup mocks it.
    const announce = jest.mocked(AccessibilityInfo.announceForAccessibility);
    announce.mockClear();
    interruptedRestore();

    await openApp();

    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(expect.stringContaining('bitte offen lassen'));
    // Android reads it as a live region.
    expect(noticeView().props.accessibilityLiveRegion).toBe('assertive');
    await drawNotice();
  });

  it('stays over a Fast Refresh, which starts no second repair', async () => {
    interruptedRestore();
    await openApp();

    await act(() => loadApp());
    expectOnlyNotice();
    await drawNotice();
    expectHomeShows('restored');
    await act(() => loadApp());

    expectHomeShows('restored');
    expect(happened('acquire latch')).toBe(1);
    expect(happened('open home.db')).toBe(1);
  });
});

describe('the crash guard at its limit (ADR-0046 §2)', () => {
  it('loads no native module at all, not even for the start cleanup', async () => {
    interruptedRestore();
    writeBytes(path(REPAIR_GUARD), asBytes(guardRecord('1.4.0+12', 3)));
    const before = entries();

    await openApp();
    await drawNotice();
    await settle();

    expect(screen.getByRole('header', { name: REPAIR_FAILED })).toBeOnTheScreen();
    expect(cleanupRun()).toBeNull();
    expect(mockRun.events).toEqual(['showed Home, housekeeping not requested']);
    expect(entries()).toEqual(before);

    // The user asks for it: the repair runs all the same (ADR-0046 §4), and the cleanup after it.
    await fireEvent.press(screen.getByRole('button', { name: RETRY }));
    await drawNotice();
    await settle();
    expectHomeShows('restored');
    expect(await cleanupRun()).toBe('done');
  });
});

describe('after a failed repair (#305)', () => {
  /** The second rename of R11 fails from now on, as with a full disk or a locked folder. */
  function failRename(): void {
    container().beforeCall = (call) => {
      mockRun.events.push(call);
      if (call.startsWith('rename restore-staging '))
        throw new MockForeignError('EIO /private/secret');
    };
  }

  function repairWorksAgain(): void {
    container().beforeCall = (call) => void mockRun.events.push(call);
  }

  it('tries again behind the notice, fails again, and shows the data once it succeeds', async () => {
    const openUrl = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    interruptedRestore();
    failRename();
    await openApp();
    await drawNotice();

    // A message for the user: no path, no error text, no code.
    expect(screen.getByRole('header', { name: REPAIR_FAILED })).toBeOnTheScreen();
    expect(screen.queryByText(NOT_LOADED)).toBeNull();
    expect(screen.queryByText(/secret|EIO|staging|restore-/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: SUPPORT }));
    const draft = decodeURIComponent(String(openUrl.mock.calls[0]?.[0]));
    expect(draft).toContain('code: restore-recovery-failed');
    expect(draft).toContain('details: staging-to-data');
    expect(draft).not.toMatch(/secret|EIO|Haus/);

    await fireEvent.press(screen.getByRole('button', { name: RETRY }));
    expect(screen.getByRole('header', { name: NOTICE })).toBeOnTheScreen();
    expect(screen.queryByRole('button')).toBeNull();
    // A new notice, so the repair waits until it is drawn too.
    expect(happened('acquire latch')).toBe(1);
    await drawNotice();
    expect(screen.getByRole('header', { name: REPAIR_FAILED })).toBeOnTheScreen();
    expect(happened('acquire latch')).toBe(2);
    expect(globalThis.__nordbriseHeimroStartHousekeeping).toBeUndefined();

    repairWorksAgain();
    await fireEvent.press(screen.getByRole('button', { name: RETRY }));
    await drawNotice();

    expectHomeShows('restored');
    expect(happened('acquire latch')).toBe(3);
    expect(globalThis.__nordbriseHeimroStartHousekeeping).toBeDefined();
  });

  it('offers no retry if a connection may still be open after a reload', async () => {
    interruptedRestore();
    // An earlier runtime of this process still holds the latch (ADR-0046 §5).
    container().latchHeld = true;
    const before = entries();

    await openApp();
    await drawNotice();
    await settle();

    expect(screen.getByRole('header', { name: RESTART_REQUIRED })).toBeOnTheScreen();
    expect(screen.getByText(/das Telefon neu starten/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
    expect(screen.getByRole('button', { name: SUPPORT })).toBeOnTheScreen();
    expect(happened('open home.db')).toBe(0);
    expect(entries()).toEqual(before);
  });

  it('takes the retry away once it finds out that only a restart helps', async () => {
    interruptedRestore();
    // At the limit the automatic run asks nobody, so the start does not know about the latch.
    writeBytes(path(REPAIR_GUARD), asBytes(guardRecord('1.4.0+12', 3)));
    container().latchHeld = true;
    await openApp();
    await drawNotice();
    expect(screen.getByRole('header', { name: REPAIR_FAILED })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: RETRY }));
    await drawNotice();

    expect(screen.getByRole('header', { name: RESTART_REQUIRED })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
  });

  it('shows the message on a linked screen too, and Home with the data after the retry', async () => {
    interruptedRestore();
    failRename();
    const app = await openApp();
    await drawNotice();
    await openLink(`heimro://property/edit?propertyId=${PROPERTY_ID}`);
    expect(app.getPathname()).toBe('/property/edit');
    expect(screen.getByRole('header', { name: REPAIR_FAILED })).toBeOnTheScreen();

    repairWorksAgain();
    await fireEvent.press(screen.getByRole('button', { name: RETRY }));
    await drawNotice();

    // The notice took the place of the screens, so the app begins at Home again.
    expectHomeShows('restored');
  });
});

describe('next to a restore in the running app (#367)', () => {
  const COVER = 'Backup wird wiederhergestellt';

  /** A restore that goes on until the test ends it. */
  async function startRestore(): Promise<() => Promise<void>> {
    let end: (result: LiveRestoreResult) => void = () => undefined;
    await act(() => {
      void runShownRestore(() => new Promise((resolve) => (end = resolve)), {
        onError: () => undefined,
        withoutData: false,
        actions: {},
      });
    });
    return () =>
      act(async () => end({ outcome: { status: 'cancelled' }, database: heldDatabase() }));
  }

  // From R10 to the renewal the slot looks like a failed repair, without the need of a restart.
  it('shows no retry of the repair while the restore runs, and starts none', async () => {
    interruptedRestore();
    container().beforeCall = (call) => {
      mockRun.events.push(call);
      if (call.startsWith('rename restore-staging ')) throw new MockForeignError('EIO');
    };
    await openApp();
    await drawNotice();
    expect(screen.getByRole('button', { name: RETRY })).toBeOnTheScreen();

    const end = await startRestore();
    expect(heldDatabase()?.status).toMatchObject({
      reason: 'restore-recovery-failed',
      restartRequired: false,
    });
    expect(screen.queryByText(RETRY)).toBeNull();
    // Not awaited: a repair that starts would wait for its notice.
    await act(() => void retryLiveRepair());
    expect(screen.getByRole('header', { name: COVER })).toBeOnTheScreen();
    expect(globalThis.__nordbriseHeimroAppStart?.repair).toBeNull();
    await end();
    expect(screen.queryByText(RETRY)).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Weiter' }));
    await fireEvent.press(screen.getByRole('button', { name: RETRY }));
    expect(screen.getByRole('header', { name: NOTICE })).toBeOnTheScreen();
    await drawNotice();
  });

  it('draws only the notice while a repair runs, and the restore after it', async () => {
    interruptedRestore();
    await openApp();

    const end = await startRestore();
    expect(screen.getByText(NOTICE)).toBeOnTheScreen();
    expect(screen.queryByText(COVER, { includeHiddenElements: true })).toBeNull();
    await drawNotice();

    expect(screen.getByText(COVER)).toBeOnTheScreen();
    expect(screen.queryByText(NOTICE)).toBeNull();
    // The result of the repair waits until the restore was confirmed.
    expect(alert).not.toHaveBeenCalled();
    await end();
    await fireEvent.press(screen.getByRole('button', { name: 'Weiter' }));
    expect(alert).toHaveBeenCalledTimes(1);
  });
});

describe('the result of the repair (#305, ADR-0046 §6)', () => {
  const RESTORED = 'Backup wiederhergestellt';
  const UNDONE = 'Wiederherstellung rückgängig gemacht';
  const NOTICED = 'restore-interrupted.noticed';

  /** The titles of all messages so far, over every start of the test. */
  const titles = () => jest.mocked(Alert.alert).mock.calls.map(([title]) => title);

  /** Before R11 with an unreadable marker: undone, and `restore-staging/` is set aside. */
  function undoneBeforeSwap(): void {
    usedDevice();
    putData('data', 'old');
    putData('restore-staging', 'unchecked');
    putPendingZip();
    writeBytes(path('restore.json'), asBytes('unreadable'));
  }

  /** The restore has passed, and only its marker is left. */
  function checkedRestore(): void {
    usedDevice();
    putData('data', 'restored');
    putPendingZip();
    putMarker();
  }

  function rolledBack(): void {
    usedDevice();
    putData('data', 'unchecked');
    putData('data.previous', 'old');
    writeBytes(path('restore-rollback.json'), new Uint8Array());
  }

  function rolledBackAndMarked(): void {
    rolledBack();
    putMarker();
  }

  /** As `rolledBack`, but the restored data has a log that is not empty. */
  function rolledBackWithLog(): void {
    rolledBack();
    writeBytes(path('data/home.db-wal'), PHOTO_BYTES);
  }

  /** Every call that `fails` accepts throws from now on; the others are noted. */
  function failCalls(fails: (call: string) => boolean): void {
    container().beforeCall = (call) => {
      mockRun.events.push(call);
      if (fails(call)) throw new MockForeignError('EIO /private/secret');
    };
  }

  /** Whether `call` renames a `restore-staging/` after the user was told about the undo. */
  const renamesStagingAfterUndo = (call: string): boolean =>
    mockRun.events.includes(UNDONE) && call.startsWith('rename restore-staging ');

  async function nextStart(): Promise<void> {
    await screen.unmount();
    endProcess();
    mockRun.events = [];
    failCalls(() => false);
    await openApp();
    await settle();
  }

  it.each<[string, () => void, DataSet, string, RegExp]>([
    ['restored', interruptedRestore, 'restored', RESTORED, /die Daten aus dem Backup/],
    ['undone', undoneBeforeSwap, 'old', UNDONE, /bisherigen Daten sind wieder da/],
    ['rolled back', rolledBack, 'old', UNDONE, /bisherigen Daten sind wieder da/],
    // It must not say that nothing changed (ADR-0055, remaining risk 2).
    [
      'undone, with entries that may be aside',
      rolledBackWithLog,
      'old',
      UNDONE,
      /können fehlen.*Backup-Bildschirm.*nicht öffnen/,
    ],
  ])('is said once, over the data: %s', async (_label, arrange, data, title, text) => {
    arrange();
    await openApp();
    expect(titles()).toEqual([]);

    await drawNotice();
    expectHomeShows(data);
    expect(alert).toHaveBeenCalledWith(
      title,
      expect.stringMatching(text),
      [{ text: 'OK', onPress: expect.any(Function) }],
      { onDismiss: expect.any(Function) },
    );
    await settle();
    await act(() => loadApp());
    expect(titles()).toEqual([title]);
    // The restore left nothing behind, so nothing is left that could hide a later notice.
    expect(entries()).not.toContain(NOTICED);
    expect(entries()).not.toContain('restore-staging');

    await nextStart();
    expect(titles()).toEqual([title]);
    expectHomeShows(data);
  });

  it('is "undone" over the old data if data/ was never moved (#396)', async () => {
    beforeSwap();

    await openApp();
    expectOnlyNotice();
    await drawNotice();
    await settle();

    expectHomeShows('old');
    expect(await cleanupRun()).toBe('done');
    expect(mockRun.events.filter((call) => call.startsWith('rename data'))).toEqual([]);
    expect(titles()).toEqual([UNDONE]);
    expect(entries().filter((name) => name.startsWith('restore'))).toEqual([]);
    expect(entries()).not.toContain('backups/safety/pending.zip');

    await nextStart();
    expectHomeShows('old');
    expect(titles()).toEqual([UNDONE]);
  });

  it('replaces the notice also on the next start if restore-staging/ cannot be renamed', async () => {
    undoneBeforeSwap();
    jest.mocked(Alert.alert).mockImplementation((title) => {
      mockRun.events.push(String(title));
      // An undo at the start sets the folder aside. Only the undo of a running restore (#364) leaves
      // it, so the test puts one there. It has no number: such a restore never got to its check.
      if (title === UNDONE) putData('restore-staging', 'unchecked');
    });
    await openApp();
    failCalls(renamesStagingAfterUndo);
    await drawNotice();
    await settle();

    expect(titles()).toEqual([UNDONE]);
    expect(entries()).toEqual(expect.arrayContaining(['restore-staging', NOTICED]));
    // Never recorded before it was shown.
    expect(mockRun.events.indexOf(`create ${NOTICED}`)).toBeGreaterThan(
      mockRun.events.indexOf(UNDONE),
    );

    await nextStart();
    expect(titles()).toEqual([UNDONE]);
    expect(entries()).not.toContain('restore-staging');
    expect(entries()).not.toContain(NOTICED);
  });

  it.each<[string, () => void]>([
    ['restored', interruptedRestore],
    ['rolled back', rolledBack],
  ])('creates no %s file once restore-staging/ is gone', async (_label, arrange) => {
    arrange();
    await openApp();
    await drawNotice();
    await settle();

    expect(titles()).toHaveLength(1);
    expect(happened(`create ${NOTICED}`)).toBe(0);
  });

  it.each<[string, () => void, DataSet, string]>([
    ['restored', interruptedRestore, 'restored', RESTORED],
    ['undone', rolledBackAndMarked, 'old', UNDONE],
  ])(
    'says "%s" once and shows the data at every start if the marker cannot be deleted (#430)',
    async (_label, arrange, data, title) => {
      arrange();
      for (let start = 0; start < 3; start += 1) {
        failCalls((call) => /^(unlink|delete) restore\.json$/.test(call));
        await openApp();
        await drawNotice();
        await settle();

        expectHomeShows(data);
        expect(titles()).toEqual([title]);
        expect(entries().filter((name) => name.startsWith('restore'))).toEqual(['restore.json']);
        expect(await cleanupRun()).toBe('restore-blocked');
        expect(await globalThis.__nordbriseHeimroStartHousekeeping).toMatchObject({ kind: 'ran' });
        await screen.unmount();
        endProcess();
      }
    },
  );

  it('says "restored" once and shows the data at every start if data.previous/ is stuck (#430)', async () => {
    interruptedRestore();
    for (let start = 0; start < 3; start += 1) {
      failCalls((call) => call.startsWith('rename data.previous '));
      await openApp();
      await drawNotice();
      await settle();

      expectHomeShows('restored');
      expect(titles()).toEqual([RESTORED]);
      expect(entries()).toEqual(expect.arrayContaining(['data.previous/home.db']));
      expect(entries()).not.toContain('restore.json');
      expect(await cleanupRun()).toBe('restore-blocked');
      expect(await globalThis.__nordbriseHeimroStartHousekeeping).toMatchObject({ kind: 'ran' });
      await screen.unmount();
      endProcess();
    }
  });

  it.each<[string, () => void, DataSet, string]>([
    ['restored', interruptedRestore, 'restored', RESTORED],
    ['undone', rolledBackAndMarked, 'old', UNDONE],
  ])(
    'says "%s" after the retry if nobody knew whether the marker may stay',
    async (_label, arrange, data, title) => {
      arrange();
      let isUnclear = false;
      failCalls((call) => {
        const isDelete = /^(unlink|delete) restore\.json$/.test(call);
        isUnclear ||= isDelete;
        return isDelete || (isUnclear && call === 'lstat data');
      });
      await openApp();
      await drawNotice();
      await settle();
      expect(screen.getByRole('header', { name: REPAIR_FAILED })).toBeOnTheScreen();
      expect(entries().filter((name) => name.startsWith('restore'))).toEqual(['restore.json']);
      expect(titles()).toEqual([]);

      failCalls(() => false);
      await fireEvent.press(screen.getByRole('button', { name: RETRY }));
      await drawNotice();

      expectHomeShows(data);
      expect(titles()).toEqual([title]);
    },
  );

  it.each<[string, () => void, DataSet, string]>([
    ['restored', checkedRestore, 'restored', RESTORED],
    ['undone', undoneBeforeSwap, 'old', UNDONE],
  ])(
    'says nothing while the database does not open, and says it once a retry opened it: %s',
    async (_label, arrange, data, title) => {
      arrange();
      failCalls((call) => call === 'open home.db');
      await openApp();
      await drawNotice();
      await settle();

      expect(screen.getByText(NOT_LOADED)).toBeOnTheScreen();
      expect(titles()).toEqual([]);

      failCalls(() => false);
      await act(async () => void (await retryLiveStart()));
      expectHomeShows(data);
      expect(titles()).toEqual([title]);
      // The cleanup has deleted the folder by now, so the file could only hide a later notice.
      expect(entries()).not.toContain('restore-staging');
      expect(entries()).not.toContain(NOTICED);
    },
  );

  describe('if the app ends before it was shown', () => {
    /** Repairs without ever drawing the screens, then ends the process. */
    async function repairThenEnd(options: { readonly cleanUp: boolean }): Promise<void> {
      loadApp();
      const slot = globalThis.__nordbriseHeimroAppStart;
      if (slot?.phase.kind !== 'repairing') throw new Error('test: no repair');
      slot.phase.noticeDrawn();
      await slot.repair;
      if (options.cleanUp) {
        // The cleanup waits at most 5 s for the first screen.
        await jest.advanceTimersByTimeAsync(5_000);
        await cleanupRun();
      }
      expect(titles()).toEqual([]);
      endProcess();
      // The steps of the ended process that still waited never run.
      jest.clearAllTimers();
      mockRun.events = [];
      failCalls(() => false);
    }

    // The message is lost then, and no other one takes its place (ADR-0046 §6).
    it.each<[string, () => void, boolean, DataSet]>([
      ['undone, before the cleanup', undoneBeforeSwap, false, 'old'],
      ['undone, after the cleanup', undoneBeforeSwap, true, 'old'],
      ['rolled back', rolledBack, false, 'old'],
      ['restored', interruptedRestore, false, 'restored'],
    ])('%s', async (_label, arrange, cleanUp, data) => {
      arrange();
      await repairThenEnd({ cleanUp });

      await openApp();
      await settle();

      expect(titles()).toEqual([]);
      expectHomeShows(data);
      expect(happened('acquire latch')).toBe(0);
      expect(await cleanupRun()).toBe('done');
      expect(readBytesOf(path(`data/files/${PHOTO}`))).toEqual(PHOTO_BYTES);
      expect(entries().filter((name) => name.startsWith('restore'))).toEqual([]);
    });

    // Why no message is stored for the next start (#488): the entries it speaks of stay as they are, in
    // a folder the backup screen can show at any time.
    it('in the background, with entries aside: keeps them over the next starts', async () => {
      rolledBackWithLog();
      const database = readBytesOf(path('data/home.db'));
      AppState.currentState = 'background';
      try {
        await openApp();
        await drawNotice();
        await settle();
        expect(titles()).toEqual([]);
      } finally {
        AppState.currentState = 'active';
      }

      await nextStart();
      await nextStart();

      expect(titles()).toEqual([]);
      expectHomeShows('old');
      const [aside, ...others] = entries().filter((name) => /^data[.][^/]+$/.test(name));
      expect(aside).toMatch(/^data[.]damaged-[0-9]+$/);
      expect(others).toEqual([]);
      expect(readBytesOf(path(`${aside}/home.db`))).toEqual(database);
      expect(readBytesOf(path(`${aside}/home.db-wal`))).toEqual(PHOTO_BYTES);
      expect(readBytesOf(path(`${aside}/files/${PHOTO}`))).toEqual(PHOTO_BYTES);
    });
  });
});

describe('the backup screen after a failed repair (#305)', () => {
  it('names the failed step in the support draft', async () => {
    // React Native's own Jest setup mocks it, so the calls of earlier tests are still there.
    const openUrl = jest.mocked(Linking.openURL);
    openUrl.mockClear();
    openUrl.mockResolvedValue(undefined);
    interruptedRestore();
    container().beforeCall = (call) => {
      if (call.startsWith('rename restore-staging ')) {
        throw new MockForeignError('EIO /private/secret');
      }
    };
    await openApp();
    await drawNotice();
    await openLink('heimro://more/backup');

    expect(screen.getByRole('header', { name: REPAIR_FAILED })).toBeOnTheScreen();
    // This is the backup screen, not the message on Home, which has the retry.
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: SUPPORT }));

    const draft = decodeURIComponent(String(openUrl.mock.calls[0]?.[0]));
    expect(draft).toContain('code: restore-recovery-failed');
    expect(draft).toContain('details: staging-to-data');
  });

  it('asks only for the restart if nothing else helps', async () => {
    interruptedRestore();
    container().latchHeld = true;
    await openApp();
    await drawNotice();
    await openLink('heimro://more/backup');

    expect(screen.getByRole('header', { name: RESTART_REQUIRED })).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: REPAIR_FAILED })).toBeNull();
    // The privacy text says only what holds for every restore (#292), never that one was interrupted.
    expect(
      screen.queryByText(/Wiederherstellung wurde|unterbrochen|nicht abgeschlossen/),
    ).toBeNull();
  });
});

describe('a document directory that cannot be listed (ADR-0046 §1)', () => {
  /** A start that cannot list the folder, which then works again. */
  async function startUnlisted(): Promise<void> {
    mockRun.listFails = true;
    await openApp();
    await settle();
    mockRun.listFails = false;
  }

  it('opens nothing, and logs only fixed names', async () => {
    interruptedRestore();
    const before = entries();

    await startUnlisted();

    expect(screen.getByText(NOT_LOADED)).toBeOnTheScreen();
    // Another caller, such as the manual backup, opens nothing either, though listing works again.
    expect(startLiveDatabase()).toMatchObject({ kind: 'failed', reason: 'unexpected' });
    expect(happened('open home.db')).toBe(0);
    expect(entries()).toEqual(before);
    expect(errors).toHaveBeenCalledWith('Looking for a restore marker failed', {
      name: 'Error',
      code: 'error',
      step: 'database-start',
    });
    expect(JSON.stringify(jest.mocked(console.error).mock.calls)).not.toContain('secret');
  });

  it.each<[string, () => void]>([
    ['restore.json', interruptedRestore],
    [
      'only restore-check.started',
      () => {
        usedDevice();
        putData('data', 'restored');
        writeBytes(path('restore-check.started'), new Uint8Array());
      },
    ],
  ])('"Erneut versuchen" repairs first if it finds %s', async (_label, arrange) => {
    arrange();
    await startUnlisted();
    mockRun.events = [];

    // Two taps: one repair, and the same result for both.
    const first = retryLiveStart();
    const second = retryLiveStart();
    await act(() => jest.advanceTimersByTimeAsync(100));
    expect(screen.getByRole('header', { name: NOTICE })).toBeOnTheScreen();
    expect(mockRun.events).toEqual([]);
    await drawNotice();

    expectHomeShows('restored');
    const { outcome, repair, dataAccess } = await first;
    expect(outcome).toEqual({ kind: 'repair-needed' });
    expect(repair?.started).toBe(heldDatabase());
    expect((await second).repair).toBe(repair);
    expect(happened('showed Home, housekeeping requested')).toBe(1);
    expect(dataAccess.kind).toBe('ready');
    expect(happened('acquire latch')).toBe(1);
    expect(mockRun.events.indexOf('acquire latch')).toBeLessThan(
      mockRun.events.indexOf('open home.db'),
    );
  });

  it('"Erneut versuchen" keeps the screens after the same failure, and builds them anew after another', async () => {
    usedDevice();
    putData('data', 'old');
    await startUnlisted();
    const homes = (): number =>
      mockRun.events.filter((event) => event.startsWith('showed Home')).length;
    const retry = async () => {
      let retried: Awaited<ReturnType<typeof retryLiveStart>> | undefined;
      await act(async () => {
        retried = await retryLiveStart();
      });
      return retried;
    };

    // Still not known: from the second time on, the slot holds the very same start. (The first time
    // it is another object only because each start here loads the modules anew.)
    mockRun.listFails = true;
    await retry();
    const before = homes();
    expect(await retry()).toMatchObject({ outcome: { kind: 'retried' }, repair: null });
    expect(homes()).toBe(before);
    mockRun.listFails = false;

    // Two starts that fail while opening: each is a start of its own.
    container().beforeCall = (call) => {
      if (call === 'open home.db') throw new Error('fake: cannot open');
    };
    await retry();
    expect(homes()).toBe(before + 1);
    await retry();
    expect(homes()).toBe(before + 2);
    expect(screen.getByText(NOT_LOADED)).toBeOnTheScreen();

    container().beforeCall = () => undefined;
    expect(await retry()).toMatchObject({ dataAccess: { kind: 'ready' } });
    expectHomeShows('old');
  });
});
