/**
 * `MeasurementRepository` (#218): typed distances of a marking to the floor, the ceiling or a
 * wall edge. On real SQLite, also on `openExpoLikeDatabase`, which keeps statements active as
 * expo-sqlite does (#127). Synthetic data only; no real photo or file.
 */
import { randomFillSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import type { MeasurementInput, MeasurementPatch } from '../entities/measurement';
import type { PhotoInput } from '../entities/photo';
import { runMigrations } from '../migrations/runner';
import { changeLog } from '../schema/change-log';
import { measurement } from '../schema/drawing';
import { ensureDeviceId } from '../store/device-id';
import type { EntityId } from '../sync';
import { openExpoLikeDatabase, vacuumIntoError } from '../testing/expo-like-database';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  asStoredRow,
  databaseErrorOf,
  failChangeLogInserts,
  NON_STRING_IDS,
  rejectionOf,
  steppingClock,
  TEST_START,
  trashRow,
  valueOf,
  type SteppingClock,
} from '../testing/repository-test-kit';
import { createUuidV7Generator } from '../uuid';
import { createAnnotationRepository } from './annotation-repository';
import type { RepositoryContext } from './context';
import { createFloorRepository } from './floor-repository';
import { createMeasurementRepository, type MeasurementRepository } from './measurement-repository';
import { createPhotoRepository } from './photo-repository';
import { createPropertyRepository } from './property-repository';
import { createRoomRepository } from './room-repository';
import { createWallRepository } from './wall-repository';

// PROPERTY > FLOOR > ROOM > WALL > PHOTO with ANNOTATION and OTHER_ANNOTATION.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000051';
const PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';
const ANNOTATION_ID = '019a8f3c-5e2b-7d41-9c3a-000000000a01';
const OTHER_ANNOTATION_ID = '019a8f3c-5e2b-7d41-9c3a-000000000a02';
const MEASUREMENT_A = '019a8f3c-5e2b-7d41-9c3a-000000000d01';
const MEASUREMENT_B = '019a8f3c-5e2b-7d41-9c3a-000000000d02';
const MEASUREMENT_C = '019a8f3c-5e2b-7d41-9c3a-000000000d03';
const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';

/** A moment in 2026, before the stepping clock's first reading. */
const TAKEN_AT = 1_790_000_000_000;

const PHOTO: PhotoInput = {
  propertyId: PROPERTY_ID,
  roomId: ROOM_ID,
  wallId: WALL_ID,
  filePath: `photo/${PHOTO_ID}.jpg`,
  widthPx: 4032,
  heightPx: 3024,
  stage: 'before_plaster',
  takenAt: TAKEN_AT,
};

/** 30 cm from the floor to ANNOTATION; `input` changes or adds fields. */
const distance = (input: Partial<MeasurementInput> = {}): MeasurementInput => ({
  annotationId: ANNOTATION_ID,
  reference: 'floor',
  distanceCm: 30,
  ...input,
});

/** The chain, the photo and both markings, through the repositories of `context`. */
function seedChain(context: RepositoryContext): void {
  valueOf(createPropertyRepository(context).create(PROPERTY_ID, { name: 'Haus am See' }));
  valueOf(createFloorRepository(context).create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }));
  valueOf(createRoomRepository(context).create(ROOM_ID, { floorId: FLOOR_ID, name: 'Bad' }));
  valueOf(createWallRepository(context).create(WALL_ID, { roomId: ROOM_ID, name: 'Nordwand' }));
  valueOf(createPhotoRepository(context).create(PHOTO_ID, PHOTO));
  const annotations = createAnnotationRepository(context);
  for (const id of [ANNOTATION_ID, OTHER_ANNOTATION_ID]) {
    valueOf(
      annotations.create(id, {
        photoId: PHOTO_ID,
        kind: 'line',
        utilityType: 'power',
        points: [
          { x: 0.1, y: 0.5 },
          { x: 0.9, y: 0.5 },
        ],
      }),
    );
  }
}

