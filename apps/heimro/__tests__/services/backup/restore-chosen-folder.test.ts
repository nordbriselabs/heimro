// The chosen folder way of a restore (#388; ADR-0052, addendum points 2, 4 and 7), from the offer of R8
// to the marker of R9, as it is wired for the device: over real files and real SQLite in a temp
// folder. Synthetic data.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { sql } from 'drizzle-orm';

import type { CommitRestoreOptions } from '../../../services/backup/restore-commit';
import type {
  ChosenFolderOffer,
  RestoreSafetyBackupOutcome,
} from '../../../services/backup/restore-safety-backup';
import type { UnreadableKind } from '../../../services/backup/unreadable-database';
import { heldDatabase, releaseDatabase } from '../../../services/database/live-database-slot';
import { createFakeBackupExclusion } from '../../../test-support/fake-backup-exclusion';
import { markerFor } from '../../../test-support/fake-restore-swap';
import {
  makeFolder,
  makeLink,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';

type Platform = typeof import('../../../test-support/node-expo-platform');
type NodeClient = ReturnType<ReturnType<Platform['createNodeSqlite']>['openDatabaseSync']>;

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
// Every statement on `home.db` is a call of the container, too, so a test can let each one fail.
jest.mock('expo-sqlite', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  const sqlite = platform.createNodeSqlite(mockCurrent.container);
  const countHome = (name: string, client: NodeClient): NodeClient => {
    if (name !== 'home.db') return client;
    const call = () => mockCurrent.container?.beforeCall('statement on home.db');
    return {
      ...client,
      prepareSync: (source) => {
        call();
        return client.prepareSync(source);
      },
      runAsync: async (source) => {
        call();
        return client.runAsync(source);
      },
      getFirstAsync: async (source) => {
        call();
        return client.getFirstAsync(source);
      },
      getAllAsync: async (source) => {
        call();
        return client.getAllAsync(source);
      },
    };
  };
  const openDatabaseSync: typeof sqlite.openDatabaseSync = (name, ...rest) =>
    countHome(name, sqlite.openDatabaseSync(name, ...rest));
  const openDatabaseAsync: typeof sqlite.openDatabaseAsync = async (name, ...rest) =>
    countHome(name, await sqlite.openDatabaseAsync(name, ...rest));
  return { ...sqlite, openDatabaseSync, openDatabaseAsync };
});
jest.mock('expo-crypto', () => ({
  getRandomValues: (array: Uint8Array) => array.fill(0x5a),
}));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1.4.0' } },
}));

const { loadRestoreLatch, loadStoredFileStat } = jest.requireActual<
  typeof import('../../../modules/stored-file-stat')
>('../../../modules/stored-file-stat');
const { startLiveDatabase } = jest.requireActual<
  typeof import('../../../services/database/live-database')
