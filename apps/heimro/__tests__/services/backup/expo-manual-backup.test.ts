// The backup screen's service as it is wired for the device (#284): the real database start, B1–B9
// and the share adapter, over real files and real SQLite in a temp folder
// (`test-support/node-expo-platform.ts`). Only the platform modules are replaced. Synthetic data.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  END_RECORDS_MAX_LENGTH,
  hasIntactEndRecord,
  SQLITE_HEADER_BYTES,
  writeRestoreNumber,
  type SyncDatabase,
} from '@nordbrise/home-core';
import { sql } from 'drizzle-orm';
import { shareAsync } from 'expo-sharing';

import { appDataLock } from '../../../services/backup/data-lock';
import type { CancelSignal } from '../../../services/backup/backup-service';
import { deletionFactsOf, type DeletionFacts } from '../../../services/backup/deletion-facts';
import type { BackupPhase, CreateBackupOutcome } from '../../../services/backup/manual-backup';
import { holdRestoreRecoveryFailed } from '../../../services/database/hold-restore-recovery-failed';
import {
  heldDatabase,
  holdDatabase,
  releaseDatabase,
} from '../../../services/database/live-database-slot';
import type { DatabaseStatus } from '../../../services/database/start-database';
import type { AskDialog } from '../../../services/dialog';
import {
  makeFolder,
  makeLink,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

type Platform = typeof import('../../../test-support/node-expo-platform');
type Service = typeof import('../../../services/backup/expo-manual-backup');

/** The container of the running test; the module mocks below read it on every call. */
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
jest.mock('expo-sqlite', () =>
  jest.requireActual<Platform>('../../../test-support/node-expo-platform').createNodeSqlite(),
);
jest.mock('expo-crypto', () => ({
  getRandomValues: (array: Uint8Array) => array.fill(0x5a),
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(() => Promise.resolve(true)),
  shareAsync: jest.fn(() => Promise.resolve()),
}));

const PHOTO_ID = '01900000-0000-7000-8000-0000000000c1';
const MISSING_PHOTO_ID = '01900000-0000-7000-8000-0000000000c2';
const PROPERTY_ID = '01900000-0000-7000-8000-0000000000a1';
const PHOTO_BYTES = Uint8Array.from('synthetic photo bytes', (char) => char.charCodeAt(0));

const service = jest.requireActual<Service>('../../../services/backup/expo-manual-backup');
const { isLiveDataOpen, keptLiveManualBackups } = jest.requireActual<
  typeof import('../../../services/backup/expo-kept-manual-backups')
>('../../../services/backup/expo-kept-manual-backups');
const { deleteLiveManualBackup } = jest.requireActual<
  typeof import('../../../services/backup/expo-shown-backup-deletion')
>('../../../services/backup/expo-shown-backup-deletion');
const supportData = jest.requireActual<typeof import('../../../services/backup/expo-support-data')>(
  '../../../services/backup/expo-support-data',
);
const safetyBackupCopy = jest.requireActual<
  typeof import('../../../services/backup/expo-safety-backup-copy')
>('../../../services/backup/expo-safety-backup-copy');
const shareSupportData = jest.requireActual<
  typeof import('../../../services/backup/expo-share-support-data')
>('../../../services/backup/expo-share-support-data');

const startCleanup = jest.requireActual<
  typeof import('../../../services/backup/expo-start-cleanup')
>('../../../services/backup/expo-start-cleanup');

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const inDocuments = (path: string): string => `${container().documents}/${path}`;

/** Runs `statement` on the live database. */
function execute(statement: ReturnType<typeof sql>): unknown[] {
  const connection = heldDatabase()?.connection;
  if (connection == null) throw new Error('test: no connection');
  return connection.database.all(statement);
}

/** One property with two photos, one of whose files is missing. */
function seed(): void {
  execute(
    sql`INSERT INTO property (id, name, created_at, updated_at) VALUES (${PROPERTY_ID}, 'Synthetic house', 1, 1)`,
  );
  for (const id of [PHOTO_ID, MISSING_PHOTO_ID]) {
    execute(
      sql`INSERT INTO photo (id, property_id, file_path, width_px, height_px, stage, taken_at, created_at, updated_at) VALUES (${id}, ${PROPERTY_ID}, ${`photo/${id}.jpg`}, 4, 3, 'shell', 1, 1, 1)`,
    );
  }
  makeFolder(inDocuments('data/files'));
  makeFolder(inDocuments('data/files/photo'));
  writeBytes(inDocuments(`data/files/photo/${PHOTO_ID}.jpg`), PHOTO_BYTES);
}

const neverAsk: AskDialog = () => {
  throw new Error('test: no dialog expected');
};

function request(overrides: { signal?: CancelSignal; ask?: AskDialog } = {}) {
  return {
    signal: { aborted: false },
    onPhase: jest.fn<(phase: BackupPhase) => void>(),
    onStuck: jest.fn<() => void>(),
    ask: neverAsk,
    ...overrides,
  };
}

function createdBackup(outcome: CreateBackupOutcome) {
  if (outcome.status !== 'created') throw new Error(`test: ended ${JSON.stringify(outcome)}`);
  return outcome.backup;
}

/** Replaces the held start by a failed one, as a failed migration leaves it. */
function failStart(
  overrides: Partial<Extract<DatabaseStatus, { kind: 'failed' }>> = {},
  keepConnection = true,
): void {
  service.liveNoBackupReason();
  const held = releaseDatabase();
  if (held === undefined) throw new Error('test: no start');
  if (!keepConnection) held.connection?.close();
  holdDatabase({
    status: {
      kind: 'failed',
      reason: 'migration-failed',
      restartRequired: false,
      storageFull: false,
      bytesNeeded: null,
      ...overrides,
    },
    connection: keepConnection ? held.connection : null,
    dataFolder: held.dataFolder,
  });
}

/** The list of the backup screen, which must be readable. */
async function readList(search: Parameters<typeof keptLiveManualBackups>[0] = { aborted: false }) {
  const kept = await keptLiveManualBackups(search);
  if (kept.status !== 'read') throw new Error('test: expected a list');
  return kept;
}

const isIntact = (path: string): boolean => {
  const bytes = readBytesOf(path);
  return hasIntactEndRecord(bytes.slice(-END_RECORDS_MAX_LENGTH), bytes.length);
};

const lastBackupAt = (): unknown[] =>
  execute(sql`SELECT value FROM device_local WHERE key = 'last_backup_at'`);

/** The name of the origin marker of backups of the live database (ADR-0054). */
function originFile(): string {
  const [row] = execute(sql`SELECT value FROM device_local WHERE key = 'device_id'`);
  return `origin-${(row as { readonly value: string }).value}-synced.mark`;
}

beforeEach(() => {
  // The start and the backup steps log what they report in development builds, which Jest is.
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.mocked(shareAsync).mockClear();
  container().freeBytes = 10_000_000_000;
  container().beforeHandleCall = () => undefined;
});

/** Ends the app and deletes everything it stored. */
function clearDocuments(): void {
  releaseDatabase()?.connection?.close();
  for (const entry of container()
    .documentEntries()
    .filter((path) => !path.includes('/'))) {
    removeTree(inDocuments(entry));
  }
}

afterEach(() => {
  clearDocuments();
  container().changes.length = 0;
  container().excluded.length = 0;
  jest.restoreAllMocks();
});

afterAll(() => container().remove());

describe('createLiveManualBackup', () => {
  it('serves every step B1 to B9 on the device and shares the verified ZIP', async () => {
    expect(service.liveNoBackupReason()).toBeNull();
    seed();
    // B1: a leftover of an interrupted backup that the cleanup has to remove first.
    makeFolder(inDocuments('backup-work'));
    writeBytes(inDocuments('backup-work/database.sqlite'), PHOTO_BYTES);
    const running = request();

    const backup = createdBackup(await service.createLiveManualBackup(running));

    const folder = `backups/manual/${backup.takenAt}`;
    const name = backup.zipPath.slice(backup.zipPath.lastIndexOf('/') + 1);
    expect(backup.zipPath).toBe(inDocuments(`${folder}/${name}`));
    expect(name).toMatch(/^Heimro-Backup-\d{4}-\d{2}-\d{2}\.zip$/);
    expect(running.onPhase.mock.calls).toEqual([['working']]);

    // B2–B4: the snapshot and the missing file. B5–B7: a ZIP with the database and the photo.
    expect(backup.missingFiles).toBe(1);
    const zip = readBytesOf(backup.zipPath);
    expect(backup.size).toBe(zip.length);
    const text = Array.from(zip, (byte) => String.fromCharCode(byte)).join('');
    expect(text).toContain('"format":"nordbrise-home-backup"');
    expect(text).toContain('SQLite format 3');
    expect(text).toContain('Synthetic house');
    expect(text).toContain(`files/photo/${PHOTO_ID}.jpg`);
    expect(text).toContain('synthetic photo bytes');
    // B8: read back, renamed from the partial name, and only then the date is stored.
    expect(isIntact(backup.zipPath)).toBe(true);
    const { changes } = container();
    expect(changes).toContain(`${backup.zipPath}.partial`);
    expect(changes.indexOf(backup.zipPath)).toBeGreaterThan(
      changes.indexOf(`${backup.zipPath}.partial`),
    );
    expect(lastBackupAt()).toEqual([expect.objectContaining({ value: String(backup.takenAt) })]);
    // B9: nothing but the ZIP and its markers stays; the folders are out of the device backup.
    expect(
      container()
        .documentEntries()
        .filter((path) => !path.startsWith('data')),
    ).toEqual([
      'backups',
      'backups/manual',
      folder,
      `${folder}/${name}`,
      `${folder}/normal-mode.mark`,
      `${folder}/${originFile()}`,
      'snapshots',
    ]);
    expect(container().excluded).toEqual([inDocuments('backups'), inDocuments('backup-work')]);

    await service.shareLiveManualBackup(backup.zipPath);

    expect(shareAsync).toHaveBeenCalledTimes(1);
    expect(shareAsync).toHaveBeenCalledWith(`file://${encodeURI(backup.zipPath)}`, {
      dialogTitle: 'Backup teilen',
    });
  });

  it('replaces the previous backup only once the new one is verified', async () => {
    service.liveNoBackupReason();
    const first = createdBackup(await service.createLiveManualBackup(request()));
    // Too little storage: the second backup fails, and the first one stays.
    container().freeBytes = 1_000_000;

    const failed = await service.createLiveManualBackup(request());

    expect(failed).toMatchObject({
      status: 'failed',
      failure: { code: 'snapshot-failed', step: 'B2', reason: 'storage-full' },
    });
    expect(isIntact(first.zipPath)).toBe(true);

    container().freeBytes = 10_000_000_000;
    const second = createdBackup(await service.createLiveManualBackup(request()));

    const zips = container()
      .documentEntries()
      .filter((path) => path.endsWith('.zip'));
    expect(zips.map(inDocuments)).toEqual([second.zipPath]);
  });

  it('fails and keeps the previous backup if B7 cannot read the size of a photo', async () => {
    service.liveNoBackupReason();
    seed();
    const first = createdBackup(await service.createLiveManualBackup(request()));
    const entriesBefore = container().documentEntries();
    let sizes = 0;
    container().beforeHandleCall = (call) => {
      if (call !== `size ${PHOTO_ID}.jpg`) return;
      sizes += 1;
      // B6 reads the size first, then B7.
      if (sizes === 2) throw new Error('test: EIO');
    };

    expect(await service.createLiveManualBackup(request())).toMatchObject({
      status: 'failed',
      failure: { code: 'archive-failed', step: 'B7', reason: 'error' },
    });

    expect(sizes).toBe(2);
    expect(isIntact(first.zipPath)).toBe(true);
    expect(container().documentEntries()).toEqual(entriesBefore);
    expect(readBytesOf(inDocuments(`data/files/photo/${PHOTO_ID}.jpg`))).toEqual(PHOTO_BYTES);
  });

  it('keeps the backup that holds a photo missing now, also after the next start (ADR-0048)', async () => {
    service.liveNoBackupReason();
    seed();
    const first = createdBackup(await service.createLiveManualBackup(request()));
    removeTree(inDocuments(`data/files/photo/${PHOTO_ID}.jpg`));

    const second = createdBackup(await service.createLiveManualBackup(request()));
    const third = createdBackup(await service.createLiveManualBackup(request()));

    expect(second.missingFiles).toBe(2);
    expect(isIntact(first.zipPath)).toBe(true);
    const entries = container().documentEntries();
    expect(entries).toContain(`backups/manual/${first.takenAt}/keep.mark`);
    expect(entries.filter((path) => path.endsWith('.zip')).map(inDocuments)).toEqual(
      [first.zipPath, third.zipPath].sort(),
    );
  });

  const emptyStarts: [string, () => void][] = [
    [
      'home.db is empty',
      () => {
        makeFolder(inDocuments('data'));
        writeBytes(inDocuments('data/home.db'), new Uint8Array());
      },
    ],
    ['data/ is gone', () => undefined],
    ['data/ is an empty folder', () => makeFolder(inDocuments('data'))],
  ];

  it.each(emptyStarts)(
    'keeps the last good backup when the app started empty because %s (#400)',
    async (_case, leaveData) => {
      service.liveNoBackupReason();
      seed();
      const old = createdBackup(await service.createLiveManualBackup(request()));
      const oldBytes = readBytesOf(old.zipPath);
      releaseDatabase()?.connection?.close();
      removeTree(inDocuments('data'));
      removeTree(inDocuments('snapshots'));
      leaveData();
      expect(service.liveNoBackupReason()).toBeNull();
      expect(execute(sql`SELECT id FROM property`)).toEqual([]);

      const empty = createdBackup(await service.createLiveManualBackup(request()));
      // The user enters something: the database is no longer empty, but still not the old one.
      execute(
        sql`INSERT INTO property (id, name, created_at, updated_at) VALUES (${PROPERTY_ID}, 'New house', 1, 1)`,
      );
      const latest = createdBackup(await service.createLiveManualBackup(request()));

      expect(readBytesOf(old.zipPath)).toEqual(oldBytes);
      const kept = { count: 1, takenAt: old.takenAt, shareablePath: old.zipPath };
      expect([empty.otherDataBackups, latest.otherDataBackups]).toEqual([kept, kept]);
      // The backup of the empty database is the previous one of the same data, so it goes.
      const zips = container()
        .documentEntries()
        .filter((path) => path.endsWith('.zip'));
      expect(zips.map(inDocuments)).toEqual([old.zipPath, latest.zipPath].sort());
    },
  );

  it('writes nothing and keeps the lock free after a cancel', async () => {
    const outcome = await service.createLiveManualBackup(request({ signal: { aborted: true } }));

    expect(outcome).toEqual({ status: 'cancelled' });
    expect(
      container()
        .documentEntries()
        .some((path) => path.startsWith('backups')),
    ).toBe(false);
    expect(appDataLock().isBusy()).toBe(false);
  });

  it('stops within a step on a cancel, so the copies in the cache go at once (#322)', async () => {
    service.liveNoBackupReason();
    seed();
    const first = createdBackup(await service.createLiveManualBackup(request()));
    const { path: supportFile } = await supportData.writeLiveSupportData('snapshot-damaged');
    const copy = `${container().caches}/shared-backup/${'a'.repeat(32)}/Heimro-Sicherheits-Backup.zip`;
    makeFolder(`${container().caches}/shared-backup`);
    makeFolder(copy.slice(0, copy.lastIndexOf('/')));
    writeBytes(copy, storedZip());
    container().changes.length = 0;
    const { File } =
      jest.requireMock<ReturnType<Platform['createNodeFileSystem']>>('expo-file-system');
    const open = jest.spyOn(File.prototype, 'open');
    // Aborted once B7 has created the partial file, in the middle of `writeArchive`.
    const signal = {
      get aborted() {
        return container().changes.some((path) => path.endsWith('.zip.partial'));
      },
    };

    const backup = service.createLiveManualBackup(request({ signal }));
    const discarded = Promise.all([
      supportData.discardLiveSupportData(),
      safetyBackupCopy.discardLiveSafetyBackupCopy(),
    ]);

    expect(await backup).toEqual({ status: 'cancelled' });
    // B6 read the photo; B7 stopped before it and B8 never ran.
    const photo = inDocuments(`data/files/photo/${PHOTO_ID}.jpg`);
    const opened = open.mock.contexts.map((file) => (file as { readonly path: string }).path);
    expect(opened.filter((path) => path === photo)).toHaveLength(1);
    await discarded;
    expect(() => readBytesOf(supportFile)).toThrow();
    expect(() => readBytesOf(copy)).toThrow();
    // The previous backup stays, and nothing half-written does.
    expect(isIntact(first.zipPath)).toBe(true);
    const entries = container().documentEntries();
    expect(entries.filter((path) => path.includes('.zip')).map(inDocuments)).toEqual([
      first.zipPath,
    ]);
    expect(entries).not.toContain('backup-work');
  });

  it('waits for the data lock and says so', async () => {
    service.liveNoBackupReason();
    let release = (): void => undefined;
    const other = appDataLock().runExclusive(
      () => new Promise<void>((resolve) => (release = resolve)),
      { blocksWrites: false },
    );
    const running = request();
    const backup = service.createLiveManualBackup(running);
    await Promise.resolve();
    expect(running.onPhase.mock.calls).toEqual([['waiting']]);

    release();
    await other;

    expect((await backup).status).toBe('created');
    expect(running.onPhase.mock.calls).toEqual([['waiting'], ['working']]);
  });

  it('fails instead of reading a connection that was replaced while it waited', async () => {
    service.liveNoBackupReason();
    let release = (): void => undefined;
    const other = appDataLock().runExclusive(
      () => new Promise<void>((resolve) => (release = resolve)),
      { blocksWrites: false },
    );
    const backup = service.createLiveManualBackup(request());
    await Promise.resolve();
    failStart({ reason: 'rollback-failed', restartRequired: true });
    release();
    await other;

    expect(await backup).toEqual({
      status: 'failed',
      failure: { code: 'snapshot-failed', step: 'B2', reason: 'error', resultCode: null },
    });
    expect(
      container()
        .documentEntries()
        .some((path) => path.endsWith('.zip')),
    ).toBe(false);
  });

  it('deletes nothing once an unfinished restore locked the data while it waited (#350)', async () => {
    service.liveNoBackupReason();
    let release = (): void => undefined;
    const other = appDataLock().runExclusive(
      () => new Promise<void>((resolve) => (release = resolve)),
      { blocksWrites: false },
    );
    const backup = service.createLiveManualBackup(request());
    await Promise.resolve();
    writeBytes(inDocuments('restore-check.started'), PHOTO_BYTES);
    writeBytes(inDocuments('start-cleanup.started'), PHOTO_BYTES);
    const before = container().documentEntries();
    holdRestoreRecoveryFailed({ restartRequired: true });
    release();
    await other;

    expect(await backup).toEqual({ status: 'restart-required' });
    expect(before).toContain('restore-check.started');
    expect(container().documentEntries()).toEqual(before);
  });

  it('never creates a folder or file over an entry, through a link or without a parent', () => {
    const files = jest
      .requireActual<typeof import('../../../services/backup/expo-backup-steps')>(
        '../../../services/backup/expo-backup-steps',
      )
      .createExpoManualBackupFiles();
    writeBytes(inDocuments('taken'), PHOTO_BYTES);
    makeFolder(inDocuments('target'));
    makeLink(inDocuments('link'), inDocuments('target'));

    for (const path of ['taken', 'link', 'link/new', 'taken/new', 'missing/new']) {
      expect(() => files.createDirectory(inDocuments(path))).toThrow();
      expect(() => files.createEmptyFile(inDocuments(path))).toThrow();
    }

    expect(readBytesOf(inDocuments('taken'))).toEqual(PHOTO_BYTES);
    expect(container().documentEntries()).toEqual(['link', 'taken', 'target']);
  });

  it('starts nothing while a restore is unfinished', async () => {
    service.liveNoBackupReason();
    writeBytes(inDocuments('restore.json'), PHOTO_BYTES);

    expect(await service.createLiveManualBackup(request())).toEqual({
      status: 'restart-required',
    });
  });

  it('writes a backup next to a marker and a data.previous/ that this start tolerates (#430)', async () => {
    service.liveNoBackupReason();
    writeBytes(inDocuments('restore.json'), PHOTO_BYTES);
    makeFolder(inDocuments('data.previous'));
    writeBytes(inDocuments('data.previous/home.db'), PHOTO_BYTES);
    const held = heldDatabase();
    if (held === undefined) throw new Error('test: no start');
    const toleratedMarkers = ['data.previous', 'restore.json'];
    globalThis.__nordbriseWalloryLiveDatabase = { ...held, toleratedMarkers };

    expect(await service.createLiveManualBackup(request())).toMatchObject({ status: 'created' });

    expect(container().documentEntries()).toContain('restore.json');
    expect(readBytesOf(inDocuments('data.previous/home.db'))).toEqual(PHOTO_BYTES);
  });

  it('reports a leftover it cannot remove as a backup that did not start', async () => {
    service.liveNoBackupReason();
    // A link the cleanup never follows or deletes (#175).
    makeLink(inDocuments('backup-work'), inDocuments('data'));

    expect(await service.createLiveManualBackup(request())).toMatchObject({
      status: 'cleanup-failed',
      failedSteps: ['backup-work'],
    });
    expect(container().documentEntries()).toContain('data/home.db');
  });
});

// The addendum of #402 to ADR-0054, point 1. A restore keeps the `device_id`, so only its number, in
// the header of the restored `home.db`, tells the data apart. The restore itself is in
// `restore-number-end-to-end.test.ts`; here the last thing it does to the database is enough.
describe('a backup after a restore', () => {
  const FIRST_RESTORE = 1_798_761_600_000;
  const SECOND_RESTORE = FIRST_RESTORE + 1;

  const liveConnection = (): SyncDatabase => {
    const database = heldDatabase()?.connection?.database;
    if (database === undefined) throw new Error('test: no connection');
    return database;
  };

  /** What the restore with this number leaves: the same `device_id`, and the number. */
  const markRestored = (number: number): void => writeRestoreNumber(liveConnection(), number);

  /** Ends the app; `home.db` then holds everything. */
  function endApp(): void {
    releaseDatabase()?.connection?.close();
  }

  const zips = (): string[] =>
    container()
      .documentEntries()
      .filter((path) => path.endsWith('.zip'))
      .map(inDocuments);

  const originsOf = (takenAt: number): string[] => {
    const prefix = `backups/manual/${takenAt}/origin-`;
    return container()
      .documentEntries()
      .filter((path) => path.startsWith(prefix))
      .map((path) => path.slice(path.lastIndexOf('/') + 1));
  };

  const textOf = (bytes: Uint8Array): string =>
    Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');

  /** Confirms every question of safe mode. */
  const confirm: AskDialog = (dialog) =>
    Promise.resolve(
      dialog.buttons.find(({ choice }) => choice === 'create-backup')?.choice ??
        dialog.dismissChoice,
    );

  const backUp = async () =>
    createdBackup(await service.createLiveManualBackup(request({ ask: confirm })));

  /** The marker of the live database without a number, as `origin-<device_id>`. */
  const originName = (): string => originFile().slice(0, -'-synced.mark'.length);

  it.each(['normal', 'safe'])(
    'keeps the one from before it and replaces only its own, in %s mode',
    async (mode) => {
      service.liveNoBackupReason();
      seed();
      if (mode === 'safe') failStart();
      const before = await backUp();
      const beforeBytes = readBytesOf(before.zipPath);
      markRestored(FIRST_RESTORE);

      const own = await backUp();
      const latest = await backUp();

      expect(readBytesOf(before.zipPath)).toEqual(beforeBytes);
      expect(zips()).toEqual([before.zipPath, latest.zipPath].sort());
      const kept = { count: 1, takenAt: before.takenAt, shareablePath: before.zipPath };
      expect([own.otherDataBackups, latest.otherDataBackups]).toEqual([kept, kept]);
      expect(originsOf(before.takenAt)).toEqual([originFile()]);
      expect(originsOf(latest.takenAt)).toEqual([`${originName()}-${FIRST_RESTORE}-synced.mark`]);
    },
  );

  it('puts the number neither into the manifest nor into the database of the ZIP', async () => {
    service.liveNoBackupReason();
    seed();
    markRestored(FIRST_RESTORE);

    const zip = readBytesOf((await backUp()).zipPath);

    const text = textOf(zip);
    expect(text).not.toContain(String(FIRST_RESTORE));
    const start = text.indexOf('SQLite format 3');
    expect(start).toBeGreaterThan(0);
    const { byteOffset } = zip.subarray(start);
    const fields = new DataView(zip.buffer, byteOffset, SQLITE_HEADER_BYTES);
    // `user_version` and `application_id`.
    expect([fields.getUint32(60), fields.getUint32(68)]).toEqual([0, 0]);
  });

  it.each([
    ['the only restore', null],
    ['the second of two restores', FIRST_RESTORE],
  ])('keeps the one with the newer entries when %s is undone', async (_case, earlierNumber) => {
    service.liveNoBackupReason();
    if (earlierNumber !== null) markRestored(earlierNumber);
    endApp();
    const oldData = readBytesOf(inDocuments('data/home.db'));
    service.liveNoBackupReason();
    markRestored(SECOND_RESTORE);
    seed();
    const newer = await backUp();
    const newerBytes = readBytesOf(newer.zipPath);
    // A power loss undoes the renames of the restore: the old data is back (ADR-0055, case E).
    endApp();
    removeTree(inDocuments('data'));
    makeFolder(inDocuments('data'));
    writeBytes(inDocuments('data/home.db'), oldData);
    service.liveNoBackupReason();
    expect(execute(sql`SELECT id FROM property`)).toEqual([]);

    await backUp();
    const latest = await backUp();

    expect(readBytesOf(newer.zipPath)).toEqual(newerBytes);
    expect(zips()).toEqual([newer.zipPath, latest.zipPath].sort());
  });

  const unreadable: [string, () => void][] = [
    [
      'the header holds values no restore writes',
      () => void execute(sql`PRAGMA application_id = -1`),
    ],
    [
      'the number cannot be read',
      () => {
        const database = liveConnection();
        const { all } = database;
        jest.spyOn(database, 'all').mockImplementation((query) => {
          if (query === 'PRAGMA application_id') throw new Error('test: SQLITE_IOERR');
          return all.call(database, query);
        });
      },
    ],
    [
      'the device_id is invalid',
      () => void execute(sql`UPDATE device_local SET value = 'x' WHERE key = 'device_id'`),
    ],
  ];

  it.each(unreadable)('keeps every earlier one when %s', async (_case, breakOrigin) => {
    service.liveNoBackupReason();
    const first = await backUp();
    markRestored(FIRST_RESTORE);
    const second = await backUp();
    breakOrigin();

    const third = await backUp();

    expect(originsOf(third.takenAt)).toEqual([]);
    expect(zips()).toEqual([first.zipPath, second.zipPath, third.zipPath].sort());
    expect(third.otherDataBackups).toMatchObject({ count: 2, takenAt: second.takenAt });
  });

  /**
   * Runs a backup in which the app ends before its change number `changes` to the files: from then
   * on every call fails. Returns whether the app ended.
   */
  async function backUpUntil(changes: number): Promise<boolean> {
    let left = changes;
    let ended = false;
    container().beforeCall = (call) => {
      if (/^(create|rename|delete|unlink) /.test(call)) left -= 1;
      if (left < 0) ended = true;
      if (ended) throw new Error('test: the app ended');
    };
    container().beforeHandleCall = () => {
      if (ended) throw new Error('test: the app ended');
    };
    try {
      await service.createLiveManualBackup(request());
    } finally {
      container().beforeCall = () => undefined;
      container().beforeHandleCall = () => undefined;
    }
    return ended;
  }

  it.each([
    ['the first backup after the restore', false],
    ['a later one', true],
  ])('loses none if the app ends at any step of %s', async (_case, hasOwn) => {
    let steps = 0;
    for (let ended = true; ended; steps += 1) {
      service.liveNoBackupReason();
      const before = await backUp();
      const beforeBytes = readBytesOf(before.zipPath);
      markRestored(FIRST_RESTORE);
      if (hasOwn) await backUp();

      ended = await backUpUntil(steps);

      expect(readBytesOf(before.zipPath)).toEqual(beforeBytes);
      // Next to it an intact one of the restored data, once there was one.
      const own = zips().filter((path) => path !== before.zipPath);
      if (hasOwn || !ended) expect(own.some(isIntact)).toBe(true);

      // The next start and backup, whose B1 is the leftover cleanup.
      endApp();
      service.liveNoBackupReason();
      const latest = await backUp();
      expect(readBytesOf(before.zipPath)).toEqual(beforeBytes);
      expect(zips()).toEqual([before.zipPath, latest.zipPath].sort());
      clearDocuments();
    }
    // Folders and markers, the partial ZIP, keep.mark, the rename, the older backup, backup-work.
    expect(steps).toBeGreaterThan(7);
  });
});

describe('a backup after a failed database start', () => {
  const PREVIOUS = 'backups/manual/1796083200000';

  function addPreviousBackup(previous = PREVIOUS): string {
    for (const folder of ['backups', 'backups/manual', previous]) makeFolder(inDocuments(folder));
    const path = inDocuments(`${previous}/Heimro-Backup-2026-12-01.zip`);
    writeBytes(path, storedZip());
    // Made from the same database, or it would stay (ADR-0054).
    writeBytes(inDocuments(`${previous}/${originFile()}`), new Uint8Array());
    return path;
  }

  it('asks before it replaces a previous backup, shares it first and never writes the date', async () => {
    failStart();
    const previous = addPreviousBackup();
    const answers = ['share-previous', 'create-backup'];
    const titles: string[] = [];
    const ask: AskDialog = (dialog) => {
      titles.push(dialog.title);
      const answer = answers.shift();
      const button = dialog.buttons.find(({ choice }) => choice === answer);
      return Promise.resolve(button?.choice ?? dialog.dismissChoice);
    };

    const backup = createdBackup(await service.createLiveManualBackup(request({ ask })));

    expect(titles).toEqual(['Vorheriges Backup ersetzen?', 'Vorheriges Backup sicher abgelegt?']);
    expect(shareAsync).toHaveBeenCalledWith(`file://${encodeURI(previous)}`, expect.anything());
    expect(isIntact(backup.zipPath)).toBe(true);
    expect(lastBackupAt()).toEqual([]);
    expect(
      container()
        .documentEntries()
        .filter((path) => path.startsWith('backups/')),
    ).toEqual([
      'backups/manual',
      `backups/manual/${backup.takenAt}`,
      expect.stringMatching(/\.zip$/),
      `backups/manual/${backup.takenAt}/${originFile()}`,
    ]);
  });

  it('asks and creates the backup next to a folder whose time no date can show (#686)', async () => {
    failStart();
    const noDate = `backups/manual/${8.64e15 + 1}`;
    addPreviousBackup(noDate);
    const messages: string[] = [];
    const answers = ['share-previous', 'create-backup'];
    const ask: AskDialog = (dialog) => {
      messages.push(dialog.message);
      const answer = answers.shift();
      const button = dialog.buttons.find(({ choice }) => choice === answer);
      return Promise.resolve(button?.choice ?? dialog.dismissChoice);
    };

    const backup = createdBackup(await service.createLiveManualBackup(request({ ask })));

    expect(messages).toEqual([
      expect.stringContaining('liegt ein Backup (Datum unbekannt).'),
      expect.stringContaining('Ist das Backup (Datum unbekannt) sicher abgelegt'),
    ]);
    expect(isIntact(backup.zipPath)).toBe(true);
    expect(container().documentEntries()).not.toContain(noDate);
  });

  it('leaves everything as it is when the user says no', async () => {
    failStart();
    const previous = addPreviousBackup();
    const ask: AskDialog = (dialog) => Promise.resolve(dialog.dismissChoice);

    expect(await service.createLiveManualBackup(request({ ask }))).toEqual({
      status: 'cancelled',
    });
    expect(isIntact(previous)).toBe(true);
  });

  const reasons: [string, Parameters<typeof failStart>, string | null][] = [
    ['an open connection', [], null],
    ['no connection', [{ reason: 'unexpected' }, false], 'not-opened'],
    ['a failed rollback', [{ restartRequired: true, storageFull: true }], 'restart-required'],
    ['a full storage', [{ storageFull: true }], 'storage-full'],
  ];

  it.each(reasons)('offers a backup only where it can work: %s', async (_case, start, reason) => {
    failStart(...start);

    expect(service.liveNoBackupReason()).toBe(reason);
    if (reason !== null) {
      expect(await service.createLiveManualBackup(request())).toEqual({
        status: 'unavailable',
        reason,
      });
    }
  });
});

describe('shareLiveManualBackup', () => {
  it('never shares the database or another file', async () => {
    service.liveNoBackupReason();

    for (const path of ['data/home.db', 'backups/safety/safety.zip']) {
      await expect(service.shareLiveManualBackup(inDocuments(path))).rejects.toMatchObject({
        code: 'zipNotShareable',
      });
    }
    expect(shareAsync).not.toHaveBeenCalled();
  });
});

// #509: why a protected backup stays depends on the open database and on the files on the device.
describe('the list of backups', () => {
  const RESTORE = 1_798_761_600_000;
  const BOTH = ['may-hold-missing-files', 'from-other-data'];

  function makeBackupsFolder(): void {
    makeFolder(inDocuments('backups'));
    makeFolder(inDocuments('backups/manual'));
  }

  /** Adds a protected backup that holds the photo `photoId` and is marked with `origin`. */
  function addProtected(takenAt: number, photoId: string, origin: string): void {
    const folder = `backups/manual/${takenAt}`;
    makeFolder(inDocuments(folder));
    const zip = storedZip({ files: [`photo/${photoId}.jpg`] });
    writeBytes(inDocuments(`${folder}/Heimro-Backup.zip`), zip);
    for (const mark of ['keep.mark', origin]) {
      writeBytes(inDocuments(`${folder}/${mark}`), new Uint8Array());
    }
  }

  /** A started database with one missing photo, and two backups of other data; only 2000 holds it. */
  async function startWithOtherBackups(): Promise<void> {
    service.liveNoBackupReason();
    seed();
    await service.createLiveManualBackup(request());
    const other = `origin-${PROPERTY_ID}-synced.mark`;
    addProtected(1000, PHOTO_ID, other);
    addProtected(2000, MISSING_PHOTO_ID, other);
  }

  const reasonsOf = async (takenAt: number): Promise<readonly string[] | undefined> => {
    const { backups } = await readList();
    return backups.find((backup) => backup.takenAt === takenAt)?.keepReasons;
  };

  // #716: what the list says of each damaged backup is what the next backup then does.
  it.each([
    ['normal mode', () => undefined, { 1000: true, 2000: false, 3000: true }],
    ['safe mode', () => failStart(), { 1000: true, 2000: false, 3000: false }],
  ])('tells which damaged ones the next backup deletes: %s', async (_mode, start, expected) => {
    service.liveNoBackupReason();
    makeBackupsFolder();
    const marks = { 1000: [], 2000: ['keep.mark'], 3000: ['normal-mode.mark'] };
    for (const [takenAt, names] of Object.entries(marks)) {
      const folder = inDocuments(`backups/manual/${takenAt}`);
      makeFolder(folder);
      writeBytes(`${folder}/Heimro-Backup.zip`, cutShortZip());
      for (const name of names) writeBytes(`${folder}/${name}`, new Uint8Array());
    }
    start();
    const { backups } = await readList();

    createdBackup(await service.createLiveManualBackup(request()));

    const entries = container().documentEntries();
    const told = backups.map((backup) => [backup.takenAt, backup.damagedMayBeReplaced]);
    const gone = backups.map(({ takenAt }) => [
      takenAt,
      !entries.includes(`backups/manual/${takenAt}`),
    ]);
    expect(Object.fromEntries(told)).toEqual(expected);
    expect(Object.fromEntries(gone)).toEqual(expected);
  });

  it('names missing files only for a backup of other data that holds one of them', async () => {
    await startWithOtherBackups();
    const before = container().documentEntries();

    expect(await reasonsOf(1000)).toEqual(['from-other-data']);
    expect(await reasonsOf(2000)).toEqual(BOTH);
    expect(container().documentEntries()).toEqual(before);
  });

  it('names no missing files for a further copy of other data while none is missing', async () => {
    service.liveNoBackupReason();
    seed();
    writeBytes(inDocuments(`data/files/photo/${MISSING_PHOTO_ID}.jpg`), PHOTO_BYTES);
    makeBackupsFolder();
    addProtected(1000, PHOTO_ID, `origin-${PROPERTY_ID}-synced.mark`);
    // The app cannot judge a folder with a link in place of the marker.
    makeLink(inDocuments('backups/manual/1000/normal-mode.mark'), inDocuments('data'));

    const { backups, furtherCopies } = await readList();

    expect(backups).toEqual([]);
    expect(furtherCopies).toMatchObject([{ takenAt: 1000, keepReasons: ['from-other-data'] }]);
  });

  it.each([
    [
      'a stored path breaks the rule',
      () => execute(sql`UPDATE photo SET file_path = 'Photo/A.jpg' WHERE id = ${PHOTO_ID}`),
    ],
    [
      'the folder of the files cannot be checked',
      () => {
        removeTree(inDocuments('data/files'));
        writeBytes(inDocuments('data/files'), PHOTO_BYTES);
      },
    ],
  ])('names missing files for each of them if %s', async (_case, breakIt) => {
    await startWithOtherBackups();
    breakIt();

    expect(await reasonsOf(1000)).toEqual(BOTH);
    expect(await reasonsOf(2000)).toEqual(BOTH);
  });

  /** What the question before the delete of the only backup in the list says now. */
  async function factsOfOnlyBackup(): Promise<DeletionFacts> {
    const kept = await readList();
    const facts = deletionFactsOf(kept, kept.shown.backups[0] ?? 0, { isDataOpen: true });
    if (kept.backups.length !== 1 || facts === null) throw new Error('test: expected one backup');
    return facts;
  }

  async function deleteConfirmed(facts: DeletionFacts) {
    const shown = { backups: [facts.takenAt], furtherCopies: [] };
    return deleteLiveManualBackup({ facts, shown, signal: { aborted: false } });
  }

  const photoFile = (id: string): string => inDocuments(`data/files/photo/${id}.jpg`);

  // #692: the backup was made before the photo went missing, so it has no `keep.mark`.
  it('warns of a photo missing since the last backup, and reads again if it learns that late', async () => {
    service.liveNoBackupReason();
    seed();
    const { zipPath } = createdBackup(await service.createLiveManualBackup(request()));
    // One photo is missing all along, but this backup does not hold it.
    const before = await factsOfOnlyBackup();
    expect(before).toMatchObject({ mayHoldMissingFiles: false, mayBeOtherData: false });

    removeTree(photoFile(PHOTO_ID));
    const entries = container().documentEntries();
    await expect(deleteConfirmed(before)).resolves.toEqual({ status: 'reload' });
    expect(container().documentEntries()).toEqual(entries);
    expect(isIntact(zipPath)).toBe(true);

    // The next question has the warning, and then the delete goes through.
    const now = await factsOfOnlyBackup();
    expect(now).toMatchObject({ mayHoldMissingFiles: true, mayBeOtherData: false });
    expect(await reasonsOf(now.takenAt)).toEqual([]);
    expect(container().documentEntries()).toEqual(entries);
    await expect(deleteConfirmed(now)).resolves.toEqual({ status: 'done', remains: 'nothing' });
  });

  it('does not warn while no file is missing', async () => {
    service.liveNoBackupReason();
    seed();
    writeBytes(photoFile(MISSING_PHOTO_ID), PHOTO_BYTES);
    await service.createLiveManualBackup(request());

    const facts = await factsOfOnlyBackup();

    expect(facts.mayHoldMissingFiles).toBe(false);
    await expect(deleteConfirmed(facts)).resolves.toEqual({ status: 'done', remains: 'nothing' });
  });

  // ADR-0034 §4: nothing that stays unknown may keep the user from deleting.
  it('warns and still deletes if the missing files can never be told', async () => {
    service.liveNoBackupReason();
    seed();
    await service.createLiveManualBackup(request());
    execute(sql`UPDATE photo SET file_path = 'Photo/A.jpg' WHERE id = ${PHOTO_ID}`);

    const facts = await factsOfOnlyBackup();

    expect(facts.mayHoldMissingFiles).toBe(true);
    await expect(deleteConfirmed(facts)).resolves.toEqual({ status: 'done', remains: 'nothing' });
  });

  /** Lets the search pause after every file, and runs `change` in its first pause. */
  async function readWithPauses(change: () => void, signal = { aborted: false }) {
    let now = 0;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => (now += 1000));
    const reading = readList(signal);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    change();
    const kept = await reading;
    clock.mockRestore();
    return kept;
  }

  it('does not count a photo deleted for good while it looks for missing files', async () => {
    service.liveNoBackupReason();
    seed();
    writeBytes(photoFile(MISSING_PHOTO_ID), PHOTO_BYTES);
    await service.createLiveManualBackup(request());

    // The search checks the files in order, so it has not come to this one yet.
    const { backups } = await readWithPauses(() => {
      execute(sql`DELETE FROM photo WHERE id = ${MISSING_PHOTO_ID}`);
      removeTree(photoFile(MISSING_PHOTO_ID));
    });

    expect(backups).toMatchObject([{ mayHoldMissingFiles: false }]);
  });

  it('warns if another start took the slot while it looked for missing files', async () => {
    service.liveNoBackupReason();
    seed();
    writeBytes(photoFile(MISSING_PHOTO_ID), PHOTO_BYTES);
    await service.createLiveManualBackup(request());
    const started = heldDatabase();
    if (started === undefined) throw new Error('test: no start');

    const { backups } = await readWithPauses(() => void releaseDatabase());
    holdDatabase(started);

    expect(backups).toMatchObject([{ mayHoldMissingFiles: true }]);
  });

  // #698: a search that did not end must never read as "nothing is missing".
  it('takes the missing files as unknown if it was called off while it looked for them', async () => {
    service.liveNoBackupReason();
    seed();
    writeBytes(photoFile(MISSING_PHOTO_ID), PHOTO_BYTES);
    await service.createLiveManualBackup(request());
    const signal = { aborted: false };

    const calledOff = await readWithPauses(() => void (signal.aborted = true), signal);

    expect(calledOff.backups).toMatchObject([{ mayHoldMissingFiles: true }]);
    expect((await readList()).backups).toMatchObject([{ mayHoldMissingFiles: false }]);
  });

  it.each([
    ['it was called off before', { aborted: true }],
    ['the caller needs no search', 'no-search'],
  ] as const)('looks for no missing files if %s, and calls them unknown', async (_case, search) => {
    service.liveNoBackupReason();
    seed();
    writeBytes(photoFile(MISSING_PHOTO_ID), PHOTO_BYTES);
    await service.createLiveManualBackup(request());
    const clock = jest.spyOn(Date, 'now');

    const { backups } = await readList(search);

    expect(clock).not.toHaveBeenCalled();
    expect(backups).toMatchObject([{ mayHoldMissingFiles: true }]);
  });

  it('looks for no missing files without a backup', async () => {
    service.liveNoBackupReason();
    seed();
    execute(sql`UPDATE photo SET file_path = 'Photo/A.jpg' WHERE id = ${PHOTO_ID}`);
    const clock = jest.spyOn(Date, 'now');

    expect(await readList()).toMatchObject({ backups: [], furtherCopies: [] });

    expect(clock).not.toHaveBeenCalled();
  });

  // The screen names the deinstallation only while the data is open (ADR-0051 §5).
  it('calls the data open only after a start that ended ready, not in safe mode', async () => {
    expect(isLiveDataOpen()).toBe(false);
    expect(service.liveNoBackupReason()).toBeNull();
    expect(isLiveDataOpen()).toBe(true);

    failStart({ reason: 'database-newer-than-app' });

    // A backup is possible all the same, so nothing else tells the screen.
    expect(service.liveNoBackupReason()).toBeNull();
    expect(isLiveDataOpen()).toBe(false);
  });

  it('no longer asks the database for missing files once the slot does not hold it', async () => {
    await startWithOtherBackups();

    const reading = reasonsOf(1000);
    const started = releaseDatabase();
    if (started === undefined) throw new Error('test: no start');
    const reasons = await reading;
    holdDatabase(started);

    expect(reasons).toEqual(BOTH);
    expect(await reasonsOf(1000)).toEqual(['from-other-data']);
  });

  it('knows its own backups, also after a restore', async () => {
    service.liveNoBackupReason();
    seed();
    makeBackupsFolder();
    addProtected(1000, PHOTO_ID, originFile());
    expect(await reasonsOf(1000)).toEqual(['may-hold-missing-files']);

    const live = heldDatabase()?.connection?.database;
    if (live === undefined) throw new Error('test: no connection');
    writeRestoreNumber(live, RESTORE);
    addProtected(2000, PHOTO_ID, originFile().replace('-synced', `-${RESTORE}-synced`));

    expect(await reasonsOf(1000)).toEqual(['from-other-data']);
    expect(await reasonsOf(2000)).toEqual(['may-hold-missing-files']);
  });

  it.each([
    ['holds no valid number of a restore', () => execute(sql`PRAGMA application_id = -1`)],
    ['has no readable device ID', () => execute(sql`DROP TABLE device_local`)],
    ['is not there', () => failStart({}, false)],
  ])('is complete, with an unconfirmed origin, if the open database %s', async (_case, breakIt) => {
    service.liveNoBackupReason();
    seed();
    makeBackupsFolder();
    addProtected(1000, PHOTO_ID, originFile());
    breakIt();

    expect(await reasonsOf(1000)).toContain('origin-unconfirmed');
  });
});

