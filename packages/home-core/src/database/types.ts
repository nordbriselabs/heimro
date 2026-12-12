import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';

/**
 * The database home-core works on: Drizzle's synchronous SQLite type, which the app's Expo
 * database and the tests' better-sqlite3 database both extend (ADR-0011, point 2).
 *
 * The schema parameter is `Record<string, unknown>` rather than Drizzle's default
 * `Record<string, never>`: the default only accepts a database built without a schema, and from
 * #46 on the app builds it with one.
 */
export type SyncDatabase = BaseSQLiteDatabase<'sync', unknown, Record<string, unknown>>;

/** The brand of `MigratedDatabase`; exists only in the type system, never at runtime. */
declare const migratedBrand: unique symbol;

/**
 * A `SyncDatabase` whose schema is at the highest version of the migrations it was run with
 * (ADR-0011, point 7). Only `runMigrations` hands one out, as `MigrationRun.database`, so code
 * that needs the full schema – repositories, `ensureDeviceId` – takes this type and cannot be
 * given a database that skipped the migration run. At runtime it is the same object.
 */
export type MigratedDatabase = SyncDatabase & { readonly [migratedBrand]: true };
