import { describe, expect, it, vi } from 'vitest';
import type { SyncDeps } from '../sync';
import { checkWallInput, checkWallPatch, createWall, type WallInput, type WallPatch } from './wall';

const NOW = Date.parse('2026-01-01T10:00:00.000Z');

function fakeDeps() {
  return {
    clock: { now: vi.fn(() => new Date(NOW)) },
    newId: vi.fn(() => 'id-1'),
  } satisfies SyncDeps;
}

describe('createWall', () => {
  it('creates a wall with a cleaned name and fresh sync fields', () => {
    const result = createWall(
      { roomId: 'room-1', name: ' Nordwand ', widthCm: 420, heightCm: 250 },
      fakeDeps(),
    );
    expect(result).toStrictEqual({
      ok: true,
      value: {
        roomId: 'room-1',
        name: 'Nordwand',
        widthCm: 420,
        heightCm: 250,
        id: 'id-1',
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
    });
  });

  it('stores omitted or null dimensions as null', () => {
    const omitted = createWall({ roomId: 'room-1', name: 'Nordwand' }, fakeDeps());
    const nulled = createWall(
      { roomId: 'room-1', name: 'Nordwand', widthCm: null, heightCm: null },
      fakeDeps(),
    );
    for (const result of [omitted, nulled]) {
      expect(result).toStrictEqual({
        ok: true,
        value: {
          roomId: 'room-1',
          name: 'Nordwand',
          widthCm: null,
          heightCm: null,
          id: 'id-1',
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: null,
        },
      });
    }
  });

  it('reports every invalid field in field order', () => {
    const result = createWall({ roomId: '', name: ' ', widthCm: 0, heightCm: 250.5 }, fakeDeps());
    expect(result).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'roomId', code: 'required' },
          { field: 'name', code: 'required' },
          { field: 'widthCm', code: 'outOfRange', min: 1, max: 10_000 },
          { field: 'heightCm', code: 'notInteger' },
        ],
      },
    });
  });

  it('reports invalid characters and too large dimensions with their data', () => {
    const result = createWall(
      { roomId: 'room-1', name: 'Wand\u0000mit Tuer', widthCm: 10_001, heightCm: null },
      fakeDeps(),
    );
    expect(result).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'name', code: 'invalidCharacters', codePoints: [0x00] },
          { field: 'widthCm', code: 'outOfRange', min: 1, max: 10_000 },
        ],
      },
    });
  });

  it('reports missing fields from untyped callers as required', () => {
    const result = createWall({ widthCm: 300 } as WallInput, fakeDeps());
    expect(result).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'roomId', code: 'required' },
          { field: 'name', code: 'required' },
        ],
      },
    });
  });

  it('uses no ID and reads no clock when validation fails', () => {
    const deps = fakeDeps();
    createWall({ roomId: 'room-1', name: 'Nordwand', heightCm: -1 }, deps);
    expect(deps.newId).not.toHaveBeenCalled();
    expect(deps.clock.now).not.toHaveBeenCalled();
  });

  it('does not mutate the input', () => {
    const input: WallInput = Object.freeze({ roomId: 'room-1', name: ' Nordwand ', widthCm: 420 });
    const result = createWall(input, fakeDeps());
    expect(result.ok).toBe(true);
    expect(input).toStrictEqual({ roomId: 'room-1', name: ' Nordwand ', widthCm: 420 });
  });

  it('does not copy extra input properties into the entity', () => {
    const input = {
      roomId: 'room-1',
      name: 'Nordwand',
      photos: [],
      id: 'forged-id',
      deletedAt: NOW,
    };
    expect(createWall(input, fakeDeps())).toStrictEqual({
      ok: true,
      value: {
        roomId: 'room-1',
        name: 'Nordwand',
        widthCm: null,
        heightCm: null,
        id: 'id-1',
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
    });
  });
});

describe('checkWallInput', () => {
  it('returns the cleaned fields without sync fields, as createWall stores them', () => {
    expect(checkWallInput({ roomId: 'room-1', name: ' Nordwand ', widthCm: 420 })).toStrictEqual({
      ok: true,
      value: { roomId: 'room-1', name: 'Nordwand', widthCm: 420, heightCm: null },
    });
  });
});

describe('checkWallPatch', () => {
  it('returns the given fields cleaned', () => {
    expect(checkWallPatch({ name: ' Wand\tmit Tür ', widthCm: 380, heightCm: 260 })).toStrictEqual({
      ok: true,
      value: { name: 'Wand mit Tür', widthCm: 380, heightCm: 260 },
    });
  });

  it('clears a dimension with null', () => {
    expect(checkWallPatch({ widthCm: null })).toStrictEqual({
      ok: true,
      value: { name: undefined, widthCm: null, heightCm: undefined },
    });
  });

  it('turns an empty patch into one that changes nothing', () => {
    expect(checkWallPatch({})).toStrictEqual({
      ok: true,
      value: { name: undefined, widthCm: undefined, heightCm: undefined },
    });
  });

  it('reports every invalid field in field order', () => {
    expect(checkWallPatch({ name: '', widthCm: 0, heightCm: 2.5 })).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'name', code: 'required' },
          { field: 'widthCm', code: 'outOfRange', min: 1, max: 10_000 },
          { field: 'heightCm', code: 'notInteger' },
        ],
      },
    });
  });

  it('does not copy extra patch properties, such as a parent', () => {
    const patch = { name: 'Nordwand', roomId: 'room-2', deletedAt: NOW } as WallPatch;
    expect(checkWallPatch(patch)).toStrictEqual({
      ok: true,
      value: { name: 'Nordwand', widthCm: undefined, heightCm: undefined },
    });
  });
});
