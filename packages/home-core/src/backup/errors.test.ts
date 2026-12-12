import { describe, expect, it } from 'vitest';
import { BackupError } from './errors';

describe('BackupError', () => {
  it('carries the detail, with the code as its only message', () => {
    const error = new BackupError({ code: 'backup-corrupted', reason: 'enum', count: 1 });

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('BackupError');
    expect(error.message).toBe('backup-corrupted');
    expect(error.detail).toEqual({ code: 'backup-corrupted', reason: 'enum', count: 1 });
  });

  it('keeps the cause hidden from serialisation', () => {
    const cause = new Error('malformed database schema (text of the file)');
    const error = new BackupError(
      { code: 'restore-check-failed', step: 'R6', reason: 'error', resultCode: 'SQLITE_IOERR' },
      { cause },
    );

    expect(error.cause).toBe(cause);
    expect(Object.keys(error)).not.toContain('cause');
    expect(JSON.stringify(error)).not.toContain('text of the file');
  });

  it('has no cause unless one is given, also with empty options', () => {
    expect('cause' in new BackupError({ code: 'backup-not-recognized' })).toBe(false);
    expect('cause' in new BackupError({ code: 'backup-not-recognized' }, {})).toBe(false);
  });

  it('keeps a cause given as undefined', () => {
    const error = new BackupError({ code: 'backup-not-recognized' }, { cause: undefined });

    expect('cause' in error).toBe(true);
    expect(error.cause).toBeUndefined();
  });
});

describe('BackupError cleanupError', () => {
  it('keeps the cleanup error hidden from serialisation, next to the cause', () => {
    const cause = new Error('first failure');
    const cleanupError = new Error('close failed (text of the file)');
    const error = new BackupError(
      { code: 'restore-check-failed', step: 'R7', reason: 'error', resultCode: null },
      { cause, cleanupError },
    );

    expect(error.cause).toBe(cause);
    expect(error.cleanupError).toBe(cleanupError);
    expect(Object.keys(error)).not.toContain('cleanupError');
    expect(JSON.stringify(error)).not.toContain('text of the file');
  });

  it('has no cleanup error unless one is given', () => {
    expect('cleanupError' in new BackupError({ code: 'backup-not-recognized' })).toBe(false);
  });
});
