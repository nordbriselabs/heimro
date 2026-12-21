/**
 * `PhotoAlignmentRepository` refuses a computed `error_px` that is not finite or negative
 * (ADR-0043 §4, `invalid-computed-error-px`) and writes nothing. Valid photos and points never
 * yield such a value, so the geometry's `alignmentErrorPx` is replaced here by one that returns
 * it. Synthetic data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlPointPair } from '../entities/alignment-geometry';
import { changeLog } from '../schema/change-log';
import { photoAlignment } from '../schema/drawing';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import { steppingClock, valueOf } from '../testing/repository-test-kit';
import type { RepositoryContext } from './context';
import { createFloorRepository } from './floor-repository';
import { createPhotoAlignmentRepository } from './photo-alignment-repository';
import { createPhotoRepository } from './photo-repository';
import { createPropertyRepository } from './property-repository';
import { createRoomRepository } from './room-repository';
import { createWallRepository } from './wall-repository';

const computedErrorPx = vi.hoisted(() => ({
  result: null as null | { ok: true; value: number } | { ok: false; error: 'invalid-transform' },
}));

vi.mock('../entities/alignment-geometry', async (importOriginal) => {
  const original = await importOriginal<typeof import('../entities/alignment-geometry')>();
  return {
    ...original,
    alignmentErrorPx: (...args: Parameters<typeof original.alignmentErrorPx>) =>
      computedErrorPx.result ?? original.alignmentErrorPx(...args),
  };
});

const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000051';
const BASE_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';
const OVERLAY_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a2';
const ALIGNMENT_A = '019a8f3c-5e2b-7d41-9c3a-000000000e01';
const ALIGNMENT_B = '019a8f3c-5e2b-7d41-9c3a-000000000e02';

const PAIRS: readonly [ControlPointPair, ControlPointPair] = [
  { base: { x: 0.1, y: 0.5 }, overlay: { x: 0.2, y: 0.4 } },
  { base: { x: 0.9, y: 0.5 }, overlay: { x: 0.8, y: 0.45 } },
];

describe('PhotoAlignmentRepository with a broken computed error_px', () => {
  let opened: MigratedTestDatabase;
  let context: RepositoryContext;

  const contents = () => ({
    alignments: opened.database.select().from(photoAlignment).all(),
    changeLog: opened.database.select().from(changeLog).all(),
  });

  beforeEach(() => {
    computedErrorPx.result = null;
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
    valueOf(createPropertyRepository(context).create(PROPERTY_ID, { name: 'Haus am See' }));
    valueOf(
      createFloorRepository(context).create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }),
    );
    valueOf(createRoomRepository(context).create(ROOM_ID, { floorId: FLOOR_ID, name: 'Bad' }));
    valueOf(createWallRepository(context).create(WALL_ID, { roomId: ROOM_ID, name: 'Nordwand' }));
    const photos = createPhotoRepository(context);
    for (const id of [BASE_ID, OVERLAY_ID]) {
      valueOf(
        photos.create(id, {
          propertyId: PROPERTY_ID,
          roomId: ROOM_ID,
          wallId: WALL_ID,
          filePath: `photo/${id}.jpg`,
          widthPx: 4032,
          heightPx: 3024,
          stage: 'before_plaster',
          takenAt: 1_790_000_000_000,
        }),
      );
    }
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  it.each([
    ['NaN', { ok: true, value: Number.NaN }],
    ['Infinity', { ok: true, value: Number.POSITIVE_INFINITY }],
    ['a negative value', { ok: true, value: -0.5 }],
    ['a geometry error', { ok: false, error: 'invalid-transform' }],
  ] as const)('refuses %s on set and update and writes nothing', (_case, result) => {
    const alignments = createPhotoAlignmentRepository(context);
    const input = { basePhotoId: BASE_ID, overlayPhotoId: OVERLAY_ID, controlPoints: PAIRS };
    const stored = valueOf(alignments.set(ALIGNMENT_A, input));
    const before = contents();
    computedErrorPx.result = result;

    expect(alignments.set(ALIGNMENT_B, input)).toEqual({
      ok: false,
      error: { kind: 'invalid-computed-error-px' },
    });
    expect(
      alignments.update(ALIGNMENT_A, {
        transform: { ...stored.transform, scale: stored.transform.scale * 1.1 },
      }),
    ).toEqual({ ok: false, error: { kind: 'invalid-computed-error-px' } });
    expect(contents()).toStrictEqual(before);
  });
});
