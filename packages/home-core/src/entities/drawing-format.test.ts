import { describe, expect, it, vi } from 'vitest';
import { checkJsonColumnValue } from '../schema/json-column-schemas';
import { TEXT_VALUE_MAX_BYTES } from '../schema/text-value-limit';
import { ANNOTATION_KINDS, type AnnotationKind } from './annotation';
import {
  ANNOTATION_POINT_COUNTS,
  ANNOTATION_POINTS_MAX,
  DRAWING_FORMAT_VERSION,
  encodeAnnotationPoints,
  encodeCalibrationPoint,
  parseAnnotationPoints,
  parseCalibrationPoint,
  type NormalizedPoint,
} from './drawing-format';

// ADR-0041 §7: every bound, the point counts, versions, extra keys, non-JSON and deep nesting.
// Synthetic data only.

const POINTS = { table: 'annotation', column: 'points' } as const;
const POINT_A = { table: 'calibration', column: 'point_a' } as const;
const POINT_B = { table: 'calibration', column: 'point_b' } as const;

/** `count` distinct points along the diagonal. */
function pointsOf(count: number): NormalizedPoint[] {
  return Array.from({ length: count }, (_, index) => ({ x: index / 1000, y: index / 1000 }));
}

/** The stored text of `points` in format version 1, as a writer builds it. */
function storedPoints(points: readonly unknown[]): string {
  return JSON.stringify({ v: 1, points });
}

/** A kind whose count rule accepts `count` points. */
function kindFor(count: number): AnnotationKind {
  if (count === 1) return 'point';
  return count === 2 ? 'line' : 'polyline';
}

describe('format constants', () => {
  it('pins format version 1 and a cap of 200 points', () => {
    expect(DRAWING_FORMAT_VERSION).toBe(1);
    expect(ANNOTATION_POINTS_MAX).toBe(200);
  });

  it('has a frozen count rule for every annotation kind', () => {
    expect(Object.keys(ANNOTATION_POINT_COUNTS).sort()).toEqual([...ANNOTATION_KINDS].sort());
    expect(ANNOTATION_POINT_COUNTS).toEqual({
      point: { min: 1, max: 1 },
      line: { min: 2, max: 2 },
      polyline: { min: 2, max: 200 },
    });
    expect(Object.isFrozen(ANNOTATION_POINT_COUNTS)).toBe(true);
    expect(Object.isFrozen(ANNOTATION_POINT_COUNTS.polyline)).toBe(true);
  });
});

describe('the column schemas (JSON_COLUMN_SCHEMAS, used by the write helpers and R6)', () => {
  it.each([
    ['0', '0'],
    ['1', '1'],
    ['-0', '-0'],
    ['0.5', '0.5'],
    ['1e-7', '1e-7'],
    ['more digits than a writer stores', '0.123456789'],
  ])('accepts a coordinate of %s', (_case, number) => {
    expect(checkJsonColumnValue(POINT_A, `{"v":1,"x":${number},"y":${number}}`)).toBeNull();
    expect(checkJsonColumnValue(POINTS, `{"v":1,"points":[{"x":${number},"y":0}]}`)).toBeNull();
  });

  it.each([
    ['just below 0', '-0.000001'],
    ['just above 1', '1.000001'],
    ['1e400 (parses to Infinity)', '1e400'],
    ['-1e400', '-1e400'],
    ['a string', '"0.5"'],
    ['null', 'null'],
    ['a boolean', 'true'],
  ])('refuses a coordinate %s', (_case, number) => {
    expect(checkJsonColumnValue(POINT_A, `{"v":1,"x":${number},"y":0.5}`)).toBe('invalid');
    expect(checkJsonColumnValue(POINT_B, `{"v":1,"x":0.5,"y":${number}}`)).toBe('invalid');
    expect(checkJsonColumnValue(POINTS, `{"v":1,"points":[{"x":0.5,"y":${number}}]}`)).toBe(
      'invalid',
    );
  });

  it.each([1, 2, 200])('accepts %i points in annotation.points', (count) => {
    expect(checkJsonColumnValue(POINTS, storedPoints(pointsOf(count)))).toBeNull();
  });

  it.each([0, 201])('refuses %i points in annotation.points', (count) => {
    expect(checkJsonColumnValue(POINTS, storedPoints(pointsOf(count)))).toBe('invalid');
  });

  it.each([
    ['an unknown v', '{"v":2,"x":0.5,"y":0.5}'],
    ['a missing v', '{"x":0.5,"y":0.5}'],
    ['v as a string', '{"v":"1","x":0.5,"y":0.5}'],
    ['a missing y', '{"v":1,"x":0.5}'],
    ['an array', '[0.5,0.5]'],
    ['no JSON', '{"v":1,"x":0.5,'],
    ['deeply nested JSON', `${'['.repeat(200_000)}${']'.repeat(200_000)}`],
  ])('refuses a calibration point with %s', (_case, text) => {
    expect(checkJsonColumnValue(POINT_A, text)).toBe('invalid');
  });

  it.each([
    ['an unknown v', '{"v":2,"points":[{"x":0.5,"y":0.5}]}'],
    ['a missing v', '{"points":[{"x":0.5,"y":0.5}]}'],
    ['the spec form without a version', '[{"x":0.5,"y":0.5}]'],
    ['points that are no array', '{"v":1,"points":{"x":0.5,"y":0.5}}'],
  ])('refuses annotation.points with %s', (_case, text) => {
    expect(checkJsonColumnValue(POINTS, text)).toBe('invalid');
  });

  it('accepts extra keys at every level (ADR-0041 §4)', () => {
    expect(checkJsonColumnValue(POINT_A, '{"v":1,"x":0.5,"y":0.5,"z":9}')).toBeNull();
    expect(
      checkJsonColumnValue(POINTS, '{"v":1,"points":[{"x":0.5,"y":0.5,"label":"x"}],"kind":"y"}'),
    ).toBeNull();
  });
});

