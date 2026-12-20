/**
 * `CalibrationRepository` (#217): setting, replacing and reading the calibration of a Photo, with
 * the broken values of ADR-0041 §6. On real SQLite, also on `openExpoLikeDatabase`, which keeps
 * statements active as expo-sqlite does (#127). Synthetic data only; no real photo or file.
 */
import { randomFillSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import type { CalibrationInput } from '../entities/calibration';
import { estimateLengthCm } from '../entities/length-estimate';
import type { PhotoInput } from '../entities/photo';
import { runMigrations } from '../migrations/runner';
import { changeLog } from '../schema/change-log';
import { calibration } from '../schema/drawing';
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
import { createCalibrationRepository, type CalibrationRepository } from './calibration-repository';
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
const CALIBRATION_A = '019a8f3c-5e2b-7d41-9c3a-000000000c01';
const CALIBRATION_B = '019a8f3c-5e2b-7d41-9c3a-000000000c02';
const CALIBRATION_C = '019a8f3c-5e2b-7d41-9c3a-000000000c03';
const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';

/** A moment in 2026, before the stepping clock's first reading. */
const TAKEN_AT = 1_790_000_000_000;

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

/** 100 cm across 0.8 of PHOTO's width; `input` changes or adds fields. */
const reference = (input: Partial<CalibrationInput> = {}): CalibrationInput => ({
  photoId: PHOTO_ID,
  pointA: { x: 0.1, y: 0.5 },
  pointB: { x: 0.9, y: 0.5 },
  realLengthCm: 100,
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

describe('CalibrationRepository', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: RepositoryContext;
  let calibrations: CalibrationRepository;

  /** The calibrations and the log as stored. */
  const contents = () => ({
    calibrations: opened.database.select().from(calibration).all(),
    changeLog: opened.database.select().from(changeLog).all(),
  });

  /** Stores a calibration of PHOTO past the write helpers, as a crafted backup could have. */
  const seedStored = (id: EntityId, pointA: string, pointB: string, realLengthCm = 100): void => {
    opened.client
      .prepare(
        `INSERT INTO calibration (id, photo_id, point_a, point_b, real_length_cm, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, PHOTO_ID, pointA, pointB, realLengthCm, TEST_START, TEST_START);
  };

  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    calibrations = createCalibrationRepository(context);
    seedChain(context);
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('set', () => {
    it('stores a calibration with its insert entry, the points as ADR-0041 text', () => {
      const logBefore = contents().changeLog.length;

      const stored = valueOf(
        calibrations.set(
          CALIBRATION_A,
          reference({ pointA: { x: 0.12345678, y: 0.5 }, realLengthCm: 2.5 }),
        ),
      );

      const writtenAt = clock.readings.at(-1);
      expect(stored).toStrictEqual({
        id: CALIBRATION_A,
        photoId: PHOTO_ID,
        pointA: { x: 0.123457, y: 0.5 },
        pointB: { x: 0.9, y: 0.5 },
        realLengthCm: 2.5,
        createdAt: writtenAt,
        updatedAt: writtenAt,
        deletedAt: null,
      });
      const after = contents();
      expect(after.calibrations).toStrictEqual([
        asStoredRow({
          ...stored,
          pointA: '{"v":1,"x":0.123457,"y":0.5}',
          pointB: '{"v":1,"x":0.9,"y":0.5}',
        }),
      ]);
      expect(after.changeLog.slice(logBefore)).toEqual([
        expect.objectContaining({
          entity: 'calibration',
          entityId: CALIBRATION_A,
          op: 'insert',
          changedAt: writtenAt,
        }),
      ]);
    });

    it('replaces the active calibration in one transaction, the old one going to the trash', () => {
      valueOf(calibrations.set(CALIBRATION_A, reference()));
      const logBefore = contents().changeLog.length;

      const replaced = valueOf(
        calibrations.set(
          CALIBRATION_B,
          reference({ pointB: { x: 0.5, y: 0.5 }, realLengthCm: 40 }),
        ),
      );

      const writtenAt = clock.readings.at(-1);
      expect(calibrations.getByPhoto(PHOTO_ID)).toStrictEqual(replaced);
      const after = contents();
      expect(after.calibrations).toEqual([
        expect.objectContaining({
          id: CALIBRATION_A,
          deletedAt: writtenAt,
          trashGroupId: CALIBRATION_A,
        }),
        expect.objectContaining({ id: CALIBRATION_B, deletedAt: null, realLengthCm: 40 }),
      ]);
      expect(after.changeLog.slice(logBefore)).toEqual([
        expect.objectContaining({ entityId: CALIBRATION_A, op: 'delete', changedAt: writtenAt }),
        expect.objectContaining({ entityId: CALIBRATION_B, op: 'insert', changedAt: writtenAt }),
      ]);
    });

    it('replaces a broken calibration without parsing it (ADR-0041 §6)', () => {
      seedStored(CALIBRATION_A, 'not json', '{"v":2,"x":0,"y":0}');

      valueOf(calibrations.set(CALIBRATION_B, reference()));

      expect(calibrations.getByPhoto(PHOTO_ID)).toMatchObject({ id: CALIBRATION_B });
      expect(contents().calibrations).toEqual([
        expect.objectContaining({ id: CALIBRATION_A, trashGroupId: CALIBRATION_A }),
        expect.objectContaining({ id: CALIBRATION_B, deletedAt: null }),
      ]);
    });

    it('keeps the calibration of another photo', () => {
      valueOf(calibrations.set(CALIBRATION_A, reference({ photoId: OTHER_PHOTO_ID })));

      valueOf(calibrations.set(CALIBRATION_B, reference()));

      expect(calibrations.getByPhoto(OTHER_PHOTO_ID)).toMatchObject({ id: CALIBRATION_A });
      expect(calibrations.getByPhoto(PHOTO_ID)).toMatchObject({ id: CALIBRATION_B });
    });

    it('leaves the old calibration active if the new one cannot be stored', () => {
      valueOf(calibrations.set(CALIBRATION_A, reference()));
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => calibrations.set(CALIBRATION_B, reference()));

      expect(error.detail).toMatchObject({ code: 'write-failed' });
      expect(contents()).toStrictEqual(before);
    });

    it('refuses an id that is no UUID v7 and keeps the old calibration', () => {
      valueOf(calibrations.set(CALIBRATION_A, reference()));
      const before = contents();

      const error = rejectionOf(() => calibrations.set('calibration-2', reference()));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'calibration' });
      expect(contents()).toStrictEqual(before);
    });

    it('throws entity-exists on a retry whose first try landed', () => {
      valueOf(calibrations.set(CALIBRATION_A, reference()));
      const before = contents();

      const error = databaseErrorOf(() => calibrations.set(CALIBRATION_A, reference()));

      expect(error.detail).toEqual({
        code: 'entity-exists',
        entity: 'calibration',
        id: CALIBRATION_A,
      });
      expect(contents()).toStrictEqual(before);
    });

    it('returns every invalid field before any SQL', () => {
      opened.client.close();

      expect(calibrations.set(CALIBRATION_A, reference({ photoId: '', realLengthCm: 0 }))).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'photoId', code: 'required' },
            { field: 'realLengthCm', code: 'outOfRange', min: 0.1, max: 10_000 },
          ],
        },
      });
    });

    it.each([
      ['equal points', { x: 0.25, y: 0.75 }, { x: 0.25, y: 0.75 }],
      ['points equal after rounding', { x: 0.2500001, y: 0.75 }, { x: 0.2499999, y: 0.75 }],
    ])('refuses %s as samePoints before any SQL', (_case, pointA, pointB) => {
      opened.client.close();

      expect(calibrations.set(CALIBRATION_A, reference({ pointA, pointB }))).toEqual({
        ok: false,
        error: { kind: 'samePoints' },
      });
    });

    it.each([
      ['point_a', { pointA: { x: 1.5, y: 0.5 } }],
      ['point_b', { pointB: { x: 0.5, y: Number.NaN } }],
    ])('refuses an invalid %s as invalidJsonValue before any SQL', (column, change) => {
      opened.client.close();

      const error = rejectionOf(() => calibrations.set(CALIBRATION_A, reference(change)));

      expect(error).toMatchObject({ code: 'invalidJsonValue', entity: 'calibration', column });
    });

    it.each([
      ['missing', MISSING_ID, 'entity-not-found'],
      ['in the trash', PHOTO_ID, 'entity-deleted'],
    ])('refuses a photo that is %s and writes nothing', (_case, photoId, code) => {
      trashRow(context, 'photo', PHOTO_ID);
      const before = contents();

      const error = databaseErrorOf(() => calibrations.set(CALIBRATION_A, reference({ photoId })));

      expect(error.detail).toEqual({ code, entity: 'photo', id: photoId });
      expect(contents()).toStrictEqual(before);
    });

    it('refuses a photo whose wall is in the trash and writes nothing', () => {
      trashRow(context, 'wall', WALL_ID);
      const before = contents();

      const error = databaseErrorOf(() => calibrations.set(CALIBRATION_A, reference()));

      expect(error.detail).toEqual({ code: 'entity-deleted', entity: 'wall', id: WALL_ID });
      expect(contents()).toStrictEqual(before);
    });

    it('lets the trash refuse to restore a replaced calibration while another is active', () => {
      valueOf(calibrations.set(CALIBRATION_A, reference()));
      valueOf(calibrations.set(CALIBRATION_B, reference()));

      const error = databaseErrorOf(() =>
        createTrashRepository(context).restore({ entity: 'calibration', id: CALIBRATION_A }),
      );

      expect(error.detail).toMatchObject({
        code: 'restore-blocked',
        reference: null,
        blockedBy: { state: 'active', entity: 'calibration', id: CALIBRATION_B },
      });
    });
  });

  describe('getByPhoto', () => {
    it('is null for a photo without calibration, for a missing one and after the trash', () => {
      expect(calibrations.getByPhoto(PHOTO_ID)).toBeNull();
      expect(calibrations.getByPhoto(MISSING_ID)).toBeNull();

      valueOf(calibrations.set(CALIBRATION_A, reference()));
      trashRow(context, 'calibration', CALIBRATION_A);

      expect(calibrations.getByPhoto(PHOTO_ID)).toBeNull();
    });

    it('reads stored points with extra keys and more digits as they are (ADR-0041 §1, §4)', () => {
      seedStored(CALIBRATION_A, '{"v":1,"x":0.12345678,"y":0.5,"z":1}', '{"v":1,"x":0.9,"y":0.5}');

      const stored = calibrations.getByPhoto(PHOTO_ID);

      expect(stored).toMatchObject({ id: CALIBRATION_A, pointB: { x: 0.9, y: 0.5 } });
      // `toStrictEqual` fails on an extra key such as `z`.
      expect(stored?.pointA).toStrictEqual({ x: 0.12345678, y: 0.5 });
    });

    it.each([
      ['point_a', 'not json', '{"v":1,"x":0.9,"y":0.5}', 'not-json'],
      ['point_a', '{"x":0.1,"y":0.5}', '{"v":1,"x":0.9,"y":0.5}', 'unknown-version'],
      ['point_b', '{"v":1,"x":0.1,"y":0.5}', '{"v":2,"x":0.9,"y":0.5}', 'unknown-version'],
      ['point_b', '{"v":1,"x":0.1,"y":0.5}', '{"v":1,"x":1.5,"y":0.5}', 'invalid-format'],
    ])('throws invalid-stored-value for a broken %s', (column, pointA, pointB, reason) => {
      seedStored(CALIBRATION_A, pointA, pointB);

      const error = databaseErrorOf(() => calibrations.getByPhoto(PHOTO_ID));

      expect(error.detail).toEqual({
        code: 'invalid-stored-value',
        table: 'calibration',
        id: CALIBRATION_A,
        column,
        reason,
      });
    });

    it('lets a broken calibration be moved to the trash without parsing it', () => {
      seedStored(CALIBRATION_A, 'not json', 'not json');

      trashRow(context, 'calibration', CALIBRATION_A);

      expect(calibrations.getByPhoto(PHOTO_ID)).toBeNull();
    });

    it('gives no estimate from a stored calibration of zero length (ADR-0041 §3)', () => {
      seedStored(CALIBRATION_A, '{"v":1,"x":0.5,"y":0.5}', '{"v":1,"x":0.5,"y":0.5}');
      const stored = calibrations.getByPhoto(PHOTO_ID);

      expect(
        estimateLengthCm(
          [
            { x: 0.1, y: 0.1 },
            { x: 0.2, y: 0.1 },
          ],
          { widthPx: 4032, heightPx: 3024 },
          stored,
        ),
      ).toStrictEqual({ ok: false, error: 'invalid-calibration' });
    });

    it('throws read-failed if the driver throws', () => {
      opened.client.close();

      const error = databaseErrorOf(() => calibrations.getByPhoto(PHOTO_ID));

      expect(error.detail).toEqual({ code: 'read-failed', entity: 'calibration' });
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId naming photo_id, before any SQL', (_c, id) => {
      opened.client.close();

      const error = rejectionOf(() => calibrations.getByPhoto(id as EntityId));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'calibration', column: 'photo_id' });
    });
  });

  it('A-F4-1 end to end: a set calibration of 100 cm estimates a 50 cm line', () => {
    valueOf(calibrations.set(CALIBRATION_C, reference()));
    const stored = calibrations.getByPhoto(PHOTO_ID);

    const estimate = valueOf(
      estimateLengthCm(
        [
          { x: 0.2, y: 0.1 },
          { x: 0.6, y: 0.1 },
        ],
        { widthPx: 4032, heightPx: 3024 },
        stored,
      ),
    );

    expect(estimate.isEstimated).toBe(true);
    expect(Math.abs(estimate.lengthCm - 50)).toBeLessThanOrEqual(1);
  });
});

describe('CalibrationRepository on the expo-sqlite stand-in (#127)', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-calibrations-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('sets, replaces and reads a calibration and leaves no statement active', () => {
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
      const calibrations = createCalibrationRepository(context);

      valueOf(calibrations.set(CALIBRATION_A, reference()));
      valueOf(calibrations.set(CALIBRATION_B, reference({ realLengthCm: 50 })));

      expect(calibrations.getByPhoto(PHOTO_ID)).toMatchObject({
        id: CALIBRATION_B,
        realLengthCm: 50,
      });
      expect(opened.activeStatements()).toBe(0);
      expect(vacuumIntoError(opened.db, join(directory, 'probe.db'))).toBeNull();
    } finally {
      opened.close();
    }
  });
});
