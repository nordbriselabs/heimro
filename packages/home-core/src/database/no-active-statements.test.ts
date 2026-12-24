/**
 * home-core on expo-sqlite's statement lifecycle (#127), through `openExpoLikeDatabase`: the app's
 * start path, the repositories' writes and the backup's working copy (B2) leave no statement
 * active, so the `VACUUM INTO` copy, every `COMMIT` and a `DROP TABLE` after them run. The last
 * tests run the real `setUpConnection` and `runMigrations` with their single-row reads answered as
 * before #127 (`withPreFixReads`), and show that they then fail on the same stand-in, as they
 * would on a device.
 */
import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sql, type SQLWrapper } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { STORAGE_RESERVE_BYTES, writeWorkingCopy } from '../backup/working-copy';
import { bundledMigrations } from '../migrations/bundle.generated';
import { runMigrations } from '../migrations/runner';
import type { CopyBeforeMigrating } from '../migrations/snapshot';
import { createFloorRepository } from '../repositories/floor-repository';
import { createPhotoRepository } from '../repositories/photo-repository';
import { createPropertyRepository } from '../repositories/property-repository';
import { createRoomRepository } from '../repositories/room-repository';
import { createWallRepository } from '../repositories/wall-repository';
import { ensureDeviceId } from '../store/device-id';
import {
  openExpoLikeDatabase,
  vacuumIntoError,
  type ExpoLikeDatabase,
} from '../testing/expo-like-database';
import { nodeBackupFiles } from '../testing/node-backup-files';
import { nodeSnapshotFiles } from '../testing/node-snapshot-files';
import { databaseErrorOf, steppingClock, trashRow, valueOf } from '../testing/repository-test-kit';
import { createUuidV7Generator } from '../uuid';
import { setUpConnection } from './connection';
import type { SyncDatabase } from './types';

// Synthetic data only.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000051';
const PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';
const REFUSED_PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a2';
const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';

/** The first bundled version; a database at it stands for one an older app version left. */
const OLDER_VERSION = 0;

/** The highest bundled version; the bundle test keeps the versions 0, 1, 2 … without gaps. */
const LATEST_VERSION = bundledMigrations.length - 1;

const VACUUM_REFUSED = 'cannot VACUUM - SQL statements in progress';

/** The size of the synthetic photo file B2 counts. */
const PHOTO_BYTES = 512;

/** A pragma's number, read on `db` itself; SQL as a string, as tests may. */
function pragmaNumber(db: SyncDatabase, name: 'page_count' | 'page_size'): number {
  const [row] = db.all<Readonly<Record<string, unknown>>>(`PRAGMA ${name}`);
  const value = row?.[name];
  if (typeof value !== 'number') throw new Error(`PRAGMA ${name} returned no number`);
  return value;
}

/**
 * The single-row reads that used `db.get` before #127: the connection setup's
 * (`sqlite_version()` and the pragmas), the history's (the `sqlite_schema` counts and the page
 * pragmas) and the runner's foreign key check (`pragma_foreign_key_check`). The history rows
 * themselves were read with `db.all` already.
 */
const PRE_FIX_SINGLE_ROW_READS = /sqlite_version|sqlite_schema|PRAGMA|pragma_foreign_key_check/;

/**
 * `db`, except that `db.all` answers SQL text that matches `pattern` as home-core read it before
 * #127: through `db.get`, which leaves the statement active on expo-sqlite, with its row (if any)
 * in an array. Around the real `setUpConnection` and `runMigrations`, they read as on `main`
 * before the fix.
 */
function withPreFixReads(db: SyncDatabase, pattern = PRE_FIX_SINGLE_ROW_READS): SyncDatabase {
  const all = (query: SQLWrapper | string): unknown[] => {
    if (typeof query !== 'string' || !pattern.test(query)) return db.all(query);
    const row = db.get(query);
    return row === undefined ? [] : [row];
  };
  return new Proxy(db, {
    get: (target, property, receiver) =>
      property === 'all' ? all : Reflect.get(target, property, receiver),
  });
}

