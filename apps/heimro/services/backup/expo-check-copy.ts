/**
 * Adapter: home-core's `OpenCheckCopy` and `OpenScratchDatabase` ports over expo-sqlite and
 * expo-file-system (ADR-0012 R4 (a) and (c), amendment 8). `check-copy.ts` holds the order of
 * the steps and the timeout handling; this file only reaches the platform.
 */
import {
  SQLITE_HEADER_BYTES,
  type OpenCheckCopy,
  type OpenScratchDatabase,
} from '@nordbrise/home-core';
import { drizzle } from 'drizzle-orm/expo-sqlite';
import { File, FileMode } from 'expo-file-system';
import { openDatabaseAsync, openDatabaseSync } from 'expo-sqlite';

import {
  holdsCharacterExpoSqliteMisreads,
  nameOf,
  parentOf,
  pathToFileUri,
} from '../database/paths';
import { createOpenCheckCopy, type CheckCopyTiming, type OpenedConnection } from './check-copy';

/** SQLite's name for a private database that lives in memory and is gone once closed. */
const IN_MEMORY = ':memory:';

/**
 * A new connection, never expo's cached one for the same name: a cached handle could be the live
 * database's, or one whose pragmas and schema are already set.
 */
const NEW_CONNECTION = Object.freeze({ useNewConnection: true });

/** What `createExpoOpenCheckCopy` needs from the backup or restore service. */
export interface ExpoCheckCopyOptions {
  /** See `OpenCheckCopyDeps.onStuck`: the app then asks the user to close the app. */
  onStuck(): void;
  /** See `OpenCheckCopyDeps.onNotClosed`: a restore then leaves the staged copy where it is. */
  onNotClosed?(): void;
  /** Overrides of the timing; by default `CHECK_COPY_TIMING`. */
  readonly timing?: CheckCopyTiming;
}

/**
 * The `OpenCheckCopy` port on the device. Before anything else it rejects a path that expo-sqlite
 * could misread: the header would be read from the file at `path`, but the connection could open,
 * or even create, a file somewhere else.
 *
 * @throws {UnsupportedCheckCopyPathError} if `path` holds `%`, `#` or `?`; nothing was read,
 *   opened or created.
 */
export function createExpoOpenCheckCopy(options: ExpoCheckCopyOptions): OpenCheckCopy {
  const onNotClosed = (): void => options.onNotClosed?.();
  const open = createOpenCheckCopy({
    readHeader: readDatabaseHeader,
    openConnection: (path) => openNewConnection(path, onNotClosed),
    onStuck: options.onStuck,
    onNotClosed,
    ...(options.timing === undefined ? {} : { timing: options.timing }),
  });
  return async (path) => {
    if (holdsCharacterExpoSqliteMisreads(path)) throw new UnsupportedCheckCopyPathError();
    return open(path);
  };
}

/**
 * Up to `SQLITE_HEADER_BYTES` from the start of the file at `path`, a plain absolute path; fewer
 * if the file is shorter. Reads through a read-only handle, closed in every case. An empty read
 * means the end of the file.
 */
export async function readDatabaseHeader(path: string): Promise<Uint8Array> {
  const handle = new File(pathToFileUri(path)).open(FileMode.ReadOnly);
  try {
    const header = new Uint8Array(SQLITE_HEADER_BYTES);
    let filled = 0;
    while (filled < SQLITE_HEADER_BYTES) {
      const chunk = await handle.readBytes(SQLITE_HEADER_BYTES - filled);
      if (chunk.length === 0) break;
      // `set` throws a RangeError for a chunk longer than asked for, a broken handle.
      header.set(chunk, filled);
      filled += chunk.length;
    }
    return header.subarray(0, filled);
  } finally {
    handle.close();
  }
}

/**
 * A new connection to the file at `path`, opened off the JS thread. expo-sqlite takes the name and
 * folder separately, like `live-database.ts`. If Drizzle cannot wrap the connection, it is closed
 * before the error is rethrown, so no connection stays open (ADR-0012 R9); `onNotClosed` is called
 * if that close fails.
 */
async function openNewConnection(path: string, onNotClosed: () => void): Promise<OpenedConnection> {
  const client = await openDatabaseAsync(nameOf(path), NEW_CONNECTION, parentOf(path));
  try {
    return { connection: client, db: drizzle(client) };
  } catch (error) {
    await client.closeAsync().catch((closeError: unknown) => {
      dropCloseErrorAfterFailedWrap(closeError);
      onNotClosed();
    });
    throw error;
  }
}

/**
 * The `OpenScratchDatabase` port on the device: a new, empty in-memory database on its own
 * connection, wrapped with Drizzle. Without `useNewConnection`, expo would return a cached
 * in-memory connection. `buildReferenceSchema` runs `setUpConnection` on it.
 */
export const openExpoScratchDatabase: OpenScratchDatabase = () => {
  const client = openDatabaseSync(IN_MEMORY, NEW_CONNECTION);
  try {
    return { db: drizzle(client), close: () => client.closeSync() };
  } catch (error) {
    try {
      client.closeSync();
    } catch (closeError) {
      dropCloseErrorAfterFailedWrap(closeError);
    }
    throw error;
  }
};

/**
 * Drops a close error after a failed wrap on purpose: the wrap's error is the one the caller
 * needs, and a connection that never got a statement holds nothing to lose.
 */
function dropCloseErrorAfterFailedWrap(closeError: unknown): void {
  void closeError;
}

/**
 * The path of a check copy holds `%`, `#` or `?`, which expo-sqlite could misread on Android. A
 * wiring error, as the backup and restore services build the path; `message` holds no path.
 */
export class UnsupportedCheckCopyPathError extends Error {
  override readonly name = 'UnsupportedCheckCopyPathError';
  readonly code = 'unsupportedCheckCopyPath';

  constructor() {
    super('the check copy path holds a character expo-sqlite could misread');
  }
}
