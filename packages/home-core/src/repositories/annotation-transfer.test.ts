/**
 * `PhotoAlignmentRepository.transferAnnotations` (#251; spec F7, A-F7-2; ADR-0043 §7): the active
 * markings of the overlay photo become new markings of the base photo, mapped by the stored
 * alignment, with their measurements as "ca.", all or nothing in one transaction. On real
 * SQLite, also on `openExpoLikeDatabase` (#127). Synthetic data only; no real photo or file.
 */
import { randomFillSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import type { ControlPointPair } from '../entities/alignment-geometry';
import type { AnnotationInput } from '../entities/annotation';
import { transferAnnotationPoints } from '../entities/annotation-transfer';
import type { NormalizedPoint } from '../entities/drawing-format';
import type { PhotoInput } from '../entities/photo';
import { runMigrations } from '../migrations/runner';
import { changeLog } from '../schema/change-log';
import { annotation, measurement } from '../schema/drawing';
import { ensureDeviceId } from '../store/device-id';
import type { EntityId, IdGenerator } from '../sync';
import { openExpoLikeDatabase, vacuumIntoError } from '../testing/expo-like-database';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  databaseErrorOf,
  failChangeLogInserts,
  NON_STRING_IDS,
  rejectionOf,
  steppingClock,
  trashRow,
  valueOf,
} from '../testing/repository-test-kit';
import { createUuidV7Generator } from '../uuid';
import { createAnnotationRepository } from './annotation-repository';
import type { RepositoryContext } from './context';
import { createFloorRepository } from './floor-repository';
import { createMeasurementRepository } from './measurement-repository';
import { createPhotoRepository } from './photo-repository';
import {
  createPhotoAlignmentRepository,
  type PhotoAlignmentRepository,
} from './photo-alignment-repository';
import { createPropertyRepository } from './property-repository';
import { createRoomRepository } from './room-repository';
import { createWallRepository } from './wall-repository';

const id = (suffix: string): EntityId => `019a8f3c-5e2b-7d41-9c3a-${suffix.padStart(12, '0')}`;
const PROPERTY_ID = id('1');
const FLOOR_ID = id('11');
const ROOM_ID = id('31');
const WALL_ID = id('51');
const OTHER_WALL_ID = id('52');
/** The finished wall. */
const BASE_ID = id('a1');
/** The shell ("Rohbau"), laid over the base photo. */
const OVERLAY_ID = id('a2');
const ALIGNMENT_ID = id('e01');
const REVERSE_ALIGNMENT_ID = id('e02');
const LINES = [id('b01'), id('b02'), id('b03')] as const;
const OUTSIDE_LINE = id('b04');
const BASE_LINE = id('b05');
const MEASUREMENTS = [id('c01'), id('c02'), id('c03')] as const;
const MISSING_ID = id('ff');

const BASE_SIZE = { widthPx: 4032, heightPx: 3024 } as const;
const OVERLAY_SIZE = { widthPx: 3000, heightPx: 2000 } as const;

/** Two control points far apart on both photos, the overlay turned and scaled a little. */
const PAIRS: readonly [ControlPointPair, ControlPointPair] = [
  { base: { x: 0.1, y: 0.5 }, overlay: { x: 0.2, y: 0.4 } },
  { base: { x: 0.9, y: 0.5 }, overlay: { x: 0.8, y: 0.45 } },
];

/** Three lines on the shell photo that land well inside the base photo (A-F7-2). */
const LINE_POINTS: readonly (readonly [NormalizedPoint, NormalizedPoint])[] = [
  [
    { x: 0.3, y: 0.35 },
    { x: 0.7, y: 0.35 },
  ],
  [
    { x: 0.4, y: 0.3 },
    { x: 0.4, y: 0.6 },
  ],
  [
    { x: 0.25, y: 0.5 },
    { x: 0.75, y: 0.55 },
  ],
];

