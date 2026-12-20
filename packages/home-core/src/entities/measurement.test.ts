import { describe, expect, it } from 'vitest';
import {
  checkMeasurementInput,
  checkMeasurementPatch,
  isMeasurementReference,
  MEASUREMENT_DISTANCE_MAX_CM,
  MEASUREMENT_REFERENCES,
  type MeasurementInput,
  type MeasurementPatch,
} from './measurement';

const ANNOTATION_ID = '019a8f3c-5e2b-7d41-9c3a-000000000a01';

/** 30 cm from the floor; `change` may hold values only an untyped caller passes. */
function input(change: Partial<Record<keyof MeasurementInput, unknown>> = {}): MeasurementInput {
  const fields = { annotationId: ANNOTATION_ID, reference: 'floor', distanceCm: 30, ...change };
  return fields as MeasurementInput;
}

const OUT_OF_RANGE = { field: 'distanceCm', code: 'outOfRange', min: 0, max: 10_000 };

describe('checkMeasurementInput', () => {
  it('passes the fields on, dropping extras such as isEstimated', () => {
    const extra = { ...input({ reference: 'ceiling', distanceCm: 12.5 }), isEstimated: true };

    expect(checkMeasurementInput(extra)).toStrictEqual({
      ok: true,
      value: { annotationId: ANNOTATION_ID, reference: 'ceiling', distanceCm: 12.5 },
    });
  });

  it.each([0, -0, MEASUREMENT_DISTANCE_MAX_CM])('accepts %s cm, -0 stored as 0', (distanceCm) => {
    const checked = checkMeasurementInput(input({ distanceCm }));

    expect(checked.ok && Object.is(checked.value.distanceCm, distanceCm + 0)).toBe(true);
  });

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['a negative distance', -0.1],
    ['a distance above the limit', MEASUREMENT_DISTANCE_MAX_CM + 0.1],
    ['a string', '30'],
  ])('refuses %s as outOfRange', (_case, distanceCm) => {
    expect(checkMeasurementInput(input({ distanceCm }))).toStrictEqual({
      ok: false,
      error: { kind: 'validation', issues: [OUT_OF_RANGE] },
    });
  });

  it.each([undefined, null])('reports every missing field (%s) in field order', (missing) => {
    const empty = input({ annotationId: missing, reference: missing, distanceCm: missing });

    expect(checkMeasurementInput(empty)).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'annotationId', code: 'required' },
          { field: 'reference', code: 'required' },
          { field: 'distanceCm', code: 'required' },
        ],
      },
    });
  });

  it('reports a blank annotationId as required', () => {
    expect(checkMeasurementInput(input({ annotationId: '  ' }))).toMatchObject({
      ok: false,
      error: { issues: [{ field: 'annotationId', code: 'required' }] },
    });
  });
});

describe('checkMeasurementPatch', () => {
  it('passes given fields and keeps left-out ones undefined', () => {
    expect(checkMeasurementPatch({ distanceCm: -0 })).toStrictEqual({
      ok: true,
      value: { reference: undefined, distanceCm: 0 },
    });
    expect(checkMeasurementPatch({ reference: 'left' })).toStrictEqual({
      ok: true,
      value: { reference: 'left', distanceCm: undefined },
    });
  });

  it('drops annotationId and isEstimated of an untyped caller', () => {
    const patch = { reference: 'right', annotationId: 'x', isEstimated: true } as const;

    expect(checkMeasurementPatch(patch)).toStrictEqual({
      ok: true,
      value: { reference: 'right', distanceCm: undefined },
    });
  });

  it('reports null as required and a broken distance as outOfRange', () => {
    const patch = { reference: null, distanceCm: Number.NaN } as unknown as MeasurementPatch;

    expect(checkMeasurementPatch(patch)).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [{ field: 'reference', code: 'required' }, OUT_OF_RANGE],
      },
    });
  });
});

describe('isMeasurementReference', () => {
  it.each(MEASUREMENT_REFERENCES)('knows %s', (reference) => {
    expect(isMeasurementReference(reference)).toBe(true);
  });

  it.each(['wall', 'Floor', '', 0, null, undefined])('refuses %s', (value) => {
    expect(isMeasurementReference(value)).toBe(false);
  });
});