>('../../../services/database/live-database');
const { createExpoLeftoverFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-leftover-files')
>('../../../services/backup/expo-leftover-files');
const { createLiveBlockedNote } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-blocked-note')
>('../../../services/backup/expo-restore-blocked-note');
const { createExpoRestoreMarkerFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-marker-files')
>('../../../services/backup/expo-restore-marker-files');
const { runLiveRestoreSafetyBackup } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-safety-backup')
>('../../../services/backup/expo-restore-safety-backup');
const { commitChosenFolder } = jest.requireActual<
  typeof import('../../../services/backup/restore-chosen-folder')
>('../../../services/backup/restore-chosen-folder');
const { expoSqliteError } = jest.requireActual<Platform>(
  '../../../test-support/node-expo-platform',
);

const { createHash } = jest.requireActual<{
  createHash(name: 'sha256'): { update(bytes: Uint8Array): { digest(encoding: 'hex'): string } };
}>('node:crypto');

const PROPERTY_ID = '01900000-0000-7000-8000-0000000000a1';
const PHOTO_ID = '01900000-0000-7000-8000-0000000000c1';
const PHOTO = `${PHOTO_ID}.jpg`;
const OPEN_HOME = 'open home.db';
const READ_PHOTO = `read ${PHOTO}`;
const CREATED_AT = 1_796_083_200_000;
const NOTE_FILE = 'restore-blocked.json';
const NOT_WRITTEN = { status: 'not-written', restartRequired: false };
const RESTART = { status: 'not-written', restartRequired: true };
/** Never deleted or changed by anything here. */
const SAFETY_BYTES = Uint8Array.from([80, 75, 5, 6, 1]);

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const inDocuments = (path: string): string => `${container().documents}/${path}`;
const hasNote = (): boolean => container().cacheEntries().includes(NOTE_FILE);
const hasMarker = (): boolean => container().documentEntries().includes('restore.json');

/**
 * The entries in `data/` with the hash of each file, without what holds no data: SQLite's `-shm` and
 * an empty log.
 */
const dataOnDisk = (): string[] => {
  const paths = container()
    .documentEntries()
    .filter((path) => path.startsWith('data/') && path !== 'data/home.db-shm');
  return paths.flatMap((path) => {
    if (paths.some((other) => other.startsWith(`${path}/`))) return [`${path} folder`];
    const bytes = readBytesOf(inDocuments(path));
    if (path === 'data/home.db-wal' && bytes.length === 0) return [];
    return [`${path} ${createHash('sha256').update(bytes).digest('hex')}`];
  });
};

/** Calls `hook` before every file, database and native call; null lets everything work again. */
function onCall(hook: ((call: string) => void) | null): void {
  container().beforeCall = hook ?? (() => undefined);
  container().beforeHandleCall = hook ?? (() => undefined);
}

/** Makes `calls` fail from now on. */
function fail(...calls: string[]): void {
  onCall((call) => {
    if (calls.includes(call)) throw new Error('test: /secret/path');
  });
}

/** The app is closed and started again while `failing` fails. */
function restart(...failing: string[]): void {
  onCall(null);
  releaseDatabase();
  for (const close of [...container().connections]) close();
  delete globalThis.__nordbriseHeimroRestoreBlockedLooked;
  delete globalThis.__nordbriseHeimroRestoreBlockedOutlived;
  container().latchHeld = false;
  fail(...failing);
  startLiveDatabase();
}

const runR8 = (signal: { readonly aborted: boolean } = { aborted: false }) =>
  runLiveRestoreSafetyBackup({ signal, onStuck: () => undefined });

function offerOf(outcome: RestoreSafetyBackupOutcome): ChosenFolderOffer {
  if (outcome.status !== 'folder-fallback-offered' || outcome.reason !== 'unreadable') {
    throw new Error(`test: ended ${outcome.status}`);
  }
  return outcome;
}

/** R8 fails with `failing`, before and after a restart: the offer. */
async function offered(failing: string): Promise<ChosenFolderOffer> {
  restart(failing);
  expect(await runR8()).toMatchObject({ status: 'failed', restartFirst: true });
  restart(failing);
  return offerOf(await runR8());
}

/** What R9 does after the user's "yes", with the marker's files of the device. */
function commit(offer: ChosenFolderOffer, changes: Partial<CommitRestoreOptions> = {}) {
  const fileStat = loadStoredFileStat();
  const entries = createExpoLeftoverFiles(() => fileStat);
  const { files, missingFiles } = markerFor('folder');
  const reports: string[] = [];
  const outcome = commitChosenFolder({
    offer,
    blockedNote: createLiveBlockedNote('1.4.0'),
    files: { documentDirectory: container().documents, kind: entries.kind },
    commit: {
      prepared: { files, missingFiles },
      now: () => CREATED_AT,
      backupExclusion: createFakeBackupExclusion(),
      isExclusionUnavailable: () => false,
      loadLatch: loadRestoreLatch,
      markerFiles: createExpoRestoreMarkerFiles(fileStat, entries),
      report: ({ step }) => reports.push(step),
      ...changes,
    },
  });
  return { outcome, reports };
}

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  container().freeBytes = 9_000_000_000;
  expect(startLiveDatabase().kind).toBe('ready');
  const database = heldDatabase()?.connection?.database;
  database?.all(
    sql`INSERT INTO property (id, name, created_at, updated_at) VALUES (${PROPERTY_ID}, 'Synthetic house', 1, 1)`,
  );
  database?.all(
    sql`INSERT INTO photo (id, property_id, file_path, width_px, height_px, stage, taken_at, created_at, updated_at) VALUES (${PHOTO_ID}, ${PROPERTY_ID}, ${`photo/${PHOTO}`}, 4, 3, 'shell', 1, 1, 1)`,
  );
  for (const folder of [
    'data/files',
    'data/files/photo',
    'restore-staging',
    'backups',
    'backups/safety',
  ]) {
    makeFolder(inDocuments(folder));
  }
  writeBytes(inDocuments(`data/files/photo/${PHOTO}`), Uint8Array.from([1, 2, 3, 4]));
  writeBytes(inDocuments('backups/safety/safety.zip'), SAFETY_BYTES);
});

