import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseError } from '../database/errors';
import type { SyncDatabase } from '../database/types';
import { bundledMigrations } from '../migrations/bundle.generated';
import { runMigrations } from '../migrations/runner';
import { SYNCED_ENTITIES, type Clock } from '../sync';
import { nodeCheckCopies, type CheckCopyDriver } from '../testing/check-copy';
import { failingWhen, sqliteDriverError, sqlTextOf } from '../testing/failing-database';
import { openFileDatabase } from '../testing/file-database';
import { errorOf } from '../testing/repository-test-kit';
import { openNodeScratchDatabase } from '../testing/scratch-database';
import { contentsOf, insertRawRow, withoutColumn, type RawRow } from '../testing/upgrade-fixtures';
import type { OpenScratchDatabase } from './checks/reference-schema';
import { BackupError, type BackupErrorDetail } from './errors';
import type { BackupManifestEntry } from './manifest-types';
import { checkStagedCopy } from './staged-copy';
import { migrateAndCheckStagedCopy, type MigrateStagedCopyOptions } from './staged-rows';

// R5 and R6 of a restore (ADR-0012 §4, ADR-0014 §8 for #156) on staged copies written to files
// and opened as the app's adapter opens them, after R4 passed on them. Synthetic data only.

const NOW = Date.parse('2026-11-28T09:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };

/** The highest bundled version; the bundle test keeps the versions 0, 1, 2 … without gaps. */
const LATEST_VERSION = bundledMigrations.length - 1;

/** R1's estimate for the whole restore, which every `insufficient-storage` reports. */
const BYTES_NEEDED = 7_654_321;

const SHA256 = 'b'.repeat(64);

/** The file path columns of the latest schema: `photo.file_path` and `document.file_path`. */
const FILE_PATH_COLUMNS = 2;

/** The tables of schema version 0 (migration 0000), except `schema_migration`. */
const VERSION_0_TABLES = Object.freeze([
  'change_log',
  'device_local',
  'property',
  'floor',
  'room',
  'wall',
  'photo',
]);

let directory: string;
let stagedPath: string;
let closeCopy: (() => Promise<void>) | null;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-staged-rows-'));
  stagedPath = join(directory, 'home.db');
  closeCopy = null;
});

afterEach(async () => {
  await closeCopy?.();
  rmSync(directory, { recursive: true, force: true });
});

/** Writes the staged copy: the migrations up to `version`, then `prepare` on the raw connection. */
function writeStagedCopy(
  version: number,
  prepare: (client: Database.Database) => void = () => undefined,
): void {
  const db = openFileDatabase(stagedPath);
  try {
    runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' }, targetVersion: version });
    prepare(db.$client);
  } finally {
    db.$client.close();
  }
}

/** The sync fields of a row, active or in the trash. */
const syncFields = (id: string, trashed = false): RawRow => ({
  id,
  created_at: NOW,
  updated_at: NOW,
  deleted_at: trashed ? NOW : null,
});

/** A property with a floor, a room and a wall, in the columns of version 0. */
function insertHierarchy(client: Database.Database): void {
  insertRawRow(client, 'property', { ...syncFields('property-1'), name: 'Haus am See' });
  insertRawRow(client, 'floor', {
    ...syncFields('floor-1'),
    property_id: 'property-1',
    name: 'EG',
    sort_order: 0,
  });
  insertRawRow(client, 'room', {
    ...syncFields('room-1'),
    floor_id: 'floor-1',
    name: 'Küche',
    notes: 'Fliesen\nneu',
    sort_order: 0,
  });
  insertRawRow(client, 'wall', { ...syncFields('wall-1'), room_id: 'room-1', name: 'Nord' });
}

/** A photo of the seeded wall, in the columns of version 0. */
function insertPhoto(
  client: Database.Database,
  id: string,
  options: { readonly filePath: string; readonly trashed?: boolean; readonly stage?: string },
): void {
  insertRawRow(client, 'photo', {
    ...syncFields(id, options.trashed),
    property_id: 'property-1',
    room_id: 'room-1',
    wall_id: 'wall-1',
    file_path: options.filePath,
    width_px: 4032,
    height_px: 3024,
    stage: options.stage ?? 'finished',
    taken_at: NOW,
  });
}

