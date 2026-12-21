import { describe, expect, it } from 'vitest';
import { TEXT_VALUE_MAX_BYTES } from '../schema/text-value-limit';
import {
  ALIGNMENT_FORMAT_VERSION,
  alignmentControlPointsSchema,
  alignmentErrorPxSchema,
  alignmentTransformSchema,
  checkAlignmentErrorPx,
  encodeAlignmentControlPoints,
  encodeAlignmentTransform,
  parseAlignmentControlPoints,
  parseAlignmentTransform,
  readAlignmentErrorPx,
} from './alignment-format';
import type { AlignmentTransform, ControlPointPair } from './alignment-geometry';

const TRANSFORM: AlignmentTransform = { tx: 0.031, ty: -0.0125, scale: 1.042, rotation: -2.35 };

const PAIRS: readonly [ControlPointPair, ControlPointPair] = [
  { base: { x: 0.12, y: 0.4 }, overlay: { x: 0.1, y: 0.42 } },
  { base: { x: 0.88, y: 0.35 }, overlay: { x: 0.9, y: 0.33 } },
];

const TRANSFORM_TEXT = '{"v":1,"tx":0.031,"ty":-0.0125,"scale":1.042,"rotation":-2.35}';

const PAIRS_TEXT =
  '{"v":1,"pairs":[{"base":{"x":0.12,"y":0.4},"overlay":{"x":0.1,"y":0.42}},' +
  '{"base":{"x":0.88,"y":0.35},"overlay":{"x":0.9,"y":0.33}}]}';

function transformWith(patch: Record<string, unknown>): unknown {
  return { v: 1, ...TRANSFORM, ...patch };
}

function pairsValue(pairs: unknown): unknown {
  return { v: 1, pairs };
}

describe('alignmentTransformSchema (ADR-0043 §2)', () => {
  it('accepts the example of the ADR and version 1 only', () => {
    expect(ALIGNMENT_FORMAT_VERSION).toBe(1);
    expect(alignmentTransformSchema.safeParse(JSON.parse(TRANSFORM_TEXT)).success).toBe(true);
    expect(alignmentTransformSchema.safeParse(transformWith({ v: 2 })).success).toBe(false);
    expect(alignmentTransformSchema.safeParse(transformWith({ v: '1' })).success).toBe(false);
    expect(alignmentTransformSchema.safeParse(transformWith({ v: undefined })).success).toBe(false);
  });

  it.each([
    ['tx', -100],
    ['tx', 100],
    ['ty', -100],
    ['ty', 100],
    ['tx', -0],
    ['scale', 0.01],
    ['scale', 100],
    ['rotation', -180],
    ['rotation', 180],
    ['rotation', -0],
  ])('accepts %s = %s at or inside the bounds', (key, value) => {
    expect(alignmentTransformSchema.safeParse(transformWith({ [key]: value })).success).toBe(true);
  });

  it.each([
    ['tx', -100.000001],
    ['tx', 100.000001],
    ['ty', -100.000001],
    ['ty', 100.000001],
    ['scale', 0.009999],
    ['scale', 100.000001],
    ['scale', 0],
    ['scale', -1],
    ['rotation', -180.0001],
    ['rotation', 180.0001],
    ['tx', Number.NaN],
    ['ty', Number.POSITIVE_INFINITY],
    ['scale', Number.POSITIVE_INFINITY],
    ['rotation', Number.NEGATIVE_INFINITY],
    ['tx', '0.1'],
    ['scale', null],
  ])('refuses %s = %s', (key, value) => {
    expect(alignmentTransformSchema.safeParse(transformWith({ [key]: value })).success).toBe(false);
  });

  it.each(['tx', 'ty', 'scale', 'rotation'])('refuses a transform without %s', (key) => {
    const value = transformWith({}) as Record<string, unknown>;
    delete value[key];
    expect(alignmentTransformSchema.safeParse(value).success).toBe(false);
  });
});