afterEach(() => {
  onCall(null);
  const safetyBytes = readBytesOf(inDocuments('backups/safety/safety.zip'));
  restart();
  releaseDatabase();
  for (const close of [...container().connections]) close();
  delete globalThis.__nordbriseHeimroRestoreBlockedLooked;
  for (const [root, entries] of [
    [container().documents, container().documentEntries()],
    [container().caches, container().cacheEntries()],
  ] as const) {
    for (const name of entries.filter((path) => !path.includes('/'))) removeTree(`${root}/${name}`);
  }
  jest.restoreAllMocks();
  expect(safetyBytes).toEqual(SAFETY_BYTES);
});

afterAll(() => container().remove());

describe('the marker after the "yes"', () => {
  it.each([OPEN_HOME, READ_PHOTO])(
    'is written with the folder fallback once the note is gone (%s)',
    async (failing) => {
      const offer = await offered(failing);
      const before = dataOnDisk();
      let hadNoteAtMarker: boolean | null = null;
      onCall((call) => {
        if (call === 'create restore.json.partial') hadNoteAtMarker = hasNote();
      });

      const { outcome, reports } = commit(offer);

      expect((await outcome).status).toBe('written');
      expect(reports).toEqual([]);
      expect(hadNoteAtMarker).toBe(false);
      const marker = String.fromCharCode(...readBytesOf(inDocuments('restore.json')));
      expect(JSON.parse(marker)).toMatchObject({ safety: 'folder', created_at: CREATED_AT });
      expect(hasNote()).toBe(false);
      // R11 sets data/ aside, not R9.
      expect(dataOnDisk()).toEqual(before);
    },
  );

  it.each([
    ['in this process', () => fail(READ_PHOTO)],
    ['after a restart', () => restart(READ_PHOTO)],
  ])('ends the offer: the next read error asks for a restart first, %s', async (_label, again) => {
    expect((await commit(await offered(READ_PHOTO)).outcome).status).toBe('written');
    removeTree(inDocuments('restore.json'));
    again();

    expect(await runR8()).toMatchObject({ status: 'failed', restartFirst: true });
  });

  it.each([
    ['cannot be deleted', () => fail(READ_PHOTO, `unlink ${NOTE_FILE}`), true],
    [
      'cannot be shown to be gone',
      () => {
        let unlinked = false;
        onCall((call) => {
          unlinked ||= call === `unlink ${NOTE_FILE}`;
          if (unlinked && call === `lstat ${NOTE_FILE}`) throw new Error('test: EIO');
        });
      },
      false,
    ],
    [
      'is a link by then',
      () => {
        removeTree(`${container().caches}/${NOTE_FILE}`);
        makeLink(`${container().caches}/${NOTE_FILE}`, inDocuments('data/home.db'));
      },
      true,
    ],
  ])('is not written if the note %s', async (_label, breakNote, stays) => {
    const offer = await offered(READ_PHOTO);
    const before = container().documentEntries();
    breakNote();

    const { outcome, reports } = commit(offer);

    expect(await outcome).toEqual(NOT_WRITTEN);
    expect(reports).toEqual(['R9-note-left']);
    onCall(null);
    expect(container().documentEntries()).toEqual(before);
    expect(hasNote()).toBe(stays);
  });

  it.each(['pending.zip', 'pending.zip.partial'])(
    'is not written next to a %s, which stays',
    async (name) => {
      const offer = await offered(READ_PHOTO);
      const path = inDocuments(`backups/safety/${name}`);
      writeBytes(path, SAFETY_BYTES);

      const { outcome, reports } = commit(offer);

      expect(await outcome).toEqual(NOT_WRITTEN);
      expect(reports).toEqual(['R9-pending-taken']);
      expect(hasMarker()).toBe(false);
      expect(readBytesOf(path)).toEqual(SAFETY_BYTES);
      expect(hasNote()).toBe(true);
    },
  );

  it('is not written if nobody can tell whether a pending.zip is there', async () => {
    const offer = await offered(READ_PHOTO);
    fail('lstat pending.zip');

    const { outcome, reports } = commit(offer);

    expect(await outcome).toEqual(NOT_WRITTEN);
    expect(reports).toEqual(['R9-pending-unknown']);
    expect(hasMarker()).toBe(false);
  });
});

