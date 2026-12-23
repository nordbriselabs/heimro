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
 * - `close` closes with `closeSync()` and confirms it as R10 does: `isInTransactionSync()` must
 *   throw afterwards. If it does not, a second handle kept the native connection open, since
 *   closing then only lowers expo-sqlite's count.
 *
 * Errors hold no path and no driver text of their own.
 */
import { drizzle } from 'drizzle-orm/expo-sqlite';
import { Paths } from 'expo-file-system';
import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';

import {
  DATABASE_FILE,
  databaseLayout,
  fileUriToPath,
  holdsCharacterExpoSqliteMisreads,
} from '../database/paths';
import {
  UnsupportedDocumentPathError,
  type OpenedDatabase,
  type SyncDatabase,
} from '../database/start-database';
import type { FileStat } from '../files/file-stat';
import { UnexpectedEntryKindError } from './expo-leftover-files';
import { confirmNamedEntry, type NamedEntryCheck } from './named-entry';
import { RestoredConnectionNotClosedError, type RestoredDatabase } from './restore-swap';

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
  const layout = databaseLayout(fileUriToPath(Paths.document.uri));
  return {
    open: async () => {
      if (holdsCharacterExpoSqliteMisreads(layout.dataDirectory)) {
        throw new UnsupportedDocumentPathError();
      }
      const databaseFile: NamedEntryCheck = {
        fileStat: options.fileStat,
        documentDirectory: layout.documentDirectory,
        path: layout.databasePath,
      };
      confirmNonEmptyFile(databaseFile);
      const client = await openDatabaseAsync(DATABASE_FILE, NEW_CONNECTION, layout.dataDirectory);
      return setUpOrClose(client, () => {
        // The check above and the open are two steps: confirm that the file opened is still
        // the one checked, at its path and not emptied, before anything is set up on it.
        confirmNonEmptyFile(databaseFile);
        const database = drizzle(client);
        options.setUp(database);
        return database;
      });
    },
    quickCheck: async ({ client }) => {
      const [row, ...more] = await client.getAllAsync<Record<string, unknown>>(QUICK_CHECK);
      return row !== undefined && more.length === 0 && isSingleOk(row);
    },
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

/**
 * Closes `client` and confirms it as R10 does.
 *
 * @throws {RestoredConnectionNotClosedError} if closing threw, or the connection still answers.
 */
function closeConfirmed(client: SQLiteDatabase): void {
  try {
    client.closeSync();
  } catch (error) {
    throw new RestoredConnectionNotClosedError({ cause: error });
  }
  if (answersAfterClose(client)) throw new RestoredConnectionNotClosedError();
}

/** True if `isInTransactionSync()` returns; on a closed native connection it throws. */
function answersAfterClose(client: SQLiteDatabase): boolean {
  try {
    client.isInTransactionSync();
    return true;
  } catch (closedError) {
    // The throw is the confirmation R10 asks for, not a failure: the connection is closed.
    void closedError;
    return false;
  }
}