describe('alignmentControlPointsSchema (ADR-0043 §3)', () => {
  it('accepts exactly two pairs of points in 0–1', () => {
    expect(alignmentControlPointsSchema.safeParse(JSON.parse(PAIRS_TEXT)).success).toBe(true);
    const corners = [
      { base: { x: 0, y: 0 }, overlay: { x: 1, y: 1 } },
      { base: { x: 1, y: 1 }, overlay: { x: 0, y: 0 } },
    ];
    expect(alignmentControlPointsSchema.safeParse(pairsValue(corners)).success).toBe(true);
  });

  it.each([0, 1, 3])('refuses %i pairs', (count) => {
    const pairs = Array.from({ length: count }, () => PAIRS[0]);
    const result = alignmentControlPointsSchema.safeParse(pairsValue(pairs));
    expect(result.success).toBe(count === 2);
  });

  it.each([
    ['x below 0', { x: -0.000001, y: 0.5 }],
    ['x above 1', { x: 1.000001, y: 0.5 }],
    ['y below 0', { x: 0.5, y: -0.000001 }],
    ['y above 1', { x: 0.5, y: 1.000001 }],
    ['NaN', { x: Number.NaN, y: 0.5 }],
    ['Infinity', { x: 0.5, y: Number.POSITIVE_INFINITY }],
    ['a string', { x: '0.5', y: 0.5 }],
    ['a missing y', { x: 0.5 }],
    ['no point', null],
  ])('refuses a point with %s, as base and as overlay', (_name, point) => {
    for (const side of ['base', 'overlay'] as const) {
      const pairs = [{ ...PAIRS[0], [side]: point }, PAIRS[1]];
      expect(alignmentControlPointsSchema.safeParse(pairsValue(pairs)).success).toBe(false);
    }
  });

  it('refuses a pair without base or overlay, a missing pairs and an unknown version', () => {
    expect(
      alignmentControlPointsSchema.safeParse(pairsValue([{ base: PAIRS[0].base }, PAIRS[1]]))
        .success,
    ).toBe(false);
    expect(
      alignmentControlPointsSchema.safeParse(pairsValue([{ overlay: PAIRS[0].overlay }, PAIRS[1]]))
        .success,
    ).toBe(false);
    expect(alignmentControlPointsSchema.safeParse({ v: 1 }).success).toBe(false);
    expect(alignmentControlPointsSchema.safeParse({ v: 2, pairs: PAIRS }).success).toBe(false);
    expect(alignmentControlPointsSchema.safeParse({ pairs: PAIRS }).success).toBe(false);
  });
});

describe('alignmentErrorPxSchema (ADR-0043 §4)', () => {
  it.each([0, -0, 0.01, 1e6])('accepts %s', (value) => {
    expect(alignmentErrorPxSchema.safeParse(value).success).toBe(true);
  });

  it.each([-0.01, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '1', null])(
    'refuses %s',
    (value) => {
      expect(alignmentErrorPxSchema.safeParse(value).success).toBe(false);
    },
  );
});

describe('encodeAlignmentTransform', () => {
  it('writes the keys of the format, v first, and nothing else', () => {
    const withExtra = { ...TRANSFORM, extra: 'x' } as AlignmentTransform;
    expect(encodeAlignmentTransform(withExtra)).toStrictEqual({ ok: true, value: TRANSFORM_TEXT });
  });

  it('rounds tx, ty, scale to 6 and rotation to 4 decimal places', () => {
    const result = encodeAlignmentTransform({
      tx: 0.12345649,
      ty: -0.1234566,
      scale: 1.0000004,
      rotation: 12.34567,
    });
    expect(result.ok && JSON.parse(result.value)).toStrictEqual({
      v: 1,
      tx: 0.123456,
      ty: -0.123457,
      scale: 1,
      rotation: 12.3457,
    });
  });

  it('writes -0 as 0', () => {
    const result = encodeAlignmentTransform({ tx: -0, ty: -0.0000001, scale: 1, rotation: -0 });
    expect(result).toStrictEqual({
      ok: true,
      value: '{"v":1,"tx":0,"ty":0,"scale":1,"rotation":0}',
    });
  });

  it('turns a rotation that rounds to -180 into 180, and keeps 180', () => {
    for (const rotation of [-180, -180.00004, 180, 180.00004]) {
      const result = encodeAlignmentTransform({ ...TRANSFORM, rotation });
      expect(result.ok && JSON.parse(result.value).rotation).toBe(180);
    }
  });

  it('accepts a scale that rounds onto its lower bound', () => {
    const result = encodeAlignmentTransform({ ...TRANSFORM, scale: 0.0099995 });
    expect(result.ok && JSON.parse(result.value).scale).toBe(0.01);
  });

  it.each([
    ['tx', 100.000001],
    ['ty', -100.000001],
    ['scale', 0.0099994],
    ['scale', 0],
    ['scale', 100.000001],
    ['rotation', -180.0001],
    ['rotation', 180.0001],
    ['rotation', 359],
    ['tx', Number.NaN],
    ['ty', Number.POSITIVE_INFINITY],
    ['scale', Number.NaN],
    ['rotation', Number.NEGATIVE_INFINITY],
    ['tx', '0.1'],
    ['rotation', undefined],
  ])('refuses %s = %s without correcting it', (key, value) => {
    const transform = { ...TRANSFORM, [key]: value } as unknown as AlignmentTransform;
    expect(encodeAlignmentTransform(transform)).toStrictEqual({
      ok: false,
      error: 'invalid-format',
    });
  });

  it('refuses a value that is no object', () => {
    for (const value of [null, undefined, 1, 'x', []]) {
      expect(encodeAlignmentTransform(value as unknown as AlignmentTransform)).toStrictEqual({
        ok: false,
        error: 'invalid-format',
      });
    }
  });
});

