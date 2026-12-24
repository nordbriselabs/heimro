/**
 * Facade: the real wiring of the database start on the device. Opens `data/home.db` with
 * expo-sqlite, wraps it with Drizzle and runs `startDatabase` once per runtime, and again only
 * through the retry of safe mode.
 */
import {
  createUuidV7Generator,
  DatabaseError,
  systemClock,
  type MigratedDatabase,
  type SyncDeps,
} from '@nordbrise/home-core';
import { drizzle } from 'drizzle-orm/expo-sqlite';
import * as Crypto from 'expo-crypto';
import { openDatabaseSync } from 'expo-sqlite';

import { endingDatabaseNote } from '../backup/expo-restore-blocked-note';
import { databaseStartReport } from '../backup/restore-recovery-log';
import type { ReportError } from '../report-safely';
import { closeAfterRollbackFailed } from './close-after-rollback-failed';
import { closeConfirmed } from './close-confirmed';
import { createExpoDatabaseFiles } from './expo-database-files';
import { startDatabaseOnce } from './live-database-slot';
import { DATABASE_FILE } from './paths';
import { restoreRecoveryNeed, type RestoreRecoveryNeed } from './restore-recovery-need';
import {
  createDatabaseStartRetry,
  type DatabaseStartRetry,
  type DatabaseStartRetryDeps,
} from './retry-database-start';
import {
  startDatabase,
  type DatabaseStatus,
  type OpenedDatabase,
  type StartDatabaseDeps,
  type StartedDatabase,
} from './start-database';

/**
 * Clock and ID generator of the app (`SyncDeps`, ADR-0004/0007): the system clock and UUID v7
 * from expo-crypto's `getRandomValues`, which fills the array in place as home-core requires.
 */
export const liveSyncDeps: SyncDeps = {
  clock: systemClock,
  newId: createUuidV7Generator({ clock: systemClock, randomValues: Crypto.getRandomValues }),
};

/**
 * Opens the database once and returns its status. Safe to call again, also after Fast Refresh:
 * it returns the held status without opening `home.db` a second time (ADR-0012, amendment 1).
 */
export function startLiveDatabase(): DatabaseStatus {
  return startDatabaseOnce(startHomeDatabase).status;
}

/**
 * The retry of safe mode over the real start and `lock`, the app's data lock
 * (`retry-database-start.ts`). It closes the held connection before it opens `home.db` again.
 * If that works, it ends the note that `home.db` cannot be read (ADR-0052, addendum point 4), since
 * the start cleanup, which does that otherwise, runs only once per runtime.
 */
export function createLiveDatabaseStartRetry(
  lock: DatabaseStartRetryDeps['lock'],
): DatabaseStartRetry {
  return createDatabaseStartRetry({
    start: endingDatabaseNote(startHomeDatabase),
    recoveryNeed: liveRestoreRecoveryNeed,
    lock,
    reportError: reportInDevelopment,
  });
}

/**
 * Whether an interrupted restore has to be repaired before `home.db` is opened, by the names in the
 * document directory now. Never throws, loads no native module of ours, and logs only fixed names,
 * in development builds: a foreign error can carry a path even in its `name`.
 */
export function liveRestoreRecoveryNeed(): RestoreRecoveryNeed {
  return restoreRecoveryNeed({
    files: createExpoDatabaseFiles(),
    reportError: (error) => {
      if (__DEV__) console.error('Looking for a restore marker failed', databaseStartReport(error));
    },
  });
}

/**
 * Closes the live connection after a repository call on `database` threw `rollback-failed` and
 * marks the slot, so only a full restart opens `home.db` again (`close-after-rollback-failed.ts`).
 */
export function closeLiveDatabaseAfterRollbackFailed(database: MigratedDatabase): void {
  closeAfterRollbackFailed(database, { reportError: reportCloseFailureInDevelopment });
}

/** The database start on the device in its parts, see `createHomeDatabaseStart`. */
export interface HomeDatabaseStart {
  /** What setup and handover of an already opened connection need; the same as `start` uses. */
  readonly deps: Pick<StartDatabaseDeps, 'files' | 'syncDeps' | 'reportError'>;
  /**
   * One run of the normal start. The caller keeps its result in the slot. Only the start repair passes
   * `toleratedMarkers` (`StartDatabaseDeps.toleratedMarkers`).
   */
  readonly start: (toleratedMarkers?: readonly string[]) => StartedDatabase;
}

/**
 * The start of `data/home.db` in its parts, over the same files, clock and ID generator: `start` is
 * the normal start, which the start repair runs (`expo-restore-recovery.ts`); `deps` are for a
 * connection the running restore opened itself (`start-after-restore.ts`). Everything else calls
 * `startLiveDatabase`. Creating it opens nothing.
 *
 * @param reportError receives raw errors, whose text can name stored values.
 */
export function createHomeDatabaseStart(reportError: ReportError): HomeDatabaseStart {
  const deps = { files: createExpoDatabaseFiles(), syncDeps: liveSyncDeps, reportError };
  return {
    deps,
    start: (toleratedMarkers = []) =>
      startDatabase({ ...deps, open: openHomeDatabase, toleratedMarkers }),
  };
}

/** One run of the database start on the device; callers keep its result in the slot. */
function startHomeDatabase(): StartedDatabase {
  return createHomeDatabaseStart(reportInDevelopment).start();
}

/**
 * `home.db` in `directory`, a plain path, which expo-sqlite joins with the name. Default options:
 * no `useNewConnection`, and the `enableFTS` default of the config plugin stays (ADR-0011). Its
 * `close` is the confirmed one, so nothing opens or renames the file while the connection answers.
 */
function openHomeDatabase(directory: string): OpenedDatabase {
  const client = openDatabaseSync(DATABASE_FILE, undefined, directory);
  return { database: drizzle(client), close: () => closeConfirmed(client) };
}

/**
 * Logs the kind of an error the start reports (a failure, or an old copy it could not delete) in
 * development builds only, never its message: a driver message can name stored values (ADR-0012,
 * section 11). Logs `name`, plus `code` and `reason` of a home-core `DatabaseError`. Development
 * builds must never run on real user data all the same.
 */
function reportInDevelopment(error: unknown): void {
  if (__DEV__) console.error('Database start reported an error', describeError(error));
}

/**
 * Like `reportInDevelopment`, for a close after `rollback-failed` that threw: its own message, so
 * the log does not blame the start.
 */
function reportCloseFailureInDevelopment(error: unknown): void {
  if (__DEV__) {
    console.error('Closing the database after a failed rollback failed', describeError(error));
  }
}

/** The loggable kind of `error`: its name and, for a `DatabaseError`, its code and reason. */
export function describeError(error: unknown): Readonly<Record<string, string>> {
  if (error instanceof DatabaseError) {
    const { detail } = error;
    const reason = 'reason' in detail ? detail.reason : undefined;
    const kind = { name: error.name, code: detail.code };
    return reason === undefined ? kind : { ...kind, reason };
  }
  if (error instanceof Error) return { name: error.name };
  return { name: typeof error };
}