/**
 * The seed of the older backup at version 0 (AK 4 of #57): the hierarchy, an active and a trashed
 * photo, the device's ID and a `change_log` entry.
 */
function fillVersionZero(client: Database.Database): void {
  insertRawRow(client, 'device_local', {
    key: 'device_id',
    value: '019a8f3c-5e2b-7d41-9c3a-00000000d001',
  });
  insertHierarchy(client);
  insertPhoto(client, 'photo-1', { filePath: 'photo/a.jpg' });
  insertPhoto(client, 'photo-trashed', { filePath: 'photo/trashed.jpg', trashed: true });
  insertRawRow(client, 'change_log', {
    entity: 'photo',
    entity_id: 'photo-1',
    op: 'insert',
    changed_at: NOW,
    device_id: '019a8f3c-5e2b-7d41-9c3a-00000000d001',
  });
}

/** A manifest at `schemaVersion` with a file entry for each of `files`. */
function manifestAt(
  schemaVersion: number,
  files: readonly string[] = [],
  missingFiles: readonly string[] = [],
): MigrateStagedCopyOptions['manifest'] {
  const entries: BackupManifestEntry[] = [
    { path: 'database.sqlite', size: 4096, sha256: SHA256 },
    ...files.map((path) => ({ path: `files/${path}`, size: 10, sha256: SHA256 })),
  ];
  return { schemaVersion, entries, missingFiles };
}

/** Opens the staged copy as the adapter does and runs R4 on it; closed after the test. */
async function openCheckedCopy(
  schemaVersion: number,
  driver: CheckCopyDriver = 'better-sqlite3',
): Promise<SyncDatabase> {
  const opened = await nodeCheckCopies({ driver }).open(stagedPath);
  if (opened.status !== 'opened') throw new Error('the test opener always opens');
  closeCopy = () => opened.copy.close();
  const r4 = checkStagedCopy(opened.copy, {
    schemaVersion,
    openScratchDatabase: openNodeScratchDatabase,
  });
  if (r4 !== null) throw new Error(`R4 failed: ${JSON.stringify(r4)}`);
  return opened.copy.db;
}

/** R5 and R6 on `db` with the Node scratch database, `overrides` replacing options. */
const migrateAndCheck = (
  db: SyncDatabase,
  manifest: MigrateStagedCopyOptions['manifest'],
  overrides: Partial<MigrateStagedCopyOptions> = {},
) =>
  migrateAndCheckStagedCopy(db, {
    manifest,
    openScratchDatabase: openNodeScratchDatabase,
    clock,
    bytesNeeded: BYTES_NEEDED,
    ...overrides,
  });

/** The `BackupError` that `run` throws; fails the test if it returns or throws another. */
const backupErrorOf = (run: () => unknown): BackupError => errorOf(run, BackupError);

/** The detail of the `BackupError` that `run` throws. */
const failureOf = (run: () => unknown): BackupErrorDetail => backupErrorOf(run).detail;

/** The highest version in the copy's history. */
function versionOf(db: SyncDatabase): unknown {
  const [row] = db.all<{ readonly version: unknown }>(
    sql`SELECT max(m.version) AS version FROM main.schema_migration AS m`,
  );
  return row?.version;
}

/** The stored name of the trash group marker that migration 0004 adds (ADR-0026, point 1). */
const TRASH_GROUP_COLUMN = 'trash_group_id';

/** The version-0 tables of the staged file and its history up to 0, on a connection of its own. */
function readContents(): ReturnType<typeof contentsOf> {
  const client = new Database(stagedPath, { readonly: true });
  try {
    return contentsOf(client, VERSION_0_TABLES, 0);
  } finally {
    client.close();
  }
}

/** `db`, except that statements whose SQL text `matches` throw `error`. */
const failing = (db: SyncDatabase, matches: (text: string) => boolean, error: unknown) =>
  failingWhen(db, { matches, error });

