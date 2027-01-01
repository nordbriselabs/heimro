// A restore where the app found no data (#518, ADR-0057), from the real root layout with the real screens,
// start, repair and restore over real files and real SQLite in a temp folder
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
import { sql } from 'drizzle-orm';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';

import * as nativeIntent from '../../app/+native-intent';
import { de } from '../../i18n/de';
import { heldDatabase } from '../../services/database/live-database-slot';
import { spyOnAlert, type AlertSpy } from '../../test-support/alert-spy';
import { craftBackup, inWalMode } from '../../test-support/crafted-backup';
import {
  makeFolder,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../test-support/node-expo-platform';
import { storedZip } from '../../test-support/stored-zip';
import { entriesOf } from '../../test-support/zip-entries';

type Platform = typeof import('../../test-support/node-expo-platform');

/** The container, the file the next file dialog gives, and each shared file as the target app reads it. */
const mockRun: {
  container: NodeContainer | null;
  picked: Uint8Array;
  picks: number;
  shared: Uint8Array[];
} = {
  container: null,
  picked: new Uint8Array(),
  picks: 0,
  shared: [],
};

jest.mock('expo-sharing', () => ({
  isAvailableAsync: () => Promise.resolve(true),
  shareAsync: (uri: string) => {
    const platform = jest.requireActual<Platform>('../../test-support/node-expo-platform');
    mockRun.shared.push(platform.readBytesOf(decodeURIComponent(new URL(uri).pathname)));
    return Promise.resolve();
  },
}));

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (!['StoredFileStat', 'BackupExclusion', 'DocumentPicker'].includes(name)) {
        return actual.requireNativeModule(name);
      }
      const platform = jest.requireActual<Platform>('../../test-support/node-expo-platform');
      const { container } = mockRun;
      if (container === null) throw new Error('test: no container');
      if (name === 'DocumentPicker') {
        return {
          pickDocument: async () => {
            const folder = `${container.caches}/DocumentPicker`;
            if (!container.cacheEntries().includes('DocumentPicker')) platform.makeFolder(folder);
            mockRun.picks += 1;
            const number = String(mockRun.picks).padStart(12, '0');
            const path = `${folder}/3b241101-e2bb-4255-8caf-${number}.bin`;
            platform.writeBytes(path, mockRun.picked);
            return path;
          },
        };
      }
      const native = platform.createNodeNativeModules(container)(name) as object;
      return { ...native, countJavaScriptRuntimes: () => 1 };
    },
  };
});
jest.mock('expo-file-system', () => {
  const platform = jest.requireActual<Platform>('../../test-support/node-expo-platform');
  mockRun.container ??= platform.createNodeContainer();
  return platform.createNodeFileSystem(mockRun.container);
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
const BackupRoute = jest.requireActual<typeof import('../../app/(tabs)/more/backup')>(
  '../../app/(tabs)/more/backup',
).default;
const { startLiveDatabase } = jest.requireActual<
  typeof import('../../services/database/live-database')
>('../../services/database/live-database');

const ROUTES = {
  _layout: RootLayout,
  index: HomeScreen,
  'more/backup': BackupRoute,
  '+native-intent': nativeIntent,
};

const RESTORE = 'Backup wiederherstellen';
const YES = 'Wiederherstellen';
const WAYS_OUT = 'Backups und Support';
const NAME = 'Haus aus dem Backup';
const PROPERTY_ID = '01900000-0000-7000-8000-0000000000a1';
const BYTES = new Uint8Array([1, 2, 3]);
const PENDING = 'backups/safety/pending.zip';

/** A migrated `home.db` with a property, with and without the number of a passed check. */
let databases: Readonly<Record<'checked' | 'unchecked', Uint8Array>>;
let alert: AlertSpy;

function container(): NodeContainer {
  if (mockRun.container === null) throw new Error('test: no container');
  return mockRun.container;
}

const path = (name: string): string => `${container().documents}/${name}`;
const topEntries = (): string[] =>
  container()
    .documentEntries()
    .filter((name) => !name.includes('/'));

/** The process ends: connections close, the latch is free, `globalThis` is new. */
function endProcess(): void {
  for (const close of [...container().connections]) close();
  container().latchHeld = false;
  globalThis.__nordbriseWalloryLiveDatabase = undefined;
  globalThis.__nordbriseWalloryDataLock = undefined;
  globalThis.__nordbriseHeimroRestoreRecovery = undefined;
  globalThis.__nordbriseHeimroDataAccess = undefined;
  globalThis.__nordbriseHeimroStartCleanup = undefined;
  globalThis.__nordbriseHeimroStartHousekeeping = undefined;
  globalThis.__nordbriseHeimroRestoreNotice = undefined;
  globalThis.__nordbriseHeimroAppStart = undefined;
  globalThis.__nordbriseHeimroShownRestore = undefined;
  globalThis.__nordbriseHeimroFileSaveGuard = undefined;
  globalThis.__nordbriseHeimroSnapshotKeeping = undefined;
}

function clearDocuments(): void {
  for (const name of topEntries()) removeTree(path(name));
}

/** What is left where `data/` is lost; the leftover cleanup would delete or rename some of it. */
const LEFT: readonly (readonly [string, Uint8Array | null])[] = [
  ['snapshots', null],
  ['snapshots/pre-migration-1-2-5.db', BYTES],
  ['backups', null],
  ['backups/safety', null],
  ['backups/safety/safety.zip', storedZip()],
  [PENDING, storedZip()],
  ['backups/manual', null],
  ['backups/manual/1700000000000', null],
  ['backups/manual/1700000000000/Heimro-Backup.zip', storedZip()],
  ['data.damaged-5', null],
  ['data.damaged-5/home.db', BYTES],
];

/** Once the app has data again, the start cleanup gives `pending.zip` its kept name (ADR-0057 §6). */
function expectAllLeft({ isPendingKept = false } = {}): void {
  const kept = container()
    .documentEntries()
    .filter((name) => /^backups[/]safety[/]kept-[0-9]+[.]zip$/.test(name));
  expect(kept).toHaveLength(isPendingKept ? 1 : 0);
  for (const name of kept) expect(readBytesOf(path(name))).toEqual(storedZip());
  for (const [name, bytes] of LEFT) {
    if (isPendingKept && name === PENDING) continue;
    if (bytes === null) expect(container().documentEntries()).toContain(name);
    else expect(readBytesOf(path(name))).toEqual(bytes);
  }
}

/** A start of the app at `url` in a new process. */
async function openApp(url: string): Promise<void> {
  jest.isolateModules(() => void jest.requireActual('../../app/_layout'));
  await renderRouter(ROUTES, { initialUrl: url });
  const repair = globalThis.__nordbriseHeimroAppStart?.repair;
  if (repair != null) {
    // The system draws the notice, and the repair runs to its end.
    let view = screen.getByText(de.restoreRepair.title).parent;
    while (view !== null && view.props.accessibilityRole !== 'alert') view = view.parent;
    if (view === null) throw new Error('test: no notice');
    await fireEvent(view, 'layout');
    await act(async () => void (await repair));
  }
  await settle();
}

/** Lets everything that waits go on. The restore reads files between timers. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 50; round += 1) await jest.advanceTimersByTimeAsync(20);
  });
}

const button = (name: string) => screen.getByRole('button', { name });
async function press(name: string): Promise<void> {
  await fireEvent.press(button(name));
  await settle();
}

beforeAll(() => {
  const createDatabase = (isChecked: boolean): Uint8Array => {
    endProcess();
    clearDocuments();
    startLiveDatabase();
    const status = heldDatabase()?.status;
    if (status?.kind !== 'ready') throw new Error('test: the database did not start');
    status.database.all(
      sql`INSERT INTO property (id, name, created_at, updated_at) VALUES (${PROPERTY_ID}, ${NAME}, 1, 1)`,
    );
    if (isChecked) writeRestoreNumber(status.database, 1_798_761_600_000);
    else {
      const [row] = status.database.all<{ version: number }>(
        sql`SELECT max(version) AS version FROM schema_migration`,
      );
      const copy = `${container().root}/copy.db`;
      status.database.all(sql`VACUUM INTO ${copy}`);
      mockRun.picked = craftBackup(
        [{ name: 'database.sqlite', data: inWalMode(readBytesOf(copy)) }],
        { schemaVersion: row?.version ?? 0 },
      );
    }
    endProcess();
    return readBytesOf(path('data/home.db'));
  };
  databases = { checked: createDatabase(true), unchecked: createDatabase(false) };
});

// Every start loads the root layout's modules anew.
jest.setTimeout(30_000);

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  alert = spyOnAlert();
  endProcess();
  clearDocuments();
  for (const [name, bytes] of LEFT) {
    if (bytes === null) makeFolder(path(name));
    else writeBytes(path(name), bytes);
  }
});

afterEach(async () => {
  await settle();
  jest.restoreAllMocks();
});

afterAll(() => {
  endProcess();
  container().remove();
});

describe('the app without data/, next to snapshots/', () => {
  it('restores a picked backup, and Home shows its data without a restart', async () => {
    await openApp('/');
    expect(screen.queryByText(NAME)).toBeNull();
    await press(WAYS_OUT);

    await press(RESTORE);
    expect(alert.last().title).toBe(de.restoreWithoutData.confirmation.title);
    expectAllLeft();
    expect(topEntries()).not.toContain('data');
    await alert.press(YES);
    await settle();

    expect(screen.getByRole('header', { name: 'Backup wiederhergestellt' })).toBeOnTheScreen();
    await press('Weiter');
    // The backup screen behind it is that of a normal start now.
    expect(button('Backup erstellen')).toBeEnabled();
    expect(screen.queryByText(de.restoreWithoutData.intro)).toBeNull();
    await act(() => router.navigate('/'));
    await settle();
    expect(screen.getByRole('header', { name: NAME })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: WAYS_OUT })).toBeNull();
    expectAllLeft();
    expect(topEntries().sort()).toEqual(['backups', 'data', 'data.damaged-5', 'snapshots']);
    // The unencrypted copy of the picked file is gone.
    expect(
      container()
        .cacheEntries()
        .filter((name) => name.endsWith('.bin')),
    ).toEqual([]);

    await screen.unmount();
    endProcess();
    await openApp('/');
    expect(screen.getByRole('header', { name: NAME })).toBeOnTheScreen();
  });

  // #452: what is left of the lost data can be seen, shared and deleted afterwards, and nothing else with it.
  it('shows, shares and deletes the copies of the lost data after the restore, never the own ones', async () => {
    const OLD = 'snapshots/pre-migration-1-2-6.db';
    const OWN = 'snapshots/pre-migration-2-3-7.db';
    writeBytes(path(OLD), databases.unchecked);
    mockRun.shared = [];
    await openApp('/more/backup');
    expect(screen.queryByText(de.backup.copiesBeforeRestore.title)).toBeNull();
    await press(RESTORE);
    await alert.press(YES);
    await settle();
    await press('Weiter');
    // As an update copies it, so it has the number of the restore.
    const status = heldDatabase()?.status;
    if (status?.kind !== 'ready') throw new Error('test: the database is not open');
    status.database.all(sql`VACUUM INTO ${path(OWN)}`);
    const own = readBytesOf(path(OWN));

    expect(screen.getByRole('header', { name: de.backup.copiesBeforeRestore.title })).toBeVisible();
    expect(screen.getAllByText(/^Kopie vom /)).toHaveLength(1);
    await press(de.backup.copiesBeforeRestore.share.label_one);
    expect(alert.last().message).toBe(de.supportData.confirm.messageCopies);
    expect(container().cacheEntries()).not.toContain('support');
    await alert.press(de.supportData.confirm.share);
    await settle();

    expect(mockRun.shared).toHaveLength(1);
    const entries = entriesOf(mockRun.shared[0] ?? new Uint8Array());
    expect([...entries.keys()]).toEqual(['manifest.json', OLD]);
    expect(entries.get(OLD)).toEqual(databases.unchecked);
    const manifest = String.fromCharCode(...(entries.get('manifest.json') ?? []));
    expect(JSON.parse(manifest)).toMatchObject({ state: 'copies-before-restore' });
    // The copy with the cut header is unclear, so it is missing in the file and the user is told.
    expect(screen.getByText(de.supportData.missing.copies)).toBeOnTheScreen();
    expect(screen.getByText(de.supportData.shared)).toBeOnTheScreen();
    expect(readBytesOf(path(OLD))).toEqual(databases.unchecked);

    await press(de.backup.copiesBeforeRestore.delete.label_one);
    await alert.press(de.backup.delete.action);
    await settle();

    expect(screen.getByText(de.backup.copiesBeforeRestore.delete.deleted_one)).toBeOnTheScreen();
    expect(container().documentEntries()).not.toContain(OLD);
    expect(readBytesOf(path(OWN))).toEqual(own);
    expectAllLeft();
    expect(topEntries().sort()).toEqual(['backups', 'data', 'data.damaged-5', 'snapshots']);
    // Leaving the screen deletes the shared file.
    expect(
      container()
        .cacheEntries()
        .some((name) => name.endsWith('.zip')),
    ).toBe(true);
    await act(() => router.navigate('/'));
    await settle();
    expect(
      container()
        .cacheEntries()
        .some((name) => name.endsWith('.zip')),
    ).toBe(false);
    expect(screen.getByRole('header', { name: NAME })).toBeOnTheScreen();
  });

  // The source may be the last copy of the data, so it stays as it is, under its own name (ADR-0057 §6).
  it.each([
    ['backups/safety/safety.zip', /^Sicherheits-Backup.* wiederherstellen$/],
    ['backups/manual/1700000000000/Heimro-Backup.zip', /^Backup vom .* wiederherstellen$/],
  ])('restores %s from its list and only reads it', async (zip, name) => {
    removeTree(path(zip));
    writeBytes(path(zip), mockRun.picked);
    const entries = container().documentEntries();
    const picks = mockRun.picks;
    await openApp('/more/backup');

    await fireEvent.press(screen.getByRole('button', { name }));
    await settle();
    expect(alert.last().title).toBe(de.restoreWithoutData.confirmation.title);
    await alert.press(YES);
    await settle();

    expect(screen.getByRole('header', { name: 'Backup wiederhergestellt' })).toBeOnTheScreen();
    expect(readBytesOf(path(zip))).toEqual(mockRun.picked);
    expect(readBytesOf(path(PENDING))).toEqual(storedZip());
    const isData = (entry: string): boolean => entry.split('/')[0] === 'data';
    expect(
      container()
        .documentEntries()
        .filter((entry) => !isData(entry)),
    ).toEqual(entries);
    expect(mockRun.picks).toBe(picks);
    await press('Weiter');
    await act(() => router.navigate('/'));
    await settle();
    expect(screen.getByRole('header', { name: NAME })).toBeOnTheScreen();
  });

  it.each([
    ['surely unused', false, de.repairResult.undoneNoEarlierData],
    ['maybe with entries', true, de.repairResult.undoneNoEarlierDataEntriesAside],
  ] as const)(
    'undoes an interrupted one (%s), and both that the message names is on the screen',
    async (_, hasLog, text) => {
      makeFolder(path('restore-staging'));
      writeBytes(path('restore-staging/home.db'), databases.unchecked);
      if (hasLog) writeBytes(path('restore-staging/home.db-wal'), BYTES);

      await openApp('/');

      expect(alert.last()).toMatchObject({ title: text.title, message: text.message });
      expect(topEntries()).not.toContain('data');
      expectAllLeft();
      await press(WAYS_OUT);
      expect(button(RESTORE)).toBeEnabled();
      expect(screen.getAllByText(/^Ältere .*Daten,/).length).toBe(hasLog ? 2 : 1);
    },
  );

  it('finishes a restore that had passed without a marker, and says it again after a power loss', async () => {
    makeFolder(path('restore-staging'));
    writeBytes(path('restore-staging/home.db'), databases.checked);

    for (const time of ['first', 'after the rename was taken back']) {
      await openApp('/');

      expect([time, alert.last().title]).toEqual([time, de.repairResult.restored.title]);
      expect(screen.getByRole('header', { name: NAME })).toBeOnTheScreen();
      expectAllLeft({ isPendingKept: true });
      await screen.unmount();
      endProcess();
      const data = readBytesOf(path('data/home.db'));
      removeTree(path('data'));
      makeFolder(path('restore-staging'));
      writeBytes(path('restore-staging/home.db'), data);
    }
    expect(alert.shown()).toHaveLength(2);
  });
});
