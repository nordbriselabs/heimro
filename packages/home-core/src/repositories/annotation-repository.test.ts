/**
 * `AnnotationRepository` (#214, #215): creating, changing and listing the markings of a Photo,
 * with the broken entries of ADR-0041 §6. On real SQLite, also on `openExpoLikeDatabase`, which
 * keeps statements active as expo-sqlite does (#127). Synthetic data only; no real photo or file.
 */
import { randomFillSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import type { AnnotationInput, AnnotationPatch } from '../entities/annotation';
import type { NormalizedPoint } from '../entities/drawing-format';
import type { PhotoInput } from '../entities/photo';
import { runMigrations } from '../migrations/runner';
import { changeLog } from '../schema/change-log';
import { annotation, calibration, measurement } from '../schema/drawing';
import { photo } from '../schema/tables';
import { ensureDeviceId } from '../store/device-id';
import { insertEntity } from '../store/entity-writes';
import { writeTransaction } from '../store/transaction';
import { purgeTrashGroup } from '../store/trash-purge';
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
import { createAnnotationRepository, type AnnotationRepository } from './annotation-repository';
import { createCalibrationRepository } from './calibration-repository';
import type { RepositoryContext } from './context';
import { createFloorRepository } from './floor-repository';
import { createPhotoRepository } from './photo-repository';
import { createPropertyRepository } from './property-repository';
import { createRoomRepository } from './room-repository';
import { createTrashRepository } from './trash-repository';
import { createWallRepository } from './wall-repository';

// PROPERTY > FLOOR > ROOM > WALL with PHOTO and OTHER_PHOTO.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000051';
const PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';
const OTHER_PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a2';
const ANNOTATION_A = '019a8f3c-5e2b-7d41-9c3a-000000000a01';
const ANNOTATION_B = '019a8f3c-5e2b-7d41-9c3a-000000000a02';
const ANNOTATION_C = '019a8f3c-5e2b-7d41-9c3a-000000000a03';
const ANNOTATION_D = '019a8f3c-5e2b-7d41-9c3a-000000000a04';
const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';
const CALIBRATION_ID = '019a8f3c-5e2b-7d41-9c3a-000000000c01';
const MEASUREMENT_A = '019a8f3c-5e2b-7d41-9c3a-000000000d01';
const MEASUREMENT_B = '019a8f3c-5e2b-7d41-9c3a-000000000d02';

/** A moment in 2026, before the stepping clock's first reading. */
const TAKEN_AT = 1_790_000_000_000;

const START: NormalizedPoint = { x: 0.125, y: 0.5 };
const END: NormalizedPoint = { x: 0.75, y: 0.5 };
const LINE_POINTS: readonly NormalizedPoint[] = [START, END];

/** A photo of WALL with every required field. */
const wallPhoto = (id: EntityId): PhotoInput => ({
  propertyId: PROPERTY_ID,
  roomId: ROOM_ID,
  wallId: WALL_ID,
  filePath: `photo/${id}.jpg`,
  widthPx: 4032,
  heightPx: 3024,
  stage: 'before_plaster',
  takenAt: TAKEN_AT,
});

/** A power line on PHOTO; `input` changes or adds fields. */
const line = (input: Partial<AnnotationInput> = {}): AnnotationInput => ({
  photoId: PHOTO_ID,
  kind: 'line',
  utilityType: 'power',
  points: LINE_POINTS,
  ...input,
});

/** The chain and both photos, through the repositories of `context`. */
function seedChain(context: RepositoryContext): void {
  valueOf(createPropertyRepository(context).create(PROPERTY_ID, { name: 'Haus am See' }));
  valueOf(createFloorRepository(context).create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }));
  valueOf(createRoomRepository(context).create(ROOM_ID, { floorId: FLOOR_ID, name: 'Bad' }));
  valueOf(createWallRepository(context).create(WALL_ID, { roomId: ROOM_ID, name: 'Nordwand' }));
  const photos = createPhotoRepository(context);
  valueOf(photos.create(PHOTO_ID, wallPhoto(PHOTO_ID)));
  valueOf(photos.create(OTHER_PHOTO_ID, wallPhoto(OTHER_PHOTO_ID)));
}

