/**
 * End to end, "Foto löschen → Endgültig löschen" of one Photo (#168; ADR-0026 §3, §4; ADR-0028
 * §1, §2; ADR-0012): a real data folder with a migrated `home.db` (WAL, `secure_delete` on) and a
 * synthetic JPEG under `files/`. The Photo goes to the trash through `PhotoRepository` (#162), its
 * group is purged through `purgeTrashGroup`, the entry point of the app's "Endgültig löschen"
 * (#165), and the file step deletes what `selectPurgedFilesToDelete` (#184) frees. Afterwards no
 * row of the group, no file, and none of its bytes or its path are left in `home.db`, `-wal` or a
 * later backup. A path another active row still names keeps its file.
 *
 * The app's file service (`deleteStoredFile`, #185) runs on the device only; here the file step
 * unlinks the selected paths with `node:fs`, exactly the paths the selection returned. Synthetic
 * data only, no network.
 */
import { randomFillSync } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MigratedDatabase } from '../database/types';
import { checkpointWal } from '../database/wal-checkpoint';
import { runMigrations } from '../migrations/runner';
import { createPhotoRepository } from '../repositories/photo-repository';
import { ensureDeviceId } from '../store/device-id';
import { describeTrashGroup } from '../store/trash-group-summary';
import { purgeTrashGroup } from '../store/trash-purge';
import type { WriteContext } from '../store/transaction';
import type { SyncedEntity } from '../sync';
import { writeBackupArchive } from '../testing/backup-round-trip';
import { nodeCheckCopies } from '../testing/check-copy';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { nodeBackupFiles } from '../testing/node-backup-files';
import { steppingClock } from '../testing/repository-test-kit';
import { openNodeScratchDatabase } from '../testing/scratch-database';
import {
  annotationRow,
  floorRow,
  insertRow,
  loggedChanges,
  photoRow,
  propertyRow,
  roomRow,
  storedRow,
  wallRow,
} from '../testing/trash-seed';
import { createUuidV7Generator } from '../uuid';
import { FILES_PREFIX } from './format';
import { selectPurgedFilesToDelete, type PurgedFilesSelection } from './purged-files';
import { createBackupSnapshot } from './snapshot';

const id = (suffix: string): string => `019a8f3c-5e2b-7d41-9c3a-${suffix.padStart(12, '0')}`;
const PROPERTY = id('e1');
const FLOOR = id('e2');
const ROOM = id('e3');
const WALL = id('e4');
const PHOTO = id('e5');
const ANNOTATION = id('e6');
const OTHER_PHOTO = id('e7');

/** The stored path of the purged Photo's file. */
const PHOTO_PATH = `photo/${PHOTO}.jpg`;

/** Unique byte sequences, unlikely to occur in SQLite's own bytes or in a ZIP header. */
const FILE_MARKER = 'synthetic-e2e-photo-bytes-7c1f9a';
const NOTE_MARKER = 'synthetic-e2e-photo-note-3d8b52';

/** A synthetic JPEG: SOI, an APP0 segment carrying the marker, padding, EOI. No real photo. */
function syntheticJpeg(): Uint8Array {
  const marker = Buffer.from(FILE_MARKER, 'utf8');
  const payload = Buffer.concat([marker, Buffer.alloc(2_048, 0x5a), marker]);
  const length = payload.length + 2;
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, length >> 8, length & 0xff]),
      payload,
      Buffer.from([0xff, 0xd9]),
    ]),
  );
}

/** How often `text` occurs in `bytes`. */
function occurrences(bytes: Uint8Array, text: string): number {
  const haystack = Buffer.from(bytes);
  const needle = Buffer.from(text, 'utf8');
  let count = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    count += 1;
  }
  return count;
}

/** How often `text` occurs in the bytes of the file at `path`; 0 if there is none. */
function occurrencesInFile(path: string, text: string): number {
  return existsSync(path) ? occurrences(readFileSync(path), text) : 0;
}

