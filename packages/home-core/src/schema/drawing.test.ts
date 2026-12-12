import { asc, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { DatabaseError } from '../database/errors';
import type { AnnotationKind, UtilityType } from '../entities/annotation';
import type { MeasurementReference } from '../entities/measurement';
import { runMigrations } from '../migrations/runner';
import type { Clock, SyncFields } from '../sync';
import { openInMemoryDatabase, type InMemoryDatabase } from '../testing/in-memory-database';
import { fillVersionZero, VERSION_0_TABLES } from '../testing/upgrade-fixtures';
import {
  annotation,
  calibration,
  floor,
  measurement,
  photo,
  photoAlignment,
  property,
  room,
  wall,
} from './index';

// Migration 0001 (`drawing_schema`) is permanent once merged (ADR-0011). These tests pin how its
// tables behave, and that upgrading a filled version-0 database keeps every row. The seed goes
// through raw SQL (`src/testing/upgrade-fixtures.ts`), and every upgrade run passes its
// `targetVersion`, so this file keeps testing exactly 0001 when later migrations come. Synthetic
// data only.

const NOW = Date.parse('2026-11-23T10:00:00.000Z');
const LATER = NOW + 60_000;
const clock: Clock = { now: () => new Date(NOW) };
const noCopy = { clock, copyBeforeMigrating: { kind: 'none' } } as const;

/** The tables migration 0001 adds. */
const DRAWING_TABLES = ['annotation', 'measurement', 'calibration', 'photo_alignment'] as const;

/** The sync fields of an active row, with its trash group marker (ADR-0026): NULL while active. */
const syncFields = (id: string) => ({
  id,
  createdAt: NOW,
  updatedAt: NOW,
  deletedAt: null,
  trashGroupId: null,
});

let db: InMemoryDatabase;

afterEach(() => {
  db.$client.close();
});

/** Inserts property → floor → room → wall and two photos of that wall. */
function insertTwoWallPhotos(): void {
  db.insert(property)
    .values({ ...syncFields('property-1'), name: 'Haus' })
    .run();
  db.insert(floor)
    .values({ ...syncFields('floor-1'), propertyId: 'property-1', name: 'EG', sortOrder: 0 })
    .run();
  db.insert(room)
    .values({ ...syncFields('room-1'), floorId: 'floor-1', name: 'Küche', sortOrder: 0 })
    .run();
  db.insert(wall)
    .values({ ...syncFields('wall-1'), roomId: 'room-1', name: 'Nordwand' })
    .run();
  for (const id of ['photo-1', 'photo-2']) {
    db.insert(photo)
      .values({
        ...syncFields(id),
        propertyId: 'property-1',
        roomId: 'room-1',
        wallId: 'wall-1',
        filePath: `photos/${id}.jpg`,
        widthPx: 4000,
        heightPx: 3000,
        stage: 'shell',
        takenAt: NOW,
      })
      .run();
  }
}

function annotationRow(id: string, photoId = 'photo-1') {
  return {
    ...syncFields(id),
    photoId,
    kind: 'line' as const,
    utilityType: 'power' as const,
    points: '[{"x":0.1,"y":0.2},{"x":0.3,"y":0.4}]',
  };
}

function measurementRow(id: string, annotationId = 'annotation-1') {
  return { ...syncFields(id), annotationId, reference: 'floor' as const, distanceCm: 30.5 };
}

function calibrationRow(id: string, photoId = 'photo-1') {
  return {
    ...syncFields(id),
    photoId,
    pointA: '{"x":0.1,"y":0.5}',
    pointB: '{"x":0.9,"y":0.5}',
    realLengthCm: 100,
  };
}

function alignmentRow(id: string, basePhotoId = 'photo-1', overlayPhotoId = 'photo-2') {
  return {
    ...syncFields(id),
    basePhotoId,
    overlayPhotoId,
    transform: '{"tx":1.5,"ty":-2,"scale":1.01,"rotation":0.02}',
    controlPoints: '[{"base":{"x":0.1,"y":0.1},"overlay":{"x":0.11,"y":0.12}}]',
    errorPx: 1.25,
  };
}

function ids(rows: readonly { id: string }[]): string[] {
  return rows.map(({ id }) => id);
}

describe('migration 0001: drawing tables', () => {
  beforeEach(() => {
    db = openInMemoryDatabase();
    runMigrations(db, noCopy);
    insertTwoWallPhotos();
  });

  it('rejects an annotation, measurement, calibration or alignment whose parent does not exist', () => {
    db.insert(annotation).values(annotationRow('annotation-1')).run();
    const missing = 'missing-parent';
    const orphans = [
      () => db.insert(annotation).values(annotationRow('annotation-x', missing)).run(),
      () =>
        db
          .insert(annotation)
          .values({ ...annotationRow('annotation-y'), sourceAnnotationId: missing })
          .run(),
      () => db.insert(measurement).values(measurementRow('measurement-x', missing)).run(),
      () => db.insert(calibration).values(calibrationRow('calibration-x', missing)).run(),
      () => db.insert(photoAlignment).values(alignmentRow('alignment-x', missing)).run(),
      () =>
        db
          .insert(photoAlignment)
          .values(alignmentRow('alignment-y', 'photo-1', missing))
          .run(),
    ];

    for (const insertOrphan of orphans) {
      expect(insertOrphan).toThrow(/FOREIGN KEY constraint failed/);
    }
    expect(ids(db.select().from(annotation).orderBy(asc(annotation.id)).all())).toEqual([
      'annotation-1',
    ]);
    expect(db.select().from(measurement).all()).toEqual([]);
    expect(db.select().from(calibration).all()).toEqual([]);
    expect(db.select().from(photoAlignment).all()).toEqual([]);
  });

  it('stores a transferred annotation that points at its source', () => {
    db.insert(annotation).values(annotationRow('annotation-1')).run();
    db.insert(annotation)
      .values({
        ...annotationRow('annotation-2', 'photo-2'),
        sourceAnnotationId: 'annotation-1',
        isTransferred: true,
      })
      .run();

    expect(
      db
        .select({ source: annotation.sourceAnnotationId, transferred: annotation.isTransferred })
        .from(annotation)
        .where(eq(annotation.id, 'annotation-2'))
        .all(),
    ).toEqual([{ source: 'annotation-1', transferred: true }]);
    expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
  });

  // NO ACTION: the database never deletes or nulls a row on its own; a purge that forgets a
  // child or a transferred copy fails instead of leaving a dangling reference.
  it('refuses to hard-delete a photo that still has an annotation, and keeps both rows', () => {
    db.insert(annotation).values(annotationRow('annotation-1')).run();

    expect(() => db.delete(photo).where(eq(photo.id, 'photo-1')).run()).toThrow(
      /FOREIGN KEY constraint failed/,
    );
    expect(ids(db.select().from(photo).orderBy(asc(photo.id)).all())).toEqual([
      'photo-1',
      'photo-2',
    ]);
    expect(ids(db.select().from(annotation).orderBy(asc(annotation.id)).all())).toEqual([
      'annotation-1',
    ]);
  });

  it('refuses to hard-delete the source of a transferred annotation, and keeps both rows', () => {
    db.insert(annotation).values(annotationRow('annotation-1')).run();
    db.insert(annotation)
      .values({ ...annotationRow('annotation-2', 'photo-2'), sourceAnnotationId: 'annotation-1' })
      .run();

    expect(() => db.delete(annotation).where(eq(annotation.id, 'annotation-1')).run()).toThrow(
      /FOREIGN KEY constraint failed/,
    );
    expect(ids(db.select().from(annotation).orderBy(asc(annotation.id)).all())).toEqual([
      'annotation-1',
      'annotation-2',
    ]);
  });

  it('allows one active calibration per photo, and a new one once the old one is trashed', () => {
    db.insert(calibration).values(calibrationRow('calibration-1')).run();

    expect(() => db.insert(calibration).values(calibrationRow('calibration-2')).run()).toThrow(
      /UNIQUE constraint failed/,
    );

    db.update(calibration)
      .set({ deletedAt: LATER, updatedAt: LATER })
      .where(eq(calibration.id, 'calibration-1'))
      .run();
    db.insert(calibration).values(calibrationRow('calibration-2')).run();
    db.insert(calibration).values(calibrationRow('calibration-3', 'photo-2')).run();

    expect(ids(db.select().from(calibration).orderBy(asc(calibration.id)).all())).toEqual([
      'calibration-1',
      'calibration-2',
      'calibration-3',
    ]);
  });

  it('allows one active alignment per ordered photo pair, and the reverse pair', () => {
    db.insert(photoAlignment).values(alignmentRow('alignment-1')).run();

    expect(() => db.insert(photoAlignment).values(alignmentRow('alignment-2')).run()).toThrow(
      /UNIQUE constraint failed/,
    );

    db.insert(photoAlignment)
      .values(alignmentRow('alignment-3', 'photo-2', 'photo-1'))
      .run();
    db.update(photoAlignment)
      .set({ deletedAt: LATER, updatedAt: LATER })
      .where(eq(photoAlignment.id, 'alignment-1'))
      .run();
    db.insert(photoAlignment).values(alignmentRow('alignment-2')).run();

    expect(ids(db.select().from(photoAlignment).orderBy(asc(photoAlignment.id)).all())).toEqual([
      'alignment-1',
      'alignment-2',
      'alignment-3',
    ]);
  });

  it('stores an omitted boolean as the integer 0 and reads it as false', () => {
    db.insert(annotation).values(annotationRow('annotation-1')).run();
    db.insert(measurement).values(measurementRow('measurement-1')).run();

    expect(db.select({ value: annotation.isTransferred }).from(annotation).all()).toEqual([
      { value: false },
    ]);
    expect(db.select({ value: measurement.isEstimated }).from(measurement).all()).toEqual([
      { value: false },
    ]);
    expect(
      db.all(sql`SELECT typeof(is_transferred) AS type, is_transferred AS value FROM annotation`),
    ).toEqual([{ type: 'integer', value: 0 }]);
    expect(
      db.all(sql`SELECT typeof(is_estimated) AS type, is_estimated AS value FROM measurement`),
    ).toEqual([{ type: 'integer', value: 0 }]);
  });

  it('stores true as the integer 1', () => {
    db.insert(annotation).values(annotationRow('annotation-1')).run();
    db.insert(measurement)
      .values({ ...measurementRow('measurement-1'), isEstimated: true })
      .run();

    expect(db.select({ value: measurement.isEstimated }).from(measurement).all()).toEqual([
      { value: true },
    ]);
    expect(db.all(sql`SELECT is_estimated AS value FROM measurement`)).toEqual([{ value: 1 }]);
  });

  // REAL affinity: an integer literal is stored as a real, so ADR-0012 R6 can expect `real`.
  it('stores whole-number measures as REAL', () => {
    db.insert(annotation).values(annotationRow('annotation-1')).run();
    db.run(sql`INSERT INTO measurement (id, annotation_id, reference, distance_cm, created_at, updated_at)
      VALUES ('measurement-1', 'annotation-1', 'left', 120, ${NOW}, ${NOW})`);
    db.run(sql`INSERT INTO calibration (id, photo_id, point_a, point_b, real_length_cm, created_at, updated_at)
      VALUES ('calibration-1', 'photo-1', '{}', '{}', 100, ${NOW}, ${NOW})`);
    db.run(sql`INSERT INTO photo_alignment (id, base_photo_id, overlay_photo_id, transform, control_points, error_px, created_at, updated_at)
      VALUES ('alignment-1', 'photo-1', 'photo-2', '{}', '[]', 2, ${NOW}, ${NOW})`);

    expect(
      db.all(sql`SELECT typeof(distance_cm) AS type, distance_cm AS value FROM measurement`),
    ).toEqual([{ type: 'real', value: 120 }]);
    expect(
      db.all(sql`SELECT typeof(real_length_cm) AS type, real_length_cm AS value FROM calibration`),
    ).toEqual([{ type: 'real', value: 100 }]);
    expect(
      db.all(sql`SELECT typeof(error_px) AS type, error_px AS value FROM photo_alignment`),
    ).toEqual([{ type: 'real', value: 2 }]);
  });

  it('reads every row back field for field, JSON text unchanged', () => {
    db.insert(annotation)
      .values({ ...annotationRow('annotation-1'), label: 'Steckdose', note: 'hinter dem Regal' })
      .run();
    db.insert(measurement).values(measurementRow('measurement-1')).run();
    db.insert(calibration).values(calibrationRow('calibration-1')).run();
    db.insert(photoAlignment).values(alignmentRow('alignment-1')).run();

    expect(db.select().from(annotation).all()).toEqual([
      {
        ...annotationRow('annotation-1'),
        label: 'Steckdose',
        note: 'hinter dem Regal',
        sourceAnnotationId: null,
        isTransferred: false,
      },
    ]);
    expect(db.select().from(measurement).all()).toEqual([
      { ...measurementRow('measurement-1'), isEstimated: false },
    ]);
    expect(db.select().from(calibration).all()).toEqual([calibrationRow('calibration-1')]);
    expect(db.select().from(photoAlignment).all()).toEqual([alignmentRow('alignment-1')]);
  });
});

/**
 * The SQLite storage type (`typeof`) of every column of every row of `table`, in rowid order. A
 * value can compare equal after reading while its storage type changed (`1` vs `1.0`); ADR-0012
 * R6 checks storage types, so the upgrade must keep them.
 */
function storageTypes(table: (typeof VERSION_0_TABLES)[number]): unknown[] {
  const client = db.$client;
  const columns = client
    .prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
    .all(table)
    .map((row) => (row as { name: string }).name);
  const selectList = columns.map((column) => `typeof("${column}") AS "${column}"`).join(', ');
  return client.prepare(`SELECT ${selectList} FROM ${table} ORDER BY rowid`).all();
}

/**
 * Every row of every version-0 table with the storage type of each value, plus the schema objects
 * of version 0, for comparison.
 */
function versionZeroContents() {
  const client = db.$client;
  const rows = Object.fromEntries(
    VERSION_0_TABLES.map((table) => [
      table,
      client.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
    ]),
  );
  const types = Object.fromEntries(VERSION_0_TABLES.map((table) => [table, storageTypes(table)]));
  const placeholders = VERSION_0_TABLES.map(() => '?').join(', ');
  return {
    rows,
    types,
    history: client.prepare('SELECT * FROM schema_migration WHERE version = 0').all(),
    sequence: client.prepare('SELECT * FROM sqlite_sequence ORDER BY name').all(),
    schema: client
      .prepare(
        `SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE tbl_name IN (${placeholders}) ORDER BY type, name`,
      )
      .all(...VERSION_0_TABLES),
  };
}

function existingDrawingTables(): string[] {
  const placeholders = DRAWING_TABLES.map(() => '?').join(', ');
  return db.$client
    .prepare(
      `SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN (${placeholders}) ORDER BY name`,
    )
    .all(...DRAWING_TABLES)
    .map((row) => (row as { name: string }).name);
}

function schemaVersion(): number | undefined {
  const row = db.$client.prepare('SELECT max(version) AS version FROM schema_migration').get() as
    { version: number | null } | undefined;
  return row?.version ?? undefined;
}

describe('migration 0001 on a filled version-0 database', () => {
  beforeEach(() => {
    db = openInMemoryDatabase();
    runMigrations(db, { ...noCopy, targetVersion: 0 });
    fillVersionZero(db.$client);
  });

  it('adds the four empty drawing tables and leaves every version-0 row unchanged', () => {
    const before = versionZeroContents();
    expect(existingDrawingTables()).toEqual([]);
    // The snapshot holds real storage types, not just the values.
    expect(before.types['wall']).toEqual([
      {
        id: 'text',
        room_id: 'text',
        name: 'text',
        width_cm: 'integer',
        height_cm: 'integer',
        created_at: 'integer',
        updated_at: 'integer',
        deleted_at: 'null',
      },
    ]);

    const run = runMigrations(db, { ...noCopy, targetVersion: 1 });

    expect(run).toMatchObject({ fromVersion: 0, toVersion: 1, appliedVersions: [1] });
    expect(versionZeroContents()).toEqual(before);
    expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
    expect(db.all(sql`PRAGMA integrity_check`)).toEqual([{ integrity_check: 'ok' }]);
    expect(existingDrawingTables()).toEqual([...DRAWING_TABLES].sort());
    for (const table of DRAWING_TABLES) {
      expect(db.$client.prepare(`SELECT count(*) AS count FROM ${table}`).get()).toEqual({
        count: 0,
      });
    }
  });

  // A statement of 0001 fails after earlier ones already ran: the whole migration rolls back.
  it('rolls back to version 0 with every row unchanged when a statement fails', () => {
    db.run(sql`CREATE INDEX photo_alignment_updated_at_idx ON photo (updated_at)`);
    const before = versionZeroContents();

    let caught: unknown;
    try {
      runMigrations(db, { ...noCopy, targetVersion: 1 });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DatabaseError);
    expect((caught as DatabaseError).detail).toMatchObject({
      code: 'migration-failed',
      step: 'statement',
      version: 1,
    });
    expect(schemaVersion()).toBe(0);
    expect(existingDrawingTables()).toEqual([]);
    expect(versionZeroContents()).toEqual(before);
  });
});

// Checked by `pnpm typecheck` (tsconfig.test.json), not at runtime: Vitest's expectTypeOf does
// nothing when the test runs.
describe('drawing row types', () => {
  it('carry the sync fields', () => {
    expectTypeOf<
      Pick<typeof annotation.$inferSelect, keyof SyncFields>
    >().toEqualTypeOf<SyncFields>();
    expectTypeOf<
      Pick<typeof measurement.$inferSelect, keyof SyncFields>
    >().toEqualTypeOf<SyncFields>();
    expectTypeOf<
      Pick<typeof calibration.$inferSelect, keyof SyncFields>
    >().toEqualTypeOf<SyncFields>();
    expectTypeOf<
      Pick<typeof photoAlignment.$inferSelect, keyof SyncFields>
    >().toEqualTypeOf<SyncFields>();
  });

  it('type enums, booleans, measures, JSON and optional columns', () => {
    type AnnotationRow = typeof annotation.$inferSelect;
    type MeasurementRow = typeof measurement.$inferSelect;
    type CalibrationRow = typeof calibration.$inferSelect;
    type AlignmentRow = typeof photoAlignment.$inferSelect;

    expectTypeOf<AnnotationRow['kind']>().toEqualTypeOf<AnnotationKind>();
    expectTypeOf<AnnotationRow['utilityType']>().toEqualTypeOf<UtilityType>();
    expectTypeOf<MeasurementRow['reference']>().toEqualTypeOf<MeasurementReference>();
    expectTypeOf<AnnotationRow['isTransferred']>().toEqualTypeOf<boolean>();
    expectTypeOf<MeasurementRow['isEstimated']>().toEqualTypeOf<boolean>();
    expectTypeOf<MeasurementRow['distanceCm']>().toEqualTypeOf<number>();
    expectTypeOf<CalibrationRow['realLengthCm']>().toEqualTypeOf<number>();
    expectTypeOf<AlignmentRow['errorPx']>().toEqualTypeOf<number>();
    expectTypeOf<AnnotationRow['points']>().toEqualTypeOf<string>();
    expectTypeOf<CalibrationRow['pointA']>().toEqualTypeOf<string>();
    expectTypeOf<CalibrationRow['pointB']>().toEqualTypeOf<string>();
    expectTypeOf<AlignmentRow['transform']>().toEqualTypeOf<string>();
    expectTypeOf<AlignmentRow['controlPoints']>().toEqualTypeOf<string>();
    expectTypeOf<AnnotationRow['sourceAnnotationId']>().toEqualTypeOf<string | null>();
    expectTypeOf<AnnotationRow['label']>().toEqualTypeOf<string | null>();
    expectTypeOf<AnnotationRow['note']>().toEqualTypeOf<string | null>();
  });

  it('make the booleans optional on insert, because they default to 0', () => {
    expectTypeOf<typeof annotation.$inferInsert>()
      .toHaveProperty('isTransferred')
      .toEqualTypeOf<boolean | undefined>();
    expectTypeOf<typeof measurement.$inferInsert>()
      .toHaveProperty('isEstimated')
      .toEqualTypeOf<boolean | undefined>();
    expectTypeOf<Omit<ReturnType<typeof measurementRow>, 'isEstimated'>>().toExtend<
      typeof measurement.$inferInsert
    >();
  });
});
