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

/** The JSON columns whose structure is not fixed yet (M4 or M5): default-reject. */
const UNREGISTERED = JSON_COLUMNS.filter(({ table }) => table === 'setting');

const TRANSFORM = { table: 'photo_alignment', column: 'transform' } as const;
const CONTROL_POINTS = { table: 'photo_alignment', column: 'control_points' } as const;

/** A synthetic registry with a schema for one column only. */
const POINT_SCHEMAS: JsonColumnSchemas = Object.freeze({
  'calibration.point_a': z.object({ x: z.number(), y: z.number() }),
});

describe('JSON_COLUMN_SCHEMAS', () => {
  it('registers only columns listed in JSON_COLUMNS, the single list of JSON columns', () => {
    const listed = new Set(JSON_COLUMNS.map(jsonColumnKey));
    for (const key of Object.keys(JSON_COLUMN_SCHEMAS)) expect(listed).toContain(key);
  });

  it('registers the drawing columns of ADR-0041 and the alignment columns of ADR-0043', () => {
    expect(Object.keys(JSON_COLUMN_SCHEMAS)).toEqual([
      'annotation.points',
      'calibration.point_a',
      'calibration.point_b',
      'photo_alignment.transform',
      'photo_alignment.control_points',
    ]);
  });

  it('leaves only setting.value without a schema', () => {
    expect(UNREGISTERED.map(jsonColumnKey)).toEqual(['setting.value']);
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

// ADR-0043 §8: the write helpers and R6 check photo_alignment through `checkJsonColumnValue`, so
// every bound is pinned here on the stored text: just inside, just outside, `1e400` (Infinity
// after `JSON.parse`) and `-0`.
describe('checkJsonColumnValue on photo_alignment (ADR-0043)', () => {
  const TRANSFORM_FIELDS: Readonly<Record<string, string>> = {
    v: '1',
    tx: '0.031',
    ty: '-0.0125',
    scale: '1.042',
    rotation: '-2.35',
  };

  /** The stored text of a transform; each field is JSON text, `undefined` leaves it out. */
  function transformText(changes: Readonly<Record<string, string | undefined>> = {}): string {
    const fields = Object.entries({ ...TRANSFORM_FIELDS, ...changes }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    );
    return `{${fields.map(([key, value]) => `"${key}":${value}`).join(',')}}`;
  }

  const PAIR = '{"base":{"x":0.12,"y":0.4},"overlay":{"x":0.1,"y":0.42}}';

  /** The stored text of control points with `pairs` (JSON text) and `v`. */
  const controlPointsText = (pairs: string, v = '1'): string => `{"v":${v},"pairs":${pairs}}`;

  /** A pair whose base `x` is the JSON text `x`. */
  const pairWithBaseX = (x: string): string =>
    `{"base":{"x":${x},"y":0.4},"overlay":{"x":0.1,"y":0.42}}`;

  /** JSON nested far deeper than any engine's recursion limit. */
  const DEEPLY_NESTED = `${'['.repeat(200_000)}${']'.repeat(200_000)}`;

  it('accepts the examples of ADR-0043 §2 and §3', () => {
    const secondPair = '{"base":{"x":0.88,"y":0.35},"overlay":{"x":0.9,"y":0.33}}';
    const example = controlPointsText(`[${PAIR},${secondPair}]`);

    expect(checkJsonColumnValue(TRANSFORM, transformText())).toBeNull();
    expect(checkJsonColumnValue(CONTROL_POINTS, example)).toBeNull();
  });

  it.each([
    ['tx', '-100'],
    ['tx', '100'],
    ['tx', '-0'],
    ['ty', '-100'],
    ['ty', '100'],
    ['ty', '-0'],
    ['scale', '0.01'],
    ['scale', '100'],
    ['rotation', '-180'],
    ['rotation', '180'],
    ['rotation', '-0'],
  ])('accepts a transform with %s = %s', (key, value) => {
    expect(checkJsonColumnValue(TRANSFORM, transformText({ [key]: value }))).toBeNull();
  });

  it.each([
    ['tx', '-100.000001'],
    ['tx', '100.000001'],
    ['tx', '1e400'],
    ['tx', '-1e400'],
    ['ty', '-100.000001'],
    ['ty', '100.000001'],
    ['ty', '1e400'],
    ['scale', '0.009999'],
    ['scale', '100.000001'],
    ['scale', '0'],
    ['scale', '-0'],
    ['scale', '-1'],
    ['scale', '1e400'],
    ['rotation', '-180.0001'],
    ['rotation', '180.0001'],
    ['rotation', '1e400'],
    ['rotation', '"-2.35"'],
    ['tx', 'null'],
    ['v', '2'],
    ['v', '0'],
    ['v', '"1"'],
  ])('refuses a transform with %s = %s', (key, value) => {
    expect(checkJsonColumnValue(TRANSFORM, transformText({ [key]: value }))).toBe('invalid');
  });

  it.each(['v', 'tx', 'ty', 'scale', 'rotation'])('refuses a transform without %s', (key) => {
    expect(checkJsonColumnValue(TRANSFORM, transformText({ [key]: undefined }))).toBe('invalid');
  });

  it('accepts a transform with extra keys, which reads ignore', () => {
    expect(
      checkJsonColumnValue(TRANSFORM, transformText({ shear: '0.5', note: '"von Hand"' })),
    ).toBeNull();
  });

  it.each(['0', '1', '-0'])('accepts control points with a coordinate of %s', (x) => {
    expect(
      checkJsonColumnValue(CONTROL_POINTS, controlPointsText(`[${pairWithBaseX(x)},${PAIR}]`)),
    ).toBeNull();
  });

  it.each(['-0.000001', '1.000001', '1e400', '-1e400', '"0.5"', 'null'])(
    'refuses control points with a coordinate of %s',
    (x) => {
      expect(
        checkJsonColumnValue(CONTROL_POINTS, controlPointsText(`[${PAIR},${pairWithBaseX(x)}]`)),
      ).toBe('invalid');
    },
  );

  it.each([
    ['no pair', '[]'],
    ['1 pair', `[${PAIR}]`],
    ['3 pairs', `[${PAIR},${PAIR},${PAIR}]`],
    ['pairs that are no array', `{"0":${PAIR},"1":${PAIR}}`],
    ['a pair without overlay', `[${PAIR},{"base":{"x":0.5,"y":0.5}}]`],
    ['a point without y', `[${PAIR},{"base":{"x":0.5},"overlay":{"x":0.5,"y":0.5}}]`],
  ])('refuses control points with %s', (_case, pairs) => {
    expect(checkJsonColumnValue(CONTROL_POINTS, controlPointsText(pairs))).toBe('invalid');
  });

  it('accepts control points with 2 pairs and extra keys at every level', () => {
    const pair = '{"base":{"x":0.5,"y":0.5,"z":1},"overlay":{"x":0.5,"y":0.5},"label":"Ecke"}';
    expect(
      checkJsonColumnValue(CONTROL_POINTS, `{"v":1,"pairs":[${pair},${PAIR}],"tool":"pinch"}`),
    ).toBeNull();
  });

  it.each([
    ['an unknown v', controlPointsText(`[${PAIR},${PAIR}]`, '2')],
    ['no v', `{"pairs":[${PAIR},${PAIR}]}`],
  ])('refuses control points with %s', (_case, text) => {
    expect(checkJsonColumnValue(CONTROL_POINTS, text)).toBe('invalid');
  });

  it.each([TRANSFORM, CONTROL_POINTS])(
    'refuses $column text that is no JSON, deeply nested JSON and other JSON values',
    (ref) => {
      for (const text of ['{"v":1,', '', 'null', '[]', '1', '"{}"', DEEPLY_NESTED]) {
        expect(checkJsonColumnValue(ref, text)).toBe('invalid');
      }
    },
  );

  it('does not take the schema of one alignment column for the other', () => {
    const controlPoints = controlPointsText(`[${PAIR},${PAIR}]`);

    expect(checkJsonColumnValue(TRANSFORM, controlPoints)).toBe('invalid');
    expect(checkJsonColumnValue(CONTROL_POINTS, transformText())).toBe('invalid');
  });
});
