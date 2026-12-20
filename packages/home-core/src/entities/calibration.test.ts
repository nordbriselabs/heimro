import { describe, expect, it } from 'vitest';
import {
  CALIBRATION_LENGTH_MAX_CM,
  CALIBRATION_LENGTH_MIN_CM,
  checkCalibrationInput,
  type CalibrationInput,
} from './calibration';

const INPUT: CalibrationInput = {
  photoId: 'photo-1',
  pointA: { x: 0.1, y: 0.5 },
  pointB: { x: 0.9, y: 0.5 },
  realLengthCm: 100,
};

/** `INPUT` with `changes`, whatever their types: an untyped caller can pass anything. */
const inputWith = (changes: Record<string, unknown>): CalibrationInput =>
  ({ ...INPUT, ...changes }) as CalibrationInput;

const OUT_OF_RANGE = {
  field: 'realLengthCm',
  code: 'outOfRange',
  min: CALIBRATION_LENGTH_MIN_CM,
  max: CALIBRATION_LENGTH_MAX_CM,
} as const;

describe('checkCalibrationInput', () => {
  it('passes the photo and the real length, leaving the points to their encoding', () => {
    expect(checkCalibrationInput(INPUT)).toStrictEqual({
      ok: true,
      value: { photoId: 'photo-1', realLengthCm: 100 },
    });
  });

  it.each([CALIBRATION_LENGTH_MIN_CM, 2.5, CALIBRATION_LENGTH_MAX_CM])(
    'accepts a real length of %s cm',
    (realLengthCm) => {
      expect(checkCalibrationInput(inputWith({ realLengthCm }))).toStrictEqual({
        ok: true,
        value: { photoId: 'photo-1', realLengthCm },
      });
    },
  );

  it.each([
    ['0', 0],
    ['-0', -0],
    ['a negative length', -5],
    ['just below the minimum', 0.09],
    ['just above the maximum', 10_000.01],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a string', '100'],
  ])('refuses %s as outOfRange', (_case, realLengthCm) => {
    expect(checkCalibrationInput(inputWith({ realLengthCm }))).toStrictEqual({
      ok: false,
      error: { kind: 'validation', issues: [OUT_OF_RANGE] },
    });
  });

  it('reports every invalid field at once, in field order', () => {
    expect(checkCalibrationInput(inputWith({ photoId: ' ', realLengthCm: null }))).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'photoId', code: 'required' },
          { field: 'realLengthCm', code: 'required' },
        ],
      },
    });
    expect(
      checkCalibrationInput(inputWith({ photoId: undefined, realLengthCm: undefined })),
    ).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'photoId', code: 'required' },
          { field: 'realLengthCm', code: 'required' },
        ],
      },
    });
  });
});