describe('the ways out', () => {
  it('lists the manual backups only, newest first, and shares only finished ones', async () => {
    service.liveNoBackupReason();
    const created = createdBackup(await service.createLiveManualBackup(request()));
    makeFolder(inDocuments('backups/manual/1000'));
    writeBytes(inDocuments('backups/manual/1000/Heimro-Backup.zip'), storedZip());
    makeFolder(inDocuments('backups/manual/2000'));
    writeBytes(inDocuments('backups/manual/2000/Heimro-Backup.zip'), PHOTO_BYTES);
    makeFolder(inDocuments('backups/safety'));
    writeBytes(inDocuments('backups/safety/safety.zip'), storedZip());

    const { backups } = await readList();
    expect(backups.map(({ shareablePath }) => shareablePath)).toEqual([
      created.zipPath,
      // Its ZIP does not end intact.
      null,
      inDocuments('backups/manual/1000/Heimro-Backup.zip'),
    ]);
  });

  it('writes support data, shares exactly that file and leaves nothing after the discard', async () => {
    service.liveNoBackupReason();
    seed();
    const { path } = await supportData.writeLiveSupportData('snapshot-damaged');

    await shareSupportData.shareLiveSupportData(path, { aborted: false });

    expect(jest.mocked(shareAsync).mock.calls).toEqual([
      [`file://${encodeURI(path)}`, { dialogTitle: 'Daten für den Support teilen' }],
    ]);
    expect(isIntact(path)).toBe(true);

    await supportData.discardLiveSupportData();
    expect(() => readBytesOf(path)).toThrow();
    await expect(
      shareSupportData.shareLiveSupportData(path, { aborted: false }),
    ).rejects.toMatchObject({ code: 'zipNotShareable' });
  });

  it('deletes support data whose write was still running when the user left', async () => {
    service.liveNoBackupReason();
    const writing = supportData.writeLiveSupportData('snapshot-damaged');
    const discarding = supportData.discardLiveSupportData();

    const { path } = await writing;
    await discarding;

    expect(() => readBytesOf(path)).toThrow();
  });

  it('never shares another file as support data', async () => {
    service.liveNoBackupReason();

    await expect(
      shareSupportData.shareLiveSupportData(inDocuments('data/home.db'), { aborted: false }),
    ).rejects.toMatchObject({ code: 'zipNotShareable' });
    expect(shareAsync).not.toHaveBeenCalled();
  });
});

