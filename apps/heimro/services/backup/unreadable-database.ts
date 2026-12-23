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
export type UnreadableDatabaseKind = 'file-facts' | 'open' | `setup:${SetupCode | 'none'}`;

/**
 * The kind of a failure to open `data/home.db`, or null if it does not count: full storage, a file
 * that is missing, empty, a folder or a link, a native module that does not load, a wiring error.
 */
export function unreadableDatabaseKind(
  step: OpenStep,
  error: unknown,
): UnreadableDatabaseKind | null {
  if (step === 'look-up') return error instanceof FileStatFailedError ? 'file-facts' : null;
  // expo-sqlite names no result code here, so nothing tells one cause from another.
  if (step === 'open') return 'open';
  return setupKind(error);
}

function setupKind(error: unknown): UnreadableDatabaseKind | null {
  if (!(error instanceof DatabaseError)) return null;
  const { detail } = error;
  if (detail.code !== 'connection-setup-failed') return null;
  if (detail.reason !== 'error' || detail.resultCode === null) return 'setup:none';
  return detail.resultCode === 'SQLITE_FULL' ? null : `setup:${detail.resultCode}`;
}
