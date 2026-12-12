import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runMigrations } from '../migrations/runner';
import type { Clock } from '../sync';
import { isLowercaseUuidV7 } from '../uuid';
import { fileDigests, tableDigests } from './backup-round-trip';
import { openFileDatabase, type TestDatabase } from './file-database';
import {
  createSeededRandom,
  databaseBytes,
  generateMeasurementData,
  MEASUREMENT_TABLES,
  REFERENCE_COUNTS,
  REFERENCE_MINIMUM_DATABASE_BYTES,
  type MeasurementCounts,
  type MeasurementDataOptions,
} from './measurement-data';

// The generator of the ADR-0018 §3 measurement data (#54). Small counts keep the tests fast; the
// reference size runs only through `measurement-backup.ts` on a developer machine.

const clock: Clock = { now: () => new Date(Date.parse('2026-11-28T12:00:00.000Z')) };

/** Small counts with two Properties, enough trash in every table and two links per event. */
const SMALL_COUNTS: MeasurementCounts = {
  property: 2,
  floor: 4,
  room: 20,
  wall: 40,
  photo: 120,
  contact: 20,
  device: 10,
  material: 30,
  document: 40,
  reminder: 20,
  event: 20,
  event_photo: 40,
  event_material: 20,
  event_document: 40,
  change_log: 200,
};

/** The synced tables of `SMALL_COUNTS`, without `change_log`. */
const SYNCED_TABLES = MEASUREMENT_TABLES.filter((table) => table !== 'change_log');

let directory: string;
const opened: TestDatabase[] = [];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-measurement-data-'));
});

afterEach(() => {
  for (const db of opened.splice(0)) db.$client.close();
  rmSync(directory, { recursive: true, force: true });
});

/** A migrated, empty database in a folder of its own under `name`, with its files folder. */
function freshInstall(name: string): { db: TestDatabase; filesDir: string } {
  const db = openFileDatabase(join(directory, `${name}.db`));
  opened.push(db);
  runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' } });
  return { db, filesDir: join(directory, name, 'files') };
}

/** Generates into a fresh install with `SMALL_COUNTS` and no minimum size unless overridden. */
function generate(name: string, options: Omit<MeasurementDataOptions, 'filesDir'> = {}) {
  const { db, filesDir } = freshInstall(name);
  const generated = generateMeasurementData(db.$client, {
    counts: SMALL_COUNTS,
    minimumDatabaseBytes: 0,
    ...options,
    filesDir,
  });
  return { db, filesDir, generated };
}

/** The single number a query returns. */
function count(db: TestDatabase, query: string): number {
  return db.$client.prepare(query).pluck().get() as number;
}