describe('the ways out when the data folder looks unexpected at the start (#342)', () => {
  const COPY = 'snapshots/pre-migration-5-6-1796083200000.db';
  const MANUAL = 'backups/manual/1796083200000/Heimro-Backup.zip';

  /** The real start cleanup of a new runtime, up to its end. */
  async function runStartCleanup(): Promise<string> {
    delete (globalThis as { __nordbriseHeimroStartCleanup?: unknown })
      .__nordbriseHeimroStartCleanup;
    const cleanup = startCleanup.requestStartCleanup();
    startCleanup.markFirstScreenShown();
    return cleanup;
  }

  /** Two manual backups, of which a normal start deletes the older one, and both safety backups. */
  function addBackups(): void {
    for (const folder of [
      'backups',
      'backups/manual',
      'backups/manual/1796083200000',
      'backups/manual/1000',
      'backups/safety',
    ]) {
      makeFolder(inDocuments(folder));
    }
    for (const zip of [
      MANUAL,
      'backups/manual/1000/Heimro-Backup.zip',
      'backups/safety/safety.zip',
      'backups/safety/pending.zip',
    ]) {
      writeBytes(inDocuments(zip), storedZip());
    }
  }

  /** A container that lost `data/`: copies before migrations and backups are all that is left. */
  function loseDataFolder(): void {
    addBackups();
    makeFolder(inDocuments('snapshots'));
    writeBytes(inDocuments(COPY), PHOTO_BYTES);
  }

  it.each([
    ['home.db', true],
    ['an empty data/', false],
  ])(
    'deletes no backup at the start when a file sits at snapshots/ next to %s',
    async (_case, hasDatabase) => {
      addBackups();
      makeFolder(inDocuments('data'));
      if (hasDatabase) writeBytes(inDocuments('data/home.db'), PHOTO_BYTES);
      writeBytes(inDocuments('snapshots'), PHOTO_BYTES);
      const before = container().documentEntries();

      expect(service.liveNoBackupReason()).toBe('data-folder-unexpected');
      expect(await runStartCleanup()).toBe('not-a-normal-start');

      expect(container().documentEntries()).toEqual(before);
      expect(before).toContain('backups/manual/1000/Heimro-Backup.zip');
      expect(before).toContain('backups/safety/pending.zip');
    },
  );

  it.each([
    ['snapshots/ without data/', []],
    ['a restore marker', ['restore.json']],
  ])(
    'shares backups and support data without a database and changes nothing: %s',
    async (_case, extraFiles) => {
      loseDataFolder();
      for (const path of extraFiles) writeBytes(inDocuments(path), PHOTO_BYTES);
      const before = container().documentEntries();

      // The real start, the real start cleanup and a refused backup.
      expect(service.liveNoBackupReason()).toBe('data-folder-unexpected');
      expect(heldDatabase()?.connection).toBeNull();
      expect(await runStartCleanup()).toBe('not-a-normal-start');
      expect(await service.createLiveManualBackup(request())).toEqual({
        status: 'unavailable',
        reason: 'data-folder-unexpected',
      });

      const [newest] = (await readList()).backups;
      expect(newest?.shareablePath).toBe(inDocuments(MANUAL));
      await service.shareLiveManualBackup(inDocuments(MANUAL));
      expect(safetyBackupCopy.finishedLiveSafetyBackups()).toEqual(['pending', 'safety']);
      const copy = await safetyBackupCopy.copyLiveSafetyBackup('safety', { aborted: false });
      expect(isIntact(copy ?? '')).toBe(true);
      const { path, missing } = await supportData.writeLiveSupportData('data-folder-unexpected');
      await shareSupportData.shareLiveSupportData(path, { aborted: false });
      expect(shareAsync).toHaveBeenCalledTimes(2);
      const text = Array.from(readBytesOf(path), (byte) => String.fromCharCode(byte)).join('');
      expect(text).toContain('"state":"data-folder-unexpected"');
      expect(text).toContain(COPY);
      expect(missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 0 });

      await supportData.discardLiveSupportData();
      await safetyBackupCopy.discardLiveSafetyBackupCopy();

      expect(container().documentEntries()).toEqual(before);
      expect(readBytesOf(inDocuments(COPY))).toEqual(PHOTO_BYTES);
      const changed = container().changes.filter((entry) =>
        entry.startsWith(container().documents),
      );
      expect(new Set(changed)).toEqual(new Set([inDocuments('start-cleanup.started')]));
    },
  );
});

