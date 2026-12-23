// The app from its real root layout, with the real database start, start cleanup and housekeeping
// over real files and real SQLite in a temp folder (`test-support/node-expo-platform.ts`), and the
// routes that matter here. Only the platform modules are replaced. Synthetic data.
//
// It holds the normal start as it is (#304): synchronous, the database open before anything is
// drawn, no notice and no frame in between, and no native module of `modules/` before the first
// screen. And it renews the data access under the open screens. One runtime, so the tests build on
// each other, in this order.
import { afterAll, describe, expect, it, jest } from '@jest/globals';
import { sql } from 'drizzle-orm';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { Profiler, useEffect, useLayoutEffect } from 'react';

import { useDataAccess } from '../../services/data-access/data-access-context';
import { heldDataAccess } from '../../services/data-access/data-access-slot';
import { heldDatabase, releaseDatabase } from '../../services/database/live-database-slot';
import { removeTree, type NodeContainer } from '../../test-support/node-expo-platform';

type Platform = typeof import('../../test-support/node-expo-platform');

/** The container, and what happened in it, in order. */
const mockRun: { container: NodeContainer | null; readonly events: string[] } = {
  container: null,
  events: [],
};

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name !== 'StoredFileStat' && name !== 'BackupExclusion') {
        return actual.requireNativeModule(name);
      }
      mockRun.events.push(`loaded ${name}`);
      const platform = jest.requireActual<Platform>('../../test-support/node-expo-platform');
      if (mockRun.container === null) throw new Error('test: no container');
      return platform.createNodeNativeModules(mockRun.container)(name);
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
  const sqlite = platform.createNodeSqlite();
  return {
    ...sqlite,
    openDatabaseSync: (...args: Parameters<typeof sqlite.openDatabaseSync>) => {
      mockRun.events.push(`opened ${args[0]}`);
      return sqlite.openDatabaseSync(...args);
    },
  };
});
jest.mock('expo-crypto', () => ({
  getRandomValues: (array: Uint8Array) => array.fill(0x5a),
}));
jest.mock('expo-dev-client', () => ({
  registerDevMenuItems: jest.fn(() => Promise.resolve()),
}));

const PROPERTY_ID = '01900000-0000-7000-8000-0000000000a1';

/** The real root layout and routes; loading the first runs the app's start. */
const RootLayout =
  jest.requireActual<typeof import('../../app/_layout')>('../../app/_layout').default;
const HomeScreen = jest.requireActual<typeof import('../../app/(tabs)/(home)/index')>(
  '../../app/(tabs)/(home)/index',
).default;
const EditPropertyRoute = jest.requireActual<
  typeof import('../../app/(tabs)/(home)/property/edit')
>('../../app/(tabs)/(home)/property/edit').default;

const { renewLiveDataAccess } = jest.requireActual<
  typeof import('../../services/data-access/live-data-access')
>('../../services/data-access/live-data-access');
const { startLiveDatabase } = jest.requireActual<
  typeof import('../../services/database/live-database')
>('../../services/database/live-database');

/** Home, which notes when it renders and with what, when it is committed and when it is shown. */
function ObservedHome() {
  const access = useDataAccess();
  mockRun.events.push(`rendered Home: ${access.kind}`);
  // Runs within the commit that mounts Home, before the profiler below notes that commit.
  useLayoutEffect(() => {
    mockRun.events.push('mounted Home');
  }, []);
  useEffect(() => {
    mockRun.events.push('showed Home');
  }, []);
  return <HomeScreen />;
}

const ROUTES = {
  _layout: function ObservedRootLayout() {
    mockRun.events.push('rendered the root layout');
    return (
      <Profiler id="root layout" onRender={() => void mockRun.events.push('committed')}>
        <RootLayout />
      </Profiler>
    );
  },
  index: ObservedHome,
  'property/edit': EditPropertyRoute,
};

/** Runs `statement` on the live database. */
function execute(statement: ReturnType<typeof sql>): void {
  const connection = heldDatabase()?.connection;
  if (connection == null) throw new Error('test: no connection');
  connection.database.all(statement);
}