describe('generateMeasurementData', () => {
  it('generates the same rows and files for the same counts and seed, without clock or Math.random', () => {
    const random = vi.spyOn(Math, 'random');
    const now = vi.spyOn(Date, 'now');
    try {
      const first = generate('first', { seed: 7 });
      const second = generate('second', { seed: 7 });

      expect(tableDigests(second.db.$client)).toEqual(tableDigests(first.db.$client));
      expect(fileDigests(second.filesDir)).toEqual(fileDigests(first.filesDir));
      expect(second.generated).toEqual(first.generated);
      expect(random).not.toHaveBeenCalled();
      expect(now).not.toHaveBeenCalled();
    } finally {
      random.mockRestore();
      now.mockRestore();
    }
  });

  it('generates other data for another seed', () => {
    const first = generate('first', { seed: 7 });
    const other = generate('other', { seed: 8 });

    expect(tableDigests(other.db.$client)['photo']).not.toBe(
      tableDigests(first.db.$client)['photo'],
    );
    expect(fileDigests(other.filesDir)).not.toEqual(fileDigests(first.filesDir));
  });

  it('fills every table with its count, the device keys and a file for each photo and document', () => {
    const { db, filesDir, generated } = generate('counts');

    for (const table of MEASUREMENT_TABLES) {
      expect(count(db, `SELECT count(*) FROM "${table}"`), table).toBe(SMALL_COUNTS[table]);
    }
    expect(generated.counts).toEqual(SMALL_COUNTS);
    expect(db.$client.prepare('SELECT key FROM device_local ORDER BY key').pluck().all()).toEqual([
      'device_id',
      'last_backup_at',
    ]);
    const storedPaths = db.$client
      .prepare('SELECT file_path FROM photo UNION ALL SELECT file_path FROM document')
      .pluck()
      .all();
    expect(Object.keys(fileDigests(filesDir)).sort()).toEqual([...storedPaths].sort());
    expect(generated.files).toBe(SMALL_COUNTS.photo + SMALL_COUNTS.document);
    expect(generated.databaseBytes).toBe(databaseBytes(db.$client));
  });

  it('gives every row a lowercase UUID v7 and the device ID of device_local in change_log', () => {
    const { db } = generate('ids');

    for (const table of SYNCED_TABLES) {
      const ids = db.$client.prepare(`SELECT id FROM "${table}"`).pluck().all();
      expect(ids.every(isLowercaseUuidV7), table).toBe(true);
    }
    const deviceId = db.$client
      .prepare("SELECT value FROM device_local WHERE key = 'device_id'")
      .pluck()
      .get();
    expect(isLowercaseUuidV7(deviceId)).toBe(true);
    expect(db.$client.prepare('SELECT DISTINCT device_id FROM change_log').pluck().all()).toEqual([
      deviceId,
    ]);
  });

  it('puts at least a tenth of each table in the trash, children of trashed parents with them', () => {
    const { db, generated } = generate('trash');

    for (const table of SYNCED_TABLES) {
      const trashed = count(db, `SELECT count(*) FROM "${table}" WHERE deleted_at IS NOT NULL`);
      expect(trashed, table).toBe(generated.trashed[table]);
      expect(trashed, table).toBeGreaterThanOrEqual(Math.floor(SMALL_COUNTS[table] / 10));
    }
    // Every trashed row names its group, and the trash fields agree.
    for (const table of SYNCED_TABLES) {
      expect(
        count(
          db,
          `SELECT count(*) FROM "${table}" WHERE (deleted_at IS NULL) <> (trash_group_id IS NULL)
             OR (deleted_at IS NOT NULL AND updated_at <> deleted_at)`,
        ),
        table,
      ).toBe(0);
    }
    const activeBelowTrash: readonly (readonly [string, string, string])[] = [
      ['floor', 'property', 'property_id'],
      ['room', 'floor', 'floor_id'],
      ['wall', 'room', 'room_id'],
      ['photo', 'wall', 'wall_id'],
      ['contact', 'property', 'property_id'],
      ['device', 'room', 'room_id'],
      ['material', 'room', 'room_id'],
      ['document', 'room', 'room_id'],
      ['document', 'device', 'device_id'],
      ['reminder', 'document', 'document_id'],
      ['event', 'room', 'room_id'],
      ['event_photo', 'event', 'event_id'],
      ['event_photo', 'photo', 'photo_id'],
      ['event_material', 'material', 'material_id'],
      ['event_document', 'document', 'document_id'],
    ];
    for (const [child, parent, column] of activeBelowTrash) {
      expect(
        count(
          db,
          `SELECT count(*) FROM "${child}" c JOIN "${parent}" p ON p.id = c."${column}"
             WHERE c.deleted_at IS NULL AND p.deleted_at IS NOT NULL`,
        ),
        `${child}.${column}`,
      ).toBe(0);
    }
    // A child that went with its parent is in the parent's group.
    expect(
      count(
        db,
        `SELECT count(*) FROM wall w JOIN room r ON r.id = w.room_id
           WHERE r.deleted_at IS NOT NULL AND w.trash_group_id IS NOT r.trash_group_id`,
      ),
    ).toBe(0);
  });

  it('keeps every link within its Property and gives each active Property an active cover photo', () => {
    const { db } = generate('links');

    const crossing = [
      `SELECT count(*) FROM photo ph JOIN wall w ON w.id = ph.wall_id JOIN room r ON r.id = w.room_id
         JOIN floor f ON f.id = r.floor_id WHERE f.property_id <> ph.property_id OR r.id <> ph.room_id`,
      `SELECT count(*) FROM event_photo l JOIN event e ON e.id = l.event_id
         JOIN photo t ON t.id = l.photo_id WHERE e.property_id <> t.property_id`,
      `SELECT count(*) FROM event_document l JOIN event e ON e.id = l.event_id
         JOIN document t ON t.id = l.document_id WHERE e.property_id <> t.property_id`,
      `SELECT count(*) FROM event_material l JOIN event e ON e.id = l.event_id
         JOIN material t ON t.id = l.material_id JOIN room r ON r.id = t.room_id
         JOIN floor f ON f.id = r.floor_id WHERE e.property_id <> f.property_id`,
      `SELECT count(*) FROM document d JOIN device v ON v.id = d.device_id WHERE v.room_id <> d.room_id`,
      `SELECT count(*) FROM material m JOIN wall w ON w.id = m.wall_id WHERE w.room_id <> m.room_id`,
      `SELECT count(*) FROM event e JOIN wall w ON w.id = e.wall_id WHERE w.room_id <> e.room_id`,
      `SELECT count(*) FROM device d JOIN contact c ON c.id = d.contact_id
         WHERE c.property_id IS NOT NULL OR c.deleted_at IS NOT NULL`,
    ];
    for (const query of crossing) expect(count(db, query), query).toBe(0);
    expect(
      count(
        db,
        `SELECT count(*) FROM property p LEFT JOIN photo ph ON ph.id = p.cover_photo_id
           WHERE p.deleted_at IS NULL AND (ph.id IS NULL OR ph.deleted_at IS NOT NULL
             OR ph.property_id <> p.id)`,
      ),
    ).toBe(0);
    expect(db.$client.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('adds change_log entries until the database reaches the minimum size', () => {
    const plain = generate('plain');
    const minimum = plain.generated.databaseBytes + 1024 * 1024;

    const grown = generate('grown', { minimumDatabaseBytes: minimum });

    expect(grown.generated.databaseBytes).toBeGreaterThanOrEqual(minimum);
    expect(grown.generated.counts.change_log).toBeGreaterThan(SMALL_COUNTS.change_log);
    expect(count(grown.db, 'SELECT count(*) FROM change_log')).toBe(
      grown.generated.counts.change_log,
    );
    expect(tableDigests(grown.db.$client)['photo']).toBe(tableDigests(plain.db.$client)['photo']);
  });

  it('defaults to the counts and the minimum size of ADR-0018 §3', () => {
    expect(REFERENCE_COUNTS).toEqual({
      property: 1,
      floor: 4,
      room: 60,
      wall: 300,
      photo: 80_000,
      contact: 500,
      device: 500,
      material: 2_000,
      document: 15_000,
      reminder: 1_000,
      event: 10_000,
      event_photo: 30_000,
      event_material: 5_000,
      event_document: 10_000,
      change_log: 300_000,
    });
    // 95,000 of the 100,000 entries of ADR-0012 §1 are files.
    expect(REFERENCE_COUNTS.photo + REFERENCE_COUNTS.document).toBe(95_000);
    expect(REFERENCE_MINIMUM_DATABASE_BYTES).toBe(268_435_456);
  });

  it('takes the reference count for every table it is not given', () => {
    const { contact: _contact, ...withoutContact } = SMALL_COUNTS;

    const { db, generated } = generate('defaults', { counts: withoutContact });

    expect(generated.counts.contact).toBe(REFERENCE_COUNTS.contact);
    expect(count(db, 'SELECT count(*) FROM contact')).toBe(REFERENCE_COUNTS.contact);
  });

  it.each<[string, Partial<MeasurementCounts>, string]>([
    ['a negative count', { photo: -1 }, 'the count of photo must be a non-negative safe integer'],
    ['a fraction', { room: 1.5 }, 'the count of room must be a non-negative safe integer'],
    ['a child without its parent', { wall: 0 }, 'photo needs at least one wall'],
    ['more reminders than documents', { reminder: 41 }, 'reminder may not outnumber document'],
    [
      'links beyond the rows of a Property',
      { event_photo: 2_000 },
      'event_photo: an event would link one photo twice',
    ],
  ])('refuses %s before it writes anything', (_case, counts, message) => {
    const { db, filesDir } = freshInstall('refused');

    expect(() =>
      generateMeasurementData(db.$client, {
        counts: { ...SMALL_COUNTS, ...counts },
        filesDir,
        minimumDatabaseBytes: 0,
      }),
    ).toThrow(message);
    expect(count(db, 'SELECT count(*) FROM property')).toBe(0);
    expect(existsSync(filesDir)).toBe(false);
  });

  it('refuses to grow a data set without rows, which change_log entries could not name', () => {
    const zero = Object.fromEntries(MEASUREMENT_TABLES.map((table) => [table, 0]));

    expect(() => generate('empty', { counts: zero, minimumDatabaseBytes: 1024 * 1024 })).toThrow(
      'the database can only grow to its minimum size with a property',
    );
  });

  it('generates an empty data set for zero counts', () => {
    const zero = Object.fromEntries(MEASUREMENT_TABLES.map((table) => [table, 0]));

    const { db, generated } = generate('zero', { counts: zero });

    expect(generated.files).toBe(0);
    expect(count(db, 'SELECT count(*) FROM property')).toBe(0);
    expect(count(db, 'SELECT count(*) FROM device_local')).toBe(2);
  });
});

describe('createSeededRandom', () => {
  it('repeats its sequence for the same seed and stays in range', () => {
    const first = createSeededRandom(42);
    const second = createSeededRandom(42);
    const values = Array.from({ length: 1000 }, () => first.next());

    expect(Array.from({ length: 1000 }, () => second.next())).toEqual(values);
    expect(values.every((value) => value >= 0 && value < 1)).toBe(true);
    expect(new Set(values).size).toBeGreaterThan(990);
  });

  it('picks words, days and bytes from its own sequence only', () => {
    const random = createSeededRandom(3);

    expect(random.words(2, 2).split(' ')).toHaveLength(2);
    expect(random.day()).toMatch(/^20(1[5-9]|2[0-6])-\d{2}-\d{2}$/);
    const bytes = new Uint8Array(8);
    expect(random.fill(bytes)).toBe(bytes);
    expect(random.int(1)).toBe(0);
    expect(random.chance(0)).toBe(false);
  });
});