describe('migrateAndCheckStagedCopy: an older backup (AK 4 of #57)', () => {
  it.each<CheckCopyDriver>(['better-sqlite3', 'expo-like'])(
    'migrates a backup at version 0 to the latest and keeps every row (%s)',
    async (driver) => {
      writeStagedCopy(0, fillVersionZero);
      const before = readContents();
      const db = await openCheckedCopy(0, driver);

      const migrated = migrateAndCheck(
        db,
        manifestAt(0, ['photo/a.jpg', 'photo/extra.jpg'], ['photo/trashed.jpg']),
      );

      expect(migrated).toEqual({
        appliedVersions: bundledMigrations.slice(1).map(({ version }) => version),
        unreferencedPaths: ['photo/extra.jpg'],
      });
      expect(versionOf(db)).toBe(LATEST_VERSION);
      await closeCopy?.();
      closeCopy = null;
      // Migration 0004 adds the NULL trash group marker to every synced table (ADR-0026); every
      // other value stays as it was.
      const after = readContents();
      expect(withoutColumn(after, TRASH_GROUP_COLUMN)).toEqual(
        withoutColumn(before, TRASH_GROUP_COLUMN),
      );
      for (const table of VERSION_0_TABLES) {
        if (!(SYNCED_ENTITIES as readonly string[]).includes(table)) continue;
        for (const row of after.rows[table] ?? []) {
          expect(row, table).toHaveProperty(TRASH_GROUP_COLUMN, null);
        }
      }
    },
  );

  it('applies nothing to a backup at the latest version', async () => {
    writeStagedCopy(LATEST_VERSION, (client) => {
      insertHierarchy(client);
      insertPhoto(client, 'photo-1', { filePath: 'photo/a.jpg' });
    });
    const db = await openCheckedCopy(LATEST_VERSION);

    expect(migrateAndCheck(db, manifestAt(LATEST_VERSION, ['photo/a.jpg']))).toEqual({
      appliedVersions: [],
      unreferencedPaths: [],
    });
  });

  it('returns frozen data', async () => {
    writeStagedCopy(LATEST_VERSION);
    const migrated = migrateAndCheck(
      await openCheckedCopy(LATEST_VERSION),
      manifestAt(LATEST_VERSION),
    );

    expect(Object.isFrozen(migrated)).toBe(true);
    expect(Object.isFrozen(migrated.appliedVersions)).toBe(true);
    expect(Object.isFrozen(migrated.unreferencedPaths)).toBe(true);
  });
});