describe('encodeAnnotationPoints', () => {
  it('writes exactly the keys of the format, v first', () => {
    const encoded = encodeAnnotationPoints('line', [
      { x: 0.125, y: 0.5 },
      { x: 0.75, y: 0.5 },
    ]);

    expect(encoded).toEqual({
      ok: true,
      value: '{"v":1,"points":[{"x":0.125,"y":0.5},{"x":0.75,"y":0.5}]}',
    });
  });

  it('drops extra properties of the given points', () => {
    const extra = { x: 0.25, y: 0.5, label: 'Synthetic' } as NormalizedPoint;

    expect(encodeAnnotationPoints('point', [extra])).toEqual({
      ok: true,
      value: '{"v":1,"points":[{"x":0.25,"y":0.5}]}',
    });
  });

  it('rounds every coordinate to 6 decimal places and writes -0 as 0', () => {
    const encoded = encodeAnnotationPoints('point', [{ x: 0.1234564999, y: -0 }]);

    expect(encoded).toEqual({ ok: true, value: '{"v":1,"points":[{"x":0.123456,"y":0}]}' });
  });

  it('rounds before it checks, so a value within rounding of an edge is the edge', () => {
    expect(encodeAnnotationPoints('point', [{ x: 1.0000004, y: -0.0000004 }])).toEqual({
      ok: true,
      value: '{"v":1,"points":[{"x":1,"y":0}]}',
    });
  });

  it('round-trips through the reader', () => {
    const points = pointsOf(ANNOTATION_POINTS_MAX);
    const encoded = encodeAnnotationPoints('polyline', points);
    if (!encoded.ok) throw new Error(encoded.error);

    expect(parseAnnotationPoints('polyline', encoded.value)).toEqual({ ok: true, value: points });
    expect(encoded.value.length).toBeLessThan(TEXT_VALUE_MAX_BYTES);
    expect(checkJsonColumnValue(POINTS, encoded.value)).toBeNull();
  });

  it.each([
    ['just outside 1', { x: 1.000001, y: 0.5 }],
    ['just below 0', { x: 0.5, y: -0.000001 }],
    ['NaN', { x: Number.NaN, y: 0.5 }],
    ['Infinity', { x: 0.5, y: Number.POSITIVE_INFINITY }],
    ['a string', { x: '0.5', y: 0.5 }],
    ['a missing y', { x: 0.5 }],
  ])('refuses a point with %s as invalid-format', (_case, point) => {
    expect(encodeAnnotationPoints('point', [point as NormalizedPoint])).toEqual({
      ok: false,
      error: 'invalid-format',
    });
  });

  it.each([
    ['null', null],
    ['an array', [0.5, 0.5]],
  ])('refuses an element that is %s as invalid-format', (_case, element) => {
    expect(encodeAnnotationPoints('point', [element as unknown as NormalizedPoint])).toEqual({
      ok: false,
      error: 'invalid-format',
    });
  });

  it('refuses points that are no array as invalid-format', () => {
    expect(
      encodeAnnotationPoints('point', { x: 0.5, y: 0.5 } as unknown as NormalizedPoint[]),
    ).toEqual({ ok: false, error: 'invalid-format' });
  });

  it.each([0, ANNOTATION_POINTS_MAX + 1])(
    'refuses %i points by the column schema (invalid-format)',
    (count) => {
      expect(encodeAnnotationPoints('polyline', pointsOf(count))).toEqual({
        ok: false,
        error: 'invalid-format',
      });
    },
  );

  it('refuses more than ANNOTATION_POINTS_MAX points before reading any of them', () => {
    const points = pointsOf(ANNOTATION_POINTS_MAX + 1);
    const read = vi.fn(() => ({ x: 0.5, y: 0.5 }));
    Object.defineProperty(points, 0, { get: read });
    expect(encodeAnnotationPoints('polyline', points)).toEqual({
      ok: false,
      error: 'invalid-format',
    });
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    ['point', 1, true],
    ['point', 2, false],
    ['line', 1, false],
    ['line', 2, true],
    ['line', 3, false],
    ['polyline', 1, false],
    ['polyline', 2, true],
    ['polyline', 200, true],
  ] as const)('a %s with %i points passes the count rule: %s', (kind, count, passes) => {
    const encoded = encodeAnnotationPoints(kind, pointsOf(count));

    expect(encoded.ok ? true : encoded.error).toBe(passes ? true : 'wrong-point-count');
  });

  it('refuses a kind it does not know as wrong-point-count', () => {
    expect(encodeAnnotationPoints('circle' as AnnotationKind, pointsOf(1))).toEqual({
      ok: false,
      error: 'wrong-point-count',
    });
  });

  it('allows equal consecutive points', () => {
    expect(
      encodeAnnotationPoints('line', [
        { x: 0.5, y: 0.5 },
        { x: 0.5, y: 0.5 },
      ]).ok,
    ).toBe(true);
  });
});

