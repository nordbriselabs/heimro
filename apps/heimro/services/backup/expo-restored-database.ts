/**
 * Adapter: the `RestoredDatabase` port of R12 (`restore-swap.ts`) over expo-sqlite, wrapped with
 * Drizzle like the live database (`live-database.ts`).
 *
 * - `open` confirms `data/home.db` as a non-empty regular file at its path (`confirmNamedEntry`)
 *   right before it opens it, because expo-sqlite creates a missing file and opens an empty one
 *   as an empty database: R12 must never check, and hand over, an empty database. The connection
 *   is new (`useNewConnection: true`), so no cached handle on the old file can answer (ADR-0012
 *   R12, amendment 1). Right after opening, the same check runs again, so a file swapped or
 *   emptied between the check and the open is not set up either. Then the injected `setUp` runs
 *   ADR-0011 points 5 and 4 on it. If anything after opening fails, the connection is closed and
 *   confirmed closed before the error is thrown.
 * - `quickCheck` reads `PRAGMA quick_check` with `getAllAsync`, never `run` (`apps/heimro/CLAUDE.md`
 *   → "SQL on expo-sqlite").
 * - `writeNumber` is home-core's `writeRestoreNumber` on the same connection (ADR-0055 §1).
 * - `close` closes with `closeSync()` and confirms it as R10 does (`closeConfirmed`).
 *
 * R8 opens the old `data/home.db` through it too, if no connection exists, with a `setUp` that does
 * not migrate (`expo-restore-safety-backup.ts`). A restore without existing data opens
 * `restore-staging/home.db` through it (`folder`).
 *
 * Errors hold no path and no driver text of their own.
 */
import { writeRestoreNumber } from '@nordbrise/home-core';
import { drizzle } from 'drizzle-orm/expo-sqlite';
import { Paths } from 'expo-file-system';
import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';

import { closeConfirmed, RestoredConnectionNotClosedError } from '../database/close-confirmed';
import {
  DATA_FOLDER,
  DATABASE_FILE,
  fileUriToPath,
  holdsCharacterExpoSqliteMisreads,
  joinPath,
} from '../database/paths';
import {
  UnsupportedDocumentPathError,
  type OpenedDatabase,
  type SyncDatabase,
} from '../database/start-database';
import type { FileStat } from '../files/file-stat';
import type { RESTORE_STAGING_FOLDER } from './backup-layout';
import { UnexpectedEntryKindError } from './expo-leftover-files';
import { confirmNamedEntry, type NamedEntryCheck } from './named-entry';
import type { RestoredDatabase } from './restore-swap';
import { orStuck } from './stuck-call';
import type { OpenStep } from './unreadable-database';

/** Part of the port's contract (`restore-swap.ts`); re-exported so existing imports keep working. */
export { RestoredConnectionNotClosedError };

/**
 * A new connection, never expo's cached one for the same name, which could still be the old
 * `data/home.db`'s.
 */
const NEW_CONNECTION = Object.freeze({ useNewConnection: true });

/** The pragma R12 checks with, and the single value it must return. */
const QUICK_CHECK = 'PRAGMA quick_check';
const QUICK_CHECK_OK = 'ok';

/** R12's connection on the restored `data/home.db`; it becomes the app's one handle on a pass. */
export interface RestoredConnection {
  /** expo-sqlite's connection, for `quick_check` and the confirmed close. */
  readonly client: SQLiteDatabase;
  /** The Drizzle database over `client`, as the live database has it. */
  readonly database: SyncDatabase;
}

/** What `createExpoRestoredDatabase` needs from the restore service. */
export interface ExpoRestoredDatabaseOptions {
  /** The file facts the restore loaded (`loadStoredFileStat`, ADR-0015 §4). */
  readonly fileStat: FileStat;
  /**
   * The folder of the document directory whose `home.db` is opened; `data/` if missing. A restore
   * without existing data checks its `restore-staging/` (ADR-0057 §2), with a `setUp` that does not
   * migrate (`setUpStagedDatabase`).
   */
  readonly folder?: typeof DATA_FOLDER | typeof RESTORE_STAGING_FOLDER;
  /**
   * ADR-0011 points 5 and 4 on the new connection, the same as at a normal start:
   * `setUpConnection`, then `runMigrations` with its normal `copyBeforeMigrating` (`VACUUM INTO`
   * `snapshots/`). Amendment 2 of ADR-0012 skips that copy only for the staged copy, never for
   * `data/home.db`.
   *
   * It throws if either step fails. `open` then closes the connection and rethrows, and R12
   * fails (reason `open`) and rolls back (`restore-swap.ts`): a failed setup here never leads to
   * safe mode.
   *
   * It must not prune `snapshots/` (`pruneSnapshots`), unlike a normal start: until P3 the
   * restore can still fail, and the older copies stay until then. Pruning in the restore path
   * runs only after P3, or not at all.
   *
   * `createRestoredDatabaseStart` (`start-after-restore.ts`) has all of it: this `setUp`, the
   * handover after P3, and the deletion of this `setUp`'s own copy after a complete rollback.
   */
  setUp(database: SyncDatabase): void;
  /**
   * Told which step of `open` failed and what it threw, before the connection is closed: closing can
   * free storage. `open` rejects the same with and without it. Only R8 passes one. Must not throw.
   */
  readonly onOpenFailure?: (step: OpenStep, error: unknown) => void;
  /**
   * Called if opening the connection never ends (`orStuck`): `open` then stays pending, so the data lock
   * stays held, and the app asks the user to close it. A connection that opens after that is closed at
   * once, without a setup.
   */
  readonly onStuck: () => void;
}