describe('migrateAndCheckStagedCopy: R5', () => {
  it('gives insufficient-storage for a real SQLITE_FULL and leaves the copy at its version', async () => {
    writeStagedCopy(0, fillVersionZero);
    const db = await openCheckedCopy(0);
    const [pages] = db.all<{ readonly page_count: number }>(sql`PRAGMA page_count`);
    // No page beyond those the copy has: the first table a migration creates runs out of room.
    db.all(sql.raw(`PRAGMA max_page_count = ${String(pages?.page_count)}`));

    const error = backupErrorOf(() => migrateAndCheck(db, manifestAt(0, ['photo/a.jpg'])));

    expect(error.detail).toEqual({
      code: 'insufficient-storage',
      bytesNeeded: BYTES_NEEDED,
      bytesAvailable: null,
    });
    expect(error.cause).toBeInstanceOf(DatabaseError);
    expect(versionOf(db)).toBe(0);
  });

  it('gives backup-migration-failed for any other failure of a migration', async () => {
    writeStagedCopy(0, fillVersionZero);
    const db = failing(
      await openCheckedCopy(0),
      (text) => text.includes('CREATE TABLE `annotation`'),
      sqliteDriverError('SQLITE_CORRUPT'),
    );

    const error = backupErrorOf(() => migrateAndCheck(db, manifestAt(0, ['photo/a.jpg'])));

    expect(error.detail).toEqual({
      code: 'backup-migration-failed',
      schemaVersion: 0,
      failedVersion: 1,
    });
    expect(error.cause).toBeInstanceOf(DatabaseError);
    expect(versionOf(db)).toBe(0);
  });

  it('gives failedVersion null when the run fails before any migration, reading the history', async () => {
    writeStagedCopy(0, fillVersionZero);
    const db = failing(
      await openCheckedCopy(0),
      (text) => text.includes("name = 'schema_migration'"),
      sqliteDriverError('SQLITE_IOERR'),
    );

    const error = backupErrorOf(() => migrateAndCheck(db, manifestAt(0, ['photo/a.jpg'])));

    expect(error.detail).toEqual({
      code: 'backup-migration-failed',
      schemaVersion: 0,
      failedVersion: null,
    });
    expect(versionOf(db)).toBe(0);
  });

  it('gives insufficient-storage for a synthetic SQLITE_FULL from a migration statement', async () => {
    writeStagedCopy(0);
    const db = failing(
      await openCheckedCopy(0),
      (text) => text.includes('CREATE TABLE `annotation`'),
      sqliteDriverError('SQLITE_FULL'),
    );

    expect(failureOf(() => migrateAndCheck(db, manifestAt(0)))).toEqual({
      code: 'insufficient-storage',
      bytesNeeded: BYTES_NEEDED,
      bytesAvailable: null,
    });
  });

  it('gives restore-check-failed with R5 for a runner error other than migration-failed', () => {
    // A history R4 (e) would refuse: here the runner refuses it, which only a wiring mistake
    // (R5 without R4) can reach.
    writeStagedCopy(0, (client) => {
      client.prepare("UPDATE schema_migration SET checksum = 'x' WHERE version = 0").run();
    });
    const db = openFileDatabase(stagedPath);
    closeCopy = () => {
      db.$client.close();
      return Promise.resolve();
    };

    const error = backupErrorOf(() => migrateAndCheck(db, manifestAt(0)));

    expect(error.detail).toEqual({
      code: 'restore-check-failed',
      step: 'R5',
      reason: 'error',
      resultCode: null,
    });
    expect(error.cause).toBeInstanceOf(DatabaseError);
  });

  it('takes no copy before migrating, so nothing but the staged file is written', async () => {
    writeStagedCopy(0);
    const db = await openCheckedCopy(0);
    const statements: string[] = [];
    const recording = failing(
      db,
      (text) => {
        statements.push(text);
        return false;
      },
      null,
    );

    migrateAndCheck(recording, manifestAt(0));

    expect(statements.some((text) => /VACUUM/i.test(text))).toBe(false);
  });
});

