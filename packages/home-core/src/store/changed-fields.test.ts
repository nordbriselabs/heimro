import { describe, expect, it, vi } from 'vitest';
import { CHANGE_OPERATIONS } from '../sync';
import {
  MAX_CHANGED_FIELDS_NAMES,
  MAX_CHANGED_FIELDS_TEXT_LENGTH,
  encodeChangedFields,
  parseChangedFields,
} from './changed-fields';

// The format is permanent once a device writes it (spec → "`change_log` format"): these tests pin
// the exact text and its bounds.

/** `count` distinct column names of `length` characters each: `a…a0`, `a…a1`, … in sorted order. */
function columnNames(count: number, length: number): string[] {
  return Array.from({ length: count }, (_, index) => {
    const suffix = index.toString().padStart(2, '0');
    return 'a'.repeat(length - suffix.length) + suffix;
  });
}

/** A JSON array text of `count` names of `length` characters: `1 + count * (length + 3)` long. */
function arrayText(count: number, length: number): string {
  return JSON.stringify(columnNames(count, length));
}

describe('the bounds', () => {
  it('are pinned, since the v1.1 sync reader applies the same ones', () => {
    expect(MAX_CHANGED_FIELDS_TEXT_LENGTH).toBe(4096);
    expect(MAX_CHANGED_FIELDS_NAMES).toBe(64);
  });

  it('fit together: 63 names of 62 characters are exactly 4096 characters of text', () => {
    expect(arrayText(63, 62)).toHaveLength(4096);
  });
});

describe('encodeChangedFields', () => {
  it('writes a JSON array without spaces', () => {
    expect(encodeChangedFields(['name'])).toBe('["name"]');
  });

  it('sorts the names by code unit and drops duplicates, so a change always gives one text', () => {
    expect(encodeChangedFields(['name', 'address', 'name'])).toBe('["address","name"]');
    expect(encodeChangedFields(['width_cm', 'room_id', 'height_cm'])).toBe(
      '["height_cm","room_id","width_cm"]',
    );
    // Code unit order, not natural order: `_` (0x5F) sorts before the letters, digits before `_`.
    expect(encodeChangedFields(['ab', 'a_b', 'a1'])).toBe('["a1","a_b","ab"]');
  });

  it('accepts deleted_at, which a restore from the trash lists (F2 on #47)', () => {
    expect(encodeChangedFields(['deleted_at'])).toBe('["deleted_at"]');
  });

  it('rejects an empty list: an update that changes nothing writes no entry', () => {
    expect(() => encodeChangedFields([])).toThrow(RangeError);
  });

  it.each(['Name', 'coverPhotoId', '1st', '_name', 'name ', '', 'na-me', 'Ä'])(
    'rejects %j, which is no SQLite column name, without echoing it',
    (name) => {
      expect(() => encodeChangedFields(['name', name])).toThrow(
        new RangeError('changed_fields takes column names only'),
      );
    },
  );

  it('accepts a name of 63 characters and rejects one of 64', () => {
    expect(encodeChangedFields(['a'.repeat(63)])).toBe(`["${'a'.repeat(63)}"]`);
    expect(() => encodeChangedFields(['a'.repeat(64)])).toThrow(
      new RangeError('changed_fields takes column names only'),
    );
  });

  it('accepts 64 names and rejects 65', () => {
    expect(JSON.parse(encodeChangedFields(columnNames(64, 3)))).toHaveLength(64);
    expect(() => encodeChangedFields(columnNames(65, 3))).toThrow(
      new RangeError('changed_fields lists at most 64 column names'),
    );
  });

  it('counts distinct names against the limit, so duplicates do not', () => {
    const names = columnNames(64, 3);

    expect(JSON.parse(encodeChangedFields([...names, ...names]))).toEqual(names);
  });

  it('accepts a text of exactly 4096 characters and rejects one over', () => {
    const atLimit = columnNames(63, 62);
    const overLimit = [...atLimit.slice(1), 'b'.repeat(63)];

    expect(encodeChangedFields(atLimit)).toHaveLength(4096);
    expect(() => encodeChangedFields(overLimit)).toThrow(
      new RangeError('changed_fields takes at most 4096 characters of text'),
    );
  });

  it.each(['id', 'created_at', 'updated_at'])('never lists %s', (name) => {
    expect(() => encodeChangedFields(['name', name])).toThrow(
      new RangeError(`changed_fields never lists ${name}`),
    );
  });

  it('round-trips through parseChangedFields', () => {
    const names = ['note', 'stage', 'taken_at'];

    expect(parseChangedFields('update', encodeChangedFields(names))).toEqual({
      ok: true,
      value: names,
    });
  });
});