describe('end to end: delete a Photo, then delete it for good (#168)', () => {
  let documentDir: string;
  let dataDir: string;
  let filesDir: string;
  let databasePath: string;
  let file: TestDatabase;
  let database: MigratedDatabase;
  let context: WriteContext;

  const walPath = (): string => `${databasePath}-wal`;
  const exists = (table: SyncedEntity, rowId: string): boolean =>
    storedRow(database, table, rowId) !== undefined;

  beforeEach(() => {
    documentDir = mkdtempSync(join(tmpdir(), 'home-core-photo-purge-e2e-'));
    dataDir = join(documentDir, 'data');
    filesDir = join(dataDir, 'files');
    databasePath = join(dataDir, 'home.db');
    mkdirSync(filesDir, { recursive: true });
    mkdirSync(join(documentDir, 'backup-work'));

    file = openFileDatabase(databasePath);
    const clock = steppingClock();
    const migrated = runMigrations(file, { clock, copyBeforeMigrating: { kind: 'none' } }).database;
    if (migrated === null) throw new Error('the bundled migrations did not run to the end');
    database = migrated;
    const deviceId = ensureDeviceId(
      database,
      createUuidV7Generator({ clock, randomValues: (bytes) => randomFillSync(bytes) }),
    );
    context = { db: database, clock, deviceId };

    insertRow(database, 'property', propertyRow(PROPERTY));
    insertRow(database, 'floor', floorRow(FLOOR, PROPERTY));
    insertRow(database, 'room', roomRow(ROOM, FLOOR));
    insertRow(database, 'wall', wallRow(WALL, ROOM));
    insertRow(database, 'photo', {
      ...photoRow(PHOTO, { propertyId: PROPERTY, roomId: ROOM, wallId: WALL }, PHOTO_PATH),
      note: NOTE_MARKER,
    });
    // A child row of the Photo, so the group holds more than its root.
    insertRow(database, 'annotation', annotationRow(ANNOTATION, PHOTO));
    const target = join(filesDir, PHOTO_PATH);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, syntheticJpeg());
  });

  afterEach(() => {
    if (file.$client.open) file.$client.close();
    rmSync(documentDir, { recursive: true, force: true });
  });

  /** Settles the rows into `home.db`, as on a device where they were written long before. */
  function settleIntoMainFile(): void {
    expect(checkpointWal(database)).toBe('truncated');
    expect(occurrencesInFile(databasePath, PHOTO_PATH)).toBeGreaterThan(0);
    expect(occurrencesInFile(databasePath, NOTE_MARKER)).toBeGreaterThan(0);
  }

  /**
   * "Foto löschen" through the repository, then "Endgültig löschen" of its group as the app runs
   * it: the confirmation's summary, `purgeTrashGroup`, then the file step over its `filePaths`.
   */
  function deleteThenPurge(): PurgedFilesSelection {
    const photos = createPhotoRepository(context);
    expect(photos.moveToTrash(PHOTO)).toEqual({ annotation: 1 });
    expect(storedRow(database, 'photo', PHOTO)).toMatchObject({ trash_group_id: PHOTO });

    const confirmed = describeTrashGroup(database, { entity: 'photo', id: PHOTO });
    const purge = purgeTrashGroup(context, { entity: 'photo', id: PHOTO }, confirmed);
    expect(purge).toMatchObject({
      purgedRows: 2,
      filePaths: [PHOTO_PATH],
      walCheckpoint: 'truncated',
    });

    // The file step: only what the selection frees is unlinked.
    const selection = selectPurgedFilesToDelete(database, purge.filePaths, {
      openScratchDatabase: openNodeScratchDatabase,
    });
    for (const path of selection.deletable) unlinkSync(join(filesDir, path));
    return selection;
  }

  /** A backup of the data folder after the purge: the snapshot and its ZIP's bytes. */
  async function backUp(): Promise<{ files: readonly string[]; zip: Uint8Array; copy: string }> {
    const snapshot = await createBackupSnapshot(database, {
      snapshotPath: join(documentDir, 'backup-work', 'database.sqlite'),
      clock: steppingClock(),
      files: nodeBackupFiles({ filesDir }),
      openCheckCopy: nodeCheckCopies({ driver: 'better-sqlite3' }).open,
      openScratchDatabase: openNodeScratchDatabase,
    });
    const archive = writeBackupArchive(snapshot, { filesDir });
    return {
      files: snapshot.files.map(({ storedPath }) => storedPath),
      zip: archive.bytes,
      copy: snapshot.databasePath,
    };
  }

  /** The rows of `table` with `rowId` in the database file at `path`, read on its own connection. */
  function countIn(path: string, table: 'photo' | 'annotation', rowId: string): number {
    const client = new Database(path, { readonly: true });
    try {
      return client
        .prepare(`SELECT count(*) FROM ${table} WHERE id = ?`)
        .pluck()
        .get(rowId) as number;
    } finally {
      client.close();
    }
  }

  it('leaves no row, no file and no byte of the Photo behind, and no trace in a later backup', async () => {
    settleIntoMainFile();

    const selection = deleteThenPurge();

    expect(selection).toEqual({ deletable: [PHOTO_PATH], kept: 0, heldBy: null });
    // No row of the group; one `purge` entry for the root in the `change_log`.
    expect(exists('photo', PHOTO)).toBe(false);
    expect(exists('annotation', ANNOTATION)).toBe(false);
    expect(database.all(sql`SELECT id FROM photo UNION ALL SELECT id FROM annotation`)).toEqual([]);
    expect(
      loggedChanges(database).filter(
        (change) =>
          change.op === 'purge' && change.entity === 'photo' && change.entity_id === PHOTO,
      ),
    ).toHaveLength(1);
    // The file is gone.
    expect(existsSync(join(filesDir, PHOTO_PATH))).toBe(false);
    // Neither its bytes, its path nor the row's text in `home.db` or `-wal`, read raw.
    expect(statSync(walPath()).size).toBe(0);
    for (const text of [FILE_MARKER, PHOTO_PATH, NOTE_MARKER]) {
      expect(occurrencesInFile(databasePath, text)).toBe(0);
      expect(occurrencesInFile(walPath(), text)).toBe(0);
    }

    // A backup made afterwards holds neither the file nor the row.
    const backup = await backUp();
    expect(backup.files).toEqual([]);
    expect(countIn(backup.copy, 'photo', PHOTO)).toBe(0);
    expect(countIn(backup.copy, 'annotation', ANNOTATION)).toBe(0);
    for (const text of [FILE_MARKER, PHOTO_PATH, `${FILES_PREFIX}${PHOTO_PATH}`, NOTE_MARKER]) {
      expect(occurrences(backup.zip, text)).toBe(0);
    }
  });

  it('keeps the file when another active row names the same stored path', async () => {
    insertRow(
      database,
      'photo',
      photoRow(OTHER_PHOTO, { propertyId: PROPERTY, roomId: ROOM, wallId: WALL }, PHOTO_PATH),
    );
    settleIntoMainFile();

    const selection = deleteThenPurge();

    expect(selection).toEqual({ deletable: [], kept: 1, heldBy: null });
    expect(exists('photo', PHOTO)).toBe(false);
    expect(exists('annotation', ANNOTATION)).toBe(false);
    expect(storedRow(database, 'photo', OTHER_PHOTO)).toMatchObject({
      file_path: PHOTO_PATH,
      deleted_at: null,
    });
    // The shared file stays, byte for byte, and a backup still carries it for the other row.
    expect(new Uint8Array(readFileSync(join(filesDir, PHOTO_PATH)))).toEqual(syntheticJpeg());
    // The purged row's own text is gone from the database files all the same.
    expect(occurrencesInFile(databasePath, NOTE_MARKER)).toBe(0);
    expect(occurrencesInFile(walPath(), NOTE_MARKER)).toBe(0);

    const backup = await backUp();
    expect(backup.files).toEqual([PHOTO_PATH]);
    expect(countIn(backup.copy, 'photo', PHOTO)).toBe(0);
    expect(countIn(backup.copy, 'photo', OTHER_PHOTO)).toBe(1);
    expect(occurrences(backup.zip, FILE_MARKER)).toBeGreaterThan(0);
  });
});