describe('an empty home.db at the start (#395)', () => {
  const COPY = 'snapshots/pre-migration-5-6-1796083200000.db';

  /** The WAL of a real database with the rows of `seed`, not yet moved into `home.db`. */
  function walWithRows(): Uint8Array {
    expect(service.liveNoBackupReason()).toBeNull();
    seed();
    const wal = readBytesOf(inDocuments('data/home.db-wal'));
    releaseDatabase()?.connection?.close();
    removeTree(inDocuments('data'));
    removeTree(inDocuments('snapshots'));
    return wal;
  }

  function addEmptyDatabase(): void {
    makeFolder(inDocuments('data'));
    writeBytes(inDocuments('data/home.db'), new Uint8Array());
  }

  /** Every file with its bytes. */
  const contents = (): [string, Uint8Array][] =>
    container()
      .documentEntries()
      .filter((path) => path.includes('.'))
      .map((path) => [path, readBytesOf(inDocuments(path))]);

  it.each<[string, string, string]>([
    ['photos', 'data/files', 'data/files/a.jpg'],
    ['a WAL with the last changes', '', 'data/home.db-wal'],
    ['a copy before a migration', 'snapshots', COPY],
  ])('changes nothing next to %s, and offers the ways out', async (_label, folder, trace) => {
    const wal = walWithRows();
    expect(wal.length).toBeGreaterThan(0);
    addEmptyDatabase();
    if (folder !== '') makeFolder(inDocuments(folder));
    writeBytes(inDocuments(trace), wal);
    const entries = container().documentEntries();
    const before = contents();

    expect(service.liveNoBackupReason()).toBe('data-folder-unexpected');
    expect(heldDatabase()?.connection).toBeNull();
    // So no backup of an empty app replaces the last good one.
    expect(await service.createLiveManualBackup(request())).toEqual({
      status: 'unavailable',
      reason: 'data-folder-unexpected',
    });
    const { path } = await supportData.writeLiveSupportData('data-folder-unexpected');
    const text = Array.from(readBytesOf(path), (byte) => String.fromCharCode(byte)).join('');
    expect(text).toContain(trace);
    await supportData.discardLiveSupportData();

    expect(container().documentEntries()).toEqual(entries);
    expect(contents()).toEqual(before);
  });

  // What SQLite leaves if the app ends while it writes the first page: the header of a rollback
  // journal for a database that had no page yet.
  const FIRST_JOURNAL = new Uint8Array(512);
  FIRST_JOURNAL.set([0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7]);
  FIRST_JOURNAL.set([0, 0, 2, 0, 0, 0, 0x10, 0], 20);

  it.each<[string, Readonly<Record<string, Uint8Array>>]>([
    ['nothing else', {}],
    ['its journal', { 'data/home.db-journal': FIRST_JOURNAL }],
    [
      'an empty journal and an empty WAL',
      { 'data/home.db-journal': new Uint8Array(), 'data/home.db-wal': new Uint8Array() },
    ],
  ])('starts normally after a first start that ended early, with %s', (_label, sideFiles) => {
    addEmptyDatabase();
    makeFolder(inDocuments('snapshots'));
    for (const [path, bytes] of Object.entries(sideFiles)) writeBytes(inDocuments(path), bytes);

    expect(service.liveNoBackupReason()).toBeNull();
    expect(heldDatabase()?.status.kind).toBe('ready');
    expect(readBytesOf(inDocuments('data/home.db')).length).toBeGreaterThan(0);
  });
});

