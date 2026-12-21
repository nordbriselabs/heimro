/**
 * `PhotoAlignmentRepository` (#249): setting, replacing, fine-tuning and reading the alignment of
 * two photos of one wall, with the checks and broken values of ADR-0043. On real SQLite, also on
 * `openExpoLikeDatabase`, which keeps statements active as expo-sqlite does (#127). Synthetic data
 * only; no real photo or file.
 */
import { randomFillSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import {
  encodeAlignmentControlPoints,
  encodeAlignmentTransform,
  parseAlignmentTransform,
} from '../entities/alignment-format';
import {
  alignmentErrorPx,
  computeAlignmentTransform,
  type AlignmentTransform,
  type ControlPointPair,
} from '../entities/alignment-geometry';
import type { PhotoInput } from '../entities/photo';
import type { PhotoAlignmentInput } from '../entities/photo-alignment';
import { runMigrations } from '../migrations/runner';
import { changeLog } from '../schema/change-log';
import { photoAlignment } from '../schema/drawing';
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
import type { RepositoryContext } from './context';
import { createFloorRepository } from './floor-repository';
import { createPhotoRepository } from './photo-repository';
import {
  createPhotoAlignmentRepository,
  type PhotoAlignmentRepository,
} from './photo-alignment-repository';
import { createPropertyRepository } from './property-repository';
import { createRoomRepository } from './room-repository';
import { createTrashRepository } from './trash-repository';
import { createWallRepository } from './wall-repository';

// PROPERTY > FLOOR > ROOM > WALL with BASE and OVERLAY, OTHER_WALL with FOREIGN, ROOM with LOOSE.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000051';
const OTHER_WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000052';
const BASE_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';
const OVERLAY_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a2';
const FOREIGN_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a3';
const LOOSE_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a4';
const ALIGNMENT_A = '019a8f3c-5e2b-7d41-9c3a-000000000e01';
const ALIGNMENT_B = '019a8f3c-5e2b-7d41-9c3a-000000000e02';
const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';

/** A moment in 2026, before the stepping clock's first reading. */
const TAKEN_AT = 1_790_000_000_000;

const BASE_SIZE = { widthPx: 4032, heightPx: 3024 } as const;
const OVERLAY_SIZE = { widthPx: 3000, heightPx: 2000 } as const;

/** A photo of `wallId` (or of ROOM only, for `null`) with every required field. */
const photoInput = (
  id: EntityId,
  wallId: EntityId | null,
  size: { readonly widthPx: number; readonly heightPx: number },
): PhotoInput => ({
  propertyId: PROPERTY_ID,
  roomId: ROOM_ID,
  wallId,
  filePath: `photo/${id}.jpg`,
  ...size,
  stage: wallId === null ? 'finished' : 'before_plaster',
  takenAt: TAKEN_AT,
});

/** Two control points far apart on both photos, the overlay turned and scaled a little. */
const PAIRS: readonly [ControlPointPair, ControlPointPair] = [
  { base: { x: 0.1, y: 0.5 }, overlay: { x: 0.2, y: 0.4 } },
  { base: { x: 0.9, y: 0.5 }, overlay: { x: 0.8, y: 0.45 } },
];

/** The ADR-0043 §3 text of `PAIRS`. */
const PAIRS_TEXT =
  '{"v":1,"pairs":[{"base":{"x":0.1,"y":0.5},"overlay":{"x":0.2,"y":0.4}},' +
  '{"base":{"x":0.9,"y":0.5},"overlay":{"x":0.8,"y":0.45}}]}';

/** A valid transform text of ADR-0043 §2, for rows stored past the repository. */
const TRANSFORM_TEXT = '{"v":1,"tx":0.01,"ty":-0.02,"scale":1.05,"rotation":-2.5}';

/** BASE and OVERLAY with `PAIRS`; `input` changes or adds fields. */
const alignment = (input: Partial<PhotoAlignmentInput> = {}): PhotoAlignmentInput => ({
  basePhotoId: BASE_ID,
  overlayPhotoId: OVERLAY_ID,
  controlPoints: PAIRS,
  ...input,
});

/** The value of a result that must succeed in a test helper. */
function expectOk<T>(result: { readonly ok: true; readonly value: T } | { readonly ok: false }): T {
  if (!result.ok) throw new Error('expected a successful result');
  return result.value;
}

/** What the repository must store for `pairs` on BASE and OVERLAY: the rounded transform text. */
function expectedTransform(pairs = PAIRS): { text: string; transform: AlignmentTransform } {
  const text = expectOk(
    encodeAlignmentTransform(expectOk(computeAlignmentTransform(pairs, BASE_SIZE, OVERLAY_SIZE))),
  );
  return { text, transform: expectOk(parseAlignmentTransform(text)) };
}

/** The chain and the four photos, through the repositories of `context`. */
function seedChain(context: RepositoryContext): void {
  valueOf(createPropertyRepository(context).create(PROPERTY_ID, { name: 'Haus am See' }));
  valueOf(createFloorRepository(context).create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }));
  valueOf(createRoomRepository(context).create(ROOM_ID, { floorId: FLOOR_ID, name: 'Bad' }));
  const walls = createWallRepository(context);
  valueOf(walls.create(WALL_ID, { roomId: ROOM_ID, name: 'Nordwand' }));
  valueOf(walls.create(OTHER_WALL_ID, { roomId: ROOM_ID, name: 'Südwand' }));
  const photos = createPhotoRepository(context);
  valueOf(photos.create(BASE_ID, photoInput(BASE_ID, WALL_ID, BASE_SIZE)));
  valueOf(photos.create(OVERLAY_ID, photoInput(OVERLAY_ID, WALL_ID, OVERLAY_SIZE)));
  valueOf(photos.create(FOREIGN_ID, photoInput(FOREIGN_ID, OTHER_WALL_ID, OVERLAY_SIZE)));
  valueOf(photos.create(LOOSE_ID, photoInput(LOOSE_ID, null, OVERLAY_SIZE)));
}

