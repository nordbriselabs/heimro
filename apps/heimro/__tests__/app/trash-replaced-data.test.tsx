// "Endgültig löschen" and "Papierkorb leeren" while the data are replaced (#354): the trash route
// with its live wiring, over real files and real SQLite in a temp folder
// (`test-support/node-expo-platform.ts`). Only the platform modules are replaced. Synthetic data.
//
// The new start opens the very same data again, so the confirmed group is there unchanged, as in a
// backup made after it went to the trash: home-core's check of the group cannot tell them apart.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { sql } from 'drizzle-orm';

import { appDataLock } from '../../services/backup/data-lock';
import {
  DataAccessProvider,
  useRenewableDataAccess,
} from '../../services/data-access/data-access-context';
import { heldDatabase, releaseDatabase } from '../../services/database/live-database-slot';
import { spyOnAlert, type AlertSpy } from '../../test-support/alert-spy';
import {
  makeFolder,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../test-support/node-expo-platform';

type Platform = typeof import('../../test-support/node-expo-platform');

/** The one container of this file; its folders are deleted after each test. */
const mockCurrent: { container: NodeContainer | null } = { container: null };

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name !== 'StoredFileStat') return actual.requireNativeModule(name);
      const platform = jest.requireActual<Platform>('../../test-support/node-expo-platform');
      if (mockCurrent.container === null) throw new Error('test: no container');
      return platform.createNodeNativeModules(mockCurrent.container)(name);
    },
  };
});
jest.mock('expo-file-system', () => {
  const platform = jest.requireActual<Platform>('../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  return platform.createNodeFileSystem(mockCurrent.container);
});
jest.mock('expo-sqlite', () =>
  jest.requireActual<Platform>('../../test-support/node-expo-platform').createNodeSqlite(),
);
jest.mock('expo-crypto', () => ({
  getRandomValues: (array: Uint8Array) => array.fill(0x5a),
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../test-support/fake-focus')>(
    '../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const PROPERTY_ID = '01900000-0000-7000-8000-0000000000a1';
const PHOTO_ID = '01900000-0000-7000-8000-0000000000c1';
const PHOTO_FILE = `data/files/photo/${PHOTO_ID}.jpg`;

const TrashRoute = jest.requireActual<typeof import('../../app/(tabs)/more/trash')>(
  '../../app/(tabs)/more/trash',
).default;
const { liveDataAccess, renewLiveDataAccess } = jest.requireActual<
  typeof import('../../services/data-access/live-data-access')
>('../../services/data-access/live-data-access');
const { startLiveDatabase } = jest.requireActual<
  typeof import('../../services/database/live-database')
>('../../services/database/live-database');

/** Runs `statement` on the live database. */
function execute(statement: ReturnType<typeof sql>): unknown[] {
  const connection = heldDatabase()?.connection;
  if (connection == null) throw new Error('test: no connection');
  return connection.database.all(statement);
}

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

/** One photo with its file, in the trash. */
function seedTrash(): void {
  const access = liveDataAccess();
  if (access.kind !== 'ready') throw new Error('test: expected a ready data access');
  execute(
    sql`INSERT INTO property (id, name, created_at, updated_at) VALUES (${PROPERTY_ID}, 'Synthetic house', 1, 1)`,
  );
  execute(
    sql`INSERT INTO photo (id, property_id, file_path, width_px, height_px, stage, taken_at, created_at, updated_at) VALUES (${PHOTO_ID}, ${PROPERTY_ID}, ${`photo/${PHOTO_ID}.jpg`}, 4, 3, 'shell', 1, 1, 1)`,
  );
  makeFolder(`${container().documents}/data/files`);
  makeFolder(`${container().documents}/data/files/photo`);
  writeBytes(`${container().documents}/${PHOTO_FILE}`, Uint8Array.of(1, 2, 3));
  access.repositories.photo.moveToTrash(PHOTO_ID);
}

/** What a restore does to the slot: the old connection is closed, and a new start holds the data. */
function replaceDatabase(): void {
  const before = heldDatabase();
  before?.connection?.close();
  releaseDatabase();
  startLiveDatabase();
  expect(heldDatabase()?.status.kind).toBe('ready');
  expect(heldDatabase()).not.toBe(before);
}

/** The route below the renewable data access, as the root layout provides it. */
function App() {
  return (
    <DataAccessProvider value={useRenewableDataAccess(liveDataAccess())}>
      <TrashRoute />
    </DataAccessProvider>
  );
}

/** Lets every flow, the data lock and the file step run on. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(() => resolve(), 30)));

const photoRows = (): number => execute(sql`SELECT id FROM photo WHERE id = ${PHOTO_ID}`).length;
const photoFileExists = (): boolean => container().documentEntries().includes(PHOTO_FILE);

describe.each([
  {
    action: 'Endgültig löschen',
    button: /endgültig löschen$/,
    confirm: 'Endgültig löschen',
    title: 'Nicht endgültig gelöscht',
  },
  {
    action: 'Papierkorb leeren',
    button: 'Papierkorb leeren',
    confirm: 'Papierkorb leeren',
    title: 'Papierkorb nicht geleert',
  },
])('"$action" while the data are replaced', ({ button, confirm, title }) => {
  let alerts: AlertSpy;

  beforeEach(async () => {
    seedTrash();
    alerts = spyOnAlert();
    await render(<App />);
    await fireEvent.press(screen.getByRole('button', { name: button }));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    heldDatabase()?.connection?.close();
    releaseDatabase();
    globalThis.__nordbriseHeimroDataAccess = undefined;
    removeTree(`${container().documents}/data`);
    // Without `data/`, its copies would make the next start refuse the folder (ADR-0049).
    removeTree(`${container().documents}/snapshots`);
  });

  function expectNothingDeleted(): void {
    expect(photoRows()).toBe(1);
    expect(photoFileExists()).toBe(true);
    expect(alerts.shown()).toHaveLength(2);
    expect(alerts.last().title).toBe(title);
    expect(alerts.last().message).toBe(
      'Heimro hat die Daten inzwischen neu geladen, zum Beispiel aus einem Backup. Es wurde nichts gelöscht. Den Papierkorb neu öffnen und nachsehen, was jetzt darin liegt.',
    );
    expect(alerts.last().buttons.map(({ text }) => text)).toEqual(['Schließen']);
  }

  it.each([
    ['and the screens renewed', true],
    ['but no screen renewed yet', false],
  ])('deletes nothing when it waited for the lock meanwhile, %s', async (_case, renew) => {
    let release: () => void = () => undefined;
    const restore = appDataLock().runExclusive(
      async () => {
        await new Promise<void>((resolve) => (release = resolve));
        replaceDatabase();
        if (renew) renewLiveDataAccess();
      },
      { blocksWrites: true },
    );
    await alerts.press(confirm);
    await settle();
    expect(alerts.shown()).toHaveLength(1);

    await act(async () => {
      release();
      await restore;
    });
    await settle();

    expectNothingDeleted();
  });

  it.each([
    ['and the screens renewed', true],
    ['but no screen renewed yet', false],
  ])('deletes nothing when its dialog was open meanwhile, %s', async (_case, renew) => {
    await act(async () => {
      replaceDatabase();
      if (renew) renewLiveDataAccess();
    });

    await alerts.press(confirm);
    await settle();

    expectNothingDeleted();
  });

  it('deletes the row and the file when nothing was replaced', async () => {
    await alerts.press(confirm);
    await settle();

    expect(photoRows()).toBe(0);
    expect(photoFileExists()).toBe(false);
    expect(alerts.shown()).toHaveLength(1);
  });
});

afterAll(() => {
  mockCurrent.container?.remove();
});