describe('MeasurementRepository', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: RepositoryContext;
  let measurements: MeasurementRepository;

  /** The measurements and the log as stored. */
  const contents = () => ({
    measurements: opened.database.select().from(measurement).all(),
    changeLog: opened.database.select().from(changeLog).all(),
  });

  /** Stores a measurement past the write helpers, as a crafted backup or older app could have. */
  const seedStored = (id: EntityId, reference: string, isEstimated: 0 | 1 = 0): void => {
    opened.client
      .prepare(
        `INSERT INTO measurement
           (id, annotation_id, reference, distance_cm, is_estimated, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, ANNOTATION_ID, reference, 42.5, isEstimated, TEST_START, TEST_START);
  };

  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    measurements = createMeasurementRepository(context);
    seedChain(context);
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('create', () => {
    it('stores a typed distance, not estimated, with its insert entry in one transaction', () => {
      const logBefore = contents().changeLog.length;
      const typed = { ...distance({ reference: 'ceiling', distanceCm: 12.5 }), isEstimated: true };

      const stored = valueOf(measurements.create(MEASUREMENT_A, typed));

      const writtenAt = clock.readings.at(-1);
      expect(stored).toStrictEqual({
        id: MEASUREMENT_A,
        annotationId: ANNOTATION_ID,
        reference: 'ceiling',
        distanceCm: 12.5,
        isEstimated: false,
        createdAt: writtenAt,
        updatedAt: writtenAt,
        deletedAt: null,
      });
      const after = contents();
      expect(after.measurements).toStrictEqual([asStoredRow(stored)]);
      expect(after.changeLog.slice(logBefore)).toEqual([
        expect.objectContaining({
          entity: 'measurement',
          entityId: MEASUREMENT_A,
          op: 'insert',
          changedAt: writtenAt,
        }),
      ]);
    });

    it('stores 0 cm and stores -0 as 0', () => {
      const stored = valueOf(measurements.create(MEASUREMENT_A, distance({ distanceCm: -0 })));

      expect(Object.is(stored.distanceCm, 0)).toBe(true);
      expect(Object.is(contents().measurements[0]?.distanceCm, 0)).toBe(true);
    });

    it('returns every invalid field and reads or writes nothing', () => {
      opened.client.close();

      expect(
        measurements.create(
          MEASUREMENT_A,
          distance({ annotationId: '', distanceCm: Number.POSITIVE_INFINITY }),
        ),
      ).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'annotationId', code: 'required' },
            { field: 'distanceCm', code: 'outOfRange', min: 0, max: 10_000 },
          ],
        },
      });
    });

    it.each([
      ['a negative distance', -1],
      ['NaN', Number.NaN],
    ])('refuses %s as outOfRange before any SQL', (_case, distanceCm) => {
      opened.client.close();

      expect(measurements.create(MEASUREMENT_A, distance({ distanceCm }))).toMatchObject({
        ok: false,
        error: { issues: [{ field: 'distanceCm', code: 'outOfRange' }] },
      });
    });

    it('refuses a reference outside the list as unknownEnumValue before any SQL', () => {
      opened.client.close();
      const input = distance({ reference: 'wall' as MeasurementInput['reference'] });

      const error = rejectionOf(() => measurements.create(MEASUREMENT_A, input));

      expect(error).toMatchObject({
        code: 'unknownEnumValue',
        entity: 'measurement',
        column: 'reference',
      });
    });

    it.each([
      ['missing', MISSING_ID, 'entity-not-found'],
      ['in the trash', ANNOTATION_ID, 'entity-deleted'],
    ])('refuses a marking that is %s and writes nothing', (_case, annotationId, code) => {
      trashRow(context, 'annotation', ANNOTATION_ID);
      const before = contents();

      const error = databaseErrorOf(() =>
        measurements.create(MEASUREMENT_A, distance({ annotationId })),
      );

      expect(error.detail).toEqual({ code, entity: 'annotation', id: annotationId });
      expect(contents()).toStrictEqual(before);
    });

    it.each([
      ['photo', PHOTO_ID],
      ['wall', WALL_ID],
      ['property', PROPERTY_ID],
    ] as const)('refuses a marking whose %s is in the trash', (entity, id) => {
      trashRow(context, entity, id);
      const before = contents();

      const error = databaseErrorOf(() => measurements.create(MEASUREMENT_A, distance()));

      expect(error.detail).toEqual({ code: 'entity-deleted', entity, id });
      expect(contents()).toStrictEqual(before);
    });

    it('refuses an id that is no UUID v7 and writes nothing', () => {
      const before = contents();

      const error = rejectionOf(() => measurements.create('measurement-1', distance()));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'measurement' });
      expect(contents()).toStrictEqual(before);
    });

    it('throws entity-exists on a retry whose first try landed', () => {
      valueOf(measurements.create(MEASUREMENT_A, distance()));
      const before = contents();

      const error = databaseErrorOf(() => measurements.create(MEASUREMENT_A, distance()));

      expect(error.detail).toEqual({
        code: 'entity-exists',
        entity: 'measurement',
        id: MEASUREMENT_A,
      });
      expect(contents()).toStrictEqual(before);
    });

    it('leaves no row without its change_log entry when the entry fails', () => {
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => measurements.create(MEASUREMENT_A, distance()));

      expect(error.detail).toMatchObject({ code: 'write-failed' });
      expect(contents()).toStrictEqual(before);
    });
  });

  describe('update', () => {
    it('changes the distance and reference with an update entry naming the columns', () => {
      valueOf(measurements.create(MEASUREMENT_A, distance()));
      const logBefore = contents().changeLog.length;

      const updated = valueOf(
        measurements.update(MEASUREMENT_A, { reference: 'left', distanceCm: 80 }),
      );

      const writtenAt = clock.readings.at(-1);
      expect(updated).toMatchObject({
        id: MEASUREMENT_A,
        annotationId: ANNOTATION_ID,
        reference: 'left',
        distanceCm: 80,
        isEstimated: false,
        updatedAt: writtenAt,
      });
      const after = contents();
      expect(after.measurements).toStrictEqual([asStoredRow(updated)]);
      expect(after.changeLog.slice(logBefore)).toEqual([
        expect.objectContaining({
          entity: 'measurement',
          entityId: MEASUREMENT_A,
          op: 'update',
          changedFields: '["distance_cm","reference"]',
          changedAt: writtenAt,
        }),
      ]);
    });

    it('turns an estimated distance into a typed one when the distance is given', () => {
      seedStored(MEASUREMENT_A, 'floor', 1);

      const updated = valueOf(measurements.update(MEASUREMENT_A, { distanceCm: 42.5 }));

      expect(updated).toMatchObject({ distanceCm: 42.5, isEstimated: false });
      expect(contents().changeLog.at(-1)).toMatchObject({ changedFields: '["is_estimated"]' });
    });

    it('keeps an estimate when only the reference changes', () => {
      seedStored(MEASUREMENT_A, 'floor', 1);

      const updated = valueOf(measurements.update(MEASUREMENT_A, { reference: 'ceiling' }));

      expect(updated).toMatchObject({ reference: 'ceiling', distanceCm: 42.5, isEstimated: true });
    });

    it('keeps the marking, whatever an untyped caller passes', () => {
      valueOf(measurements.create(MEASUREMENT_A, distance()));
      const patch = { distanceCm: 31, annotationId: OTHER_ANNOTATION_ID } as MeasurementPatch;

      const updated = valueOf(measurements.update(MEASUREMENT_A, patch));

      expect(updated.annotationId).toBe(ANNOTATION_ID);
      expect(measurements.listByAnnotation(OTHER_ANNOTATION_ID)).toEqual([]);
    });

    it('writes nothing for a patch that changes no value', () => {
      valueOf(measurements.create(MEASUREMENT_A, distance()));
      const before = contents();

      const updated = valueOf(measurements.update(MEASUREMENT_A, { reference: 'floor' }));

      expect(contents()).toEqual(before);
      expect(updated.updatedAt).toBe(before.measurements[0]?.updatedAt);
    });

    it('returns every invalid field before any SQL', () => {
      opened.client.close();
      const patch = { reference: null, distanceCm: -1 } as unknown as MeasurementPatch;

      expect(measurements.update(MEASUREMENT_A, patch)).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'reference', code: 'required' },
            { field: 'distanceCm', code: 'outOfRange', min: 0, max: 10_000 },
          ],
        },
      });
    });

    it('refuses a reference outside the list as unknownEnumValue before any SQL', () => {
      opened.client.close();
      const patch = { reference: 'wall' } as unknown as MeasurementPatch;

      expect(rejectionOf(() => measurements.update(MEASUREMENT_A, patch))).toMatchObject({
        code: 'unknownEnumValue',
        entity: 'measurement',
        column: 'reference',
      });
    });

    it.each([
      ['missing', MISSING_ID, 'entity-not-found'],
      ['in the trash', MEASUREMENT_A, 'entity-deleted'],
    ])('refuses a measurement that is %s and writes nothing', (_case, id, code) => {
      valueOf(measurements.create(MEASUREMENT_A, distance()));
      trashRow(context, 'measurement', MEASUREMENT_A);
      const before = contents();

      const error = databaseErrorOf(() => measurements.update(id, { distanceCm: 5 }));

      expect(error.detail).toEqual({ code, entity: 'measurement', id });
      expect(contents()).toStrictEqual(before);
    });

    it('fails with unknown-enum-value for an unknown stored reference and writes nothing', () => {
      seedStored(MEASUREMENT_A, 'window');
      const before = contents();

      const error = databaseErrorOf(() => measurements.update(MEASUREMENT_A, { distanceCm: 5 }));

      expect(error.detail).toEqual({
        code: 'unknown-enum-value',
        table: 'measurement',
        id: MEASUREMENT_A,
        column: 'reference',
      });
      expect(contents()).toStrictEqual(before);
    });

    it('leaves the row unchanged when its change_log entry fails', () => {
      valueOf(measurements.create(MEASUREMENT_A, distance()));
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => measurements.update(MEASUREMENT_A, { distanceCm: 5 }));

      expect(error.detail).toMatchObject({ code: 'write-failed' });
      expect(contents()).toStrictEqual(before);
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId before any SQL', (_c, id) => {
      opened.client.close();

      const error = rejectionOf(() => measurements.update(id as EntityId, { distanceCm: 5 }));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'measurement', column: 'id' });
    });
  });

  describe('listByAnnotation', () => {
    it('returns the active measurements of the marking only, oldest first', () => {
      valueOf(measurements.create(MEASUREMENT_B, distance({ reference: 'ceiling' })));
      valueOf(measurements.create(MEASUREMENT_A, distance({ reference: 'left' })));
      valueOf(measurements.create(MEASUREMENT_C, distance()));
      valueOf(
        measurements.create(
          '019a8f3c-5e2b-7d41-9c3a-000000000d04',
          distance({ annotationId: OTHER_ANNOTATION_ID }),
        ),
      );
      trashRow(context, 'measurement', MEASUREMENT_C);

      expect(measurements.listByAnnotation(ANNOTATION_ID).map(({ id }) => id)).toEqual([
        MEASUREMENT_B,
        MEASUREMENT_A,
      ]);
    });

    it('orders measurements with the same time by ID', () => {
      seedStored(MEASUREMENT_B, 'right');
      seedStored(MEASUREMENT_A, 'floor');

      expect(measurements.listByAnnotation(ANNOTATION_ID)).toEqual([
        expect.objectContaining({ id: MEASUREMENT_A, reference: 'floor', isEstimated: false }),
        expect.objectContaining({ id: MEASUREMENT_B, reference: 'right', distanceCm: 42.5 }),
      ]);
    });

    it('is empty for a marking without measurements and for a missing one', () => {
      expect(measurements.listByAnnotation(ANNOTATION_ID)).toEqual([]);
      expect(measurements.listByAnnotation(MISSING_ID)).toEqual([]);
    });

    it('fails with unknown-enum-value for an unknown stored reference', () => {
      seedStored(MEASUREMENT_A, 'window');

      const error = databaseErrorOf(() => measurements.listByAnnotation(ANNOTATION_ID));

      expect(error.detail).toEqual({
        code: 'unknown-enum-value',
        table: 'measurement',
        id: MEASUREMENT_A,
        column: 'reference',
      });
    });

    it('throws read-failed if the driver throws', () => {
      opened.client.close();

      const error = databaseErrorOf(() => measurements.listByAnnotation(ANNOTATION_ID));

      expect(error.detail).toEqual({ code: 'read-failed', entity: 'measurement' });
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId naming annotation_id', (_c, id) => {
      opened.client.close();

      const error = rejectionOf(() => measurements.listByAnnotation(id as EntityId));

      expect(error).toMatchObject({
        code: 'invalidId',
        entity: 'measurement',
        column: 'annotation_id',
      });
    });
  });
});

describe('MeasurementRepository on the expo-sqlite stand-in (#127)', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-measurements-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('creates, changes and lists measurements and leaves no statement active', () => {
    const opened = openExpoLikeDatabase(join(directory, 'home.db'));
    try {
      setUpConnection(opened.db);
      const clock = steppingClock();
      const { database } = runMigrations(opened.db, {
        clock,
        copyBeforeMigrating: { kind: 'none' },
      });
      if (database === null) throw new Error('the bundled migrations did not run to the end');
      const deviceId = ensureDeviceId(
        database,
        createUuidV7Generator({ clock, randomValues: (bytes) => randomFillSync(bytes) }),
      );
      const context: RepositoryContext = { db: database, clock, deviceId };
      seedChain(context);
      const measurements = createMeasurementRepository(context);

      valueOf(measurements.create(MEASUREMENT_A, distance()));
      valueOf(measurements.update(MEASUREMENT_A, { distanceCm: 55 }));

      expect(measurements.listByAnnotation(ANNOTATION_ID)).toEqual([
        expect.objectContaining({ id: MEASUREMENT_A, distanceCm: 55, isEstimated: false }),
      ]);
      expect(opened.activeStatements()).toBe(0);
      expect(vacuumIntoError(opened.db, join(directory, 'probe.db'))).toBeNull();
    } finally {
      opened.close();
    }
  });
});