describe('migrateAndCheckStagedCopy: the reference of R6', () => {
  it('is built at the latest version, after R5 migrated the copy', async () => {
    writeStagedCopy(0);
    const db = await openCheckedCopy(0);
    const versionsAtOpen: unknown[] = [];
    const scratchStatements: string[] = [];
    const open: OpenScratchDatabase = () => {
      versionsAtOpen.push(versionOf(db));
      const scratch = openNodeScratchDatabase();
      const recorded = failing(
        scratch.db,
        (text) => {
          scratchStatements.push(text);
          return false;
        },
        null,
      );
      return { db: recorded, close: () => scratch.close() };
    };

    migrateAndCheck(db, manifestAt(0), { openScratchDatabase: open });

    expect(versionsAtOpen).toEqual([LATEST_VERSION]);
    // One history row per bundled migration: the scratch database went up to the latest.
    expect(
      scratchStatements.filter((text) => text.startsWith('INSERT INTO schema_migration')),
    ).toHaveLength(bundledMigrations.length);
  });

  it('gives insufficient-storage when the scratch database runs out of storage', async () => {
    writeStagedCopy(LATEST_VERSION);
    const db = await openCheckedCopy(LATEST_VERSION);
    const open: OpenScratchDatabase = () => {
      const scratch = openNodeScratchDatabase();
      const full = failing(
        scratch.db,
        (text) => text.includes('CREATE TABLE'),
        sqliteDriverError('SQLITE_FULL'),
      );
      return { db: full, close: () => scratch.close() };
    };

    expect(
      failureOf(() =>
        migrateAndCheck(db, manifestAt(LATEST_VERSION), { openScratchDatabase: open }),
      ),
    ).toEqual({ code: 'insufficient-storage', bytesNeeded: BYTES_NEEDED, bytesAvailable: null });
  });

  it('gives insufficient-storage when opening the scratch database reports SQLITE_FULL', async () => {
    writeStagedCopy(LATEST_VERSION);
    const db = await openCheckedCopy(LATEST_VERSION);
    const open: OpenScratchDatabase = () => {
      throw sqliteDriverError('SQLITE_FULL');
    };

    expect(
      failureOf(() =>
        migrateAndCheck(db, manifestAt(LATEST_VERSION), { openScratchDatabase: open }),
      ),
    ).toEqual({ code: 'insufficient-storage', bytesNeeded: BYTES_NEEDED, bytesAvailable: null });
  });

  it('gives restore-check-failed with R6, never backup-migration-failed, for a failing migration there', async () => {
    writeStagedCopy(LATEST_VERSION);
    const db = await openCheckedCopy(LATEST_VERSION);
    const open: OpenScratchDatabase = () => {
      const scratch = openNodeScratchDatabase();
      const corrupt = failing(
        scratch.db,
        (text) => text.includes('CREATE TABLE'),
        sqliteDriverError('SQLITE_CORRUPT'),
      );
      return { db: corrupt, close: () => scratch.close() };
    };

    expect(
      failureOf(() =>
        migrateAndCheck(db, manifestAt(LATEST_VERSION), { openScratchDatabase: open }),
      ),
    ).toEqual({
      code: 'restore-check-failed',
      step: 'R6',
      reason: 'error',
      resultCode: 'SQLITE_CORRUPT',
    });
  });

  it('gives restore-check-failed with R6 for a scratch database that is not empty', async () => {
    writeStagedCopy(LATEST_VERSION);
    const db = await openCheckedCopy(LATEST_VERSION);
    const open: OpenScratchDatabase = () => {
      const scratch = openNodeScratchDatabase();
      scratch.db.run(sql`CREATE TABLE leftover (id INTEGER)`);
      return scratch;
    };

    expect(
      failureOf(() =>
        migrateAndCheck(db, manifestAt(LATEST_VERSION), { openScratchDatabase: open }),
      ),
    ).toEqual({ code: 'restore-check-failed', step: 'R6', reason: 'error', resultCode: null });
  });
});

describe('migrateAndCheckStagedCopy: R6 findings', () => {
  it('fails an unknown enum value in a trashed row with table, column and count', async () => {
    writeStagedCopy(0, (client) => {
      insertHierarchy(client);
      insertPhoto(client, 'photo-1', { filePath: 'photo/a.jpg', trashed: true, stage: 'blurry' });
      insertPhoto(client, 'photo-2', { filePath: 'photo/b.jpg', trashed: true, stage: 'Shell' });
    });
    const db = await openCheckedCopy(0);

    const error = backupErrorOf(() =>
      migrateAndCheck(db, manifestAt(0, ['photo/a.jpg', 'photo/b.jpg'])),
    );

    expect(error.detail).toEqual({
      code: 'backup-corrupted',
      reason: 'enum',
      table: 'photo',
      column: 'stage',
      count: 2,
    });
    expect(JSON.stringify(error.detail)).not.toContain('blurry');
  });

  it.each([2, -1])('fails a boolean stored as %i: booleans are exactly 0 or 1', async (done) => {
    writeStagedCopy(LATEST_VERSION, (client) => {
      insertHierarchy(client);
      insertRawRow(client, 'document', {
        ...syncFields('document-1'),
        property_id: 'property-1',
        title: 'Rechnung',
        file_path: 'document/a.pdf',
        file_type: 'pdf',
      });
      insertRawRow(client, 'reminder', {
        ...syncFields('reminder-1'),
        document_id: 'document-1',
        remind_at: '2027-01-01',
        done,
      });
    });
    const db = await openCheckedCopy(LATEST_VERSION);

    expect(
      failureOf(() => migrateAndCheck(db, manifestAt(LATEST_VERSION, ['document/a.pdf']))),
    ).toEqual({
      code: 'backup-corrupted',
      reason: 'storage-type',
      table: 'reminder',
      column: 'done',
      count: 1,
    });
  });

  it('fails a trashed row whose file_path breaks the path rule', async () => {
    writeStagedCopy(LATEST_VERSION, (client) => {
      insertHierarchy(client);
      insertPhoto(client, 'photo-1', { filePath: '../home.db', trashed: true });
    });
    const db = await openCheckedCopy(LATEST_VERSION);

    expect(failureOf(() => migrateAndCheck(db, manifestAt(LATEST_VERSION)))).toEqual({
      code: 'backup-corrupted',
      reason: 'path',
      table: 'photo',
      column: 'file_path',
      count: 1,
    });
  });

  it('fails a setting row, whose JSON column has no schema yet', async () => {
    writeStagedCopy(LATEST_VERSION, (client) => {
      insertRawRow(client, 'setting', {
        ...syncFields('setting-1'),
        key: 'theme',
        value: '"dark"',
      });
    });
    const db = await openCheckedCopy(LATEST_VERSION);

    expect(failureOf(() => migrateAndCheck(db, manifestAt(LATEST_VERSION)))).toEqual({
      code: 'backup-corrupted',
      reason: 'json',
      table: 'setting',
      column: 'value',
      count: 1,
    });
  });
});

