import { describe, expect, it } from 'vitest';
import { DatabaseError } from '../database/errors';
import { PHOTO_STAGES } from '../entities/photo';
import { readEnumValue } from './enum-value';

function catchDatabaseError(run: () => unknown): DatabaseError {
  try {
    run();
  } catch (error) {
    if (error instanceof DatabaseError) return error;
    throw error;
  }
  throw new Error('expected a DatabaseError');
}

const location = { table: 'photo', id: '0190a8f2-0000-7000-8000-000000000001', column: 'stage' };

describe('readEnumValue', () => {
  it.each(PHOTO_STAGES)('returns the known value %s', (value) => {
    expect(readEnumValue({ ...location, value, values: PHOTO_STAGES })).toBe(value);
  });

  it.each(['plastered', 'Shell', 'shell ', ''])(
    'throws unknown-enum-value for %j, naming table, id and column but not the value',
    (value) => {
      const error = catchDatabaseError(() =>
        readEnumValue({ ...location, value, values: PHOTO_STAGES }),
      );

      expect(error.detail).toStrictEqual({ code: 'unknown-enum-value', ...location });
      expect(error.message).toBe('unknown-enum-value');
      expect(Object.values(error.detail)).not.toContain(value);
    },
  );
});