describe('AnnotationRepository', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: RepositoryContext;
  let annotations: AnnotationRepository;

  /** The annotations and the log as stored. */
  const contents = () => ({
    annotations: opened.database.select().from(annotation).all(),
    changeLog: opened.database.select().from(changeLog).all(),
  });

  /** Stores an annotation of PHOTO past the write helpers, as a crafted backup could have. */
  const seedStored = (id: EntityId, kind: string, utilityType: string, points: string): void => {
    opened.client
      .prepare(
        `INSERT INTO annotation (id, photo_id, kind, utility_type, points, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, PHOTO_ID, kind, utilityType, points, TEST_START, TEST_START);
  };

  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    annotations = createAnnotationRepository(context);
    seedChain(context);
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('create', () => {
    it('stores a line with its insert entry in one transaction, the points as ADR-0041 text', () => {
      const before = contents();
      const readingsBefore = clock.readings.length;

      const stored = valueOf(
        annotations.create(ANNOTATION_A, line({ label: ' Herd ', note: 'NYM 5x2,5' })),
      );

      expect(clock.readings).toHaveLength(readingsBefore + 1);
      const writtenAt = clock.readings.at(-1);
      expect(stored).toStrictEqual({
        id: ANNOTATION_A,
        photoId: PHOTO_ID,
        kind: 'line',
        utilityType: 'power',
        points: LINE_POINTS,
        label: 'Herd',
        note: 'NYM 5x2,5',
        sourceAnnotationId: null,
        isTransferred: false,
        createdAt: writtenAt,
        updatedAt: writtenAt,
        deletedAt: null,
      });
      expect(Object.isFrozen(stored.points)).toBe(true);
      expect(contents().annotations).toEqual([
        asStoredRow({
          ...stored,
          points: '{"v":1,"points":[{"x":0.125,"y":0.5},{"x":0.75,"y":0.5}]}',
        }),
      ]);
      expect(contents().changeLog).toHaveLength(before.changeLog.length + 1);
      expect(contents().changeLog.at(-1)).toMatchObject({
        entity: 'annotation',
        entityId: ANNOTATION_A,
        op: 'insert',
        changedFields: null,
        changedAt: writtenAt,
        deviceId: opened.deviceId,
      });
    });

    it('stores a point and a polyline, rounded to 6 decimal places, extra keys left out', () => {
      const corner = { x: 0.1234564, y: 1, z: 7 } as NormalizedPoint;

      const point = valueOf(
        annotations.create(
          ANNOTATION_A,
          line({ kind: 'point', utilityType: 'water_cold', points: [{ x: -0, y: 0 }] }),
        ),
      );
      const polyline = valueOf(
        annotations.create(
          ANNOTATION_B,
          line({ kind: 'polyline', utilityType: 'heating', points: [...LINE_POINTS, corner] }),
        ),
      );

      expect(point.points).toEqual([{ x: 0, y: 0 }]);
      expect(polyline.points).toEqual([...LINE_POINTS, { x: 0.123456, y: 1 }]);
      const stored = contents().annotations.map((row) => row.points);
      expect(stored).toEqual([
        '{"v":1,"points":[{"x":0,"y":0}]}',
        '{"v":1,"points":[{"x":0.125,"y":0.5},{"x":0.75,"y":0.5},{"x":0.123456,"y":1}]}',
      ]);
    });

    it('returns every invalid field and reads or writes nothing', () => {
      opened.client.close();

      const result = annotations.create(ANNOTATION_A, line({ kind: 'point', label: '\u0007' }));

      expect(result).toStrictEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'points', code: 'outOfRange', min: 1, max: 1 },
            { field: 'label', code: 'invalidCharacters', codePoints: [7] },
          ],
        },
      });
    });

    it.each([
      ['a coordinate above 1', [{ x: 0.5, y: 1.0000006 }, START]],
      ['a coordinate below 0', [{ x: -0.1, y: 0.5 }, START]],
      ['NaN', [{ x: Number.NaN, y: 0.5 }, START]],
      ['an infinity', [{ x: Number.POSITIVE_INFINITY, y: 0.5 }, START]],
      ['a string', [{ x: '0.5', y: 0.5 }, START]],
      ['a missing y', [{ x: 0.5 }, START]],
      ['no array', { 0: START, 1: END, length: 2 }],
    ])('refuses %s as invalidJsonValue before any SQL', (_case, points) => {
      opened.client.close();

      const error = rejectionOf(() =>
        annotations.create(ANNOTATION_A, line({ points: points as NormalizedPoint[] })),
      );

      expect(error).toMatchObject({
        code: 'invalidJsonValue',
        entity: 'annotation',
        column: 'points',
      });
    });

    it('refuses a kind outside the list as unknownEnumValue before any SQL', () => {
      opened.client.close();

      const error = rejectionOf(() =>
        annotations.create(ANNOTATION_A, line({ kind: 'curve' as 'line' })),
      );

      expect(error).toMatchObject({
        code: 'unknownEnumValue',
        entity: 'annotation',
        column: 'kind',
      });
    });

    it('refuses a utility type outside the list and writes nothing', () => {
      const before = contents();

      const error = rejectionOf(() =>
        annotations.create(ANNOTATION_A, line({ utilityType: 'steam' as 'power' })),
      );

      expect(error).toMatchObject({
        code: 'unknownEnumValue',
        entity: 'annotation',
        column: 'utility_type',
      });
      expect(contents()).toEqual(before);
    });

    it('refuses a missing photo as entity-not-found and writes nothing', () => {
      const before = contents();

      const error = databaseErrorOf(() =>
        annotations.create(ANNOTATION_A, line({ photoId: MISSING_ID })),
      );

      expect(error.detail).toEqual({ code: 'entity-not-found', entity: 'photo', id: MISSING_ID });
      expect(contents()).toEqual(before);
    });

    it.each([
      ['photo', PHOTO_ID],
      ['wall', WALL_ID],
      ['room', ROOM_ID],
      ['floor', FLOOR_ID],
      ['property', PROPERTY_ID],
    ] as const)('refuses a photo whose %s is in the trash and writes nothing', (entity, id) => {
      trashRow(context, entity, id);
      const before = contents();

      const error = databaseErrorOf(() => annotations.create(ANNOTATION_A, line()));

      expect(error.detail).toEqual({ code: 'entity-deleted', entity, id });
      expect(contents()).toEqual(before);
    });

    it('refuses an ID that is no lowercase UUID v7 inside the transaction', () => {
      const before = contents();

      const error = rejectionOf(() => annotations.create('not-a-uuid', line()));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'annotation', column: 'id' });
      expect(contents()).toEqual(before);
    });

    it('throws entity-exists on a retry after the first try landed, and writes nothing', () => {
      valueOf(annotations.create(ANNOTATION_A, line()));
      const before = contents();

      const error = databaseErrorOf(() => annotations.create(ANNOTATION_A, line()));

      expect(error.detail).toEqual({
        code: 'entity-exists',
        entity: 'annotation',
        id: ANNOTATION_A,
      });
      expect(contents()).toEqual(before);
    });

    it('leaves no row without its change_log entry when the entry fails', () => {
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => annotations.create(ANNOTATION_A, line()));

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'change_log',
      });
      expect(contents()).toEqual(before);
    });
  });

  describe('update', () => {
    /** Everything an update must leave alone: photos, calibrations and measurements as stored. */
    const neighbours = () => ({
      photos: opened.database.select().from(photo).all(),
      calibrations: opened.database.select().from(calibration).all(),
      measurements: opened.database.select().from(measurement).all(),
    });

    /** A measurement of the annotation `annotationId`, through the write path. */
    const seedMeasurement = (id: EntityId, annotationId: EntityId): void => {
      writeTransaction(context, (writer) =>
        insertEntity(writer, 'measurement', {
          id,
          annotationId,
          reference: 'floor',
          distanceCm: 42.5,
          isEstimated: true,
        }),
      );
    };

    /** The stored row of `id`. */
    const storedRow = (id: EntityId) => contents().annotations.find((row) => row.id === id) ?? null;

    it('changes utility, label and note in one transaction with its update entry', () => {
      const created = valueOf(annotations.create(ANNOTATION_A, line({ label: 'Herd' })));
      const before = contents();

      const updated = valueOf(
        annotations.update(ANNOTATION_A, {
          utilityType: 'network',
          label: ' Router ',
          note: 'Cat 7',
        }),
      );

      const writtenAt = clock.readings.at(-1);
      expect(updated).toStrictEqual({
        ...created,
        utilityType: 'network',
        label: 'Router',
        note: 'Cat 7',
        updatedAt: writtenAt,
      });
      expect(writtenAt).toBeGreaterThan(created.updatedAt);
      expect(storedRow(ANNOTATION_A)).toEqual(
        asStoredRow({
          ...updated,
          points: '{"v":1,"points":[{"x":0.125,"y":0.5},{"x":0.75,"y":0.5}]}',
        }),
      );
      expect(contents().changeLog).toHaveLength(before.changeLog.length + 1);
      expect(contents().changeLog.at(-1)).toMatchObject({
        entity: 'annotation',
        entityId: ANNOTATION_A,
        op: 'update',
        changedFields: '["label","note","utility_type"]',
        changedAt: writtenAt,
        deviceId: opened.deviceId,
      });
    });

    it('moves a marking: new points, rounded and stored as ADR-0041 text', () => {
      valueOf(annotations.create(ANNOTATION_A, line()));

      const moved = valueOf(
        annotations.update(ANNOTATION_A, {
          points: [{ x: 0.2000004, y: 0.25 }, { x: 0.8, y: 0.25, z: 3 } as NormalizedPoint],
        }),
      );

      expect(moved.points).toEqual([
        { x: 0.2, y: 0.25 },
        { x: 0.8, y: 0.25 },
      ]);
      expect(moved.kind).toBe('line');
      expect(storedRow(ANNOTATION_A)?.points).toBe(
        '{"v":1,"points":[{"x":0.2,"y":0.25},{"x":0.8,"y":0.25}]}',
      );
      expect(contents().changeLog.at(-1)).toMatchObject({
        op: 'update',
        changedFields: '["points"]',
      });
    });

    it('gives a polyline another number of points within its kind', () => {
      valueOf(annotations.create(ANNOTATION_A, line({ kind: 'polyline' })));
      const points = [START, { x: 0.5, y: 0.75 }, END];

      expect(valueOf(annotations.update(ANNOTATION_A, { points })).points).toEqual(points);
    });

    it('keeps the stored kind and photo, whatever an untyped caller passes', () => {
      valueOf(annotations.create(ANNOTATION_A, line()));
      const patch = {
        kind: 'point',
        photoId: OTHER_PHOTO_ID,
        isTransferred: true,
        label: 'Neu',
      } as AnnotationPatch;

      const updated = valueOf(annotations.update(ANNOTATION_A, patch));

      expect(updated).toMatchObject({
        kind: 'line',
        photoId: PHOTO_ID,
        isTransferred: false,
        label: 'Neu',
      });
      expect(storedRow(ANNOTATION_A)).toMatchObject({ kind: 'line', photoId: PHOTO_ID });
    });

    it('leaves the photo, other markings, calibrations and measurements untouched', () => {
      valueOf(annotations.create(ANNOTATION_A, line()));
      valueOf(annotations.create(ANNOTATION_B, line({ utilityType: 'gas' })));
      valueOf(annotations.create(ANNOTATION_C, line({ photoId: OTHER_PHOTO_ID })));
      valueOf(
        createCalibrationRepository(context).set(CALIBRATION_ID, {
          photoId: PHOTO_ID,
          pointA: START,
          pointB: END,
          realLengthCm: 100,
        }),
      );
      seedMeasurement(MEASUREMENT_A, ANNOTATION_A);
      seedMeasurement(MEASUREMENT_B, ANNOTATION_B);
      const others = contents().annotations.filter((row) => row.id !== ANNOTATION_A);
      const before = neighbours();

      valueOf(
        annotations.update(ANNOTATION_A, {
          utilityType: 'water_hot',
          points: [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
          ],
          label: 'Bad',
          note: null,
        }),
      );

      expect(neighbours()).toEqual(before);
      expect(contents().annotations.filter((row) => row.id !== ANNOTATION_A)).toEqual(others);
    });

    it('writes nothing for a patch that changes no value', () => {
      valueOf(annotations.create(ANNOTATION_A, line({ label: 'Herd' })));
      const before = contents();

      const updated = valueOf(
        annotations.update(ANNOTATION_A, { points: LINE_POINTS, label: ' Herd ', note: '' }),
      );

      expect(contents()).toEqual(before);
      expect(updated.updatedAt).toBe(before.annotations[0]?.updatedAt);
    });

    it('returns every invalid field, the points checked against the stored kind', () => {
      valueOf(annotations.create(ANNOTATION_A, line({ kind: 'point', points: [START] })));
      const before = contents();

      const result = annotations.update(ANNOTATION_A, {
        points: LINE_POINTS,
        label: '\u0007',
      });

      expect(result).toStrictEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'points', code: 'outOfRange', min: 1, max: 1 },
            { field: 'label', code: 'invalidCharacters', codePoints: [7] },
          ],
        },
      });
      expect(contents()).toEqual(before);
    });

    it.each([
      ['a coordinate above 1', [{ x: 0.5, y: 1.0000006 }, START]],
      ['NaN', [{ x: Number.NaN, y: 0.5 }, START]],
      ['no array', { 0: START, 1: END, length: 2 }],
    ])('refuses %s as invalidJsonValue and writes nothing', (_case, points) => {
      valueOf(annotations.create(ANNOTATION_A, line()));
      const before = contents();

      const error = rejectionOf(() =>
        annotations.update(ANNOTATION_A, { points: points as NormalizedPoint[] }),
      );

      expect(error).toMatchObject({
        code: 'invalidJsonValue',
        entity: 'annotation',
        column: 'points',
      });
      expect(contents()).toEqual(before);
    });

    it('refuses a utility type outside the list and writes nothing', () => {
      valueOf(annotations.create(ANNOTATION_A, line()));
      const before = contents();

      const error = rejectionOf(() =>
        annotations.update(ANNOTATION_A, { utilityType: 'steam' as 'power' }),
      );

      expect(error).toMatchObject({
        code: 'unknownEnumValue',
        entity: 'annotation',
        column: 'utility_type',
      });
      expect(contents()).toEqual(before);
    });

    it('refuses a missing marking as entity-not-found and writes nothing', () => {
      const before = contents();

      const error = databaseErrorOf(() => annotations.update(MISSING_ID, { label: 'x' }));

      expect(error.detail).toEqual({
        code: 'entity-not-found',
        entity: 'annotation',
        id: MISSING_ID,
      });
      expect(contents()).toEqual(before);
    });

    it('refuses a marking in the trash as entity-deleted and writes nothing', () => {
      valueOf(annotations.create(ANNOTATION_A, line()));
      trashRow(context, 'annotation', ANNOTATION_A);
      const before = contents();

      const error = databaseErrorOf(() =>
        annotations.update(ANNOTATION_A, { points: [START, START] }),
      );

      expect(error.detail).toEqual({
        code: 'entity-deleted',
        entity: 'annotation',
        id: ANNOTATION_A,
      });
      expect(contents()).toEqual(before);
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId before any SQL', (_c, id) => {
      opened.client.close();

      const error = rejectionOf(() => annotations.update(id as EntityId, { label: 'x' }));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'annotation', column: 'id' });
    });

    it.each([
      [
        'a wrong number of points',
        'line',
        '{"v":1,"points":[{"x":0.25,"y":0.5}]}',
        'wrong-point-count',
      ],
      ['an unknown version', 'polyline', '{"v":2,"points":[]}', 'unknown-version'],
      ['text that is no JSON', 'point', 'not json 0.25', 'not-json'],
    ])(
      'refuses a marking with %s as invalid-stored-value and writes nothing',
      (_c, kind, points, reason) => {
        seedStored(ANNOTATION_A, kind, 'power', points);
        const before = contents();

        const error = databaseErrorOf(() => annotations.update(ANNOTATION_A, { label: 'Neu' }));

        expect(error.detail).toEqual({
          code: 'invalid-stored-value',
          table: 'annotation',
          id: ANNOTATION_A,
          column: 'points',
          reason,
        });
        expect(contents()).toEqual(before);
      },
    );

    it('also refuses new points for a broken marking: they never overwrite it', () => {
      seedStored(ANNOTATION_A, 'line', 'power', '{"v":2,"points":[]}');
      const before = contents();

      const error = databaseErrorOf(() =>
        annotations.update(ANNOTATION_A, { points: LINE_POINTS }),
      );

      expect(error.detail).toMatchObject({
        code: 'invalid-stored-value',
        reason: 'unknown-version',
      });
      expect(contents()).toEqual(before);
    });

    it('fails with unknown-enum-value for an unknown stored utility type and writes nothing', () => {
      seedStored(ANNOTATION_A, 'line', 'steam', '{"v":1,"points":[{"x":0,"y":0},{"x":1,"y":1}]}');
      const before = contents();

      const error = databaseErrorOf(() => annotations.update(ANNOTATION_A, { label: 'Neu' }));

      expect(error.detail).toEqual({
        code: 'unknown-enum-value',
        table: 'annotation',
        id: ANNOTATION_A,
        column: 'utility_type',
      });
      expect(contents()).toEqual(before);
    });

    it('moves a broken marking to the trash, restores and purges it (ADR-0041 §6)', () => {
      seedStored(ANNOTATION_A, 'line', 'power', 'not json 0.25');
      const trash = createTrashRepository(context);
      const root = { entity: 'annotation', id: ANNOTATION_A } as const;

      trashRow(context, 'annotation', ANNOTATION_A);
      expect(storedRow(ANNOTATION_A)?.deletedAt).not.toBeNull();
      expect(trash.restore(root)).toMatchObject({ restoredRows: 1 });
      expect(storedRow(ANNOTATION_A)?.deletedAt).toBeNull();
      trashRow(context, 'annotation', ANNOTATION_A);
      expect(purgeTrashGroup(context, root)).toMatchObject({ purgedRows: 1 });
      expect(storedRow(ANNOTATION_A)).toBeNull();
    });

    it('leaves the row unchanged when its change_log entry fails', () => {
      valueOf(annotations.create(ANNOTATION_A, line()));
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() =>
        annotations.update(ANNOTATION_A, { points: [END, START] }),
      );

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'change_log',
      });
      expect(contents()).toEqual(before);
    });
  });

  describe('listByPhoto', () => {
    it('returns the active markings of the photo only, oldest first', () => {
      const first = valueOf(annotations.create(ANNOTATION_C, line()));
      valueOf(annotations.create(ANNOTATION_A, line({ kind: 'point', points: [START] })));
      valueOf(annotations.create(ANNOTATION_B, line({ photoId: OTHER_PHOTO_ID })));
      valueOf(annotations.create(ANNOTATION_D, line({ utilityType: 'gas' })));
      trashRow(context, 'annotation', ANNOTATION_D);

      const entries = annotations.listByPhoto(PHOTO_ID);

      expect(entries.map((entry) => entry.status)).toEqual(['valid', 'valid']);
      expect(
        entries.map((entry) => (entry.status === 'valid' ? entry.annotation.id : entry.id)),
      ).toEqual([ANNOTATION_C, ANNOTATION_A]);
      expect(entries[1]).toStrictEqual({
        status: 'valid',
        annotation: expect.objectContaining({ kind: 'point', points: [START] }),
      });
      // Exactly as created: no trash group marker, the points parsed.
      expect(entries[0]).toStrictEqual({ status: 'valid', annotation: first });
    });

    it('orders markings with the same time by ID', () => {
      seedStored(ANNOTATION_B, 'line', 'power', '{"v":1,"points":[{"x":0,"y":0},{"x":1,"y":1}]}');
      seedStored(ANNOTATION_A, 'point', 'gas', '{"v":1,"points":[{"x":0,"y":0}]}');

      const ids = annotations
        .listByPhoto(PHOTO_ID)
        .map((entry) => (entry.status === 'valid' ? entry.annotation.id : entry.id));

      expect(ids).toEqual([ANNOTATION_A, ANNOTATION_B]);
    });

    it('returns a broken marking as a typed entry without coordinates, the others as usual', () => {
      valueOf(annotations.create(ANNOTATION_D, line()));
      seedStored(ANNOTATION_A, 'line', 'power', '{"v":1,"points":[{"x":0.25,"y":0.5}]}');
      seedStored(ANNOTATION_B, 'polyline', 'water_hot', '{"v":2,"points":[]}');
      seedStored(ANNOTATION_C, 'point', 'sewage', 'not json 0.25');

      const entries = annotations.listByPhoto(PHOTO_ID);

      expect(entries).toStrictEqual([
        { status: 'invalid', id: ANNOTATION_A, kind: 'line', reason: 'wrong-point-count' },
        { status: 'invalid', id: ANNOTATION_B, kind: 'polyline', reason: 'unknown-version' },
        { status: 'invalid', id: ANNOTATION_C, kind: 'point', reason: 'not-json' },
        {
          status: 'valid',
          annotation: expect.objectContaining({ id: ANNOTATION_D, points: LINE_POINTS }),
        },
      ]);
    });

    it('reads stored points with extra keys and more digits as they are (ADR-0041 §1, §4)', () => {
      seedStored(
        ANNOTATION_A,
        'point',
        'other',
        '{"v":1,"extra":"x","points":[{"x":0.12345678,"y":0.5,"z":1}]}',
      );

      expect(annotations.listByPhoto(PHOTO_ID)).toStrictEqual([
        {
          status: 'valid',
          annotation: expect.objectContaining({ points: [{ x: 0.12345678, y: 0.5 }] }),
        },
      ]);
    });

    it.each([
      ['kind', 'curve', 'power'],
      ['utility_type', 'line', 'steam'],
    ])('fails as a whole for an unknown stored %s', (column, kind, utilityType) => {
      valueOf(annotations.create(ANNOTATION_A, line()));
      seedStored(ANNOTATION_B, kind, utilityType, '{"v":1,"points":[{"x":0,"y":0}]}');

      const error = databaseErrorOf(() => annotations.listByPhoto(PHOTO_ID));

      expect(error.detail).toEqual({
        code: 'unknown-enum-value',
        table: 'annotation',
        id: ANNOTATION_B,
        column,
      });
    });

    it('is empty for a photo without markings and for a missing one', () => {
      expect(annotations.listByPhoto(OTHER_PHOTO_ID)).toEqual([]);
      expect(annotations.listByPhoto(MISSING_ID)).toEqual([]);
    });

    it('throws read-failed if the driver throws', () => {
      opened.client.close();

      const error = databaseErrorOf(() => annotations.listByPhoto(PHOTO_ID));

      expect(error.detail).toEqual({ code: 'read-failed', entity: 'annotation' });
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId naming photo_id, before any SQL', (_c, id) => {
      opened.client.close();

      const error = rejectionOf(() => annotations.listByPhoto(id as EntityId));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'annotation', column: 'photo_id' });
    });
  });
});

describe('AnnotationRepository on the expo-sqlite stand-in (#127)', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-annotations-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('creates, changes and lists markings and leaves no statement active', () => {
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
      const annotations = createAnnotationRepository(context);

      valueOf(annotations.create(ANNOTATION_A, line()));
      valueOf(annotations.update(ANNOTATION_A, { points: [END, START], label: 'Herd' }));
      const entries = annotations.listByPhoto(PHOTO_ID);

      expect(entries).toStrictEqual([
        {
          status: 'valid',
          annotation: expect.objectContaining({
            id: ANNOTATION_A,
            points: [END, START],
            label: 'Herd',
          }),
        },
      ]);
      expect(opened.activeStatements()).toBe(0);
      expect(vacuumIntoError(opened.db, join(directory, 'probe.db'))).toBeNull();
    } finally {
      opened.close();
    }
  });
});
