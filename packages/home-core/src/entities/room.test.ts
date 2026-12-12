import { describe, expect, it, vi } from 'vitest';
import type { SyncDeps } from '../sync';
import {
  checkNewRoomInput,
  checkRoomInput,
  checkRoomPatch,
  createRoom,
  type NewRoomInput,
  type RoomInput,
  type RoomPatch,
} from './room';

const NOW = Date.parse('2026-01-01T10:00:00.000Z');

function fakeDeps() {
  return {
    clock: { now: vi.fn(() => new Date(NOW)) },
    newId: vi.fn(() => 'id-1'),
  } satisfies SyncDeps;
}

describe('createRoom', () => {
  it('creates a room with cleaned text and fresh sync fields', () => {
    const result = createRoom(
      { floorId: 'floor-1', name: '  Bad ', notes: ' Fliesen 30x60\r\nFuge grau\n', sortOrder: 2 },
      fakeDeps(),
    );
    expect(result).toStrictEqual({
      ok: true,
      value: {
        floorId: 'floor-1',
        name: 'Bad',
        notes: 'Fliesen 30x60\r\nFuge grau',
        sortOrder: 2,
        id: 'id-1',
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
    });
  });

  it('stores omitted, null or blank notes as null', () => {
    const omitted = createRoom({ floorId: 'floor-1', name: 'Bad', sortOrder: 0 }, fakeDeps());
    const blank = createRoom(
      { floorId: 'floor-1', name: 'Bad', notes: ' \n ', sortOrder: 0 },
      fakeDeps(),
    );
    const nulled = createRoom(
      { floorId: 'floor-1', name: 'Bad', notes: null, sortOrder: 0 },
      fakeDeps(),
    );
    for (const result of [omitted, blank, nulled]) {
      expect(result).toStrictEqual({
        ok: true,
        value: {
          floorId: 'floor-1',
          name: 'Bad',
          notes: null,
          sortOrder: 0,
          id: 'id-1',
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: null,
        },
      });
    }
  });

  it('reports every invalid field in field order', () => {
    const result = createRoom(
      { floorId: ' ', name: '', notes: 'a'.repeat(5_001), sortOrder: 1.5 },
      fakeDeps(),
    );
    expect(result).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'floorId', code: 'required' },
          { field: 'name', code: 'required' },
          { field: 'notes', code: 'tooLong', max: 5_000, actual: 5_001 },
          { field: 'sortOrder', code: 'notInteger' },
        ],
      },
    });
  });

  it('reports invalid characters and ranges with their data', () => {
    const result = createRoom(
      { floorId: 'floor-1', name: 'Ba\u202Ed', notes: 'a\u0000b', sortOrder: -1 },
      fakeDeps(),
    );
    expect(result).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'name', code: 'invalidCharacters', codePoints: [0x202e] },
          { field: 'notes', code: 'invalidCharacters', codePoints: [0x00] },
          { field: 'sortOrder', code: 'outOfRange', min: 0, max: Number.MAX_SAFE_INTEGER },
        ],
      },
    });
  });

  it('reports missing fields from untyped callers as required', () => {
    const result = createRoom({ name: 'Bad' } as RoomInput, fakeDeps());
    expect(result).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'floorId', code: 'required' },
          { field: 'sortOrder', code: 'required' },
        ],
      },
    });
  });

  it('uses no ID and reads no clock when validation fails', () => {
    const deps = fakeDeps();
    createRoom({ floorId: 'floor-1', name: ' ', sortOrder: 0 }, deps);
    expect(deps.newId).not.toHaveBeenCalled();
    expect(deps.clock.now).not.toHaveBeenCalled();
  });

  it('does not mutate the input', () => {
    const input: RoomInput = Object.freeze({
      floorId: 'floor-1',
      name: ' Bad ',
      notes: ' Notiz ',
      sortOrder: 0,
    });
    const result = createRoom(input, fakeDeps());
    expect(result.ok).toBe(true);
    expect(input).toStrictEqual({
      floorId: 'floor-1',
      name: ' Bad ',
      notes: ' Notiz ',
      sortOrder: 0,
    });
  });

  it('does not copy extra input properties into the entity', () => {
    const input = { floorId: 'floor-1', name: 'Bad', sortOrder: 0, walls: [], id: 'forged-id' };
    expect(createRoom(input, fakeDeps())).toStrictEqual({
      ok: true,
      value: {
        floorId: 'floor-1',
        name: 'Bad',
        notes: null,
        sortOrder: 0,
        id: 'id-1',
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
    });
  });
});