describe('parseChangedFields', () => {
  it('reads the names of an update', () => {
    expect(parseChangedFields('update', '["address","name"]')).toEqual({
      ok: true,
      value: ['address', 'name'],
    });
  });

  it('accepts any order and whitespace, keeping the stored order', () => {
    expect(parseChangedFields('update', '[ "name", "address" ]')).toEqual({
      ok: true,
      value: ['name', 'address'],
    });
  });

  it('returns a frozen list', () => {
    const result = parseChangedFields('update', '["name"]');

    expect(result.ok && Object.isFrozen(result.value)).toBe(true);
  });

  it.each(CHANGE_OPERATIONS.filter((op) => op !== 'update'))('reads NULL for %s as null', (op) => {
    expect(parseChangedFields(op, null)).toEqual({ ok: true, value: null });
  });

  it.each(CHANGE_OPERATIONS.filter((op) => op !== 'update'))('rejects a value for %s', (op) => {
    expect(parseChangedFields(op, '["name"]')).toEqual({ ok: false, error: 'unexpected' });
  });

  it.each([
    [null, 'missing'],
    ['', 'not-json'],
    ['["name"', 'not-json'],
    ["['name']", 'not-json'],
    ['"name"', 'not-an-array'],
    ['{"name":true}', 'not-an-array'],
    ['null', 'not-an-array'],
    ['[]', 'empty'],
    ['[1]', 'not-a-column-name'],
    ['[null]', 'not-a-column-name'],
    ['[["name"]]', 'not-a-column-name'],
    ['["Name"]', 'not-a-column-name'],
    ['["name","cover photo"]', 'not-a-column-name'],
    ['["name","name"]', 'duplicate'],
  ] as const)('rejects %j for update as %s', (text, error) => {
    expect(parseChangedFields('update', text)).toEqual({ ok: false, error });
  });

  it('accepts id and updated_at, which the writer never lists, for forward compatibility', () => {
    expect(parseChangedFields('update', '["id","updated_at"]')).toEqual({
      ok: true,
      value: ['id', 'updated_at'],
    });
  });

  it('accepts a name of 63 characters and rejects one of 64', () => {
    expect(parseChangedFields('update', `["${'a'.repeat(63)}"]`)).toEqual({
      ok: true,
      value: ['a'.repeat(63)],
    });
    expect(parseChangedFields('update', `["${'a'.repeat(64)}"]`)).toEqual({
      ok: false,
      error: 'not-a-column-name',
    });
  });

  it('accepts 64 names and rejects 65 as too-many-names', () => {
    expect(parseChangedFields('update', arrayText(64, 3))).toEqual({
      ok: true,
      value: columnNames(64, 3),
    });
    expect(parseChangedFields('update', arrayText(65, 3))).toEqual({
      ok: false,
      error: 'too-many-names',
    });
  });

  it('accepts a text of exactly 4096 characters and rejects one over as too-long', () => {
    expect(parseChangedFields('update', arrayText(63, 62))).toEqual({
      ok: true,
      value: columnNames(63, 62),
    });
    // Padding is allowed in a stored text, but counts against the limit.
    const padded = `["name"${' '.repeat(4096 - 8)}]`;

    expect(padded).toHaveLength(4096);
    expect(parseChangedFields('update', padded)).toEqual({ ok: true, value: ['name'] });
    expect(parseChangedFields('update', `${padded} `)).toEqual({ ok: false, error: 'too-long' });
  });

  it('checks the length before parsing', () => {
    const parse = vi.spyOn(JSON, 'parse');
    try {
      expect(parseChangedFields('update', ' '.repeat(4097))).toEqual({
        ok: false,
        error: 'too-long',
      });
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
  });

  it('passes on an error that is not a SyntaxError instead of hiding it', () => {
    const notSyntax = new Error('synthetic engine failure');
    const parse = vi.spyOn(JSON, 'parse').mockImplementation(() => {
      throw notSyntax;
    });
    try {
      expect(() => parseChangedFields('update', '["name"]')).toThrow(notSyntax);
    } finally {
      parse.mockRestore();
    }
  });
});