const photoInput = (
  photoId: EntityId,
  size: typeof BASE_SIZE | typeof OVERLAY_SIZE,
): PhotoInput => ({
  propertyId: PROPERTY_ID,
  roomId: ROOM_ID,
  wallId: WALL_ID,
  filePath: `photo/${photoId}.jpg`,
  ...size,
  stage: photoId === OVERLAY_ID ? 'shell' : 'finished',
  takenAt: 1_790_000_000_000,
});

const line = (photoId: EntityId, points: readonly NormalizedPoint[]): AnnotationInput => ({
  photoId,
  kind: 'line',
  utilityType: 'power',
  points,
  label: 'Steckdose Bad',
  note: null,
});

/** Lowercase UUIDs v7 in form, one per call, from `f001` on. */
function sequentialIds(): IdGenerator & { readonly issued: EntityId[] } {
  const issued: EntityId[] = [];
  const next = () => {
    const created = id(`f${String(issued.length + 1).padStart(3, '0')}`);
    issued.push(created);
    return created;
  };
  return Object.assign(next, { issued });
}

/** The chain, both photos of WALL and the alignment of OVERLAY on BASE. */
function seed(context: RepositoryContext): PhotoAlignmentRepository {
  valueOf(createPropertyRepository(context).create(PROPERTY_ID, { name: 'Haus am See' }));
  valueOf(createFloorRepository(context).create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }));
  valueOf(createRoomRepository(context).create(ROOM_ID, { floorId: FLOOR_ID, name: 'Bad' }));
  const walls = createWallRepository(context);
  valueOf(walls.create(WALL_ID, { roomId: ROOM_ID, name: 'Nordwand' }));
  valueOf(walls.create(OTHER_WALL_ID, { roomId: ROOM_ID, name: 'Südwand' }));
  const photos = createPhotoRepository(context);
  valueOf(photos.create(BASE_ID, photoInput(BASE_ID, BASE_SIZE)));
  valueOf(photos.create(OVERLAY_ID, photoInput(OVERLAY_ID, OVERLAY_SIZE)));
  const alignments = createPhotoAlignmentRepository(context);
  valueOf(
    alignments.set(ALIGNMENT_ID, {
      basePhotoId: BASE_ID,
      overlayPhotoId: OVERLAY_ID,
      controlPoints: PAIRS,
    }),
  );
  return alignments;
}

/** The three lines of A-F7-2 on the shell photo, each with a typed distance to the floor. */
function seedLines(context: RepositoryContext): void {
  const annotations = createAnnotationRepository(context);
  const measurements = createMeasurementRepository(context);
  LINES.forEach((lineId, index) => {
    valueOf(annotations.create(lineId, line(OVERLAY_ID, LINE_POINTS[index]!)));
    valueOf(
      measurements.create(MEASUREMENTS[index]!, {
        annotationId: lineId,
        reference: 'floor',
        distanceCm: 30 + index,
      }),
    );
  });
}