describe('encodeCalibrationPoint', () => {
  it('writes v, x and y in this order, rounded', () => {
    expect(encodeCalibrationPoint({ x: 0.1, y: 0.9000004 })).toEqual({
      ok: true,
      value: '{"v":1,"x":0.1,"y":0.9}',
    });
  });

  it('drops extra properties of the given point', () => {
    const extra = { x: 0, y: 1, z: 2 } as NormalizedPoint;

    expect(encodeCalibrationPoint(extra)).toEqual({ ok: true, value: '{"v":1,"x":0,"y":1}' });
  });

  it.each([
    ['just outside 1', { x: 1.000001, y: 0.5 }],
    ['NaN', { x: Number.NaN, y: 0.5 }],
    ['null', null],
  ])('refuses %s as invalid-format', (_case, point) => {
    expect(encodeCalibrationPoint(point as unknown as NormalizedPoint)).toEqual({
      ok: false,
      error: 'invalid-format',
    });
  });
});

describe('parseAnnotationPoints', () => {
  it('reads the points in stored order, frozen', () => {
    const parsed = parseAnnotationPoints(
      'line',
      storedPoints([
        { x: 0.75, y: 0 },
        { x: 0, y: 1 },
      ]),
    );

    expect(parsed).toEqual({
      ok: true,
      value: [
        { x: 0.75, y: 0 },
        { x: 0, y: 1 },
      ],
    });
    if (!parsed.ok) return;
    expect(Object.isFrozen(parsed.value)).toBe(true);
    expect(Object.isFrozen(parsed.value[0])).toBe(true);
  });

  it('never rounds: a value with more digits is read as it is', () => {
    const parsed = parseAnnotationPoints('point', storedPoints([{ x: 0.123456789, y: 1 }]));

    expect(parsed).toEqual({ ok: true, value: [{ x: 0.123456789, y: 1 }] });
  });

  it('accepts extra keys and leaves them out of the parsed result (ADR-0041 §4)', () => {
    const parsed = parseAnnotationPoints(
      'point',
      '{"v":1,"extra":{"a":1},"points":[{"x":0.5,"y":0.25,"label":"Synthetic"}]}',
    );

    expect(parsed).toEqual({ ok: true, value: [{ x: 0.5, y: 0.25 }] });
    if (parsed.ok) expect(Object.keys(parsed.value[0] ?? {})).toEqual(['x', 'y']);
  });

  it.each([
    ['not-json', '{"v":1,"points":['],
    // Node's parser reads this deep nesting; the next test covers an engine that throws instead.
    ['invalid-format', `${'['.repeat(200_000)}${']'.repeat(200_000)}`],
    ['unknown-version', '{"v":2,"points":[{"x":0.5,"y":0.5}]}'],
    ['unknown-version', '{"points":[{"x":0.5,"y":0.5}]}'],
    ['unknown-version', '{"v":"1","points":[{"x":0.5,"y":0.5}]}'],
    ['invalid-format', '[{"x":0.5,"y":0.5}]'],
    ['invalid-format', 'null'],
    ['invalid-format', '{"v":1,"points":[{"x":1e400,"y":0.5}]}'],
    ['invalid-format', '{"v":1,"points":[{"x":-0.000001,"y":0.5}]}'],
    ['invalid-format', '{"v":1,"points":[]}'],
    ['invalid-format', storedPoints(pointsOf(201))],
    ['wrong-point-count', storedPoints(pointsOf(2))],
  ] as const)('reports %s for a broken value (%#)', (reason, text) => {
    expect(parseAnnotationPoints('point', text)).toEqual({ ok: false, error: reason });
  });

  it('reports too-large for a text over TEXT_VALUE_MAX_BYTES without parsing it', () => {
    const text = `{"v":1,"points":[{"x":0.5,"y":0.5}],"pad":"${'a'.repeat(TEXT_VALUE_MAX_BYTES)}"}`;

    expect(parseAnnotationPoints('point', text)).toEqual({ ok: false, error: 'too-large' });
  });

  it('reports invalid-format for a value that is no string (an untyped caller)', () => {
    expect(parseAnnotationPoints('point', 42 as unknown as string)).toEqual({
      ok: false,
      error: 'invalid-format',
    });
  });

  it.each([1, 2, 3, 200])('checks the count rule of every kind for %i points', (count) => {
    for (const kind of ANNOTATION_KINDS) {
      const { min, max } = ANNOTATION_POINT_COUNTS[kind];
      const expected = count >= min && count <= max;
      const parsed = parseAnnotationPoints(kind, storedPoints(pointsOf(count)));
      expect(parsed.ok ? true : parsed.error, `${kind} ${count}`).toBe(
        expected ? true : 'wrong-point-count',
      );
    }
    expect(parseAnnotationPoints(kindFor(count), storedPoints(pointsOf(count))).ok).toBe(true);
  });

  it('never puts the value into its error', () => {
    const parsed = parseAnnotationPoints('point', '{"v":1,"points":[{"x":0.987654,"y":7}]}');

    expect(JSON.stringify(parsed)).not.toContain('0.987654');
  });

  /** Runs `run` while `JSON.parse` throws `error`. */
  function whileParseThrows<T>(error: Error, run: () => T): T {
    const parse = vi.spyOn(JSON, 'parse').mockImplementation(() => {
      throw error;
    });
    try {
      return run();
    } finally {
      parse.mockRestore();
    }
  }

  it('reports not-json for the RangeError of input nested too deeply for the engine', () => {
    const parsed = whileParseThrows(new RangeError('Maximum call stack size exceeded'), () =>
      parseAnnotationPoints('point', '[[[]]]'),
    );

    expect(parsed).toEqual({ ok: false, error: 'not-json' });
  });

  it('rethrows an error that is not about the text', () => {
    expect(() =>
      whileParseThrows(new TypeError('synthetic'), () => parseAnnotationPoints('point', '{}')),
    ).toThrow(TypeError);
  });
});

describe('parseCalibrationPoint', () => {
  it('reads the point, frozen, without extra keys', () => {
    const parsed = parseCalibrationPoint('{"v":1,"x":0.1,"y":0.9,"z":3}');

    expect(parsed).toEqual({ ok: true, value: { x: 0.1, y: 0.9 } });
    if (parsed.ok) {
      expect(Object.isFrozen(parsed.value)).toBe(true);
      expect(Object.keys(parsed.value)).toEqual(['x', 'y']);
    }
  });

  it.each([
    ['not-json', 'x'],
    ['unknown-version', '{"v":2,"x":0.1,"y":0.9}'],
    ['unknown-version', '{"x":0.1,"y":0.9}'],
    ['invalid-format', '{"v":1,"x":0.1}'],
    ['invalid-format', '{"v":1,"x":1e400,"y":0.9}'],
    ['invalid-format', '[0.1,0.9]'],
  ] as const)('reports %s for a broken value (%#)', (reason, text) => {
    expect(parseCalibrationPoint(text)).toEqual({ ok: false, error: reason });
  });
});