describe('the offer again', () => {
  it.each([OPEN_HOME, READ_PHOTO])('after a "no" (%s)', async (failing) => {
    const first = await offered(failing);
    const before = dataOnDisk();

    expect(await runR8()).toEqual(first);
    expect(await runR8()).toEqual(first);
    restart(failing);
    expect(offerOf(await runR8()).unreadable).toEqual(first.unreadable);

    expect(dataOnDisk()).toEqual(before);
  });

  it.each([
    ['in this process', () => fail(READ_PHOTO)],
    ['after a restart', () => restart(READ_PHOTO)],
  ])('after a "yes" that ended before the marker, %s', async (_label, again) => {
    const offer = await offered(READ_PHOTO);
    fail('create restore.json.partial');

    const { outcome, reports } = commit(offer);

    expect(await outcome).toEqual(NOT_WRITTEN);
    expect(reports).toEqual(['R9-create']);
    expect(hasNote()).toBe(true);
    again();
    expect(offerOf(await runR8())).toEqual(offer);
  });

  it('after a "yes" whose note could not be deleted then', async () => {
    const offer = await offered(READ_PHOTO);
    fail(`unlink ${NOTE_FILE}`);
    expect(await commit(offer).outcome).toEqual(NOT_WRITTEN);
    fail(READ_PHOTO);

    expect(offerOf(await runR8())).toEqual(offer);
  });

  it('not after a marker that may exist', async () => {
    const offer = await offered(READ_PHOTO);
    const { outcome } = commit(offer, {
      now: () => {
        throw new Error('test: clock');
      },
    });

    expect(await outcome).toEqual({ status: 'marker-may-exist', restartRequired: true });
    expect(hasNote()).toBe(false);
    fail(READ_PHOTO);
    expect(await runR8()).toMatchObject({ status: 'failed', restartFirst: true });
  });

  it.each([
    [
      'the marker of an earlier restore',
      () => writeBytes(inDocuments('restore.json'), SAFETY_BYTES),
    ],
    ['a restart latch that is held', () => (container().latchHeld = true)],
  ])('not after %s, since the next start may change data/', async (_label, arrange) => {
    const offer = await offered(READ_PHOTO);
    arrange();

    expect(await commit(offer).outcome).toEqual(RESTART);

    expect(hasNote()).toBe(false);
    fail(READ_PHOTO);
    expect(await runR8()).toMatchObject({ status: 'failed', restartFirst: true });
  });

  it('never throws because of the reporter', async () => {
    const offer = await offered(READ_PHOTO);
    writeBytes(inDocuments('backups/safety/pending.zip'), SAFETY_BYTES);
    const report = () => {
      throw new Error('test: logger');
    };

    expect(await commit(offer, { report }).outcome).toEqual(NOT_WRITTEN);
  });
});

