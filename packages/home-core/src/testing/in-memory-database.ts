/**
 * Test-only: a real SQLite database in memory, through the test driver of ADR-0011 (point 3).
 *
 * This runs on Node with a native module, so it must never be imported by source code or
 * exported from `src/index.ts`; only `*.test.ts` files use it. `tsconfig.json` leaves this folder
 * out, `tsconfig.test.json` checks it.
 */
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { setUpConnection } from '../database/connection';

/** SQLite's file name for a private database that lives in memory and is gone once closed. */
const IN_MEMORY = ':memory:';

/**
 * A Drizzle database over its own better-sqlite3 connection. `$client` is that connection: use it
 * to close the database when the test is done.
 */
export type InMemoryDatabase = BetterSQLite3Database & { readonly $client: Database.Database };

/**
 * Opens a new, empty in-memory database, set up with `setUpConnection()` like every app
 * connection. Every call gets its own connection, so tests never share data.
 */
export function openInMemoryDatabase(): InMemoryDatabase {
  const client = new Database(IN_MEMORY);
  const db = drizzle({ client });
  // The same setup as every app connection (ADR-0011, point 5), so no test relies on
  // better-sqlite3's own defaults, such as foreign keys on (point 3).
  setUpConnection(db);
  return db;
}