describe('the ways out after a failed repair of an interrupted restore (#305)', () => {
  it.each([false, true])(
    'shares what is left and changes nothing (restart required: %s)',
    async (restartRequired) => {
      for (const folder of ['backups', 'backups/safety', 'data.previous', 'restore-staging']) {
        makeFolder(inDocuments(folder));
      }
      writeBytes(inDocuments('backups/safety/pending.zip'), storedZip());
      writeBytes(inDocuments('backups/safety/kept-1000.zip'), storedZip());
      writeBytes(inDocuments('data.previous/home.db'), PHOTO_BYTES);
      writeBytes(inDocuments('restore.json'), PHOTO_BYTES);
      holdRestoreRecoveryFailed({ restartRequired });
      const before = container().documentEntries();

      expect(service.liveNoBackupReason()).toBe('restore-recovery-failed');
      expect(await service.createLiveManualBackup(request())).toEqual({
        status: 'unavailable',
        reason: 'restore-recovery-failed',
      });
      const safetyBackups = safetyBackupCopy.finishedLiveSafetyBackups();
      expect(safetyBackups).toEqual(['pending', { keptAt: 1000 }]);
      for (const backup of safetyBackups) {
        const copy = await safetyBackupCopy.copyLiveSafetyBackup(backup, { aborted: false });
        expect(isIntact(copy ?? '')).toBe(true);
      }
      const { path } = await supportData.writeLiveSupportData('restore-recovery-failed');
      const text = Array.from(readBytesOf(path), (byte) => String.fromCharCode(byte)).join('');
      expect(text).toContain('"state":"restore-recovery-failed"');
      expect(text).toContain('data.previous/home.db');

      await supportData.discardLiveSupportData();
      await safetyBackupCopy.discardLiveSafetyBackupCopy();
      expect(container().documentEntries()).toEqual(before);
      expect(heldDatabase()?.connection).toBeNull();
    },
  );
});

