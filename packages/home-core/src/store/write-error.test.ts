import { describe, expect, it } from 'vitest';
import { DatabaseError } from '../database/errors';
import { writeFailed } from './write-error';

// Synthetic: a driver error whose message names a written value, as Drizzle's query errors can.
const WRITTEN_VALUE = 'synthetic written value';
const driverError = (code: string) =>
  Object.assign(new Error(`Failed query, params: ${WRITTEN_VALUE}`), { code });

describe('writeFailed', () => {
  it('classifies SQLITE_FULL as storage-full', () => {
    const cause = driverError('SQLITE_FULL');

    const error = writeFailed({ step: 'statement', entity: 'room', error: cause });

    expect(error).toBeInstanceOf(DatabaseError);
    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'statement',
      reason: 'storage-full',
      entity: 'room',
    });
    expect(error.cause).toBe(cause);
  });

  it('classifies any other driver error as error', () => {
    const error = writeFailed({
      step: 'commit',
      entity: null,
      error: driverError('SQLITE_CONSTRAINT_FOREIGNKEY'),
    });

    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'commit',
      reason: 'error',
      entity: null,
    });
  });

  it('keeps the driver message out of its message and its JSON', () => {
    const error = writeFailed({
      step: 'statement',
      entity: null,
      error: driverError('SQLITE_FULL'),
    });

    expect(error.message).toBe('write-failed');
    expect(String(error)).not.toContain(WRITTEN_VALUE);
    expect(JSON.stringify(error)).not.toContain(WRITTEN_VALUE);
  });
});
