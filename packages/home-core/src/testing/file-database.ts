/**
 * Test-only: a real SQLite database file through the test driver, set up like every app
 * connection. Runs on Node only; import it from `*.test.ts`.
 */
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { setUpConnection } from '../database/connection';
import type { InMemoryDatabase } from './in-memory-database';

/** A Drizzle database over a better-sqlite3 connection; close it with `$client.close()`. */
export type TestDatabase = InMemoryDatabase;

/**
 * Opens `path` (created if missing) on its own connection. `beforeSetup` runs first, on the raw
 * connection, as the app sets pragmas on a backup copy before the setup (ADR-0012, amendment 8).
 */
export function openFileDatabase(
  path: string,
  beforeSetup: (client: Database.Database) => void = () => undefined,
): TestDatabase {
  const client = new Database(path);
  beforeSetup(client);
  const db = drizzle({ client });
  setUpConnection(db);
  return db;
}
