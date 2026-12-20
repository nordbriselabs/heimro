import { describe, expect, it } from 'vitest';
import {
  ANNOTATION_KINDS,
  checkAnnotationInput,
  isAnnotationKind,
  type AnnotationInput,
  type AnnotationKind,
} from './annotation';
import { ANNOTATION_POINTS_MAX, type NormalizedPoint } from './drawing-format';

// Synthetic data only.
const PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';

/** `count` points along a horizontal line. */
const pointsOf = (count: number): NormalizedPoint[] =>
  Array.from({ length: count }, (_, index) => ({ x: index / ANNOTATION_POINTS_MAX, y: 0.5 }));

/** A line of every required field; `input` changes or adds fields. */
const lineInput = (input: Partial<AnnotationInput> = {}): AnnotationInput => ({
  photoId: PHOTO_ID,
  kind: 'line',
  utilityType: 'power',
  points: pointsOf(2),
  ...input,
});

/** `input` with `value` for `key`, whatever its type: an untyped caller can pass anything. */
const withValue = (key: keyof AnnotationInput, value: unknown): AnnotationInput =>
  ({ ...lineInput(), [key]: value }) as AnnotationInput;

describe('checkAnnotationInput', () => {
  it('passes a line as given, left-out label and note as null, extra keys dropped', () => {
    const points = pointsOf(2);
    const input = { ...lineInput({ points }), sourceAnnotationId: PHOTO_ID } as AnnotationInput;

    expect(checkAnnotationInput(input)).toStrictEqual({
      ok: true,
      value: {
        photoId: PHOTO_ID,
        kind: 'line',
        utilityType: 'power',
        points,
        label: null,
        note: null,
      },
    });
  });

  it('cleans label and note, blank ones become null', () => {
    const cleaned = checkAnnotationInput(
      lineInput({ label: ' Steckdose\nK\u00fcche ', note: ' Kabel\n2,5 mm ' }),
    );
    const blank = checkAnnotationInput(lineInput({ label: '  ', note: '\n' }));

    expect(cleaned).toMatchObject({
      ok: true,
      value: { label: 'Steckdose K\u00fcche', note: 'Kabel\n2,5 mm' },
    });
    expect(blank).toMatchObject({ ok: true, value: { label: null, note: null } });
  });

  it.each([
    ['point', 1, 1],
    ['line', 2, 2],
    ['polyline', 2, ANNOTATION_POINTS_MAX],
  ] as const)('passes a %s with %i to %i points', (kind, min, max) => {
    expect(checkAnnotationInput(lineInput({ kind, points: pointsOf(min) })).ok).toBe(true);
    expect(checkAnnotationInput(lineInput({ kind, points: pointsOf(max) })).ok).toBe(true);
  });

  it.each([
    ['point', 0, 1, 1],
    ['point', 2, 1, 1],
    ['line', 1, 2, 2],
    ['line', 3, 2, 2],
    ['polyline', 1, 2, ANNOTATION_POINTS_MAX],
    ['polyline', ANNOTATION_POINTS_MAX + 1, 2, ANNOTATION_POINTS_MAX],
  ] as const)('refuses a %s with %i points as outOfRange %i to %i', (kind, count, min, max) => {
    expect(checkAnnotationInput(lineInput({ kind, points: pointsOf(count) }))).toStrictEqual({
      ok: false,
      error: { kind: 'validation', issues: [{ field: 'points', code: 'outOfRange', min, max }] },
    });
  });

  it('reports every missing field at once, in field order', () => {
    const input = {
      photoId: ' ',
      kind: null,
      utilityType: undefined,
      points: null,
      label: 'a'.repeat(121),
      note: '\u202e',
    } as unknown as AnnotationInput;

    expect(checkAnnotationInput(input)).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'photoId', code: 'required' },
          { field: 'kind', code: 'required' },
          { field: 'utilityType', code: 'required' },
          { field: 'points', code: 'required' },
          { field: 'label', code: 'tooLong', max: 120, actual: 121 },
          { field: 'note', code: 'invalidCharacters', codePoints: [0x202e] },
        ],
      },
    });
  });

  it('leaves the count unchecked without a known kind, and points that are no array', () => {
    // The repository refuses both as programmer errors before any SQL.
    expect(checkAnnotationInput(withValue('kind', 'curve'))).toMatchObject({ ok: true });
    expect(checkAnnotationInput(withValue('points', { x: 0, y: 0 }))).toMatchObject({ ok: true });
    expect(checkAnnotationInput(lineInput({ kind: 'point', points: [] }))).toMatchObject({
      ok: false,
    });
  });

  it('passes coordinates unchecked: the column schema checks them in the repository', () => {
    const points = [
      { x: -1, y: 0 },
      { x: 2, y: Number.NaN },
    ];

    expect(checkAnnotationInput(lineInput({ points }))).toMatchObject({ ok: true });
  });
});

describe('isAnnotationKind', () => {
  it('accepts every kind of the list and nothing else', () => {
    for (const kind of ANNOTATION_KINDS) expect(isAnnotationKind(kind)).toBe(true);
    const others: unknown[] = ['Line', 'curve', '', null, undefined, 1, ['line'], { kind: 'line' }];
    for (const other of others) expect(isAnnotationKind(other as AnnotationKind)).toBe(false);
  });
});