describe('PhotoAlignmentRepository.transferAnnotations', () => {
  let opened: MigratedTestDatabase;
  let context: RepositoryContext;
  let alignments: PhotoAlignmentRepository;

  /** Every annotation, measurement and log entry as stored. */
  const contents = () => ({
    annotations: opened.database.select().from(annotation).all(),
    measurements: opened.database.select().from(measurement).all(),
    changeLog: opened.database.select().from(changeLog).all(),
  });

  const activeOn = (photoId: EntityId) =>
    contents().annotations.filter((row) => row.photoId === photoId && row.deletedAt === null);

  const setPhotoSize = (photoId: EntityId, column: 'width_px' | 'height_px', value: number) => {
    opened.client.prepare(`UPDATE photo SET ${column} = ? WHERE id = ?`).run(value, photoId);
  };

  beforeEach(() => {
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
    alignments = seed(context);
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  it('A-F7-2: the 3 lines of the shell photo land on the base photo, measurements as "ca."', () => {
    seedLines(context);
    const before = contents();
    const alignment = alignments.getByPair(BASE_ID, OVERLAY_ID);
    if (alignment === null) throw new Error('no alignment');
    const newId = sequentialIds();

    const result = valueOf(alignments.transferAnnotations(ALIGNMENT_ID, newId));

    expect(result).toMatchObject({ alreadyTransferred: 0, skippedOutside: 0, skippedInvalid: 0 });
    expect(result.transferred).toHaveLength(3);
    result.transferred.forEach(({ annotation: copy, measurements: copies }, index) => {
      const expectedText = transferAnnotationPoints(
        'line',
        LINE_POINTS[index]!,
        alignment.transform,
        OVERLAY_SIZE,
        BASE_SIZE,
      );
      if (!expectedText.ok) throw new Error('expected the line inside the base photo');
      expect(copy).toMatchObject({
        photoId: BASE_ID,
        kind: 'line',
        utilityType: 'power',
        label: 'Steckdose Bad',
        note: null,
        sourceAnnotationId: LINES[index],
        isTransferred: true,
        points: JSON.parse(expectedText.value).points,
      });
      expect(copies).toEqual([
        expect.objectContaining({
          annotationId: copy.id,
          reference: 'floor',
          distanceCm: 30 + index,
          isEstimated: true,
        }),
      ]);
    });
    expect(activeOn(BASE_ID)).toHaveLength(3);
    // Every new row comes with its insert entry; the overlay's rows stay as they were.
    const after = contents();
    expect(after.changeLog.slice(before.changeLog.length)).toEqual(
      newId.issued.map((issuedId) => expect.objectContaining({ op: 'insert', entityId: issuedId })),
    );
    expect(newId.issued).toHaveLength(6);
    for (const row of before.annotations) expect(after.annotations).toContainEqual(row);
    for (const row of before.measurements) expect(after.measurements).toContainEqual(row);
  });

  it('creates no duplicates when transferring a second time', () => {
    seedLines(context);
    valueOf(alignments.transferAnnotations(ALIGNMENT_ID, sequentialIds()));
    const before = contents();
    const newId = sequentialIds();

    const result = valueOf(alignments.transferAnnotations(ALIGNMENT_ID, newId));

    expect(result).toEqual({
      transferred: [],
      alreadyTransferred: 3,
      skippedOutside: 0,
      skippedInvalid: 0,
    });
    expect(newId.issued).toEqual([]);
    expect(contents()).toStrictEqual(before);
  });

  it('transfers again only a copy the user moved to the trash', () => {
    seedLines(context);
    const first = valueOf(alignments.transferAnnotations(ALIGNMENT_ID, sequentialIds()));
    trashRow(context, 'annotation', first.transferred[1]!.annotation.id);
    const newId = Object.assign(() => id(`f1${String(newId.count++)}`), { count: 0 });

    const result = valueOf(alignments.transferAnnotations(ALIGNMENT_ID, newId));

    expect(result.alreadyTransferred).toBe(2);
    expect(result.transferred.map((t) => t.annotation.sourceAnnotationId)).toEqual([LINES[1]]);
    expect(activeOn(BASE_ID)).toHaveLength(3);
  });

  it('never transfers a marking or a measurement in the trash', () => {
    seedLines(context);
    trashRow(context, 'annotation', LINES[0]);
    trashRow(context, 'measurement', MEASUREMENTS[1]);

    const result = valueOf(alignments.transferAnnotations(ALIGNMENT_ID, sequentialIds()));

    expect(result.transferred.map((t) => t.annotation.sourceAnnotationId)).toEqual([
      LINES[1],
      LINES[2],
    ]);
    expect(result.transferred.map((t) => t.measurements.length)).toEqual([0, 1]);
  });

  it('skips a marking that would land outside the base photo and transfers the others', () => {
    seedLines(context);
    // The overlay's top left corner lands left of the base photo (tx < 0).
    valueOf(
      createAnnotationRepository(context).create(
        OUTSIDE_LINE,
        line(OVERLAY_ID, [
          { x: 0, y: 0 },
          { x: 0.5, y: 0.5 },
        ]),
      ),
    );

    const result = valueOf(alignments.transferAnnotations(ALIGNMENT_ID, sequentialIds()));

    expect(result.skippedOutside).toBe(1);
    expect(result.transferred).toHaveLength(3);
    expect(activeOn(BASE_ID).map((row) => row.sourceAnnotationId)).not.toContain(OUTSIDE_LINE);
  });

  it('skips a marking with broken stored points (ADR-0041 §6) and transfers the others', () => {
    seedLines(context);
    opened.client.prepare('UPDATE annotation SET points = ? WHERE id = ?').run('{"v":9}', LINES[2]);

    const result = valueOf(alignments.transferAnnotations(ALIGNMENT_ID, sequentialIds()));

    expect(result.skippedInvalid).toBe(1);
    expect(result.transferred.map((t) => t.annotation.sourceAnnotationId)).toEqual([
      LINES[0],
      LINES[1],
    ]);
  });

  it('never transfers a marking back to the photo it came from', () => {
    valueOf(createAnnotationRepository(context).create(BASE_LINE, line(BASE_ID, LINE_POINTS[0]!)));
    // BASE laid over OVERLAY: the line of BASE goes to OVERLAY first.
    valueOf(
      alignments.set(REVERSE_ALIGNMENT_ID, {
        basePhotoId: OVERLAY_ID,
        overlayPhotoId: BASE_ID,
        controlPoints: PAIRS.map(({ base, overlay }) => ({ base: overlay, overlay: base })) as [
          ControlPointPair,
          ControlPointPair,
        ],
      }),
    );
    const there = valueOf(alignments.transferAnnotations(REVERSE_ALIGNMENT_ID, sequentialIds()));
    expect(there.transferred).toHaveLength(1);
    const newId = sequentialIds();

    const back = valueOf(alignments.transferAnnotations(ALIGNMENT_ID, newId));

    expect(back).toMatchObject({ transferred: [], alreadyTransferred: 1 });
    expect(activeOn(BASE_ID)).toHaveLength(1);
  });

  it('writes no single marking if a write fails midway', () => {
    seedLines(context);
    const before = contents();
    // The third ID is no UUID v7: `insertEntity` refuses it after two rows were written.
    const ids = [id('f001'), id('f002'), 'not-a-uuid'];
    const newId = () => ids.shift() ?? id('f009');

    const error = rejectionOf(() => alignments.transferAnnotations(ALIGNMENT_ID, newId));

    expect(error).toMatchObject({ code: 'invalidId' });
    expect(contents()).toStrictEqual(before);
  });

  it('writes nothing if the change_log entry fails', () => {
    seedLines(context);
    const before = contents();
    failChangeLogInserts(opened.client);

    const error = databaseErrorOf(() =>
      alignments.transferAnnotations(ALIGNMENT_ID, sequentialIds()),
    );

    expect(error.detail).toMatchObject({ code: 'write-failed' });
    expect(contents()).toStrictEqual(before);
  });

  it('throws entity-exists for an ID that is stored already and writes nothing', () => {
    seedLines(context);
    const before = contents();

    const error = databaseErrorOf(() =>
      alignments.transferAnnotations(ALIGNMENT_ID, () => LINES[0]),
    );

    expect(error.detail).toMatchObject({ code: 'entity-exists' });
    expect(contents()).toStrictEqual(before);
  });

  it.each([
    ['a width of 0', BASE_ID, 'width_px', 0],
    ['a negative height', BASE_ID, 'height_px', -1],
    ['an infinite width', OVERLAY_ID, 'width_px', Number.POSITIVE_INFINITY],
    ['a width of 0', OVERLAY_ID, 'width_px', 0],
  ] as const)('transfers nothing for %s of %s (ADR-0043 §1)', (_c, photoId, column, value) => {
    seedLines(context);
    setPhotoSize(photoId, column, value);
    const before = contents();

    expect(alignments.transferAnnotations(ALIGNMENT_ID, sequentialIds())).toEqual({
      ok: false,
      error: { kind: 'invalid-photo-size' },
    });
    expect(contents()).toStrictEqual(before);
  });

  it('transfers nothing once the photos lie on different walls', () => {
    seedLines(context);
    opened.client.prepare('UPDATE photo SET wall_id = ? WHERE id = ?').run(OTHER_WALL_ID, BASE_ID);

    expect(alignments.transferAnnotations(ALIGNMENT_ID, sequentialIds())).toEqual({
      ok: false,
      error: { kind: 'different-walls' },
    });
  });

  it('refuses a missing, trashed or broken alignment and a trashed photo', () => {
    seedLines(context);
    expect(
      databaseErrorOf(() => alignments.transferAnnotations(MISSING_ID, sequentialIds())).detail,
    ).toMatchObject({ code: 'entity-not-found', entity: 'photo_alignment' });

    opened.client
      .prepare('UPDATE photo_alignment SET transform = ? WHERE id = ?')
      .run('not json', ALIGNMENT_ID);
    expect(
      databaseErrorOf(() => alignments.transferAnnotations(ALIGNMENT_ID, sequentialIds())).detail,
    ).toMatchObject({
      code: 'invalid-stored-value',
      table: 'photo_alignment',
      column: 'transform',
    });

    trashRow(context, 'photo_alignment', ALIGNMENT_ID);
    expect(
      databaseErrorOf(() => alignments.transferAnnotations(ALIGNMENT_ID, sequentialIds())).detail,
    ).toMatchObject({ code: 'entity-deleted', entity: 'photo_alignment' });
  });

  it('refuses an alignment whose base photo is in the trash', () => {
    seedLines(context);
    trashRow(context, 'photo', BASE_ID);

    expect(
      databaseErrorOf(() => alignments.transferAnnotations(ALIGNMENT_ID, sequentialIds())).detail,
    ).toMatchObject({ code: 'entity-deleted', entity: 'photo' });
    expect(activeOn(BASE_ID)).toEqual([]);
  });

  it.each(NON_STRING_IDS)('refuses %s as invalidId before any SQL', (_c, given) => {
    opened.client.close();

    expect(
      rejectionOf(() => alignments.transferAnnotations(given as EntityId, sequentialIds())),
    ).toMatchObject({ code: 'invalidId', entity: 'photo_alignment', column: 'id' });
  });
});

describe('transferAnnotations on the expo-sqlite stand-in (#127)', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-transfer-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('transfers the markings and leaves no statement active', () => {
    const opened = openExpoLikeDatabase(join(directory, 'home.db'));
    try {
      setUpConnection(opened.db);
      const clock = steppingClock();
      const { database } = runMigrations(opened.db, {
        clock,
        copyBeforeMigrating: { kind: 'none' },
      });
      if (database === null) throw new Error('the bundled migrations did not run to the end');
      const newId = createUuidV7Generator({
        clock,
        randomValues: (bytes) => randomFillSync(bytes),
      });
      const context: RepositoryContext = {
        db: database,
        clock,
        deviceId: ensureDeviceId(database, newId),
      };
      const alignments = seed(context);
      seedLines(context);

      expect(valueOf(alignments.transferAnnotations(ALIGNMENT_ID, newId)).transferred).toHaveLength(
        3,
      );
      expect(valueOf(alignments.transferAnnotations(ALIGNMENT_ID, newId)).alreadyTransferred).toBe(
        3,
      );
      expect(vacuumIntoError(opened.db, join(directory, 'probe.db'))).toBeNull();
    } finally {
      opened.close();
    }
  });
});
