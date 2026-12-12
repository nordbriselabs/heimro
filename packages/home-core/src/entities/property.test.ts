import { describe, expect, it, vi } from 'vitest';
import type { SyncDeps } from '../sync';
import {
  checkPropertyInput,
  checkPropertyPatch,
  createProperty,
  type PropertyInput,
  type PropertyPatch,
} from './property';

const NOW = Date.parse('2026-01-01T10:00:00.000Z');

function fakeDeps() {
  return {
    clock: { now: vi.fn(() => new Date(NOW)) },
    newId: vi.fn(() => 'id-1'),
  } satisfies SyncDeps;
}

describe('createProperty', () => {
  it('creates a property with cleaned text and fresh sync fields', () => {
    const result = createProperty(
      { name: '  Haus am See ', address: ' Seeweg 1\n12345 Musterstadt\n' },
      fakeDeps(),
    );
    expect(result).toStrictEqual({
      ok: true,
      value: {
        name: 'Haus am See',
        address: 'Seeweg 1\n12345 Musterstadt',
        coverPhotoId: null,
        id: 'id-1',
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
    });
  });

  it('stores an omitted, null or blank address as null', () => {
    const omitted = createProperty({ name: 'Wohnung' }, fakeDeps());
    const blank = createProperty({ name: 'Wohnung', address: '  ' }, fakeDeps());
    const nulled = createProperty({ name: 'Wohnung', address: null }, fakeDeps());
    for (const result of [omitted, blank, nulled]) {
      expect(result).toStrictEqual({
        ok: true,
        value: {
          name: 'Wohnung',
          address: null,
          coverPhotoId: null,
          id: 'id-1',
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: null,
        },
      });
    }
  });

  it('reports every invalid field in field order', () => {
    const result = createProperty({ name: ' ', address: 'a'.repeat(201) }, fakeDeps());
    expect(result).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'name', code: 'required' },
          { field: 'address', code: 'tooLong', max: 200, actual: 201 },
        ],
      },
    });
  });

  it('reports a single invalid field alone', () => {
    const result = createProperty({ name: 'Haus', address: 'a\u0000b' }, fakeDeps());
    expect(result).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [{ field: 'address', code: 'invalidCharacters', codePoints: [0x00] }],
      },
    });
  });

  it('uses no ID and reads no clock when validation fails', () => {
    const deps = fakeDeps();
    createProperty({ name: '' }, deps);
    expect(deps.newId).not.toHaveBeenCalled();
    expect(deps.clock.now).not.toHaveBeenCalled();
  });

  it('does not mutate the input', () => {
    const input: PropertyInput = Object.freeze({ name: '  Haus  ', address: ' Weg 1 ' });
    const result = createProperty(input, fakeDeps());
    expect(result.ok).toBe(true);
    expect(input).toStrictEqual({ name: '  Haus  ', address: ' Weg 1 ' });
  });

  it('starts without a cover photo, even if an untyped caller passes one', () => {
    const input = { name: 'Haus', coverPhotoId: 'photo-1' } as PropertyInput;
    expect(createProperty(input, fakeDeps())).toMatchObject({
      ok: true,
      value: { coverPhotoId: null },
    });
  });

  it('does not copy extra input properties into the entity', () => {
    const input = { name: 'Haus', floors: 3, id: 'forged-id', deletedAt: NOW };
    expect(createProperty(input, fakeDeps())).toStrictEqual({
      ok: true,
      value: {
        name: 'Haus',
        address: null,
        coverPhotoId: null,
        id: 'id-1',
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
    });
  });
});

describe('checkPropertyPatch', () => {
  it('returns the given fields cleaned and the left-out ones as undefined', () => {
    expect(checkPropertyPatch({ name: ' Haus am See\n' })).toStrictEqual({
      ok: true,
      value: { name: 'Haus am See', address: undefined },
    });
    expect(checkPropertyPatch({ address: ' Seeweg 1\n12345 Musterstadt ' })).toStrictEqual({
      ok: true,
      value: { name: undefined, address: 'Seeweg 1\n12345 Musterstadt' },
    });
  });

  it('turns an empty patch into one that changes nothing', () => {
    expect(checkPropertyPatch({})).toStrictEqual({
      ok: true,
      value: { name: undefined, address: undefined },
    });
  });

  it('clears the address for null or blank text', () => {
    for (const address of [null, '  ']) {
      expect(checkPropertyPatch({ address })).toStrictEqual({
        ok: true,
        value: { name: undefined, address: null },
      });
    }
  });

  it('reports every invalid given field in field order', () => {
    expect(checkPropertyPatch({ name: '\n', address: 'a'.repeat(201) })).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'name', code: 'required' },
          { field: 'address', code: 'tooLong', max: 200, actual: 201 },
        ],
      },
    });
  });

  it('refuses null for the name from an untyped caller as required', () => {
    const patch = { name: null } as unknown as PropertyPatch;
    expect(checkPropertyPatch(patch)).toStrictEqual({
      ok: false,
      error: { kind: 'validation', issues: [{ field: 'name', code: 'required' }] },
    });
  });

  it('does not copy extra patch properties, such as a cover photo or sync fields', () => {
    const patch = { name: 'Haus', coverPhotoId: 'photo-1', deletedAt: NOW } as PropertyPatch;
    expect(checkPropertyPatch(patch)).toStrictEqual({
      ok: true,
      value: { name: 'Haus', address: undefined },
    });
  });
});

describe('checkPropertyInput', () => {
  it('returns the cleaned fields without sync fields and without a cover photo', () => {
    const input = { name: ' Haus ', address: ' ', coverPhotoId: 'photo-1' } as PropertyInput;
    expect(checkPropertyInput(input)).toStrictEqual({
      ok: true,
      value: { name: 'Haus', address: null, coverPhotoId: null },
    });
  });
});