describe('migrateAndCheckStagedCopy: file references', () => {
  it('fails a referenced path that is neither staged nor in missing_files', async () => {
    writeStagedCopy(LATEST_VERSION, (client) => {
      insertHierarchy(client);
      insertPhoto(client, 'photo-1', { filePath: 'photo/a.jpg' });
      insertPhoto(client, 'photo-2', { filePath: 'photo/b.jpg', trashed: true });
    });
    const db = await openCheckedCopy(LATEST_VERSION);

    expect(
      failureOf(() => migrateAndCheck(db, manifestAt(LATEST_VERSION, ['photo/a.jpg']))),
    ).toEqual({
      code: 'backup-corrupted',
      reason: 'file-reference',
      table: 'photo',
      column: 'file_path',
      count: 1,
    });
  });

  it('fails a missing_files path that no row references', async () => {
    writeStagedCopy(LATEST_VERSION, (client) => {
      insertHierarchy(client);
      insertPhoto(client, 'photo-1', { filePath: 'photo/a.jpg' });
    });
    const db = await openCheckedCopy(LATEST_VERSION);

    expect(
      failureOf(() =>
        migrateAndCheck(db, manifestAt(LATEST_VERSION, ['photo/a.jpg'], ['photo/gone.jpg'])),
      ),
    ).toEqual({ code: 'backup-corrupted', reason: 'file-reference', count: 1 });
  });

  it('counts a trashed row as a reference, so its staged file is kept', async () => {
    writeStagedCopy(LATEST_VERSION, (client) => {
      insertHierarchy(client);
      insertPhoto(client, 'photo-1', { filePath: 'photo/trashed.jpg', trashed: true });
    });
    const db = await openCheckedCopy(LATEST_VERSION);

    expect(
      migrateAndCheck(db, manifestAt(LATEST_VERSION, ['photo/trashed.jpg', 'photo/orphan.jpg'])),
    ).toMatchObject({ unreferencedPaths: ['photo/orphan.jpg'] });
  });
});