describe('encodeAlignmentControlPoints', () => {
  it('writes the keys of the format, v first, in the given order', () => {
    const withExtra = [
      { ...PAIRS[0], note: 'x', base: { ...PAIRS[0].base, z: 3 } },
      PAIRS[1],
    ] as unknown as typeof PAIRS;
    expect(encodeAlignmentControlPoints(withExtra)).toStrictEqual({ ok: true, value: PAIRS_TEXT });
  });

  it('rounds every coordinate to 6 decimal places and writes -0 as 0', () => {
    const result = encodeAlignmentControlPoints([
      { base: { x: 0.1234564, y: -0 }, overlay: { x: 0.9999995, y: 1.0000004 } },
      { base: { x: -0.0000004, y: 0.5 }, overlay: { x: 0.25, y: 0.75 } },
    ]);
    expect(result.ok && JSON.parse(result.value)).toStrictEqual({
      v: 1,
      pairs: [
        { base: { x: 0.123456, y: 0 }, overlay: { x: 1, y: 1 } },
        { base: { x: 0, y: 0.5 }, overlay: { x: 0.25, y: 0.75 } },
      ],
    });
    expect(result.ok && result.value.includes('-0')).toBe(false);
  });

  it.each([
    ['one pair', [PAIRS[0]]],
    ['three pairs', [PAIRS[0], PAIRS[1], PAIRS[0]]],
    ['no array', 'pairs'],
    ['a pair that is no object', [PAIRS[0], null]],
    ['a missing overlay', [{ base: PAIRS[0].base }, PAIRS[1]]],
    ['a point outside 0–1', [{ ...PAIRS[0], overlay: { x: 1.000001, y: 0 } }, PAIRS[1]]],
    ['a NaN coordinate', [{ ...PAIRS[0], base: { x: Number.NaN, y: 0 } }, PAIRS[1]]],
    ['an infinite coordinate', [PAIRS[0], { ...PAIRS[1], base: { x: 0, y: Infinity } }]],
    ['a coordinate that is no number', [PAIRS[0], { ...PAIRS[1], overlay: { x: '0', y: 0 } }]],
  ])('refuses %s without correcting it', (_name, pairs) => {
    expect(encodeAlignmentControlPoints(pairs as unknown as typeof PAIRS)).toStrictEqual({
      ok: false,
      error: 'invalid-format',
    });
  });
});

describe('parseAlignmentTransform', () => {
  it('reads the stored transform, frozen, without unknown keys and without rounding', () => {
    const text = '{"v":1,"tx":0.1234567891,"ty":0,"scale":2,"rotation":-180,"extra":[1]}';
    const result = parseAlignmentTransform(text);
    expect(result).toStrictEqual({
      ok: true,
      value: { tx: 0.1234567891, ty: 0, scale: 2, rotation: -180 },
    });
    expect(result.ok && Object.isFrozen(result.value)).toBe(true);
  });

  it('reads what the writer wrote', () => {
    const written = encodeAlignmentTransform(TRANSFORM);
    expect(written.ok && parseAlignmentTransform(written.value)).toStrictEqual({
      ok: true,
      value: TRANSFORM,
    });
  });

  it.each([
    ['an unknown version', '{"v":2,"tx":0,"ty":0,"scale":1,"rotation":0}', 'unknown-version'],
    ['a missing version', '{"tx":0,"ty":0,"scale":1,"rotation":0}', 'unknown-version'],
    ['a version as text', '{"v":"1","tx":0,"ty":0,"scale":1,"rotation":0}', 'unknown-version'],
    ['a missing key', '{"v":1,"tx":0,"ty":0,"scale":1}', 'invalid-format'],
    ['a value out of range', '{"v":1,"tx":0,"ty":0,"scale":1,"rotation":181}', 'invalid-format'],
    ['1e400', '{"v":1,"tx":1e400,"ty":0,"scale":1,"rotation":0}', 'invalid-format'],
    ['null', 'null', 'invalid-format'],
    ['an array', '[1]', 'invalid-format'],
    ['no JSON', '{"v":1,', 'not-json'],
    ['an empty text', '', 'not-json'],
  ])('refuses %s', (_name, text, error) => {
    expect(parseAlignmentTransform(text)).toStrictEqual({ ok: false, error });
  });

  it('refuses deeply nested JSON and a text above the size limit', () => {
    const deep = '{"v":1,"tx":' + '['.repeat(200_000) + ']'.repeat(200_000) + '}';
    expect(parseAlignmentTransform(deep).ok).toBe(false);
    const large = ' '.repeat(TEXT_VALUE_MAX_BYTES) + TRANSFORM_TEXT;
    expect(parseAlignmentTransform(large)).toStrictEqual({ ok: false, error: 'too-large' });
  });

  it('refuses a value that is no string', () => {
    expect(parseAlignmentTransform(1 as unknown as string)).toStrictEqual({
      ok: false,
      error: 'invalid-format',
    });
  });
});