// Last: from then on this runtime refuses every backup, as the app does until it is closed.
describe('a check of the copy that hangs', () => {
  it('tells every open request once and refuses later backups until the restart', async () => {
    service.liveNoBackupReason();
    // Ended before the hang: it hears nothing.
    const ended = request();
    const { zipPath } = createdBackup(await service.createLiveManualBackup(ended));
    const checkCopy = jest.requireActual<typeof import('../../../services/backup/expo-check-copy')>(
      '../../../services/backup/expo-check-copy',
    );
    let stuck = (): void => undefined;
    jest.spyOn(checkCopy, 'createExpoOpenCheckCopy').mockImplementation(({ onStuck }) => {
      stuck = onStuck;
      return () => new Promise(() => undefined);
    });
    const running = request();
    void service.createLiveManualBackup(running);
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));

    // The user left the screen and started the next backup, which waits for the lock.
    const waiting = request();
    void service.createLiveManualBackup(waiting);
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));
    expect(waiting.onPhase.mock.calls).toEqual([['waiting']]);

    stuck();

    expect(running.onStuck).toHaveBeenCalledTimes(1);
    expect(waiting.onStuck).toHaveBeenCalledTimes(1);
    expect(ended.onStuck).not.toHaveBeenCalled();
    expect(service.liveNoBackupReason()).toBe('check-stuck');
    expect(await service.createLiveManualBackup(request())).toEqual({
      status: 'unavailable',
      reason: 'check-stuck',
    });
    // Sharing a manual backup never waits for the lock that the hanging one holds (#709).
    expect(appDataLock().isBusy()).toBe(true);
    await service.shareLiveManualBackup(zipPath);
    expect(shareAsync).toHaveBeenCalledTimes(1);
  });
});
