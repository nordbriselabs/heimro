/**
 * Test-only: an in-memory database on the app's start path – connection setup, the bundled
 * migrations, then the device ID – for tests that write through repositories. Runs on Node only;
 * import it from `*.test.ts`.
 */
import { randomFillSync } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { MigratedDatabase } from '../database/types';
import { runMigrations } from '../migrations/runner';
import { ensureDeviceId, type DeviceId } from '../store/device-id';
import type { Clock, IdGenerator } from '../sync';
import { createUuidV7Generator } from '../uuid';
import { openInMemoryDatabase } from './in-memory-database';

/** A fixed, synthetic time for `applied_at` and the device ID: 2026-11-19T17:00:00.000Z. */
const OPENED_AT = 1_795_107_600_000;
const fixedClock: Clock = { now: () => new Date(OPENED_AT) };

/** What `openMigratedDatabase` returns. */
export interface MigratedTestDatabase {
  /** The migrated database, as repositories take it. */
  readonly database: MigratedDatabase;
  /** The database's connection: close it when the test is done. */
  readonly client: Database.Database;
  /** The device ID `ensureDeviceId` created. */
  readonly deviceId: DeviceId;
}

/**
 * Opens a new in-memory database, migrates it with the bundled migrations (`{ kind: 'none' }`,
 * since there is nothing to copy in memory) and creates its device ID with `newId` (default: a
 * real UUID v7 generator with a fixed clock). If a step fails, closes the connection and rethrows.
 */
export function openMigratedDatabase(
  newId: IdGenerator = createUuidV7Generator({
    clock: fixedClock,
    randomValues: (bytes) => randomFillSync(bytes),
  }),
): MigratedTestDatabase {
  const db = openInMemoryDatabase();
  try {
    const { database } = runMigrations(db, {
      clock: fixedClock,
      copyBeforeMigrating: { kind: 'none' },
    });
    if (database === null) throw new Error('the bundled migrations did not run to the end');
    return { database, client: db.$client, deviceId: ensureDeviceId(database, newId) };
  } catch (error) {
    // The caller never gets the connection, so it is closed here; the original error stays first.
    closeAfterFailure(db.$client, error);
    throw error;
  }
}

/**
 * Closes `client` after `error` stopped `openMigratedDatabase`. If closing fails too, throws both
 * in an `AggregateError`, so neither is lost.
 */
function closeAfterFailure(client: Database.Database, error: unknown): void {
  try {
    client.close();
  } catch (closeError) {
    throw new AggregateError(
      [error, closeError],
      'opening the migrated test database failed, and closing it failed too',
    );
  }
}
