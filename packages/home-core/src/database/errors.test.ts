import { describe, expect, it } from 'vitest';
import { DatabaseError, type DatabaseErrorDetail } from './errors';

/** `true` if `T` is a `DatabaseErrorDetail`, else `false`; not distributed over a union. */
type IsDetail<T> = [T] extends [DatabaseErrorDetail] ? true : false;

const detail: DatabaseErrorDetail = {
  code: 'connection-setup-failed',
  reason: 'foreign-keys',
  actual: 0,
};

describe('DatabaseError', () => {
  it('carries the code as its message, the detail as data and the cause', () => {
    const cause = new Error('synthetic driver error');

    const error = new DatabaseError(detail, { cause });

    expect(error.message).toBe('connection-setup-failed');
    expect(error.detail).toEqual(detail);
    expect(error.cause).toBe(cause);
  });

  it('is an Error named DatabaseError', () => {
    const error = new DatabaseError(detail);

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(DatabaseError);
    expect(error.name).toBe('DatabaseError');
  });

  it('has no cause when none is given', () => {
    expect('cause' in new DatabaseError(detail)).toBe(false);
    expect('cause' in new DatabaseError(detail, {})).toBe(false);
  });

  // The app never shows or sends the cause (ADR-0012 §11); like the native `cause` option, it is
  // not enumerable, so serialising the error leaves the driver's message out.
  it('keeps the cause out of JSON, like the native cause option', () => {
    const error = new DatabaseError(detail, { cause: new Error('synthetic driver error') });

    expect(JSON.parse(JSON.stringify(error))).toEqual({ name: 'DatabaseError', detail });
  });

  it('keeps a cleanup error apart from the cause and out of JSON', () => {
    const cause = new Error('synthetic first error');
    const cleanupError = new Error('synthetic rollback error');

    const error = new DatabaseError(detail, { cause, cleanupError });

    expect(error.cause).toBe(cause);
    expect(error.cleanupError).toBe(cleanupError);
    expect(JSON.parse(JSON.stringify(error))).toEqual({ name: 'DatabaseError', detail });
  });

  // Checked by the compiler (tsconfig.test.json): each constant only type-checks with the value
  // given, so the backup's `snapshot-failed` cannot lose its `step` or `resultCode` unnoticed.
  it("tells a backup step's snapshot-failed apart from the copy before migrating by type", () => {
    const copyBeforeMigrating: IsDetail<{ code: 'snapshot-failed'; reason: 'error' }> = true;
    const backupStep: IsDetail<{
      code: 'snapshot-failed';
      step: 'B2';
      reason: 'error';
      resultCode: null;
    }> = true;
    const withoutResultCode: IsDetail<{ code: 'snapshot-failed'; step: 'B2'; reason: 'error' }> =
      false;
    const withoutStep: IsDetail<{ code: 'snapshot-failed'; reason: 'error'; resultCode: null }> =
      false;

    expect([copyBeforeMigrating, backupStep, withoutResultCode, withoutStep]).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it('has no cleanup error when none is given', () => {
    expect('cleanupError' in new DatabaseError(detail, { cause: new Error('synthetic') })).toBe(
      false,
    );
  });
});