/**
 * `data/home.db` was empty (0 bytes) where R12 needs the restored database. Nothing was set up.
 * `message` holds no path.
 */
export class RestoredDatabaseEmptyError extends Error {
  override readonly name = 'RestoredDatabaseEmptyError';
  readonly code = 'restoredDatabaseEmpty';

  constructor() {
    super('the restored database file is empty');
  }
}

/**
 * The `RestoredDatabase` port on the device.
 *
 * @throws {InvalidFileUriError} if the document directory is no `file://` URI.
 */
export function createExpoRestoredDatabase(
  options: ExpoRestoredDatabaseOptions,
): RestoredDatabase<RestoredConnection> {
  const documentDirectory = fileUriToPath(Paths.document.uri);
  const directory = joinPath(documentDirectory, options.folder ?? DATA_FOLDER);
  const telling = (step: OpenStep, call: () => void): void => {
    try {
      call();
    } catch (error) {
      options.onOpenFailure?.(step, error);
      throw error;
    }
  };
  return {
    open: async () => {
      if (holdsCharacterExpoSqliteMisreads(directory)) {
        throw new UnsupportedDocumentPathError();
      }
      const databaseFile: NamedEntryCheck = {
        fileStat: options.fileStat,
        documentDirectory,
        path: joinPath(directory, DATABASE_FILE),
      };
      telling('look-up', () => confirmNonEmptyFile(databaseFile));
      let client: SQLiteDatabase;
      try {
        client = await orStuck(() => openDatabaseAsync(DATABASE_FILE, NEW_CONNECTION, directory), {
          onStuck: options.onStuck,
          onLate: closeConfirmed,
        });
      } catch (error) {
        options.onOpenFailure?.('open', error);
        throw error;
      }
      return setUpOrClose(client, () => {
        // The check above and the open are two steps: confirm that the file opened is still
        // the one checked, at its path and not emptied, before anything is set up on it.
        telling('look-up', () => confirmNonEmptyFile(databaseFile));
        const database = drizzle(client);
        telling('set-up', () => options.setUp(database));
        return database;
      });
    },
    quickCheck: async ({ client }) => {
      const [row, ...more] = await client.getAllAsync<Record<string, unknown>>(QUICK_CHECK);
      return row !== undefined && more.length === 0 && isSingleOk(row);
    },
    writeNumber: ({ database }, number) => writeRestoreNumber(database, number),
    close: ({ client }) => closeConfirmed(client),
  };
}

/**
 * R12's connection as the database slot holds it (`start-after-restore.ts`). Its `close` is the
 * confirmed one, so nothing opens `data/home.db` again while the connection still answers.
 */
export function asOpenedDatabase({ client, database }: RestoredConnection): OpenedDatabase {
  return { database, close: () => closeConfirmed(client) };
}

/**
 * Throws unless a non-empty regular file sits at the checked path without a link on the way.
 *
 * @throws {UnexpectedEntryKindError} for a folder.
 * @throws {RestoredDatabaseEmptyError} for a file of 0 bytes.
 * @throws whatever `confirmNamedEntry` throws.
 */
function confirmNonEmptyFile(check: NamedEntryCheck): void {
  const entry = confirmNamedEntry(check);
  if (entry.type !== 'file') throw new UnexpectedEntryKindError('file');
  if (entry.size === 0) throw new RestoredDatabaseEmptyError();
}

/** Runs `setUp` on `client`; closes the connection if it fails, then rethrows. */
function setUpOrClose(client: SQLiteDatabase, setUp: () => SyncDatabase): RestoredConnection {
  try {
    const database = setUp();
    return { client, database };
  } catch (error) {
    try {
      closeConfirmed(client);
    } catch (closeError) {
      // The port promises nothing open after a throw; if that cannot be kept, say so instead, and
      // keep both errors.
      throw new RestoredConnectionNotClosedError({
        cause: new AggregateError([error, closeError]),
      });
    }
    throw error;
  }
}

/** True if `row` holds exactly one value, and it is `ok`. */
function isSingleOk(row: Record<string, unknown>): boolean {
  const values = Object.values(row);
  return values.length === 1 && values[0] === QUICK_CHECK_OK;
}
