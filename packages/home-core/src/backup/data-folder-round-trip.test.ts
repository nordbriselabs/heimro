import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../migrations/runner';
import type { Clock } from '../sync';
import {
  CREATED_AT,
  DELETED_AT,
  fillPropertyWithAllEntities,
  ORPHAN_FILE,
  writeSourceFiles,
} from '../testing/all-entities-seed';
import { memorySource } from '../testing/backup-archive';
import {
  fileDigests,
  readNodeStagedHeader,
  stageBackupArchive,
  tableDigests,
  writeBackupArchive,
} from '../testing/backup-round-trip';
import { nodeCheckCopies } from '../testing/check-copy';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { nodeBackupFiles } from '../testing/node-backup-files';
import { openNodeScratchDatabase } from '../testing/scratch-database';
import { insertRawRow, type RawRow } from '../testing/upgrade-fixtures';
import { createBackupSnapshot } from './snapshot';
import { checkStagedBackup } from './staged-backup';

// LEITLINIE criterion 4 with the photo files (#139): one device backs up its data folder, loses
// it completely (`home.db`, `home.db-wal` and `files/`, as after deleting and reinstalling the
// app), starts as a fresh install and restores the ZIP. Afterwards every table holds the same
// rows, IDs and timestamps included, and `files/` holds exactly the backed-up files with the same
// paths and SHA-256. The app's swap (ADR-0012 R11) is two renames on the device; here it is the
// same two renames on Node. Synthetic data only.