describe('checkRoomInput', () => {
  it('returns the cleaned fields without sync fields, as createRoom stores them', () => {
    expect(
      checkRoomInput({ floorId: 'floor-1', name: ' Bad ', notes: ' ', sortOrder: 2 }),
    ).toStrictEqual({
      ok: true,
      value: { floorId: 'floor-1', name: 'Bad', notes: null, sortOrder: 2 },
    });
  });
});

describe('checkNewRoomInput', () => {
  it('passes a left-out sortOrder as undefined and cleans the other fields', () => {
    expect(
      checkNewRoomInput({ floorId: 'floor-1', name: ' Bad ', notes: ' Fliesen\n' }),
    ).toStrictEqual({
      ok: true,
      value: { floorId: 'floor-1', name: 'Bad', notes: 'Fliesen', sortOrder: undefined },
    });
  });

  it('checks a given sortOrder with the rule of createRoom, in field order', () => {
    expect(
      checkNewRoomInput({ floorId: 'floor-1', name: '', notes: 'a\u0000b', sortOrder: -1 }),
    ).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'name', code: 'required' },
          { field: 'notes', code: 'invalidCharacters', codePoints: [0x00] },
          { field: 'sortOrder', code: 'outOfRange', min: 0, max: Number.MAX_SAFE_INTEGER },
        ],
      },
    });
  });

  it('refuses a sortOrder of null as required', () => {
    const input = { floorId: 'floor-1', name: 'Bad', sortOrder: null } as unknown as NewRoomInput;

    expect(checkNewRoomInput(input)).toStrictEqual({
      ok: false,
      error: { kind: 'validation', issues: [{ field: 'sortOrder', code: 'required' }] },
    });
  });

  it('does not copy extra input properties', () => {
    const input = { floorId: 'floor-1', name: 'Bad', id: 'forged-id', deletedAt: NOW };
    expect(checkNewRoomInput(input)).toStrictEqual({
      ok: true,
      value: { floorId: 'floor-1', name: 'Bad', notes: null, sortOrder: undefined },
    });
  });
});

describe('checkRoomPatch', () => {
  it('returns the given fields cleaned', () => {
    expect(checkRoomPatch({ name: ' Gäste\r\nbad ', notes: ' Fuge grau\n' })).toStrictEqual({
      ok: true,
      value: { name: 'Gäste bad', notes: 'Fuge grau' },
    });
  });

  it('clears the notes with null or blank text', () => {
    expect(checkRoomPatch({ notes: null })).toStrictEqual({
      ok: true,
      value: { name: undefined, notes: null },
    });
    expect(checkRoomPatch({ notes: ' \n ' })).toStrictEqual({
      ok: true,
      value: { name: undefined, notes: null },
    });
  });

  it('turns an empty patch into one that changes nothing', () => {
    expect(checkRoomPatch({})).toStrictEqual({
      ok: true,
      value: { name: undefined, notes: undefined },
    });
  });

  it('reports every invalid field in field order', () => {
    expect(checkRoomPatch({ name: '\n', notes: 'a'.repeat(5_001) })).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'name', code: 'required' },
          { field: 'notes', code: 'tooLong', max: 5_000, actual: 5_001 },
        ],
      },
    });
  });

  it('does not copy extra patch properties, such as a parent or a position', () => {
    const patch = { name: 'Bad', floorId: 'floor-2', sortOrder: 5 } as RoomPatch;
    expect(checkRoomPatch(patch)).toStrictEqual({
      ok: true,
      value: { name: 'Bad', notes: undefined },
    });
  });
});