describe('parseAlignmentControlPoints', () => {
  it('reads the stored pairs, frozen, in stored order, without unknown keys', () => {
    const text =
      '{"v":1,"extra":true,"pairs":[{"base":{"x":0,"y":1,"z":2},"overlay":{"x":0.5,"y":0.5}},' +
      '{"base":{"x":1,"y":0},"overlay":{"x":0.25,"y":0.75},"note":"n"}]}';
    const result = parseAlignmentControlPoints(text);
    expect(result).toStrictEqual({
      ok: true,
      value: [
        { base: { x: 0, y: 1 }, overlay: { x: 0.5, y: 0.5 } },
        { base: { x: 1, y: 0 }, overlay: { x: 0.25, y: 0.75 } },
      ],
    });
    if (!result.ok) return;
    expect(Object.isFrozen(result.value)).toBe(true);
    expect(Object.isFrozen(result.value[0])).toBe(true);
    expect(Object.isFrozen(result.value[0].base)).toBe(true);
    expect(Object.isFrozen(result.value[1].overlay)).toBe(true);
  });

  it('reads what the writer wrote', () => {
    const written = encodeAlignmentControlPoints(PAIRS);
    expect(written.ok && parseAlignmentControlPoints(written.value)).toStrictEqual({
      ok: true,
      value: PAIRS,
    });
  });

  it.each([
    ['an unknown version', `{"v":2,"pairs":[]}`, 'unknown-version'],
    ['a missing version', `{"pairs":[]}`, 'unknown-version'],
    [
      'one pair',
      '{"v":1,"pairs":[{"base":{"x":0,"y":0},"overlay":{"x":0,"y":0}}]}',
      'invalid-format',
    ],
    ['missing pairs', '{"v":1}', 'invalid-format'],
    ['no JSON', 'pairs', 'not-json'],
  ])('refuses %s', (_name, text, error) => {
    expect(parseAlignmentControlPoints(text)).toStrictEqual({ ok: false, error });
  });

  it('refuses three pairs and a point outside 0–1', () => {
    const three = JSON.parse(PAIRS_TEXT);
    three.pairs.push(three.pairs[0]);
    expect(parseAlignmentControlPoints(JSON.stringify(three))).toStrictEqual({
      ok: false,
      error: 'invalid-format',
    });
    const outside = JSON.parse(PAIRS_TEXT);
    outside.pairs[1].overlay.y = -0.1;
    expect(parseAlignmentControlPoints(JSON.stringify(outside))).toStrictEqual({
      ok: false,
      error: 'invalid-format',
    });
  });
});

describe('checkAlignmentErrorPx (writer, ADR-0043 §4)', () => {
  it('rounds to 2 decimal places', () => {
    expect(checkAlignmentErrorPx(0.004)).toStrictEqual({ ok: true, value: 0 });
    expect(checkAlignmentErrorPx(12.345)).toStrictEqual({ ok: true, value: 12.35 });
    expect(checkAlignmentErrorPx(-0)).toStrictEqual({ ok: true, value: 0 });
  });

  it('writes no -0', () => {
    const result = checkAlignmentErrorPx(-0.004);
    expect(result.ok && Object.is(result.value, 0)).toBe(true);
  });

  it.each([-0.01, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '1', null])(
    'refuses %s',
    (value) => {
      expect(checkAlignmentErrorPx(value as unknown as number)).toStrictEqual({
        ok: false,
        error: 'invalid-computed-error-px',
      });
    },
  );
});

describe('readAlignmentErrorPx (reader, ADR-0043 §4, §6)', () => {
  it('returns the stored value without rounding', () => {
    expect(readAlignmentErrorPx(0)).toStrictEqual({ ok: true, value: 0 });
    expect(readAlignmentErrorPx(1.23456)).toStrictEqual({ ok: true, value: 1.23456 });
  });

  it.each([-1, -0.001, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '1', null])(
    'reads %s as broken',
    (value) => {
      expect(readAlignmentErrorPx(value)).toStrictEqual({ ok: false, error: 'invalid-error-px' });
    },
  );
});