describe('migrateAndCheckStagedCopy: errors during an R6 check', () => {
  /** A copy at the latest version that passed R4, its statements failing as `matches` says. */
  async function failingCopy(matches: (text: string) => boolean, error: unknown) {
    writeStagedCopy(LATEST_VERSION);
    return failing(await openCheckedCopy(LATEST_VERSION), matches, error);
  }

  const isForeignKeyCheck = (text: string) => text.includes('pragma_foreign_key_check');

  /** The read of a file path column's valid values (`readReferencedFilePaths`). */
  const isPathRead = (text: string) => text.includes('"file_path" COLLATE BINARY');

  it('gives backup-corrupted with the check as reason for a code off the list', async () => {
    const db = await failingCopy(isForeignKeyCheck, sqliteDriverError('SQLITE_CORRUPT'));

    expect(failureOf(() => migrateAndCheck(db, manifestAt(LATEST_VERSION)))).toEqual({
      code: 'backup-corrupted',
      reason: 'foreign-key',
    });
  });

  it.each(['SQLITE_IOERR', 'SQLITE_BUSY', 'SQLITE_NOMEM'])(
    'gives restore-check-failed with R6 for the listed code %s',
    async (code) => {
      const db = await failingCopy(isForeignKeyCheck, sqliteDriverError(code));

      expect(failureOf(() => migrateAndCheck(db, manifestAt(LATEST_VERSION)))).toEqual({
        code: 'restore-check-failed',
        step: 'R6',
        reason: 'error',
        resultCode: code,
      });
    },
  );

  it('gives insufficient-storage for SQLITE_FULL during a check', async () => {
    const db = await failingCopy(isForeignKeyCheck, sqliteDriverError('SQLITE_FULL'));

    expect(failureOf(() => migrateAndCheck(db, manifestAt(LATEST_VERSION)))).toEqual({
      code: 'insufficient-storage',
      bytesNeeded: BYTES_NEEDED,
      bytesAvailable: null,
    });
  });

  it('gives restore-check-failed, never backup-corrupted, for a TypeError in a check', async () => {
    const db = await failingCopy(isForeignKeyCheck, new TypeError('synthetic'));

    expect(failureOf(() => migrateAndCheck(db, manifestAt(LATEST_VERSION)))).toEqual({
      code: 'restore-check-failed',
      step: 'R6',
      reason: 'error',
      resultCode: null,
    });
  });

  it('gives backup-corrupted with path for a code off the list while the references are read', async () => {
    writeStagedCopy(LATEST_VERSION);
    let pathReads = 0;
    const db = failing(
      await openCheckedCopy(LATEST_VERSION),
      (text) => {
        if (!isPathRead(text)) return false;
        pathReads += 1;
        // The reads of R6's path check come first; fail the first read of step 4.
        return pathReads > FILE_PATH_COLUMNS;
      },
      sqliteDriverError('SQLITE_NOTADB'),
    );

    expect(failureOf(() => migrateAndCheck(db, manifestAt(LATEST_VERSION)))).toEqual({
      code: 'backup-corrupted',
      reason: 'path',
    });
    expect(pathReads).toBe(FILE_PATH_COLUMNS + 1);
  });

  it('fails a path that breaks the path rule only in the read of step 4', async () => {
    writeStagedCopy(LATEST_VERSION);
    const copy = await openCheckedCopy(LATEST_VERSION);
    let pathReads = 0;
    // R6's path check reads clean rows; the first read of step 4 (`document`, the first file path
    // column by table name) sees an invalid value, as if the copy had changed between the reads.
    const db = new Proxy(copy, {
      get: (target, property, receiver) => {
        if (property !== 'all') return Reflect.get(target, property, receiver);
        return (query: Parameters<SyncDatabase['all']>[0]) => {
          const pathRead = isPathRead(sqlTextOf(query));
          if (pathRead) pathReads += 1;
          if (pathRead && pathReads === FILE_PATH_COLUMNS + 1) {
            return [{ value: '../home.db', count: 3 }];
          }
          return target.all(query);
        };
      },
    });

    expect(failureOf(() => migrateAndCheck(db, manifestAt(LATEST_VERSION)))).toEqual({
      code: 'backup-corrupted',
      reason: 'path',
      table: 'document',
      column: 'file_path',
      count: 3,
    });
  });

  it('keeps the error as hidden cause and none of its text in the error', async () => {
    const secret = 'malformed database schema (crafted-name-from-the-file)';
    const driverError = Object.assign(new Error(secret), { code: 'SQLITE_CORRUPT' });
    const db = await failingCopy(isForeignKeyCheck, driverError);

    const error = backupErrorOf(() => migrateAndCheck(db, manifestAt(LATEST_VERSION)));

    expect(error.cause).toBe(driverError);
    expect(error.message).toBe('backup-corrupted');
    expect(JSON.stringify(error)).not.toContain('crafted');
    expect(JSON.stringify(error.detail)).not.toContain('crafted');
  });
});
