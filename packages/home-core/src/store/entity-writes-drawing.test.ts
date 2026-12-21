/**
 * The write helpers on the drawing tables of migration 0001. `annotation.points` and
 * `calibration.point_a`/`point_b` pass only values of their ADR-0041 schemas, and
 * `photo_alignment.transform`/`control_points` only values of their ADR-0043 schemas (since schema
 * version 6). Rows with values the helpers refuse are inserted here with raw SQL, which tests may
 * use.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeLog } from '../schema/change-log';
import { encodeAnnotationPoints, type NormalizedPoint } from '../entities/drawing-format';
import { annotation, calibration, measurement, photoAlignment } from '../schema/drawing';
import { checkJsonColumnValue } from '../schema/json-column-schemas';
import { TEXT_VALUE_MAX_BYTES } from '../schema/text-value-limit';
import type { Clock } from '../sync';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import { encodeChangedFields } from './changed-fields';
import { EntityWriteRejectedError, insertEntity, updateEntity, type NewRow } from './entity-writes';
import { writeTransaction, type SyncResult, type WriteContext, type Writer } from './transaction';

// The real check, wrapped so the tests at the end can pin the order of the checks.
vi.mock('../schema/json-column-schemas', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../schema/json-column-schemas')>();
  return { ...actual, checkJsonColumnValue: vi.fn(actual.checkJsonColumnValue) };
});

// Synthetic data only.
const CREATED_AT = 1_795_107_600_000;
const CLOCK_STEP_MS = 1_000;
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-000000000005';
const OVERLAY_PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-000000000006';
const ANNOTATION_ID = '019a8f3c-5e2b-7d41-9c3a-000000000a01';
const MEASUREMENT_ID = '019a8f3c-5e2b-7d41-9c3a-000000000b01';
const CALIBRATION_ID = '019a8f3c-5e2b-7d41-9c3a-000000000c01';
const ALIGNMENT_ID = '019a8f3c-5e2b-7d41-9c3a-000000000d01';
/** A synthetic JSON value of ADR-0041, so a test can check that no error repeats it. */
const POINTS_JSON = '{"v":1,"points":[{"x":0.125,"y":0.875},{"x":0.5,"y":0.875}]}';
/** The same points without a format version: the spec's form, which ADR-0041 refuses. */
const UNVERSIONED_POINTS_JSON = '[{"x":0.125,"y":0.875}]';
/** A transform without a format version: the spec's form, which ADR-0043 refuses. */
const TRANSFORM_JSON = '{"tx":0.5,"ty":0.25,"scale":1.5,"rotation":0.75}';
/** A transform and control points of ADR-0043, format version 1. */
const ALIGNMENT_TRANSFORM_JSON = '{"v":1,"tx":0.031,"ty":-0.0125,"scale":1.042,"rotation":-2.35}';
const CONTROL_POINTS_JSON =
  '{"v":1,"pairs":[{"base":{"x":0.12,"y":0.4},"overlay":{"x":0.1,"y":0.42}},' +
  '{"base":{"x":0.88,"y":0.35},"overlay":{"x":0.9,"y":0.33}}]}';

function steppingClock(): Clock {
  let time = CREATED_AT;
  return { now: () => new Date((time += CLOCK_STEP_MS)) };
}

const photoRow = (id: string): NewRow<'photo'> => ({
  id,
  propertyId: PROPERTY_ID,
  roomId: null,
  wallId: null,
  filePath: `photos/${id}.jpg`,
  widthPx: 640,
  heightPx: 480,
  stage: 'shell',
  takenAt: CREATED_AT,
  note: null,
});

const annotationRow = (): NewRow<'annotation'> => ({
  id: ANNOTATION_ID,
  photoId: PHOTO_ID,
  kind: 'line',
  utilityType: 'power',
  points: POINTS_JSON,
  label: null,
  note: null,
  sourceAnnotationId: null,
  isTransferred: false,
});

/** What `run` throws as `EntityWriteRejectedError`; fails the test on anything else. */
function rejectionOf(run: () => unknown): EntityWriteRejectedError {
  try {
    run();
  } catch (error) {
    if (error instanceof EntityWriteRejectedError) return error;
    throw new Error(`expected an EntityWriteRejectedError, got ${String(error)}`);
  }
  throw new Error('expected a throw');
}

