/**
 * Test-only: the `OpenScratchDatabase` port on Node, for the reference schema of ADR-0012 R4 (c).
 * Runs on Node only; import it from `*.test.ts`.
 */
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { ScratchDatabase } from '../backup/checks/reference-schema';

/** SQLite's file name for a private database that lives in memory and is gone once closed. */
const IN_MEMORY = ':memory:';

/**
 * Opens a new, empty in-memory database on its own better-sqlite3 connection. Like the app's
 * adapter, it does not run `setUpConnection`: `buildReferenceSchema` runs it.
 */
export function openNodeScratchDatabase(): ScratchDatabase {
  const client = new Database(IN_MEMORY);
  return { db: drizzle({ client }), close: () => client.close() };
}