describe('PhotoAlignmentRepository', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: RepositoryContext;
  let alignments: PhotoAlignmentRepository;

  /** The alignments and the log as stored. */
  const contents = () => ({
    alignments: opened.database.select().from(photoAlignment).all(),
    changeLog: opened.database.select().from(changeLog).all(),
  });

  /** Stores an alignment of BASE and OVERLAY past the repository, as a crafted backup could. */
  const seedStored = (
    id: EntityId,
    values: { transform?: string; controlPoints?: string; errorPx?: number } = {},
  ): void => {
    opened.client
      .prepare(
        `INSERT INTO photo_alignment (id, base_photo_id, overlay_photo_id, transform,
           control_points, error_px, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        BASE_ID,
        OVERLAY_ID,
        values.transform ?? TRANSFORM_TEXT,
        values.controlPoints ?? PAIRS_TEXT,
        values.errorPx ?? 0.5,
        TEST_START,
        TEST_START,
      );
  };

  /** Sets a stored photo size past the write helpers, as a restore or damage could. */
  const setPhotoSize = (photoId: EntityId, column: 'width_px' | 'height_px', value: number) => {
    opened.client.prepare(`UPDATE photo SET ${column} = ? WHERE id = ?`).run(value, photoId);
  };

  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    alignments = createPhotoAlignmentRepository(context);
    seedChain(context);
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('set', () => {
    it('stores the alignment with its insert entry, the transform derived from the points', () => {
      const logBefore = contents().changeLog.length;
      const expected = expectedTransform();

      const stored = valueOf(alignments.set(ALIGNMENT_A, alignment()));

      const writtenAt = clock.readings.at(-1);
      expect(stored).toStrictEqual({
        id: ALIGNMENT_A,
        basePhotoId: BASE_ID,
        overlayPhotoId: OVERLAY_ID,
        transform: expected.transform,
        controlPoints: PAIRS,
        errorPx: stored.errorPx,
        createdAt: writtenAt,
        updatedAt: writtenAt,
        deletedAt: null,
      });
      // Two pairs fix the transform; only rounding is left (ADR-0043 §4).
      expect(stored.errorPx).toBeGreaterThanOrEqual(0);
      expect(stored.errorPx).toBeLessThan(1);
      const after = contents();
      expect(after.alignments).toStrictEqual([
        asStoredRow({
          ...stored,
          transform: expected.text,
          controlPoints: PAIRS_TEXT,
        }),
      ]);
      expect(after.changeLog.slice(logBefore)).toEqual([
        expect.objectContaining({
          entity: 'photo_alignment',
          entityId: ALIGNMENT_A,
          op: 'insert',
          changedAt: writtenAt,
        }),
      ]);
      expect(alignments.getByPair(BASE_ID, OVERLAY_ID)).toStrictEqual(stored);
    });

    it('rounds the control points to 6 decimal places before deriving the transform', () => {
      const pairs: readonly [ControlPointPair, ControlPointPair] = [
        { base: { x: 0.10000004, y: 0.5 }, overlay: { x: 0.2, y: 0.39999996 } },
        PAIRS[1],
      ];

      const stored = valueOf(alignments.set(ALIGNMENT_A, alignment({ controlPoints: pairs })));

      expect(stored.controlPoints).toStrictEqual(PAIRS);
      expect(stored.transform).toStrictEqual(expectedTransform().transform);
    });

    it('stores the error the rounded transform leaves at the control points', () => {
      const stored = valueOf(alignments.set(ALIGNMENT_A, alignment()));

      const error = expectOk(alignmentErrorPx(stored.transform, PAIRS, BASE_SIZE, OVERLAY_SIZE));
      expect(stored.errorPx).toBe(Math.round(error * 100) / 100);
    });

    it('replaces the active alignment of the pair in one transaction, the old one to the trash', () => {
      valueOf(alignments.set(ALIGNMENT_A, alignment()));
      const logBefore = contents().changeLog.length;
      const pairs: readonly [ControlPointPair, ControlPointPair] = [
        PAIRS[0],
        { base: { x: 0.5, y: 0.9 }, overlay: { x: 0.5, y: 0.8 } },
      ];

      const replaced = valueOf(alignments.set(ALIGNMENT_B, alignment({ controlPoints: pairs })));

      const writtenAt = clock.readings.at(-1);
      expect(alignments.getByPair(BASE_ID, OVERLAY_ID)).toStrictEqual(replaced);
      const after = contents();
      expect(after.alignments).toEqual([
        expect.objectContaining({
          id: ALIGNMENT_A,
          deletedAt: writtenAt,
          trashGroupId: ALIGNMENT_A,
        }),
        expect.objectContaining({ id: ALIGNMENT_B, deletedAt: null }),
      ]);
      expect(after.changeLog.slice(logBefore)).toEqual([
        expect.objectContaining({ entityId: ALIGNMENT_A, op: 'delete', changedAt: writtenAt }),
        expect.objectContaining({ entityId: ALIGNMENT_B, op: 'insert', changedAt: writtenAt }),
      ]);
    });

    it('replaces a broken alignment without parsing it (ADR-0043 §6)', () => {
      seedStored(ALIGNMENT_A, { transform: 'not json', controlPoints: '{"v":2}', errorPx: -1 });

      valueOf(alignments.set(ALIGNMENT_B, alignment()));

      expect(alignments.getByPair(BASE_ID, OVERLAY_ID)).toMatchObject({ id: ALIGNMENT_B });
      expect(contents().alignments).toEqual([
        expect.objectContaining({ id: ALIGNMENT_A, trashGroupId: ALIGNMENT_A }),
        expect.objectContaining({ id: ALIGNMENT_B, deletedAt: null }),
      ]);
    });

    it('keeps the alignment of the pair the other way round', () => {
      const reversed: readonly [ControlPointPair, ControlPointPair] = [
        { base: PAIRS[0].overlay, overlay: PAIRS[0].base },
        { base: PAIRS[1].overlay, overlay: PAIRS[1].base },
      ];
      valueOf(
        alignments.set(
          ALIGNMENT_A,
          alignment({ basePhotoId: OVERLAY_ID, overlayPhotoId: BASE_ID, controlPoints: reversed }),
        ),
      );

      valueOf(alignments.set(ALIGNMENT_B, alignment()));

      expect(alignments.getByPair(OVERLAY_ID, BASE_ID)).toMatchObject({ id: ALIGNMENT_A });
      expect(alignments.getByPair(BASE_ID, OVERLAY_ID)).toMatchObject({ id: ALIGNMENT_B });
    });

    it('leaves no half row and keeps the old alignment if the write fails midway', () => {
      valueOf(alignments.set(ALIGNMENT_A, alignment()));
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => alignments.set(ALIGNMENT_B, alignment()));

      expect(error.detail).toMatchObject({ code: 'write-failed' });
      expect(contents()).toStrictEqual(before);
    });

    it('refuses an id that is no UUID v7 and keeps the old alignment', () => {
      valueOf(alignments.set(ALIGNMENT_A, alignment()));
      const before = contents();

      const error = rejectionOf(() => alignments.set('alignment-2', alignment()));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'photo_alignment' });
      expect(contents()).toStrictEqual(before);
    });

    it('throws entity-exists on a retry whose first try landed', () => {
      valueOf(alignments.set(ALIGNMENT_A, alignment()));
      const before = contents();

      const error = databaseErrorOf(() => alignments.set(ALIGNMENT_A, alignment()));

      expect(error.detail).toEqual({
        code: 'entity-exists',
        entity: 'photo_alignment',
        id: ALIGNMENT_A,
      });
      expect(contents()).toStrictEqual(before);
    });

    it('returns every missing photo ID before any SQL', () => {
      opened.client.close();

      expect(
        alignments.set(ALIGNMENT_A, alignment({ basePhotoId: '', overlayPhotoId: ' ' })),
      ).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'basePhotoId', code: 'required' },
            { field: 'overlayPhotoId', code: 'required' },
          ],
        },
      });
    });

    it('refuses the same photo twice as same-photo before any SQL', () => {
      opened.client.close();

      expect(alignments.set(ALIGNMENT_A, alignment({ overlayPhotoId: BASE_ID }))).toEqual({
        ok: false,
        error: { kind: 'same-photo' },
      });
    });

    it.each([
      ['one pair', [PAIRS[0]]],
      ['three pairs', [PAIRS[0], PAIRS[1], PAIRS[0]]],
      ['a coordinate above 1', [{ base: { x: 1.5, y: 0.5 }, overlay: PAIRS[0].overlay }, PAIRS[1]]],
      ['a NaN coordinate', [PAIRS[0], { base: PAIRS[1].base, overlay: { x: Number.NaN, y: 0 } }]],
    ])('refuses %s as invalidJsonValue before any SQL', (_case, controlPoints) => {
      opened.client.close();

      const error = rejectionOf(() =>
        alignments.set(
          ALIGNMENT_A,
          alignment({ controlPoints: controlPoints as unknown as typeof PAIRS }),
        ),
      );

      expect(error).toMatchObject({
        code: 'invalidJsonValue',
        entity: 'photo_alignment',
        column: 'control_points',
      });
    });

    it.each([
      ['a photo of another wall', FOREIGN_ID],
      ['a photo on no wall', LOOSE_ID],
    ])('refuses %s as different-walls and writes nothing', (_case, overlayPhotoId) => {
      const before = contents();

      expect(alignments.set(ALIGNMENT_A, alignment({ overlayPhotoId }))).toEqual({
        ok: false,
        error: { kind: 'different-walls' },
      });
      expect(contents()).toStrictEqual(before);
    });

    it('refuses a base photo on no wall as different-walls', () => {
      expect(
        alignments.set(ALIGNMENT_A, alignment({ basePhotoId: LOOSE_ID, overlayPhotoId: BASE_ID })),
      ).toEqual({ ok: false, error: { kind: 'different-walls' } });
    });

    it.each([
      ['a missing base photo', { basePhotoId: MISSING_ID }, 'entity-not-found', MISSING_ID],
      ['a missing overlay photo', { overlayPhotoId: MISSING_ID }, 'entity-not-found', MISSING_ID],
      ['a trashed base photo', { basePhotoId: FOREIGN_ID }, 'entity-deleted', FOREIGN_ID],
      ['a trashed overlay photo', { overlayPhotoId: FOREIGN_ID }, 'entity-deleted', FOREIGN_ID],
    ])('refuses %s and writes nothing', (_case, change, code, id) => {
      trashRow(context, 'photo', FOREIGN_ID);
      const before = contents();

      const error = databaseErrorOf(() => alignments.set(ALIGNMENT_A, alignment(change)));

      expect(error.detail).toEqual({ code, entity: 'photo', id });
      expect(contents()).toStrictEqual(before);
    });

    it('refuses photos whose wall is in the trash and writes nothing', () => {
      trashRow(context, 'wall', WALL_ID);
      const before = contents();

      const error = databaseErrorOf(() => alignments.set(ALIGNMENT_A, alignment()));

      expect(error.detail).toEqual({ code: 'entity-deleted', entity: 'wall', id: WALL_ID });
      expect(contents()).toStrictEqual(before);
    });

    it.each([
      ['a base width of 0', BASE_ID, 'width_px', 0],
      ['a base width of -1', BASE_ID, 'width_px', -1],
      ['a base height of Infinity', BASE_ID, 'height_px', Number.POSITIVE_INFINITY],
      ['an overlay width of 0', OVERLAY_ID, 'width_px', 0],
      ['an overlay height of -1', OVERLAY_ID, 'height_px', -1],
      ['an overlay width of Infinity', OVERLAY_ID, 'width_px', Number.POSITIVE_INFINITY],
    ] as const)(
      'refuses %s as invalid-photo-size, the old alignment unchanged',
      (_c, id, column, value) => {
        valueOf(alignments.set(ALIGNMENT_A, alignment()));
        setPhotoSize(id, column, value);
        const before = contents();

        expect(alignments.set(ALIGNMENT_B, alignment())).toEqual({
          ok: false,
          error: { kind: 'invalid-photo-size' },
        });
        expect(contents()).toStrictEqual(before);
      },
    );

    it.each([
      [
        'base',
        [
          { base: { x: 0.5, y: 0.5 }, overlay: PAIRS[0].overlay },
          { base: { x: 0.50999, y: 0.5 }, overlay: PAIRS[1].overlay },
        ],
      ],
      [
        'overlay',
        [
          { base: PAIRS[0].base, overlay: { x: 0.5, y: 0.5 } },
          { base: PAIRS[1].base, overlay: { x: 0.5, y: 0.51 } },
        ],
      ],
    ] as const)('refuses %s points closer than 1 %% of the long edge', (photo, controlPoints) => {
      const before = contents();

      expect(alignments.set(ALIGNMENT_A, alignment({ controlPoints }))).toEqual({
        ok: false,
        error: { kind: 'points-too-close', photo },
      });
      expect(contents()).toStrictEqual(before);
    });

    it('accepts points exactly 1 % of the long edge apart', () => {
      // 1 % of OVERLAY's 3000 px width: 30 px, 0.01 of the width; on BASE 0.01 of 4032 px.
      const controlPoints: readonly [ControlPointPair, ControlPointPair] = [
        { base: { x: 0.5, y: 0.5 }, overlay: { x: 0.5, y: 0.5 } },
        { base: { x: 0.51, y: 0.5 }, overlay: { x: 0.51, y: 0.5 } },
      ];

      const stored = valueOf(alignments.set(ALIGNMENT_A, alignment({ controlPoints })));

      expect(stored.controlPoints).toStrictEqual(controlPoints);
    });

    it('refuses points that yield a scale above 100 as transform-out-of-range', () => {
      // 5040 px on BASE against 30 px on OVERLAY: a scale of 168.
      const controlPoints: readonly [ControlPointPair, ControlPointPair] = [
        { base: { x: 0, y: 0 }, overlay: { x: 0.5, y: 0.5 } },
        { base: { x: 1, y: 1 }, overlay: { x: 0.51, y: 0.5 } },
      ];
      const before = contents();

      expect(alignments.set(ALIGNMENT_A, alignment({ controlPoints }))).toEqual({
        ok: false,
        error: { kind: 'transform-out-of-range' },
      });
      expect(contents()).toStrictEqual(before);
    });

    it.each([
      ['base', BASE_ID],
      ['overlay', OVERLAY_ID],
    ] as const)(
      'stores nothing for a %s photo so large that its distances overflow, the old one unchanged',
      (_photo, id) => {
        // Finite and above 0, so it passes the size check, but a distance in pixels is Infinity.
        valueOf(alignments.set(ALIGNMENT_A, alignment()));
        setPhotoSize(id, 'width_px', Number.MAX_VALUE);
        setPhotoSize(id, 'height_px', Number.MAX_VALUE);
        const controlPoints: readonly [ControlPointPair, ControlPointPair] = [
          { base: { x: 0, y: 0 }, overlay: { x: 0, y: 0 } },
          { base: { x: 1, y: 1 }, overlay: { x: 1, y: 1 } },
        ];
        const before = contents();

        expect(alignments.set(ALIGNMENT_B, alignment({ controlPoints }))).toEqual({
          ok: false,
          error: { kind: 'transform-out-of-range' },
        });
        expect(contents()).toStrictEqual(before);
      },
    );

    it('lets the trash refuse to restore a replaced alignment while another is active', () => {
      valueOf(alignments.set(ALIGNMENT_A, alignment()));
      valueOf(alignments.set(ALIGNMENT_B, alignment()));

      const error = databaseErrorOf(() =>
        createTrashRepository(context).restore({ entity: 'photo_alignment', id: ALIGNMENT_A }),
      );

      expect(error.detail).toMatchObject({
        code: 'restore-blocked',
        reference: null,
        blockedBy: { state: 'active', entity: 'photo_alignment', id: ALIGNMENT_B },
      });
    });
  });

  describe('update', () => {
    /** The stored transform of ALIGNMENT_A, turned by hand. */
    const fineTuned = (): AlignmentTransform => {
      const { transform } = expectedTransform();
      return { ...transform, rotation: transform.rotation + 1.23456789, tx: transform.tx + 0.01 };
    };

    beforeEach(() => {
      valueOf(alignments.set(ALIGNMENT_A, alignment()));
    });

    it('stores the fine-tuned transform and the error computed again, with its update entry', () => {
      const before = contents();
      const logBefore = before.changeLog.length;

      const updated = valueOf(alignments.update(ALIGNMENT_A, { transform: fineTuned() }));

      const writtenAt = clock.readings.at(-1);
      const tuned = fineTuned();
      expect(updated.transform).toStrictEqual({
        tx: Math.round(tuned.tx * 1e6) / 1e6,
        ty: tuned.ty,
        scale: tuned.scale,
        rotation: Math.round(tuned.rotation * 1e4) / 1e4,
      });
      expect(updated.controlPoints).toStrictEqual(PAIRS);
      const error = expectOk(alignmentErrorPx(updated.transform, PAIRS, BASE_SIZE, OVERLAY_SIZE));
      expect(updated.errorPx).toBe(Math.round(error * 100) / 100);
      // The hand change moved the alignment away from the points (ADR-0043 §4).
      expect(updated.errorPx).toBeGreaterThan(10);
      expect(updated).toMatchObject({
        createdAt: before.alignments[0]?.createdAt,
        updatedAt: writtenAt,
      });
      expect(alignments.getByPair(BASE_ID, OVERLAY_ID)).toStrictEqual(updated);
      expect(contents().changeLog.slice(logBefore)).toEqual([
        expect.objectContaining({
          entity: 'photo_alignment',
          entityId: ALIGNMENT_A,
          op: 'update',
          changedFields: '["error_px","transform"]',
          changedAt: writtenAt,
        }),
      ]);
    });

    it('writes nothing for a transform equal to the stored one after rounding', () => {
      const before = contents();
      const { transform } = expectedTransform();

      const updated = valueOf(
        alignments.update(ALIGNMENT_A, { transform: { ...transform, tx: transform.tx + 1e-9 } }),
      );

      expect(updated).toStrictEqual(alignments.getByPair(BASE_ID, OVERLAY_ID));
      expect(contents()).toStrictEqual(before);
    });

    it.each([
      ['a scale of 0', { scale: 0 }],
      ['a scale above 100', { scale: 100.0000006 }],
      ['a NaN rotation', { rotation: Number.NaN }],
      ['an infinite tx', { tx: Number.POSITIVE_INFINITY }],
    ])('refuses %s as transform-out-of-range and writes nothing', (_case, change) => {
      const before = contents();

      expect(
        alignments.update(ALIGNMENT_A, {
          transform: { ...expectedTransform().transform, ...change },
        }),
      ).toEqual({ ok: false, error: { kind: 'transform-out-of-range' } });
      expect(contents()).toStrictEqual(before);
    });

    it.each([
      ['the base width is 0', BASE_ID, 'width_px', 0],
      ['the overlay height is -1', OVERLAY_ID, 'height_px', -1],
      ['the overlay width is Infinity', OVERLAY_ID, 'width_px', Number.POSITIVE_INFINITY],
    ] as const)('refuses a change while %s as invalid-photo-size', (_c, id, column, value) => {
      setPhotoSize(id, column, value);
      const before = contents();

      expect(alignments.update(ALIGNMENT_A, { transform: fineTuned() })).toEqual({
        ok: false,
        error: { kind: 'invalid-photo-size' },
      });
      expect(contents()).toStrictEqual(before);
    });

    it('refuses a change of a stored alignment whose points lie too close (crafted backup)', () => {
      const close =
        '{"v":1,"pairs":[{"base":{"x":0.1,"y":0.5},"overlay":{"x":0.5,"y":0.5}},' +
        '{"base":{"x":0.9,"y":0.5},"overlay":{"x":0.5,"y":0.501}}]}';
      trashRow(context, 'photo_alignment', ALIGNMENT_A);
      seedStored(ALIGNMENT_B, { controlPoints: close });
      const before = contents();

      expect(alignments.getByPair(BASE_ID, OVERLAY_ID)).toMatchObject({ id: ALIGNMENT_B });
      expect(alignments.update(ALIGNMENT_B, { transform: fineTuned() })).toEqual({
        ok: false,
        error: { kind: 'points-too-close', photo: 'overlay' },
      });
      expect(contents()).toStrictEqual(before);
    });

    it.each([
      [
        'transform',
        { transform: '{"v":1,"tx":0,"ty":0,"scale":0,"rotation":0}' },
        'invalid-format',
      ],
      ['control_points', { controlPoints: 'not json' }, 'not-json'],
      ['error_px', { errorPx: Number.POSITIVE_INFINITY }, 'invalid-error-px'],
    ])('refuses a change of a broken row (%s) and writes nothing', (column, values, reason) => {
      trashRow(context, 'photo_alignment', ALIGNMENT_A);
      seedStored(ALIGNMENT_B, values);
      const before = contents();

      const error = databaseErrorOf(() =>
        alignments.update(ALIGNMENT_B, { transform: fineTuned() }),
      );

      expect(error.detail).toEqual({
        code: 'invalid-stored-value',
        table: 'photo_alignment',
        id: ALIGNMENT_B,
        column,
        reason,
      });
      expect(contents()).toStrictEqual(before);
    });

    it.each([
      ['missing', MISSING_ID, 'entity-not-found'],
      ['in the trash', ALIGNMENT_A, 'entity-deleted'],
    ])('refuses an alignment that is %s', (_case, id, code) => {
      trashRow(context, 'photo_alignment', ALIGNMENT_A);
      const before = contents();

      const error = databaseErrorOf(() => alignments.update(id, { transform: fineTuned() }));

      expect(error.detail).toEqual({ code, entity: 'photo_alignment', id });
      expect(contents()).toStrictEqual(before);
    });

    it('keeps the stored row if the write fails midway', () => {
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() =>
        alignments.update(ALIGNMENT_A, { transform: fineTuned() }),
      );

      expect(error.detail).toMatchObject({ code: 'write-failed' });
      expect(contents()).toStrictEqual(before);
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId before any SQL', (_case, id) => {
      opened.client.close();

      const error = rejectionOf(() =>
        alignments.update(id as EntityId, { transform: fineTuned() }),
      );

      expect(error).toMatchObject({ code: 'invalidId', entity: 'photo_alignment', column: 'id' });
    });
  });

  describe('getByPair', () => {
    it('is null without an alignment, for missing photos and after the trash', () => {
      expect(alignments.getByPair(BASE_ID, OVERLAY_ID)).toBeNull();
      expect(alignments.getByPair(MISSING_ID, OVERLAY_ID)).toBeNull();

      valueOf(alignments.set(ALIGNMENT_A, alignment()));
      expect(alignments.getByPair(OVERLAY_ID, BASE_ID)).toBeNull();
      trashRow(context, 'photo_alignment', ALIGNMENT_A);

      expect(alignments.getByPair(BASE_ID, OVERLAY_ID)).toBeNull();
    });

    it('reads stored values with extra keys as they are, never recomputing them', () => {
      seedStored(ALIGNMENT_A, {
        transform: '{"v":1,"tx":0.01,"ty":-0.02,"scale":1.05,"rotation":-180,"extra":true}',
        errorPx: 123.456,
      });

      expect(alignments.getByPair(BASE_ID, OVERLAY_ID)).toMatchObject({
        id: ALIGNMENT_A,
        transform: { tx: 0.01, ty: -0.02, scale: 1.05, rotation: -180 },
        controlPoints: PAIRS,
        errorPx: 123.456,
      });
      expect(alignments.getByPair(BASE_ID, OVERLAY_ID)?.transform).not.toHaveProperty('extra');
    });

    it.each([
      ['transform', { transform: 'not json' }, 'not-json'],
      [
        'transform',
        { transform: '{"v":2,"tx":0,"ty":0,"scale":1,"rotation":0}' },
        'unknown-version',
      ],
      ['control_points', { controlPoints: '{"v":1,"pairs":[]}' }, 'invalid-format'],
      ['error_px', { errorPx: -1 }, 'invalid-error-px'],
      ['error_px', { errorPx: Number.POSITIVE_INFINITY }, 'invalid-error-px'],
      ['error_px', { errorPx: Number.NEGATIVE_INFINITY }, 'invalid-error-px'],
    ])('throws invalid-stored-value for a broken %s', (column, values, reason) => {
      seedStored(ALIGNMENT_A, values);

      const error = databaseErrorOf(() => alignments.getByPair(BASE_ID, OVERLAY_ID));

      expect(error.detail).toEqual({
        code: 'invalid-stored-value',
        table: 'photo_alignment',
        id: ALIGNMENT_A,
        column,
        reason,
      });
    });

    it('lets a broken alignment be moved to the trash without parsing it', () => {
      seedStored(ALIGNMENT_A, { transform: 'not json', controlPoints: 'not json', errorPx: -1 });

      trashRow(context, 'photo_alignment', ALIGNMENT_A);

      expect(alignments.getByPair(BASE_ID, OVERLAY_ID)).toBeNull();
    });

    it('throws read-failed if the driver throws', () => {
      opened.client.close();

      const error = databaseErrorOf(() => alignments.getByPair(BASE_ID, OVERLAY_ID));

      expect(error.detail).toEqual({ code: 'read-failed', entity: 'photo_alignment' });
    });

    it.each(NON_STRING_IDS)(
      'refuses %s as invalidId naming its column, before any SQL',
      (_c, id) => {
        opened.client.close();

        expect(rejectionOf(() => alignments.getByPair(id as EntityId, OVERLAY_ID))).toMatchObject({
          code: 'invalidId',
          entity: 'photo_alignment',
          column: 'base_photo_id',
        });
        expect(rejectionOf(() => alignments.getByPair(BASE_ID, id as EntityId))).toMatchObject({
          code: 'invalidId',
          entity: 'photo_alignment',
          column: 'overlay_photo_id',
        });
      },
    );
  });

  it('A-F7-1 end to end: the stored alignment maps each overlay point onto its base point', () => {
    const stored = valueOf(alignments.set(ALIGNMENT_A, alignment()));

    // A-F7-1: deviation at the points at most 2 % of the base image width.
    expect(stored.errorPx).toBeLessThanOrEqual(0.02 * BASE_SIZE.widthPx);
    expect(encodeAlignmentControlPoints(stored.controlPoints)).toEqual({
      ok: true,
      value: PAIRS_TEXT,
    });
  });
});

describe('PhotoAlignmentRepository on the expo-sqlite stand-in (#127)', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-alignments-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('sets, replaces, changes and reads an alignment and leaves no statement active', () => {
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
      const alignments = createPhotoAlignmentRepository(context);

      valueOf(alignments.set(ALIGNMENT_A, alignment()));
      const replaced = valueOf(alignments.set(ALIGNMENT_B, alignment()));
      const updated = valueOf(
        alignments.update(ALIGNMENT_B, {
          transform: { ...replaced.transform, scale: replaced.transform.scale * 1.1 },
        }),
      );

      expect(alignments.getByPair(BASE_ID, OVERLAY_ID)).toStrictEqual(updated);
      expect(updated.errorPx).toBeGreaterThan(replaced.errorPx);
      expect(opened.activeStatements()).toBe(0);
      expect(vacuumIntoError(opened.db, join(directory, 'probe.db'))).toBeNull();
    } finally {
      opened.close();
    }
  });
});