// ADR-0052, addendum point 7.
describe('data/ before the "yes" and up to the marker', () => {
  // Each test runs R8 up to about 150 times.
  jest.setTimeout(60_000);

  /** What fails at the start before R8, what fails in every R8, and the kind it is offered for. */
  const states: [string, string[], string[], UnreadableKind | null][] = [
    ['a backup on the connection of the app', [], [], null],
    ['a backup on a connection of its own', [OPEN_HOME], [], null],
    ['an offer because of home.db', [OPEN_HOME], [OPEN_HOME], 'open'],
    ['an offer because of a photo', [], [READ_PHOTO], 'stored-files'],
  ];

  /** The last R8 before the restart ended on `kind`. */
  function leaveNote(kind: UnreadableKind): void {
    const path = `${container().caches}/${NOTE_FILE}`;
    if (hasNote()) removeTree(path);
    const text = JSON.stringify({ kind, build: '1.4.0' });
    writeBytes(
      path,
      Uint8Array.from(text, (char) => char.charCodeAt(0)),
    );
  }

  /** `dataOnDisk` once every connection is closed, also one that a failed close left open. */
  function dataAfterClosing(): string[] {
    for (const close of [...container().connections]) close();
    return dataOnDisk();
  }

  /** Runs `action`, in which call number `at` fails or cancels; returns the calls made. */
  async function runTo(
    at: number,
    how: 'fails' | 'cancels',
    failing: readonly string[],
    action: (signal: { readonly aborted: boolean }) => Promise<void>,
  ): Promise<string[]> {
    const calls: string[] = [];
    const signal = { aborted: false };
    onCall((call) => {
      calls.push(call);
      if (calls.length === at && how === 'cancels') signal.aborted = true;
      if (failing.includes(call) || (calls.length === at && how === 'fails')) {
        throw expoSqliteError(10, 'test: /secret/path');
      }
    });
    await action(signal);
    onCall(null);
    return calls;
  }

  /** Deletes what one R8 left outside `data/`, as R0 of the next one does. */
  function clearLeftovers(): void {
    for (const path of [
      'backup-work',
      'backups/safety/pending.zip',
      'backups/safety/pending.zip.partial',
    ]) {
      if (container().documentEntries().includes(path)) removeTree(inDocuments(path));
    }
  }

  describe.each(states)('stays the same with %s', (_label, atStart, failing, offeredFor) => {
    // A cancel is read between steps only, so a few calls more or less make no difference.
    it.each([
      ['a failure of any single call of R8', 'fails', 1],
      ['a cancel during R8', 'cancels', 4],
    ] as const)('after %s', async (_when, how, stepBy) => {
      restart(...atStart);
      await runR8();
      clearLeftovers();
      // Closing moves the log into home.db, so every run starts from the same bytes.
      const before = dataAfterClosing();
      const seen: string[] = [];
      let calls: string[] = [];
      let at = 0;

      do {
        at += stepBy;
        // A new start each time: a failed statement or close can leave a transaction open.
        restart(...atStart);
        if (offeredFor !== null) leaveNote(offeredFor);
        calls = await runTo(at, how, failing, async (signal) => {
          seen.push((await runR8(signal)).status);
        });
        clearLeftovers();
        const call = calls[at - 1];
        expect({ call, data: dataAfterClosing() }).toEqual({ call, data: before });
        expect(hasMarker()).toBe(false);
      } while (calls.length >= at);

      expect(new Set(seen).size).toBeGreaterThan(1);
      expect(seen.at(-1)).toBe(offeredFor === null ? 'done' : 'folder-fallback-offered');
    });
  });

  it('stays the same when any single call of R9 fails, and no note is left next to a marker', async () => {
    const offer = await offered(READ_PHOTO);
    const before = dataOnDisk();
    const seen = new Set<string>();
    let calls: string[] = [];
    let at = 0;

    do {
      at += 1;
      container().latchHeld = false;
      calls = await runTo(at, 'fails', [], async () => {
        const { status } = await commit(offer).outcome;
        seen.add(status);
        if (status !== 'not-written') expect(hasNote()).toBe(false);
      });
      if (hasMarker()) {
        expect(hasNote()).toBe(false);
        removeTree(inDocuments('restore.json'));
        fail(READ_PHOTO);
        await runR8();
      }
      const partial = 'restore.json.partial';
      if (container().documentEntries().includes(partial)) removeTree(inDocuments(partial));
      expect(dataOnDisk()).toEqual(before);
    } while (calls.length >= at);

    expect([...seen].sort()).toEqual(['not-written', 'written']);
  });
});
