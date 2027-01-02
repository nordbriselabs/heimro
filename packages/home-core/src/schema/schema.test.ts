import { eq, getTableName, sql } from 'drizzle-orm';
import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { isFilePathColumnName } from '../backup/path-rule';
import type { Floor, Property, Room, Wall } from '../entities';
import { ANNOTATION_KINDS, UTILITY_TYPES } from '../entities/annotation';
import { CONTACT_TRADES } from '../entities/contact';
import { DOCUMENT_FILE_TYPES, DOCUMENT_KINDS } from '../entities/document';
import { EVENT_KINDS } from '../entities/event';
import { MATERIAL_CATEGORIES } from '../entities/material';
import { MEASUREMENT_REFERENCES } from '../entities/measurement';
import { CURRENCIES } from '../entities/money';
import { BUILDING_STAGES, PHOTO_STAGES, type Photo, type PhotoStage } from '../entities/photo';
import { runMigrations } from '../migrations/runner';
import {
  CHANGE_OPERATIONS,
  SYNCED_ENTITIES,
  type ChangeOperation,
  type Clock,
  type SyncedEntity,
  type SyncFields,
} from '../sync';
import type { SyncedRow } from '../store/synced-tables';
import { openInMemoryDatabase, type InMemoryDatabase } from '../testing/in-memory-database';
import * as schema from './index';
import {
  annotation,
  calibration,
  changeLog,
  contact,
  device,
  deviceLocal,
  document,
  event,
  eventDocument,
  eventMaterial,
  eventPhoto,
  floor,
  material,
  measurement,
  photo,
  photoAlignment,
  property,
  reminder,
  room,
  setting,
  wall,
} from './index';

// Merged migrations are permanent (ADR-0011): these tests pin what they store. The drawing tables
// of migration 0001 have their own behaviour tests in `drawing.test.ts`, the record tables of
// migration 0002 in `records.test.ts`, and the tables of migration 0003 in `timeline.test.ts`,
// `setting.test.ts` and `upgrade-0003.test.ts`. Synthetic data only.