describe('home-core leaves no statement active on expo-sqlite (#127)', () => {
  let directory: string;
  let opened: ExpoLikeDatabase[];
  let copies: number;
  const clock = steppingClock();
  const newId = createUuidV7Generator({ clock, randomValues: (bytes) => randomFillSync(bytes) });

  const databasePath = (): string => join(directory, 'home.db');

  /** The app's database file, through the stand-in. */
  const open = (): ExpoLikeDatabase => {
    const database = openExpoLikeDatabase(databasePath());
    opened.push(database);
    return database;
  };

  /** What `VACUUM INTO` a new file throws: null unless a statement is active. */
  const copyError = (db: SyncDatabase): unknown =>
    vacuumIntoError(db, join(directory, `probe-${copies++}.db`));

  /** The copy before migrating, as the app's live database takes it. */
  const vacuumInto = (): CopyBeforeMigrating => ({
    kind: 'vacuum-into',
    pathFor: ({ fromVersion, toVersion }) =>
      join(directory, `pre-migration-${fromVersion}-${toVersion}.db`),
    files: nodeSnapshotFiles,
  });

  /** `query` on a second connection to the file, which sees only what was committed. */
  const committed = (query: string): unknown[] => {
    const other = new DatabaseSync(databasePath(), { readOnly: true });
    try {
      return other.prepare(query).all();
    } finally {
      other.close();
    }
  };

  /** The committed rows of `schema_migration`; none while the table was never committed. */
  const committedVersions = (): unknown[] =>
    committed("SELECT name FROM sqlite_schema WHERE name = 'schema_migration'").length === 0
      ? []
      : committed('SELECT version FROM schema_migration ORDER BY version');

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-no-active-'));
    opened = [];
    copies = 0;
  });

  afterEach(() => {
    for (const database of opened) database.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('sets up, copies and migrates, writes and reads, then copies and drops a table', () => {
    const { db, activeStatements } = open();
    setUpConnection(db);
    expect(activeStatements()).toBe(0);
    expect(copyError(db)).toBeNull();
    runMigrations(db, { clock, copyBeforeMigrating: vacuumInto(), targetVersion: OLDER_VERSION });

    // Reads the history with `readNumber`, then copies with `VACUUM INTO`, then commits.
    const run = runMigrations(db, { clock, copyBeforeMigrating: vacuumInto() });

    expect(run.appliedVersions).toEqual(
      bundledMigrations.map(({ version }) => version).filter((version) => version > OLDER_VERSION),
    );
    const copyPath = join(directory, `pre-migration-${OLDER_VERSION}-${LATEST_VERSION}.db`);
    expect(run.snapshotPath).toBe(copyPath);
    expect(existsSync(copyPath)).toBe(true);
    if (run.database === null) throw new Error('the bundled migrations did not run to the end');
    const context = { db: run.database, clock, deviceId: ensureDeviceId(run.database, newId) };
    const properties = createPropertyRepository(context);
    const floors = createFloorRepository(context);
    const rooms = createRoomRepository(context);
    const walls = createWallRepository(context);
    valueOf(properties.create(PROPERTY_ID, { name: 'Haus am See' }));
    valueOf(properties.update(PROPERTY_ID, { name: 'Haus am Fluss' }));
    valueOf(floors.create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }));
    valueOf(rooms.create(ROOM_ID, { floorId: FLOOR_ID, name: 'Küche' }));
    valueOf(walls.create(WALL_ID, { roomId: ROOM_ID, name: 'Nordwand' }));
    expect(properties.findById(PROPERTY_ID)?.name).toBe('Haus am Fluss');
    expect(floors.findById(FLOOR_ID)?.sortOrder).toBe(0);
    expect(rooms.findById(ROOM_ID)?.name).toBe('Küche');
    expect(walls.findById(WALL_ID)?.name).toBe('Nordwand');
    // The soft delete's `UPDATE … RETURNING` (#133) is read to the end as well.
    trashRow(context, 'wall', WALL_ID);

    expect(activeStatements()).toBe(0);
    expect(copyError(db)).toBeNull();
    db.run(sql`CREATE TABLE scratch (value INTEGER)`);
    db.run(sql`DROP TABLE scratch`);
    expect(committedVersions()).toEqual(bundledMigrations.map(({ version }) => ({ version })));
    expect(committed('SELECT name FROM property')).toEqual([{ name: 'Haus am Fluss' }]);
    expect(committed('SELECT entity, op FROM change_log ORDER BY rowid')).toEqual([
      { entity: 'property', op: 'insert' },
      { entity: 'property', op: 'update' },
      { entity: 'floor', op: 'insert' },
      { entity: 'room', op: 'insert' },
      { entity: 'wall', op: 'insert' },
      { entity: 'wall', op: 'delete' },
    ]);
    expect(committed('SELECT deleted_at IS NOT NULL AS trashed, trash_group_id FROM wall')).toEqual(
      [{ trashed: 1, trash_group_id: WALL_ID }],
    );
  });

  it("the photo repository's writes, reads, cover photo and refused writes leave no statement active", () => {
    const { db, activeStatements } = open();
    setUpConnection(db);
    const run = runMigrations(db, { clock, copyBeforeMigrating: vacuumInto() });
    if (run.database === null) throw new Error('the bundled migrations did not run to the end');
    const context = { db: run.database, clock, deviceId: ensureDeviceId(run.database, newId) };
    valueOf(createPropertyRepository(context).create(PROPERTY_ID, { name: 'Haus am See' }));
    valueOf(
      createFloorRepository(context).create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }),
    );
    valueOf(
      createRoomRepository(context).create(ROOM_ID, { floorId: FLOOR_ID, name: 'K\u00fcche' }),
    );
    valueOf(createWallRepository(context).create(WALL_ID, { roomId: ROOM_ID, name: 'Nordwand' }));
    const photos = createPhotoRepository(context);
    const photo = {
      propertyId: PROPERTY_ID,
      roomId: ROOM_ID,
      wallId: WALL_ID,
      filePath: `photo/${PHOTO_ID}.jpg`,
      widthPx: 4032,
      heightPx: 3024,
      stage: 'shell' as const,
      takenAt: Date.parse('2026-11-01T09:30:00.000Z'),
    };

    valueOf(photos.create(PHOTO_ID, photo));
    valueOf(photos.update(PHOTO_ID, { stage: 'before_plaster', note: 'Kabel' }));
    const refused = databaseErrorOf(() =>
      photos.create(REFUSED_PHOTO_ID, { ...photo, wallId: MISSING_ID }),
    );

    expect(refused.detail).toMatchObject({ code: 'entity-not-found', entity: 'wall' });
    expect(photos.findById(PHOTO_ID)?.note).toBe('Kabel');
    for (const list of [
      photos.listByProperty(PROPERTY_ID),
      photos.listByRoom(ROOM_ID),
      photos.listByWall(WALL_ID),
    ]) {
      expect(list.map(({ id, stage }) => ({ id, stage }))).toEqual([
        { id: PHOTO_ID, stage: 'before_plaster' },
      ]);
    }
    expect(activeStatements()).toBe(0);
    expect(copyError(db)).toBeNull();
    expect(committed('SELECT id, note FROM photo')).toEqual([{ id: PHOTO_ID, note: 'Kabel' }]);

    // The cover photo (#132): set, refused for a missing photo, cleared and set again.
    photos.setCoverPhoto(PROPERTY_ID, PHOTO_ID);
    const refusedCover = databaseErrorOf(() => photos.setCoverPhoto(PROPERTY_ID, MISSING_ID));
    photos.setCoverPhoto(PROPERTY_ID, null);
    photos.setCoverPhoto(PROPERTY_ID, PHOTO_ID);

    expect(refusedCover.detail).toMatchObject({ code: 'entity-not-found', entity: 'photo' });
    expect(activeStatements()).toBe(0);
    expect(copyError(db)).toBeNull();
    expect(committed('SELECT id, cover_photo_id FROM property')).toEqual([
      { id: PROPERTY_ID, cover_photo_id: PHOTO_ID },
    ]);
  });

  // The backup's working copy (B2, #123): its reads of the live database run before its own
  // `VACUUM INTO`, after the repositories wrote and read.
  it('B2 after repository writes and reads leaves no statement active and writes the copy', () => {
    const { db, activeStatements } = open();
    setUpConnection(db);
    const run = runMigrations(db, { clock, copyBeforeMigrating: vacuumInto() });
    if (run.database === null) throw new Error('the bundled migrations did not run to the end');
    const context = { db: run.database, clock, deviceId: ensureDeviceId(run.database, newId) };
    valueOf(createPropertyRepository(context).create(PROPERTY_ID, { name: 'Haus am See' }));
    valueOf(
      createFloorRepository(context).create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }),
    );
    valueOf(createRoomRepository(context).create(ROOM_ID, { floorId: FLOOR_ID, name: 'Bad' }));
    valueOf(createWallRepository(context).create(WALL_ID, { roomId: ROOM_ID, name: 'Nordwand' }));
    const photos = createPhotoRepository(context);
    const filePath = `photo/${PHOTO_ID}.jpg`;
    valueOf(
      photos.create(PHOTO_ID, {
        propertyId: PROPERTY_ID,
        roomId: ROOM_ID,
        wallId: WALL_ID,
        filePath,
        widthPx: 4032,
        heightPx: 3024,
        stage: 'shell',
        takenAt: Date.parse('2026-11-01T09:30:00.000Z'),
      }),
    );
    expect(photos.listByWall(WALL_ID).map(({ id }) => id)).toEqual([PHOTO_ID]);
    const filesDir = join(directory, 'files');
    mkdirSync(join(filesDir, 'photo'), { recursive: true });
    writeFileSync(join(filesDir, filePath), Buffer.alloc(PHOTO_BYTES, 1));
    const databaseBytes = pragmaNumber(db, 'page_count') * pragmaNumber(db, 'page_size');

    const copy = writeWorkingCopy(db, {
      path: join(directory, 'database.sqlite'),
      clock,
      files: nodeBackupFiles({ filesDir }),
    });

    expect(activeStatements()).toBe(0);
    expect(copyError(db)).toBeNull();
    expect(copy.bytesNeeded).toBe(databaseBytes + PHOTO_BYTES + STORAGE_RESERVE_BYTES);
    expect(copy.createdAt).toBe(clock.readings.at(-1));
    const copied = new DatabaseSync(copy.path, { readOnly: true });
    try {
      expect(copied.prepare('SELECT id, file_path FROM photo').all()).toEqual([
        { id: PHOTO_ID, file_path: filePath },
      ]);
    } finally {
      copied.close();
    }
  });

  describe('with the single-row reads of before #127, the real code fails as on a device', () => {
    it("the setup's reads leave PRAGMA journal_mode = WAL active, which fails the first COMMIT", () => {
      const { db, activeStatements } = open();
      setUpConnection(withPreFixReads(db));
      // sqlite_version(), checkpoint_fullfsync (ADR-0054), foreign_keys, journal_mode, synchronous
      // and secure_delete (ADR-0028 §1), each stopped at its row.
      expect(activeStatements()).toBe(6);

      const error = databaseErrorOf(() =>
        runMigrations(db, { clock, copyBeforeMigrating: vacuumInto() }),
      );

      expect(error.detail).toMatchObject({
        code: 'migration-failed',
        step: 'commit',
        version: LATEST_VERSION,
      });
      expect(committedVersions()).toEqual([]);
    });

    it("the history's reads leave statements active, which fails the copy before migrating", () => {
      const { db } = open();
      setUpConnection(db);
      runMigrations(db, { clock, copyBeforeMigrating: vacuumInto(), targetVersion: OLDER_VERSION });

      const error = databaseErrorOf(() =>
        runMigrations(withPreFixReads(db), { clock, copyBeforeMigrating: vacuumInto() }),
      );

      expect(error.detail).toEqual({ code: 'snapshot-failed', reason: 'error' });
      expect(committedVersions()).toEqual([{ version: OLDER_VERSION }]);
    });

    it("the foreign key check's read leaves a reader active, which fails the next copy", () => {
      const { db, activeStatements } = open();
      setUpConnection(db);

      const run = runMigrations(withPreFixReads(db, /pragma_foreign_key_check/), {
        clock,
        copyBeforeMigrating: vacuumInto(),
      });

      // A reader does not hold up the COMMIT, so the run lands; a later backup copy fails.
      expect(run.appliedVersions).toEqual(bundledMigrations.map(({ version }) => version));
      expect(activeStatements()).toBe(1);
      expect(copyError(db)).toMatchObject({ cause: { message: VACUUM_REFUSED } });
    });
  });
});
