/**
 * Which failures to open `data/home.db` in R8 say that the file itself cannot be read (ADR-0052,
 * addendum point 3). An allowlist: whatever is not named here says nothing about the file.
 *
 * Pure; `expo-restore-safety-backup.ts` asks it about each failure.
 */
import { DatabaseError, type DatabaseErrorDetail } from '@nordbrise/home-core';

import { FileStatFailedError } from '../../modules/stored-file-stat';

/** The part of opening `data/home.db` that failed. */
export type OpenStep =
  /** The look at the entry (`lstat`, `realpath`), before and right after the open. */
  | 'look-up'
  /** expo-sqlite's own open. */
  | 'open'
  /** The connection setup on the open connection. */
  | 'set-up';

type SetupFailure = Extract<
  DatabaseErrorDetail,
  { readonly code: 'connection-setup-failed'; readonly reason: 'error' }
>;

/** SQLite's primary result codes, without the one that means full storage. */
type SetupCode = Exclude<SetupFailure['resultCode'], 'SQLITE_FULL' | null>;

/** Why `data/home.db` cannot be read, with the names of ADR-0052. Holds no path and no text. */
export type UnreadableDatabaseKind = 'file-facts' | 'open' | `setup:${SetupCode}`;

/** What in `data/` cannot be read: something in `data/files/`, or `data/home.db`. */
export type UnreadableKind = 'stored-files' | UnreadableDatabaseKind;

/** Every kind. A `Record`, so a new result code of home-core fails the type check until it is here. */
const KINDS: Readonly<Record<UnreadableKind, true>> = {
  'stored-files': true,
  'file-facts': true,
  open: true,
  'setup:SQLITE_ERROR': true,
  'setup:SQLITE_INTERNAL': true,
  'setup:SQLITE_PERM': true,
  'setup:SQLITE_ABORT': true,
  'setup:SQLITE_BUSY': true,
  'setup:SQLITE_LOCKED': true,
  'setup:SQLITE_NOMEM': true,
  'setup:SQLITE_READONLY': true,
  'setup:SQLITE_INTERRUPT': true,
  'setup:SQLITE_IOERR': true,
  'setup:SQLITE_CORRUPT': true,
  'setup:SQLITE_NOTFOUND': true,
  'setup:SQLITE_CANTOPEN': true,
  'setup:SQLITE_PROTOCOL': true,
  'setup:SQLITE_EMPTY': true,
  'setup:SQLITE_SCHEMA': true,
  'setup:SQLITE_TOOBIG': true,
  'setup:SQLITE_CONSTRAINT': true,
  'setup:SQLITE_MISMATCH': true,
  'setup:SQLITE_MISUSE': true,
  'setup:SQLITE_NOLFS': true,
  'setup:SQLITE_AUTH': true,
  'setup:SQLITE_FORMAT': true,
  'setup:SQLITE_RANGE': true,
  'setup:SQLITE_NOTADB': true,
};

/** Whether `value`, read from a file, is one of the kinds. */
export function isUnreadableKind(value: unknown): value is UnreadableKind {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(KINDS, value);
}

/**
 * The kind of a failure to open `data/home.db`, or null if it does not count: full storage; a file
 * that is missing, empty, a folder or a link; a native module that does not load; and a setup that
 * failed without a result code of SQLite, for example a pragma that reads back another value or a
 * bug. Those say nothing about the file and would outlive every restart.
 *
 * `open` is the exception: expo-sqlite names no cause there, so a wiring error in that call and full
 * storage count as `open` too. The free storage and the restart have to tell (ADR-0052, addendum
 * point 2).
 */
export function unreadableDatabaseKind(
  step: OpenStep,
  error: unknown,
): UnreadableDatabaseKind | null {
  if (step === 'look-up') return error instanceof FileStatFailedError ? 'file-facts' : null;
  if (step === 'open') return 'open';
  return setupKind(error);
}

function setupKind(error: unknown): UnreadableDatabaseKind | null {
  if (!(error instanceof DatabaseError)) return null;
  const { detail } = error;
  if (detail.code !== 'connection-setup-failed' || detail.reason !== 'error') return null;
  const { resultCode } = detail;
  return resultCode === null || resultCode === 'SQLITE_FULL' ? null : `setup:${resultCode}`;
}