const NOW = Date.parse('2026-11-23T10:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };

const ENTITY_TABLES: readonly SQLiteTable[] = [
  property,
  floor,
  room,
  wall,
  photo,
  annotation,
  measurement,
  calibration,
  photoAlignment,
  material,
  device,
  document,
  reminder,
  contact,
  event,
  eventPhoto,
  eventMaterial,
  eventDocument,
  setting,
];
const ALL_TABLES: readonly SQLiteTable[] = Object.values(schema);
const SNAKE_CASE = /^[a-z][a-z0-9_]*$/;

let db: InMemoryDatabase;

beforeEach(() => {
  db = openInMemoryDatabase();
  runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' } });
});

afterEach(() => {
  db.$client.close();
});

/** The sync fields of an active row, with its trash group marker (ADR-0026): NULL while active. */
const syncFields = (id: string) => ({
  id,
  createdAt: NOW,
  updatedAt: NOW,
  deletedAt: null,
  trashGroupId: null,
});

/** Inserts property → floor → room → wall with the given suffix and returns their ids. */
function insertWallChain(suffix = '1') {
  const ids = {
    propertyId: `property-${suffix}`,
    floorId: `floor-${suffix}`,
    roomId: `room-${suffix}`,
    wallId: `wall-${suffix}`,
  };
  db.insert(property)
    .values({ ...syncFields(ids.propertyId), name: 'Haus', address: null, coverPhotoId: null })
    .run();
  db.insert(floor)
    .values({ ...syncFields(ids.floorId), propertyId: ids.propertyId, name: 'EG', sortOrder: 0 })
    .run();
  db.insert(room)
    .values({ ...syncFields(ids.roomId), floorId: ids.floorId, name: 'Küche', sortOrder: 0 })
    .run();
  db.insert(wall)
    .values({ ...syncFields(ids.wallId), roomId: ids.roomId, name: 'Nordwand' })
    .run();
  return ids;
}

function photoRow(id: string, propertyId: string) {
  return {
    ...syncFields(id),
    propertyId,
    filePath: `photos/${id}.jpg`,
    widthPx: 4000,
    heightPx: 3000,
    stage: 'shell' as const,
    takenAt: NOW,
  };
}

/** SQLite's own list of foreign keys of `table`, as `column → table.column (actions)`. */
function databaseForeignKeys(table: string): string[] {
  const rows = db.all<{
    from: string;
    table: string;
    to: string;
    on_update: string;
    on_delete: string;
  }>(sql`SELECT * FROM pragma_foreign_key_list(${table})`);
  return rows.map(
    (row) => `${row.from} → ${row.table}.${row.to} (${row.on_update}, ${row.on_delete})`,
  );
}

describe('stored schema', () => {
  // The whole stored schema, reviewed as a diff whenever a migration changes it. `.txt`, because
  // the guard treats every `.sql` in home-core as a migration and Prettier rewrites `.json`.
  it('matches the checked-in dump of sqlite_schema', async () => {
    const rows = db.all<{ type: string; name: string; tbl_name: string; sql: string | null }>(
      sql`SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name`,
    );
    const dump = rows
      .map((row) => `-- ${row.type} ${row.name} on ${row.tbl_name}\n${row.sql ?? '(no sql)'}\n`)
      .join('\n');

    await expect(dump).toMatchFileSnapshot('./sqlite-schema.snapshot.txt');
  });

  it('has no CHECK constraint (ADR-0011, point 10; #31)', () => {
    const rows = db.all<{ sql: string | null }>(sql`SELECT sql FROM sqlite_schema`);

    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.sql ?? '').not.toMatch(/\bCHECK\b/i);
  });

  it('creates every table of the schema module', () => {
    const rows = db.all<{ name: string }>(
      sql`SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
    );

    expect(rows.map(({ name }) => name)).toEqual(
      [...ALL_TABLES.map((table) => getTableName(table)), 'schema_migration'].sort(),
    );
  });

  it('names every table and column in snake_case', () => {
    for (const table of ALL_TABLES) {
      const config = getTableConfig(table);
      expect(config.name).toMatch(SNAKE_CASE);
      for (const column of config.columns) expect(column.name).toMatch(SNAKE_CASE);
    }
  });

  it('gives every entity table the sync fields of ADR-0004 in ADR-0007 types, then the trash group marker of ADR-0026', () => {
    for (const table of ENTITY_TABLES) {
      const columns = getTableConfig(table).columns.map((column) => ({
        name: column.name,
        type: column.getSQLType(),
        notNull: column.notNull,
        primary: column.primary,
        hasDefault: column.hasDefault,
      }));
      const column = (name: string, type: string, notNull: boolean) => ({
        name,
        type,
        notNull,
        primary: false,
        hasDefault: false,
      });

      expect(columns[0]).toEqual({
        name: 'id',
        type: 'text',
        notNull: true,
        primary: true,
        hasDefault: false,
      });
      expect(columns.slice(-4)).toEqual([
        column('created_at', 'integer', true),
        column('updated_at', 'integer', true),
        column('deleted_at', 'integer', false),
        column('trash_group_id', 'text', false),
      ]);
    }
  });

  it('stores every foreign key of the schema with NO ACTION on update and delete', () => {
    for (const table of ALL_TABLES) {
      const config = getTableConfig(table);
      const expected = config.foreignKeys.map((foreignKey) => {
        const reference = foreignKey.reference();
        const [column] = reference.columns;
        const [foreignColumn] = reference.foreignColumns;
        return `${column?.name} → ${getTableName(reference.foreignTable)}.${foreignColumn?.name} (NO ACTION, NO ACTION)`;
      });

      expect(databaseForeignKeys(config.name).sort()).toEqual(expected.sort());
    }
  });

  // Only indexes without a WHERE count: a partial index cannot serve the foreign key lookup
  // SQLite makes when a referenced row is deleted, which has no `deleted_at` condition.
  it('indexes every foreign key column as the first column of a non-partial index', () => {
    for (const table of ALL_TABLES) {
      const config = getTableConfig(table);
      const leadingColumns = new Set(
        config.indexes
          .filter((index) => index.config.where === undefined)
          .map((index) => {
            const [first] = index.config.columns;
            return first !== undefined && 'name' in first ? first.name : undefined;
          }),
      );

      for (const foreignKey of config.foreignKeys) {
        const [column] = foreignKey.reference().columns;
        expect(leadingColumns, `${config.name}.${column?.name}`).toContain(column?.name);
      }
    }
  });

  it('indexes updated_at in every entity table', () => {
    for (const table of ENTITY_TABLES) {
      const config = getTableConfig(table);
      const indexed = config.indexes.map((index) =>
        index.config.columns.map((column) => ('name' in column ? column.name : '')),
      );
      expect(indexed).toContainEqual(['updated_at']);
    }
  });

  // Backups, the purge and the orphan cleanup find stored files by column name alone, and the write
  // helpers find the file path columns they check the same way (ADR-0012 §1,
  // `isFilePathColumnName`). A path column under another name, such as `label_path` or
  // `Label_Path`, would silently drop out of all four, so every column whose name mentions a path,
  // in any case, must follow the naming rule.
  it('has exactly photo.file_path and document.file_path as file path columns', () => {
    const columns = storedColumns();
    const fileColumns = columns.filter((column) => isFilePathColumnName(column.name));
    const otherPathColumns = columns.filter(
      (column) => PATH_HINT.test(column.name) && !isFilePathColumnName(column.name),
    );

    expect(fileColumns).toEqual([
      { table: 'document', name: 'file_path', type: 'TEXT', notNull: 1 },
      { table: 'photo', name: 'file_path', type: 'TEXT', notNull: 1 },
    ]);
    expect(otherPathColumns).toEqual([]);
  });

  // A column that refers to a file under another name (`photo_uri`, `pdf_url`, `file_name`) would
  // hold a reference the naming rule misses: no path rule on write, no file in the backup. So a
  // stored name with such a hint, in any case, fails unless `NOT_A_FILE_REFERENCE` lists it.
  it('has no other column whose name hints at a file: uri, url or file_', () => {
    const hinted = storedColumns()
      .filter(
        (column) => FILE_REFERENCE_HINT.test(column.name) && !isFilePathColumnName(column.name),
      )
      .map(({ table, name }) => `${table}.${name}`);

    expect(hinted).toEqual([...NOT_A_FILE_REFERENCE]);
  });

  // The helpers check a file path only when a row or patch carries it, and `checkComplete` lets
  // an insert leave out a column with a default. So a default in SQL, or in Drizzle (`default`,
  // `$defaultFn`, `$onUpdateFn`), would be stored without the path rule check.
  it('gives no file path column a default, neither in SQL nor in Drizzle', () => {
    const stored = storedDefaults();
    const storedFilePathColumns = stored.filter((column) => isFilePathColumnName(column.name));
    const drizzleFilePathColumns = ALL_TABLES.flatMap((table) =>
      getTableConfig(table).columns.filter((column) => isFilePathColumnName(column.name)),
    );

    // The query sees a default where there is one.
    expect(stored).toContainEqual({ table: 'document', name: 'currency', defaultValue: "'EUR'" });
    expect(storedFilePathColumns.length).toBeGreaterThan(0);
    for (const column of storedFilePathColumns) {
      expect(column, `${column.table}.${column.name}`).toMatchObject({ defaultValue: null });
    }
    expect(drizzleFilePathColumns.length).toBeGreaterThan(0);
    for (const column of drizzleFilePathColumns) {
      const { hasDefault, default: value, defaultFn, onUpdateFn } = column;
      expect({ hasDefault, value, defaultFn, onUpdateFn }, column.name).toEqual({
        hasDefault: false,
        value: undefined,
        defaultFn: undefined,
        onUpdateFn: undefined,
      });
    }
  });
});

/** A hint, in any case, that a column name mentions a path. */
const PATH_HINT = /path/i;

/** A hint, in any case, that a column name refers to a file under a name other than a path. */
const FILE_REFERENCE_HINT = /uri|url|file_/i;

/**
 * Stored columns whose name has a `FILE_REFERENCE_HINT` but that refer to no file, each with its
 * reason. A new entry needs one too; never widen the hint's exceptions instead.
 */
const NOT_A_FILE_REFERENCE: readonly string[] = [
  // The kind of a document's file (`DOCUMENT_FILE_TYPES`: `image` or `pdf`), an enum next to
  // `document.file_path`, not a reference to a file.
  'document.file_type',
];

/** One column of the stored schema with its default, as `pragma_table_info` reports them. */
interface StoredDefault {
  readonly table: string;
  readonly name: string;
  /** The SQL text of the default, e.g. `'EUR'`; null for a column without one. */
  readonly defaultValue: string | null;
}

/** The default of every column of every table in the stored schema. */
function storedDefaults(): StoredDefault[] {
  return db.all<StoredDefault>(
    sql`SELECT m.name AS "table", c.name AS name, c.dflt_value AS "defaultValue"
      FROM sqlite_schema AS m, pragma_table_info(m.name) AS c
      WHERE m.type = 'table' ORDER BY m.name, c.cid`,
  );
}

/** One column of the stored schema, as `pragma_table_info` reports it. */
interface StoredColumn {
  readonly table: string;
  readonly name: string;
  readonly type: string;
  readonly notNull: number;
}

/** Every column of every table in the stored schema, by table name and column position. */
function storedColumns(): StoredColumn[] {
  return db.all<StoredColumn>(
    sql`SELECT m.name AS "table", c.name AS name, c.type AS type, c."notnull" AS "notNull"
      FROM sqlite_schema AS m, pragma_table_info(m.name) AS c
      WHERE m.type = 'table' ORDER BY m.name, c.cid`,
  );
}

// Stored enum values are permanent (ADR-0011, point 10): only ever added, never renamed, removed
// or reordered in meaning.
describe('stored enum values', () => {
  it('keeps the change_log operations', () => {
    expect(CHANGE_OPERATIONS).toEqual(['insert', 'update', 'delete', 'purge']);
  });

  it('keeps the photo stages', () => {
    // `label` was added with migration 0008 (ADR-0062 §1); it is no building stage.
    expect(PHOTO_STAGES).toEqual(['shell', 'before_plaster', 'finished', 'label']);
    expect(BUILDING_STAGES).toEqual(['shell', 'before_plaster', 'finished']);
  });

  it('keeps the annotation kinds', () => {
    expect(ANNOTATION_KINDS).toEqual(['line', 'polyline', 'point']);
  });

  it('keeps the utility types', () => {
    expect(UTILITY_TYPES).toEqual([
      'power',
      'water_cold',
      'water_hot',
      'heating',
      'sewage',
      'network',
      'gas',
      'other',
    ]);
  });

  it('keeps the measurement references', () => {
    expect(MEASUREMENT_REFERENCES).toEqual(['floor', 'ceiling', 'left', 'right']);
  });

  it('keeps the material categories', () => {
    expect(MATERIAL_CATEGORIES).toEqual([
      'paint',
      'tile',
      'flooring',
      'wallpaper',
      'other',
      // Added with migration 0008 (ADR-0062 §1), after the values of 0002.
      'grout_sealant',
      'plaster',
      'wood_finish',
    ]);
  });

  it('keeps the contact trades', () => {
    expect(CONTACT_TRADES).toEqual([
      'electrical',
      'plumbing',
      'heating',
      'painting',
      'tiling',
      'flooring',
      'carpentry',
      'roofing',
      'other',
      // Added with migration 0007 (#468), after the values of 0002.
      'chimney_sweep',
      'drywall_masonry',
      'windows',
    ]);
  });

  it('keeps the document file types', () => {
    expect(DOCUMENT_FILE_TYPES).toEqual(['image', 'pdf']);
  });

  it('keeps the document kinds', () => {
    expect(DOCUMENT_KINDS).toEqual(['quote', 'contract', 'invoice', 'manual', 'other']);
  });

  it('keeps the currencies', () => {
    expect(CURRENCIES).toEqual(['EUR']);
  });

  it('keeps the event kinds', () => {
    expect(EVENT_KINDS).toEqual([
      'renovation',
      'repair',
      'maintenance',
      'installation',
      'construction_phase',
      'other',
    ]);
  });

  it('keeps the synced entities', () => {
    expect(SYNCED_ENTITIES).toEqual([
      'property',
      'floor',
      'room',
      'wall',
      'photo',
      'annotation',
      'measurement',
      'calibration',
      'photo_alignment',
      'material',
      'device',
      'document',
      'reminder',
      'contact',
      'event',
      'event_photo',
      'event_material',
      'event_document',
      'setting',
    ]);
  });

  it.each([
    ['CHANGE_OPERATIONS', CHANGE_OPERATIONS],
    ['PHOTO_STAGES', PHOTO_STAGES],
    ['BUILDING_STAGES', BUILDING_STAGES],
    ['ANNOTATION_KINDS', ANNOTATION_KINDS],
    ['UTILITY_TYPES', UTILITY_TYPES],
    ['MEASUREMENT_REFERENCES', MEASUREMENT_REFERENCES],
    ['MATERIAL_CATEGORIES', MATERIAL_CATEGORIES],
    ['CONTACT_TRADES', CONTACT_TRADES],
    ['DOCUMENT_FILE_TYPES', DOCUMENT_FILE_TYPES],
    ['DOCUMENT_KINDS', DOCUMENT_KINDS],
    ['EVENT_KINDS', EVENT_KINDS],
    ['SYNCED_ENTITIES', SYNCED_ENTITIES],
  ] as const)('freezes %s, so no caller can change it', (_name, values) => {
    const before = [...values];

    expect(Object.isFrozen(values)).toBe(true);
    expect(() => Reflect.apply(Array.prototype.push, values, ['added'])).toThrow(TypeError);
    expect(() => Reflect.apply(Array.prototype.sort, values, [])).toThrow(TypeError);
    expect(values).toEqual(before);
  });

  // A list of one value has no order to change, so `sort` writes nothing and cannot fail; the
  // test overwrites the value instead.
  it('freezes CURRENCIES, so no caller can change it', () => {
    expect(Object.isFrozen(CURRENCIES)).toBe(true);
    expect(() => Reflect.apply(Array.prototype.push, CURRENCIES, ['USD'])).toThrow(TypeError);
    expect(() => Reflect.apply(Array.prototype.fill, CURRENCIES, ['USD'])).toThrow(TypeError);
    expect(CURRENCIES).toEqual(['EUR']);
  });

  // A new synced table must append its name, or its changes could not be logged. A table counts
  // as synced by its columns, not by a list of exceptions, so a future table without sync fields
  // (like `change_log` and `device_local`) needs no change here.
  it('lists every table with sync fields as a synced entity, and no other', () => {
    const synced = ALL_TABLES.filter(hasSyncFields).map((table) => getTableName(table));

    expect(synced).not.toContain(getTableName(changeLog));
    expect(synced).not.toContain(getTableName(deviceLocal));
    expect([...SYNCED_ENTITIES].sort()).toEqual(synced.sort());
    expect(ENTITY_TABLES.map((table) => getTableName(table))).toEqual([...SYNCED_ENTITIES]);
  });
});

/** The columns every table with `SyncFields` has, as in the DDL. */
const SYNC_FIELD_COLUMNS: readonly string[] = ['id', 'created_at', 'updated_at', 'deleted_at'];

function hasSyncFields(table: SQLiteTable): boolean {
  const columns = new Set(getTableConfig(table).columns.map((column) => column.name));
  return SYNC_FIELD_COLUMNS.every((name) => columns.has(name));
}

describe('migration 0000: foreign keys', () => {
  it('stores a whole property → floor → room → wall → photo chain', () => {
    const ids = insertWallChain();
    db.insert(photo)
      .values({ ...photoRow('photo-1', ids.propertyId), roomId: ids.roomId, wallId: ids.wallId })
      .run();

    expect(db.select().from(photo).all()).toEqual([
      {
        ...photoRow('photo-1', ids.propertyId),
        roomId: ids.roomId,
        wallId: ids.wallId,
        note: null,
      },
    ]);
  });

  it('rejects a floor, room, wall or photo whose parent does not exist', () => {
    insertWallChain();
    const missing = 'missing-parent';
    const orphans = [
      () =>
        db
          .insert(floor)
          .values({ ...syncFields('floor-x'), propertyId: missing, name: 'OG', sortOrder: 1 })
          .run(),
      () =>
        db
          .insert(room)
          .values({ ...syncFields('room-x'), floorId: missing, name: 'Bad', sortOrder: 1 })
          .run(),
      () =>
        db
          .insert(wall)
          .values({ ...syncFields('wall-x'), roomId: missing, name: 'Südwand' })
          .run(),
      () => db.insert(photo).values(photoRow('photo-x', missing)).run(),
      () =>
        db
          .insert(photo)
          .values({ ...photoRow('photo-y', 'property-1'), roomId: missing })
          .run(),
      () =>
        db
          .insert(photo)
          .values({ ...photoRow('photo-z', 'property-1'), wallId: missing })
          .run(),
    ];

    for (const insertOrphan of orphans) {
      expect(insertOrphan).toThrow(/FOREIGN KEY constraint failed/);
    }
    expect(db.select().from(photo).all()).toEqual([]);
  });

  it('sets a cover photo of the same property, which forms the property ↔ photo cycle', () => {
    const { propertyId } = insertWallChain();
    db.insert(photo).values(photoRow('photo-1', propertyId)).run();

    db.update(property).set({ coverPhotoId: 'photo-1' }).where(eq(property.id, propertyId)).run();

    expect(db.select({ cover: property.coverPhotoId }).from(property).all()).toEqual([
      { cover: 'photo-1' },
    ]);
    expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
  });

  it('rejects a cover photo that does not exist', () => {
    const { propertyId } = insertWallChain();

    expect(() =>
      db.update(property).set({ coverPhotoId: 'missing' }).where(eq(property.id, propertyId)).run(),
    ).toThrow(/FOREIGN KEY constraint failed/);
  });

  // NO ACTION: the database never deletes or nulls a row on its own; a purge that forgets to
  // clear the cover first fails instead of leaving a dangling reference.
  it('refuses to hard-delete a photo that is still a cover, and keeps both rows', () => {
    const { propertyId } = insertWallChain();
    db.insert(photo).values(photoRow('photo-1', propertyId)).run();
    db.update(property).set({ coverPhotoId: 'photo-1' }).where(eq(property.id, propertyId)).run();

    expect(() => db.delete(photo).where(eq(photo.id, 'photo-1')).run()).toThrow(
      /FOREIGN KEY constraint failed/,
    );
    expect(db.select({ id: photo.id }).from(photo).all()).toEqual([{ id: 'photo-1' }]);
  });

  it('refuses to hard-delete a parent that still has children', () => {
    const { floorId } = insertWallChain();

    expect(() => db.delete(floor).where(eq(floor.id, floorId)).run()).toThrow(
      /FOREIGN KEY constraint failed/,
    );
    expect(db.select({ id: room.id }).from(room).all()).toEqual([{ id: 'room-1' }]);
  });
});

describe('migration 0000: change_log', () => {
  const entry = {
    entity: 'property' as const,
    entityId: 'property-1',
    op: 'insert' as const,
    changedAt: NOW,
    deviceId: 'device-1',
  };

  it('numbers entries sequentially and fills the optional fields with NULL', () => {
    db.insert(changeLog).values(entry).run();
    db.insert(changeLog)
      .values({ ...entry, op: 'update', changedFields: '["name"]' })
      .run();

    expect(db.select().from(changeLog).all()).toEqual([
      { ...entry, id: 1, changedFields: null, syncedAt: null },
      { ...entry, id: 2, op: 'update', changedFields: '["name"]', syncedAt: null },
    ]);
  });

  // AUTOINCREMENT: after the 90-day truncation has emptied the log, ids go on instead of
  // restarting at 1, so a sync cursor that remembers the last id stays valid.
  it('never reuses an id, even after every entry was deleted', () => {
    db.insert(changeLog).values(entry).run();
    db.insert(changeLog).values(entry).run();
    db.delete(changeLog)
      .where(sql`1 = 1`)
      .run();

    db.insert(changeLog).values(entry).run();

    expect(db.select({ id: changeLog.id }).from(changeLog).all()).toEqual([{ id: 3 }]);
  });

  it('has no foreign key, so a purge entry outlives its row', () => {
    expect(databaseForeignKeys('change_log')).toEqual([]);

    db.insert(changeLog)
      .values({ ...entry, entityId: 'never-existed', op: 'purge' })
      .run();

    expect(db.select({ op: changeLog.op }).from(changeLog).all()).toEqual([{ op: 'purge' }]);
  });
});

describe('migration 0000: device_local', () => {
  it('stores one value per key', () => {
    db.insert(deviceLocal).values({ key: 'device_id', value: 'device-1' }).run();

    expect(() =>
      db.insert(deviceLocal).values({ key: 'device_id', value: 'device-2' }).run(),
    ).toThrow(/UNIQUE constraint failed/);
    expect(db.select().from(deviceLocal).all()).toEqual([{ key: 'device_id', value: 'device-1' }]);
  });

  // Through the driver directly: Drizzle's types do not let a NULL through in the first place.
  it('rejects a NULL value or key', () => {
    const insert = db.$client.prepare('INSERT INTO device_local (key, value) VALUES (?, ?)');

    expect(() => insert.run('device_id', null)).toThrow(
      /NOT NULL constraint failed: device_local.value/,
    );
    expect(() => insert.run(null, 'device-1')).toThrow(
      /NOT NULL constraint failed: device_local.key/,
    );
    expect(db.select().from(deviceLocal).all()).toEqual([]);
  });
});

// Checked by `pnpm typecheck` (tsconfig.test.json), not at runtime: Vitest's expectTypeOf does
// nothing when the test runs.
describe('row types', () => {
  it('match the entity types once the trash group marker is left out', () => {
    expectTypeOf<SyncedRow<'property'>>().toEqualTypeOf<Property>();
    expectTypeOf<SyncedRow<'floor'>>().toEqualTypeOf<Floor>();
    expectTypeOf<SyncedRow<'room'>>().toEqualTypeOf<Room>();
    expectTypeOf<SyncedRow<'wall'>>().toEqualTypeOf<Wall>();
    expectTypeOf<SyncedRow<'photo'>>().toEqualTypeOf<Photo>();
  });

  // ADR-0026, "`home-core` public API": the marker is a stored column, never an entity field.
  it('store the trash group marker as nullable text outside the entity types', () => {
    expectTypeOf<(typeof photo.$inferSelect)['trashGroupId']>().toEqualTypeOf<string | null>();
    expectTypeOf<'trashGroupId'>().not.toExtend<keyof Photo>();
    expectTypeOf<'trashGroupId'>().not.toExtend<keyof SyncFields>();
  });

  it('accept every entity as an insert', () => {
    expectTypeOf<Property>().toExtend<typeof property.$inferInsert>();
    expectTypeOf<Floor>().toExtend<typeof floor.$inferInsert>();
    expectTypeOf<Room>().toExtend<typeof room.$inferInsert>();
    expectTypeOf<Wall>().toExtend<typeof wall.$inferInsert>();
    expectTypeOf<Photo>().toExtend<typeof photo.$inferInsert>();
  });

  it('give photo the sync fields and the enum types', () => {
    expectTypeOf<Pick<typeof photo.$inferSelect, keyof SyncFields>>().toEqualTypeOf<SyncFields>();
    expectTypeOf<(typeof photo.$inferSelect)['stage']>().toEqualTypeOf<PhotoStage>();
    expectTypeOf<(typeof changeLog.$inferSelect)['op']>().toEqualTypeOf<ChangeOperation>();
    expectTypeOf<(typeof changeLog.$inferSelect)['entity']>().toEqualTypeOf<SyncedEntity>();
  });
});
