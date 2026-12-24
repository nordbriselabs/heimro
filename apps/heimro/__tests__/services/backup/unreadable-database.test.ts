import { describe, expect, it } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import { FileStatFailedError, FileStatUnavailableError } from '../../../modules/stored-file-stat';
import {
  EntryMissingError,
  EntryTypeRefusedError,
  PathRedirectedError,
} from '../../../services/backup/entry-errors';
import { unreadableDatabaseKind } from '../../../services/backup/unreadable-database';

type SetupCode = 'SQLITE_IOERR' | 'SQLITE_CANTOPEN' | 'SQLITE_FULL' | null;

const setupError = (resultCode: SetupCode) =>
  new DatabaseError({ code: 'connection-setup-failed', reason: 'error', resultCode });

// ADR-0052, addendum point 3: the kinds that concern home.db itself.
describe('unreadableDatabaseKind', () => {
  it.each(['lstat', 'realpath'] as const)('is file-facts if %s of home.db failed', (operation) => {
    expect(unreadableDatabaseKind('look-up', new FileStatFailedError(operation, 'EIO'))).toBe(
      'file-facts',
    );
  });

  it.each([
    ['a missing file', new EntryMissingError()],
    ['a link', new EntryTypeRefusedError()],
    ['a redirected path', new PathRedirectedError()],
    ['a module that does not load', new FileStatUnavailableError()],
    ['a wiring error', new TypeError('test: a bug')],
  ])('is nothing if the look-up ended on %s', (_label, error) => {
    expect(unreadableDatabaseKind('look-up', error)).toBeNull();
  });

  it('is open whatever the own open of expo-sqlite says', () => {
    expect(unreadableDatabaseKind('open', new Error('test: /secret/path'))).toBe('open');
  });

  it.each([
    ['SQLITE_IOERR', 'setup:SQLITE_IOERR'],
    ['SQLITE_CANTOPEN', 'setup:SQLITE_CANTOPEN'],
  ] as const)('names the code of a failed setup (%s)', (code, kind) => {
    expect(unreadableDatabaseKind('set-up', setupError(code))).toBe(kind);
  });

  // They would outlive every restart and say nothing about the file (#388).
  it.each([
    { reason: 'sqlite-version', actual: '3.34.0' },
    { reason: 'foreign-keys', actual: 0 },
    { reason: 'journal-mode', actual: 'delete' },
    { reason: 'synchronous', actual: 1 },
    { reason: 'secure-delete', actual: 0 },
  ] as const)('is nothing if a setup value did not read back ($reason)', (failure) => {
    const error = new DatabaseError({ code: 'connection-setup-failed', ...failure });

    expect(unreadableDatabaseKind('set-up', error)).toBeNull();
  });

  it.each([
    ['full storage', setupError('SQLITE_FULL')],
    ['a failure without a result code', setupError(null)],
    [
      'another error of home-core',
      new DatabaseError({ code: 'snapshot-failed', step: 'B3', reason: 'timeout' }),
    ],
    ['a bug', new TypeError('test: a bug')],
  ])('is nothing if the setup ended on %s', (_label, error) => {
    expect(unreadableDatabaseKind('set-up', error)).toBeNull();
  });
});
