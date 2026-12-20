import * as z from 'zod/mini';
import { describe, expect, it } from 'vitest';
import {
  checkJsonColumnValue,
  JSON_COLUMN_SCHEMAS,
  jsonColumnKey,
  registeredJsonSchema,
  type JsonColumnSchemas,
} from './json-column-schemas';
import { JSON_COLUMNS } from './json-columns';

const POINT_A = { table: 'calibration', column: 'point_a' } as const;

/** The JSON columns whose structure is not fixed yet (F7, M4 or M5): default-reject. */
const UNREGISTERED = JSON_COLUMNS.filter(
  ({ table }) => table !== 'annotation' && table !== 'calibration',
);

/** A synthetic registry with a schema for one column only. */
const POINT_SCHEMAS: JsonColumnSchemas = Object.freeze({
  'calibration.point_a': z.object({ x: z.number(), y: z.number() }),
});

describe('JSON_COLUMN_SCHEMAS', () => {
  it('registers only columns listed in JSON_COLUMNS, the single list of JSON columns', () => {
    const listed = new Set(JSON_COLUMNS.map(jsonColumnKey));
    for (const key of Object.keys(JSON_COLUMN_SCHEMAS)) expect(listed).toContain(key);
  });

  it('registers the drawing columns of ADR-0041 and nothing else yet', () => {
    expect(Object.keys(JSON_COLUMN_SCHEMAS)).toEqual([
      'annotation.points',
      'calibration.point_a',
      'calibration.point_b',
    ]);
  });

  it('is frozen, so no caller can register a schema at runtime', () => {
    expect(Object.isFrozen(JSON_COLUMN_SCHEMAS)).toBe(true);
  });
});

describe('jsonColumnKey', () => {
  it('joins table and column with a dot', () => {
    expect(jsonColumnKey(POINT_A)).toBe('calibration.point_a');
  });
});

describe('registeredJsonSchema', () => {
  it('returns the schema registered for a column', () => {
    expect(registeredJsonSchema(POINT_A, POINT_SCHEMAS)).toBe(POINT_SCHEMAS['calibration.point_a']);
  });

  it.each(UNREGISTERED)('has none for $table.$column today', (ref) => {
    expect(registeredJsonSchema(ref)).toBeUndefined();
  });

  it('does not take a prototype key for a registered schema', () => {
    expect(
      registeredJsonSchema({ table: '__proto__', column: 'x' }, POINT_SCHEMAS),
    ).toBeUndefined();
  });
});

describe('checkJsonColumnValue', () => {
  it.each(UNREGISTERED)('refuses every value for $table.$column today', (ref) => {
    expect(checkJsonColumnValue(ref, '{"x":0.5,"y":0.5}')).toBe('unregistered');
  });

  it('checks the registered drawing columns with their ADR-0041 schemas', () => {
    expect(checkJsonColumnValue(POINT_A, '{"v":1,"x":0.5,"y":0.5}')).toBeNull();
    expect(checkJsonColumnValue(POINT_A, '{"x":0.5,"y":0.5}')).toBe('invalid');
  });

  it('refuses a column without a schema even if another one has one', () => {
    const pointB = { table: 'calibration', column: 'point_b' };
    expect(checkJsonColumnValue(pointB, '{"x":0.5,"y":0.5}', POINT_SCHEMAS)).toBe('unregistered');
  });

  it('does not take a prototype key for a registered schema', () => {
    const proto = { table: '__proto__', column: 'x' };
    expect(checkJsonColumnValue(proto, '{}', POINT_SCHEMAS)).toBe('unregistered');
  });

  it('accepts JSON text that passes the schema', () => {
    expect(checkJsonColumnValue(POINT_A, '{"x":0.5,"y":0.25}', POINT_SCHEMAS)).toBeNull();
  });

  it('refuses a value that is not text', () => {
    expect(checkJsonColumnValue(POINT_A, { x: 0.5, y: 0.25 }, POINT_SCHEMAS)).toBe('invalid');
  });

  it('refuses text that is no JSON', () => {
    expect(checkJsonColumnValue(POINT_A, '{"x":0.5,', POINT_SCHEMAS)).toBe('invalid');
  });

  it('refuses JSON that fails the schema', () => {
    expect(checkJsonColumnValue(POINT_A, '{"x":"left","y":0.25}', POINT_SCHEMAS)).toBe('invalid');
  });
});