function insertProperty(name: string): void {
  execute(
    sql`INSERT INTO property (id, name, created_at, updated_at) VALUES (${PROPERTY_ID}, ${name}, 1, 1)`,
  );
}

/**
 * What a restore does to the slot, without its files: the old connection is closed, and the slot
 * holds a start over other data.
 */
function replaceDatabase(name: string): void {
  heldDatabase()?.connection?.close();
  removeTree(`${mockRun.container?.documents}/data`);
  // Without `data/`, its copies would make the next start refuse the folder (ADR-0049).
  removeTree(`${mockRun.container?.documents}/snapshots`);
  releaseDatabase();
  startLiveDatabase();
  insertProperty(name);
}

const nameField = () => screen.getByLabelText('Name');

afterAll(() => {
  heldDatabase()?.connection?.close();
  mockRun.container?.remove();
});

describe('the normal start', () => {
  it('opens the database when the app loads, and loads no native module of ours', () => {
    expect(mockRun.events).toEqual(['opened home.db']);
    expect(heldDatabase()?.status.kind).toBe('ready');
  });

  it('draws the screen with the data at once, and only then loads native modules', async () => {
    insertProperty('Haus Muster');
    mockRun.events.length = 0;

    await renderRouter(ROUTES);

    expect(screen.getByRole('header', { name: 'Haus Muster' })).toBeOnTheScreen();
    const shown = mockRun.events.indexOf('showed Home');
    const beforeShown = mockRun.events.slice(0, shown);
    // Home is part of the very first commit: no notice and no frame before it, none without data.
    expect(beforeShown[0]).toBe('rendered the root layout');
    const firstCommit = mockRun.events.slice(0, mockRun.events.indexOf('committed'));
    expect(firstCommit).toContain('mounted Home');
    const homeRenders = mockRun.events.filter((event) => event.startsWith('rendered Home'));
    expect(new Set(homeRenders)).toEqual(new Set(['rendered Home: ready']));
    expect(beforeShown.filter((event) => event.startsWith('loaded'))).toEqual([]);
    expect(beforeShown.filter((event) => event.startsWith('opened'))).toEqual([]);

    // The check above can fail: the start cleanup loads the module once Home is shown.
    await act(async () => {
      await globalThis.__nordbriseHeimroStartHousekeeping;
    });
    expect(mockRun.events.slice(shown)).toContain('loaded StoredFileStat');
  });
});

describe('a renewal under open screens', () => {
  it('shows the new data on every screen, keeps the route and drops input of the old data', async () => {
    const rendered = await renderRouter(ROUTES);
    await act(() =>
      router.push({ pathname: '/property/edit', params: { propertyId: PROPERTY_ID } }),
    );
    await fireEvent.changeText(nameField(), 'Haus Muster, umbenannt');

    // The same start: nothing was replaced, so the input stays.
    await act(() => void renewLiveDataAccess());
    expect(nameField().props.value).toBe('Haus Muster, umbenannt');

    replaceDatabase('Haus aus dem Backup');
    await act(() => void renewLiveDataAccess());

    expect(rendered.getPathname()).toBe('/property/edit');
    expect(nameField().props.value).toBe('Haus aus dem Backup');

    await act(() => router.back());
    expect(screen.getByRole('header', { name: 'Haus aus dem Backup' })).toBeOnTheScreen();
  });

  it('keeps the renewed data access when Fast Refresh loads the root layout again', async () => {
    const renewed = heldDataAccess();
    expect(renewed?.kind).toBe('ready');
    const opened = mockRun.events.filter((event) => event.startsWith('opened')).length;
    let Reloaded: typeof RootLayout | undefined;
    jest.isolateModules(() => {
      Reloaded =
        jest.requireActual<typeof import('../../app/_layout')>('../../app/_layout').default;
    });

    expect(Reloaded).toBeDefined();
    expect(mockRun.events.filter((event) => event.startsWith('opened'))).toHaveLength(opened);
    expect(heldDataAccess()).toBe(renewed);
  });
});