const NOW = Date.parse('2026-12-15T12:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };
const noCopy = { clock, copyBeforeMigrating: { kind: 'none' } } as const;

/** The device ID the fresh install creates for itself after the reinstall. */
const REINSTALLED_DEVICE_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000c3';

/** R1's estimate for the whole restore; only `insufficient-storage` would report it. */
const BYTES_NEEDED = 50_000_000;

/**
 * The second, active Property next to the seed's: two rooms on one floor, a wall in each with a
 * photo, and a trashed photo on the second wall, each with its file.
 */
const SECOND_PROPERTY_FILES: Readonly<Record<string, Uint8Array>> = {
  'photo/garage-east.jpg': syntheticBytes(2_500, 7),
  'photo/attic-gable.jpg': syntheticBytes(3_500, 11),
  'photo/attic-trashed.jpg': syntheticBytes(1_200, 13),
};

let documentDir: string;
let dataDir: string;
let filesDir: string;
let databasePath: string;

beforeEach(() => {
  documentDir = mkdtempSync(join(tmpdir(), 'home-core-data-folder-round-trip-'));
  dataDir = join(documentDir, 'data');
  filesDir = join(dataDir, 'files');
  databasePath = join(dataDir, 'home.db');
  mkdirSync(join(documentDir, 'backup-work'), { recursive: true });
  mkdirSync(join(documentDir, 'backups'), { recursive: true });
  mkdirSync(dataDir);
});

afterEach(() => {
  rmSync(documentDir, { recursive: true, force: true });
});

/** The data on the device before the backup: the seed plus a second Property, with files. */
function fillDevice(client: Database.Database): void {
  writeSourceFiles(filesDir);
  for (const [storedPath, data] of Object.entries(SECOND_PROPERTY_FILES)) {
    mkdirSync(dirname(join(filesDir, storedPath)), { recursive: true });
    writeFileSync(join(filesDir, storedPath), data);
  }
  fillPropertyWithAllEntities(client);
  const fields = (id: string, trashed = false): RawRow => ({
    id,
    created_at: CREATED_AT,
    updated_at: trashed ? DELETED_AT : CREATED_AT,
    deleted_at: trashed ? DELETED_AT : null,
  });
  insertRawRow(client, 'property', { ...fields('property-2'), name: 'Ferienhaus' });
  insertRawRow(client, 'floor', {
    ...fields('floor-2'),
    property_id: 'property-2',
    name: 'Erdgeschoss',
    sort_order: 0,
  });
  insertRawRow(client, 'room', {
    ...fields('room-garage'),
    floor_id: 'floor-2',
    name: 'Garage',
    sort_order: 0,
  });
  insertRawRow(client, 'room', {
    ...fields('room-attic'),
    floor_id: 'floor-2',
    name: 'Dachboden',
    sort_order: 1,
  });
  insertRawRow(client, 'wall', {
    ...fields('wall-garage-east'),
    room_id: 'room-garage',
    name: 'Ostwand',
    width_cm: 600,
    height_cm: 250,
  });
  insertRawRow(client, 'wall', {
    ...fields('wall-attic-gable'),
    room_id: 'room-attic',
    name: 'Giebelwand',
    width_cm: 830,
    height_cm: null,
  });
  const photo = (id: string, roomId: string, wallId: string, filePath: string, trashed = false) =>
    insertRawRow(client, 'photo', {
      ...fields(id, trashed),
      property_id: 'property-2',
      room_id: roomId,
      wall_id: wallId,
      file_path: filePath,
      width_px: 3000,
      height_px: 4000,
      stage: 'finished',
      taken_at: CREATED_AT - 1,
      trash_group_id: trashed ? id : null,
    });
  photo('photo-garage-east', 'room-garage', 'wall-garage-east', 'photo/garage-east.jpg');
  photo('photo-attic-gable', 'room-attic', 'wall-attic-gable', 'photo/attic-gable.jpg');
  photo('photo-attic-trashed', 'room-attic', 'wall-attic-gable', 'photo/attic-trashed.jpg', true);
}

/** The digests of every table but `device_local`, which R7 keeps from the device (ADR-0012). */
function digestsWithoutDeviceLocal(client: Database.Database): Record<string, string> {
  const { device_local: _deviceLocal, ...rest } = tableDigests(client);
  return rest;
}

/** Reads the database at `path` on a connection of its own, closed afterwards. */
function withDatabase<T>(path: string, read: (client: Database.Database) => T): T {
  const db = openFileDatabase(path);
  try {
    return read(db.$client);
  } finally {
    db.$client.close();
  }
}

/** The paths whose digest differs between `expected` and `actual`, or that only one holds. */
function differingFiles(
  expected: Readonly<Record<string, string>>,
  actual: Readonly<Record<string, string>>,
): string[] {
  const paths = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  return [...paths].filter((path) => expected[path] !== actual[path]).sort();
}

/** What the device holds before the backup, and the backup ZIP it wrote. */
interface BackedUpDevice {
  readonly tables: Record<string, string>;
  readonly files: Readonly<Record<string, string>>;
  readonly zipPath: string;
  readonly walBytes: number;
}

/** B2–B7 on the device, with the ZIP written outside `data/`; closes the live connection. */
async function backUpDevice(): Promise<BackedUpDevice> {
  const live: TestDatabase = openFileDatabase(databasePath);
  try {
    runMigrations(live, noCopy);
    fillDevice(live.$client);
    const snapshot = await createBackupSnapshot(live, {
      snapshotPath: join(documentDir, 'backup-work', 'database.sqlite'),
      clock,
      files: nodeBackupFiles({ filesDir }),
      openCheckCopy: nodeCheckCopies({ driver: 'better-sqlite3' }).open,
      openScratchDatabase: openNodeScratchDatabase,
    });
    const archive = writeBackupArchive(snapshot, { filesDir });
    const zipPath = join(documentDir, 'backups', 'heimro-backup.zip');
    writeFileSync(zipPath, archive.bytes);
    // The rows are still in the WAL, not yet in `home.db`: the restore must not depend on it.
    const walBytes = statSync(`${databasePath}-wal`).size;
    return {
      tables: digestsWithoutDeviceLocal(live.$client),
      files: fileDigests(filesDir),
      zipPath,
      walBytes,
    };
  } finally {
    live.$client.close();
  }
}

/** "Delete app → reinstall": `data/` with `home.db`, its WAL and `files/` is gone. */
function emptyDataFolder(): void {
  rmSync(dataDir, { recursive: true });
  mkdirSync(dataDir);
}

/**
 * The fresh install's start, then R1–R7 from the ZIP and the swap of R11: `data/` →
 * `data.previous/`, `restore-staging/` → `data/`, and the old empty install deleted.
 */
async function restoreFromZip(zipPath: string): Promise<void> {
  const fresh: TestDatabase = openFileDatabase(databasePath);
  try {
    runMigrations(fresh, noCopy);
    insertRawRow(fresh.$client, 'device_local', {
      key: 'device_id',
      value: REINSTALLED_DEVICE_ID,
    });
    const stagingDir = join(documentDir, 'restore-staging');
    mkdirSync(stagingDir);
    const staged = await stageBackupArchive(
      memorySource(new Uint8Array(readFileSync(zipPath))),
      stagingDir,
    );
    if (!staged.ok) throw new Error(`staging failed: ${staged.error.code}`);
    await checkStagedBackup({
      stagedPath: staged.value.stagedPath,
      manifest: staged.value.verdict.manifest,
      live: fresh,
      readStagedHeader: readNodeStagedHeader,
      openCheckCopy: nodeCheckCopies({ driver: 'better-sqlite3' }).open,
      openScratchDatabase: openNodeScratchDatabase,
      clock,
      bytesNeeded: BYTES_NEEDED,
    });
  } finally {
    // R10: the live connection is closed before the swap.
    fresh.$client.close();
  }
  renameSync(dataDir, join(documentDir, 'data.previous'));
  renameSync(join(documentDir, 'restore-staging'), dataDir);
  rmSync(join(documentDir, 'data.previous'), { recursive: true });
}

describe('backup → empty data folder → restore (#139)', () => {
  it('restores every row and every file identically, with no extra file', async () => {
    const before = await backUpDevice();
    expect(before.walBytes).toBeGreaterThan(0);

    emptyDataFolder();
    expect(readdirSync(dataDir)).toEqual([]);
    await restoreFromZip(before.zipPath);

    // Only what a restore brings: the database and the stored files, nothing left of the install.
    expect(readdirSync(dataDir).sort()).toEqual(['files', 'home.db']);
    expect(existsSync(join(documentDir, 'restore-staging'))).toBe(false);
    const after = withDatabase(databasePath, (client) => ({
      tables: digestsWithoutDeviceLocal(client),
      deviceLocal: client.prepare('SELECT key, value FROM device_local').all(),
      properties: client.prepare('SELECT id FROM property ORDER BY id').pluck().all(),
      rooms: client.prepare('SELECT count(*) FROM room').pluck().get(),
      walls: client.prepare('SELECT count(*) FROM wall').pluck().get(),
      photos: client.prepare('SELECT count(*) FROM photo').pluck().get(),
      trashedPhotos: client
        .prepare('SELECT id FROM photo WHERE deleted_at IS NOT NULL ORDER BY id')
        .pluck()
        .all(),
    }));
    // Every table row by row, IDs, timestamps, trash, `change_log` and `schema_migration` included.
    expect(after.tables).toEqual(before.tables);
    expect(after.properties).toEqual(['property-1', 'property-2', 'property-trashed']);
    expect(after.rooms).toBe(3);
    expect(after.walls).toBe(3);
    expect(after.photos).toBe(8);
    expect(after.trashedPhotos).toEqual([
      'photo-attic-trashed',
      'photo-label-trashed',
      'photo-trashed',
    ]);
    // R7: the reinstalled device keeps the ID it created for itself.
    expect(after.deviceLocal).toEqual([{ key: 'device_id', value: REINSTALLED_DEVICE_ID }]);
    // Every backed-up file at its path with its SHA-256, trashed photos' files included; the
    // orphan no row references is not part of a backup (B3), and nothing else is there.
    const { [ORPHAN_FILE]: _orphan, ...backedUpFiles } = before.files;
    expect(Object.keys(backedUpFiles)).toEqual(
      expect.arrayContaining(Object.keys(SECOND_PROPERTY_FILES)),
    );
    expect(differingFiles(backedUpFiles, fileDigests(join(dataDir, 'files')))).toEqual([]);
  });

  it('fails the comparison when a restored photo file was changed (negative control)', async () => {
    const before = await backUpDevice();
    emptyDataFolder();
    await restoreFromZip(before.zipPath);
    const { [ORPHAN_FILE]: _orphan, ...backedUpFiles } = before.files;
    const changedPath = join(dataDir, 'files', 'photo', 'garage-east.jpg');
    const bytes = readFileSync(changedPath);
    bytes[0] = (bytes[0] ?? 0) ^ 0xff;
    writeFileSync(changedPath, bytes);

    expect(differingFiles(backedUpFiles, fileDigests(join(dataDir, 'files')))).toEqual([
      'photo/garage-east.jpg',
    ]);
  });

  it('fails the comparison on a missing or an extra file', () => {
    expect(differingFiles({ 'photo/a.jpg': 'aa' }, {})).toEqual(['photo/a.jpg']);
    expect(differingFiles({}, { 'photo/b.jpg': 'bb' })).toEqual(['photo/b.jpg']);
    expect(differingFiles({ 'photo/a.jpg': 'aa' }, { 'photo/a.jpg': 'aa' })).toEqual([]);
  });
});

/** `size` bytes of a repeating synthetic pattern, different for each `seed`. */
function syntheticBytes(size: number, seed: number): Uint8Array {
  return Uint8Array.from({ length: size }, (_, index) => (index * seed + seed) % 256);
}