describe('entity writes on the drawing tables', () => {
  let opened: MigratedTestDatabase;
  let context: WriteContext;

  const write = <T>(run: (writer: Writer) => SyncResult<T>): SyncResult<T> =>
    writeTransaction(context, run);

  const changeLogCount = (): number => opened.database.select().from(changeLog).all().length;

  /** Inserts a row with raw SQL, as the helpers cannot for every table. */
  const insertRaw = (statement: string, ...values: unknown[]): void => {
    opened.client.prepare(statement).run(...values);
  };

  const insertAnnotationRaw = (): void =>
    insertRaw(
      `INSERT INTO annotation (id, photo_id, kind, utility_type, points, created_at, updated_at)
       VALUES (?, ?, 'line', 'power', ?, ?, ?)`,
      ANNOTATION_ID,
      PHOTO_ID,
      POINTS_JSON,
      CREATED_AT,
      CREATED_AT,
    );

  beforeEach(() => {
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
    write((writer) => {
      insertEntity(writer, 'property', {
        id: PROPERTY_ID,
        name: 'Synthetic house',
        address: 'Synthetic street 1',
        coverPhotoId: null,
      });
      insertEntity(writer, 'photo', photoRow(PHOTO_ID));
      insertEntity(writer, 'photo', photoRow(OVERLAY_PHOTO_ID));
    });
  });

  afterEach(() => {
    vi.mocked(checkJsonColumnValue).mockClear();
    if (opened.client.open) opened.client.close();
  });

  describe('the ADR-0041 schemas of annotation and calibration', () => {
    const calibrationRow = (pointA: string, pointB: string): NewRow<'calibration'> => ({
      id: CALIBRATION_ID,
      photoId: PHOTO_ID,
      pointA,
      pointB,
      realLengthCm: 100,
    });

    it('inserts an annotation whose points pass the schema, with its change_log entry', () => {
      const entriesBefore = changeLogCount();

      const stored = write((writer) => insertEntity(writer, 'annotation', annotationRow()));

      expect(stored).toMatchObject({ id: ANNOTATION_ID, points: POINTS_JSON });
      expect(opened.database.select().from(annotation).all()).toHaveLength(1);
      expect(changeLogCount()).toBe(entriesBefore + 1);
    });

    it('stores the text an encoder builds with exactly the keys of the format', () => {
      const encoded = encodeAnnotationPoints('line', [
        { x: 0.25, y: 0.5, label: 'Synthetic' } as NormalizedPoint,
        { x: 0.75, y: 0.5 },
      ]);
      if (!encoded.ok) throw new Error(encoded.error);

      write((writer) =>
        insertEntity(writer, 'annotation', { ...annotationRow(), points: encoded.value }),
      );

      const [row] = opened.database.select().from(annotation).all();
      const stored = JSON.parse(row?.points ?? 'null') as { points: object[] };
      expect(Object.keys(stored)).toEqual(['v', 'points']);
      expect(stored.points.map((point) => Object.keys(point))).toEqual([
        ['x', 'y'],
        ['x', 'y'],
      ]);
    });

    it('refuses unversioned points before SQL: no row, no change_log entry, no value in the error', () => {
      const entriesBefore = changeLogCount();

      const rejection = rejectionOf(() =>
        write((writer) =>
          insertEntity(writer, 'annotation', {
            ...annotationRow(),
            points: UNVERSIONED_POINTS_JSON,
          }),
        ),
      );

      expect(rejection).toMatchObject({
        code: 'invalidJsonValue',
        entity: 'annotation',
        column: 'points',
      });
      expect(rejection.message).not.toContain('0.125');
      expect(opened.database.select().from(annotation).all()).toEqual([]);
      expect(changeLogCount()).toBe(entriesBefore);
    });

    it('inserts a calibration whose points pass the schema', () => {
      const stored = write((writer) =>
        insertEntity(
          writer,
          'calibration',
          calibrationRow('{"v":1,"x":0.25,"y":0.5}', '{"v":1,"x":0.75,"y":0.5}'),
        ),
      );

      expect(stored).toMatchObject({ pointA: '{"v":1,"x":0.25,"y":0.5}' });
    });

    it.each([
      ['point_a', '{"x":0.25,"y":0.5}', '{"v":1,"x":0.75,"y":0.5}'],
      ['point_b', '{"v":1,"x":0.25,"y":0.5}', '{"v":2,"x":0.75,"y":0.5}'],
    ])('refuses a calibration with a broken %s', (column, pointA, pointB) => {
      const rejection = rejectionOf(() =>
        write((writer) => insertEntity(writer, 'calibration', calibrationRow(pointA, pointB))),
      );

      expect(rejection).toMatchObject({ code: 'invalidJsonValue', column });
      expect(opened.database.select().from(calibration).all()).toEqual([]);
    });

    it('refuses an update to points out of range and leaves the row as it was', () => {
      insertAnnotationRaw();
      const before = opened.database.select().from(annotation).all();

      const rejection = rejectionOf(() =>
        write((writer) =>
          updateEntity(writer, 'annotation', ANNOTATION_ID, {
            points: '{"v":1,"points":[{"x":1.5,"y":0.5}]}',
          }),
        ),
      );

      expect(rejection).toMatchObject({ code: 'invalidJsonValue', column: 'points' });
      expect(opened.database.select().from(annotation).all()).toEqual(before);
    });
  });

  describe('the JSON columns of photo_alignment with their ADR-0043 schemas', () => {
    const insertAlignmentRaw = (): void =>
      insertRaw(
        `INSERT INTO photo_alignment (id, base_photo_id, overlay_photo_id, transform,
           control_points, error_px, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1.5, ?, ?)`,
        ALIGNMENT_ID,
        PHOTO_ID,
        OVERLAY_PHOTO_ID,
        ALIGNMENT_TRANSFORM_JSON,
        CONTROL_POINTS_JSON,
        CREATED_AT,
        CREATED_AT,
      );

    it('inserts a row of format version 1 with its change_log entry', () => {
      const entriesBefore = changeLogCount();

      write((writer) =>
        insertEntity(writer, 'photo_alignment', {
          id: ALIGNMENT_ID,
          basePhotoId: PHOTO_ID,
          overlayPhotoId: OVERLAY_PHOTO_ID,
          transform: ALIGNMENT_TRANSFORM_JSON,
          controlPoints: CONTROL_POINTS_JSON,
          errorPx: 0.25,
        }),
      );

      expect(opened.database.select().from(photoAlignment).all()).toMatchObject([
        {
          id: ALIGNMENT_ID,
          transform: ALIGNMENT_TRANSFORM_JSON,
          controlPoints: CONTROL_POINTS_JSON,
        },
      ]);
      expect(changeLogCount()).toBe(entriesBefore + 1);
    });

    it.each([
      ['transform', { transform: TRANSFORM_JSON }],
      ['control_points', { controlPoints: '{"v":1,"pairs":[]}' }],
    ] as const)(
      'refuses an update that sets %s to a value without the format and leaves the row as it was',
      (column, patch) => {
        insertAlignmentRaw();
        const before = opened.database.select().from(photoAlignment).all();
        const entriesBefore = changeLogCount();

        const rejection = rejectionOf(() =>
          write((writer) => updateEntity(writer, 'photo_alignment', ALIGNMENT_ID, patch)),
        );

        expect(rejection).toMatchObject({
          code: 'invalidJsonValue',
          entity: 'photo_alignment',
          column,
        });
        expect(rejection.message).not.toContain('scale');
        expect(rejection.message).not.toContain('0.75');
        expect(opened.database.select().from(photoAlignment).all()).toEqual(before);
        expect(changeLogCount()).toBe(entriesBefore);
      },
    );

    it('still updates the other columns of a table with JSON', () => {
      insertAnnotationRaw();

      const outcome = write((writer) =>
        updateEntity(writer, 'annotation', ANNOTATION_ID, { label: 'Synthetic cable' }),
      );

      expect(outcome.changed).toBe(true);
      expect(outcome.row).toMatchObject({ label: 'Synthetic cable', points: POINTS_JSON });
    });
  });

  describe('a JSON value over 1 MiB in UTF-8 (ADR-0012 R6, #93)', () => {
    /** Well-formed JSON of 1 MiB + 3 bytes, so only its size can refuse it. */
    const OVERSIZED_JSON = `[${'0,'.repeat(TEXT_VALUE_MAX_BYTES / 2)}0]`;

    const insertAlignmentRaw = (): void =>
      insertRaw(
        `INSERT INTO photo_alignment (id, base_photo_id, overlay_photo_id, transform,
           control_points, error_px, created_at, updated_at)
         VALUES (?, ?, ?, '{}', '[]', 1.5, ?, ?)`,
        ALIGNMENT_ID,
        PHOTO_ID,
        OVERLAY_PHOTO_ID,
        CREATED_AT,
        CREATED_AT,
      );

    /** How often `JSON.parse` ran during `run`, and what `run` threw. */
    function parsesDuring(run: () => unknown): {
      readonly parseCalls: number;
      readonly rejection: EntityWriteRejectedError;
    } {
      const parse = vi.spyOn(JSON, 'parse');
      try {
        const rejection = rejectionOf(run);
        return { parseCalls: parse.mock.calls.length, rejection };
      } finally {
        parse.mockRestore();
      }
    }

    it.each([
      [
        'an insert of annotation.points',
        'annotation',
        'points',
        (writer: Writer): void => {
          insertEntity(writer, 'annotation', { ...annotationRow(), points: OVERSIZED_JSON });
        },
      ],
      [
        'an update of photo_alignment.control_points',
        'photo_alignment',
        'control_points',
        (writer: Writer): void => {
          updateEntity(writer, 'photo_alignment', ALIGNMENT_ID, { controlPoints: OVERSIZED_JSON });
        },
      ],
    ])(
      '3: refuses %s as valueTooLarge before the JSON check, without JSON.parse',
      (_case, entity, column, change) => {
        insertAlignmentRaw();
        const alignmentsBefore = opened.database.select().from(photoAlignment).all();
        const entriesBefore = changeLogCount();

        const { parseCalls, rejection } = parsesDuring(() => write(change));

        expect(rejection).toMatchObject({ code: 'valueTooLarge', entity, column });
        expect(checkJsonColumnValue).not.toHaveBeenCalled();
        expect(parseCalls).toBe(0);
        expect(opened.database.select().from(annotation).all()).toEqual([]);
        expect(opened.database.select().from(photoAlignment).all()).toEqual(alignmentsBefore);
        expect(changeLogCount()).toBe(entriesBefore);
      },
    );
  });

  describe('U+0000 and a lone surrogate in a JSON value (#98)', () => {
    // As escapes only: the characters themselves never appear in the source.
    it.each([
      ['U+0000', 'nulCharacter', `${POINTS_JSON}\u0000`],
      ['a lone surrogate', 'loneSurrogate', '[{"x":0.125,"y":0.875,"label":"\uD83C"}]'],
    ])(
      'refuses %s in annotation.points before the JSON check, so nothing parses it',
      (_case, code, points) => {
        const entriesBefore = changeLogCount();

        const rejection = rejectionOf(() =>
          write((writer) => insertEntity(writer, 'annotation', { ...annotationRow(), points })),
        );

        expect(rejection).toMatchObject({ code, entity: 'annotation', column: 'points' });
        expect(checkJsonColumnValue).not.toHaveBeenCalled();
        expect(opened.database.select().from(annotation).all()).toEqual([]);
        expect(changeLogCount()).toBe(entriesBefore);
      },
    );
  });

  describe('measurement (no JSON column, REAL and boolean columns)', () => {
    const typeOfDistance = (): unknown =>
      opened.client.prepare('SELECT typeof(distance_cm) AS type FROM measurement').get();

    it('inserts a measurement for an existing annotation, with its boolean and REAL as given', () => {
      insertAnnotationRaw();

      const stored = write((writer) =>
        insertEntity(writer, 'measurement', {
          id: MEASUREMENT_ID,
          annotationId: ANNOTATION_ID,
          reference: 'floor',
          distanceCm: 30.5,
          isEstimated: true,
        }),
      );

      expect(stored).toMatchObject({ distanceCm: 30.5, isEstimated: true });
      expect(opened.client.prepare('SELECT is_estimated AS flag FROM measurement').get()).toEqual({
        flag: 1,
      });
      expect(typeOfDistance()).toEqual({ type: 'real' });
    });

    it('updates distance_cm and is_estimated and logs both columns', () => {
      insertAnnotationRaw();
      insertRaw(
        `INSERT INTO measurement (id, annotation_id, reference, distance_cm, created_at, updated_at)
         VALUES (?, ?, 'floor', 30.5, ?, ?)`,
        MEASUREMENT_ID,
        ANNOTATION_ID,
        CREATED_AT,
        CREATED_AT,
      );

      const outcome = write((writer) =>
        updateEntity(writer, 'measurement', MEASUREMENT_ID, {
          distanceCm: 42.25,
          isEstimated: true,
        }),
      );

      expect(outcome.row).toMatchObject({ distanceCm: 42.25, isEstimated: true });
      expect(opened.database.select().from(measurement).all()[0]?.distanceCm).toBe(42.25);
      expect(typeOfDistance()).toEqual({ type: 'real' });
      const entries = opened.database.select().from(changeLog).all();
      expect(entries.at(-1)).toMatchObject({
        entity: 'measurement',
        op: 'update',
        changedFields: encodeChangedFields(['distance_cm', 'is_estimated']),
      });
    });
  });

  describe('the JSON check (mocked)', () => {
    it('writes the value the schema accepts, after checking the column', () => {
      vi.mocked(checkJsonColumnValue).mockReturnValueOnce(null);

      const stored = write((writer) => insertEntity(writer, 'annotation', annotationRow()));

      expect(stored).toMatchObject({ id: ANNOTATION_ID, points: POINTS_JSON });
      expect(checkJsonColumnValue).toHaveBeenCalledWith(
        { table: 'annotation', column: 'points' },
        POINTS_JSON,
      );
    });

    it('refuses a value the schema rejects, as invalidJsonValue', () => {
      vi.mocked(checkJsonColumnValue).mockReturnValueOnce('invalid');

      const rejection = rejectionOf(() =>
        write((writer) => insertEntity(writer, 'annotation', annotationRow())),
      );

      expect(rejection).toMatchObject({ code: 'invalidJsonValue', column: 'points' });
      expect(rejection.message).not.toContain('0.125');
      expect(opened.database.select().from(annotation).all()).toEqual([]);
    });
  });
});
