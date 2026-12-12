/**
 * The schema version this app build ships: the highest bundled migration. One definition for the
 * manifest reader, which judges a backup's `schema_version` by it, and B3 of a backup, which runs
 * the full checks only on a copy at exactly this version (ADR-0012 B3). Internal: not exported from
 * `src/index.ts`.
 */
import { bundledMigrations } from './bundle.generated';

/**
 * `Math.max` of an empty list is `-Infinity`, so without migrations every backup would read as
 * newer – never as restorable – and every copy would be checked in safe mode.
 */
export const APP_SCHEMA_VERSION = Math.max(
  ...bundledMigrations.map((migration) => migration.version),
);
