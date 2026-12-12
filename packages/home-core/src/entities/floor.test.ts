import { describe, expect, it, vi } from 'vitest';
import type { SyncDeps } from '../sync';
import {
  checkFloorInput,
  checkFloorPatch,
  checkNewFloorInput,
  createFloor,
  type FloorInput,
  type FloorPatch,
} from './floor';

const NOW = Date.parse('2026-01-01T10:00:00.000Z');

function fakeDeps() {
  return {
    clock: { now: vi.fn(() => new Date(NOW)) },
    newId: vi.fn(() => 'id-1'),
  } satisfies SyncDeps;
}

describe('createFloor', () => {
  it('creates a floor with a cleaned name and fresh sync fields', () => {
    const result = createFloor(
      { propertyId: 'property-1', name: ' Erdgeschoss ', sortOrder: 1 },
      fakeDeps(),
    );
    expect(result).toStrictEqual({
      ok: true,
      value: {
        propertyId: 'property-1',
        name: 'Erdgeschoss',
        sortOrder: 1,
        id: 'id-1',
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
    });
  });

  it('reports every invalid field in field order', () => {
    const result = createFloor({ propertyId: '  ', name: '', sortOrder: -1 }, fakeDeps());
    expect(result).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'propertyId', code: 'required' },
          { field: 'name', code: 'required' },
          { field: 'sortOrder', code: 'outOfRange', min: 0, max: Number.MAX_SAFE_INTEGER },
        ],
      },
    });
  });

  it('reports missing fields from untyped callers as required', () => {
    const result = createFloor({ name: 'Keller' } as FloorInput, fakeDeps());
    expect(result).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'propertyId', code: 'required' },
          { field: 'sortOrder', code: 'required' },
        ],
      },
    });
  });

  it('uses no ID and reads no clock when validation fails', () => {
    const deps = fakeDeps();
    createFloor({ propertyId: 'property-1', name: 'Dachgeschoss', sortOrder: 1.5 }, deps);
    expect(deps.newId).not.toHaveBeenCalled();
    expect(deps.clock.now).not.toHaveBeenCalled();
  });

  it('does not mutate the input', () => {
    const input: FloorInput = Object.freeze({ propertyId: 'p-1', name: ' Keller ', sortOrder: 0 });
    const result = createFloor(input, fakeDeps());
    expect(result.ok).toBe(true);
    expect(input).toStrictEqual({ propertyId: 'p-1', name: ' Keller ', sortOrder: 0 });
  });

  it('does not copy extra input properties into the entity', () => {
    const input = { propertyId: 'p-1', name: 'Keller', sortOrder: 0, rooms: [], id: 'forged-id' };
    expect(createFloor(input, fakeDeps())).toStrictEqual({
      ok: true,
      value: {
        propertyId: 'p-1',
        name: 'Keller',
        sortOrder: 0,
        id: 'id-1',
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
    });
  });
});

describe('checkFloorPatch', () => {
  it('returns a given name cleaned', () => {
    expect(checkFloorPatch({ name: ' Ober\r\ngeschoss ' })).toStrictEqual({
      ok: true,
      value: { name: 'Ober geschoss' },
    });
  });

  it('turns an empty patch into one that changes nothing', () => {
    expect(checkFloorPatch({})).toStrictEqual({ ok: true, value: { name: undefined } });
  });

  it('reports an invalid name', () => {
    expect(checkFloorPatch({ name: 'a'.repeat(121) })).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [{ field: 'name', code: 'tooLong', max: 120, actual: 121 }],
      },
    });
  });

  it('does not copy extra patch properties, such as a parent or a position', () => {
    const patch = { name: 'Keller', propertyId: 'p-2', sortOrder: 5 } as FloorPatch;
    expect(checkFloorPatch(patch)).toStrictEqual({ ok: true, value: { name: 'Keller' } });
  });
});

describe('checkFloorInput', () => {
  it('returns the cleaned fields without sync fields, as createFloor stores them', () => {
    expect(checkFloorInput({ propertyId: 'p-1', name: ' Keller ', sortOrder: 2 })).toStrictEqual({
      ok: true,
      value: { propertyId: 'p-1', name: 'Keller', sortOrder: 2 },
    });
  });
});

describe('checkNewFloorInput', () => {
  it('passes a left-out sortOrder as undefined', () => {
    expect(checkNewFloorInput({ propertyId: 'p-1', name: ' Keller ' })).toStrictEqual({
      ok: true,
      value: { propertyId: 'p-1', name: 'Keller', sortOrder: undefined },
    });
  });

  it('checks a given sortOrder with the rule of createFloor, in field order', () => {
    expect(checkNewFloorInput({ propertyId: 'p-1', name: '', sortOrder: 0.5 })).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'name', code: 'required' },
          { field: 'sortOrder', code: 'notInteger' },
        ],
      },
    });
  });

  it('does not copy extra input properties', () => {
    const input = { propertyId: 'p-1', name: 'Keller', id: 'forged-id', deletedAt: NOW };
    expect(checkNewFloorInput(input)).toStrictEqual({
      ok: true,
      value: { propertyId: 'p-1', name: 'Keller', sortOrder: undefined },
    });
  });
});
