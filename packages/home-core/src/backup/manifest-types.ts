/**
 * The checked manifest as home-core hands it on, independent of the `format_version` it was read
 * from (every version's reader maps to these types; ADR-0012, section 2: readers are never
 * removed). Field names are camelCase; the stored JSON names are snake_case.
 */

/** One archive entry after the manifest, in archive order. */
export interface BackupManifestEntry {
  /** `database.sqlite` for the first entry, `files/<stored file path>` for every other. */
  readonly path: string;
  /** Size in bytes; a non-negative safe integer. */
  readonly size: number;
  /** SHA-256 of the entry's bytes as 64 lower-case hex characters. */
  readonly sha256: string;
}

/** A manifest that passed every check of its format version. Deeply frozen. */
export interface BackupManifest {
  /** The `format_version` it was read with. */
  readonly formatVersion: number;
  /** Highest migration version in the backed-up database's `schema_migration`. */
  readonly schemaVersion: number;
  /**
   * The app that wrote the backup. Informational: no decision uses it (ADR-0012, section 1).
   * `id` and `version` are raw manifest text (any Unicode, up to 255 and 64 characters) and must
   * not be displayed unfiltered; the UI shows only `appVersion` of `backup-newer`, which is
   * pattern-filtered.
   */
  readonly app: { readonly id: string; readonly version: string };
  /** Time of the snapshot, ms UTC (ADR-0007). Not checked against the clock. */
  readonly createdAt: number;
  /** Never empty; the first entry is the database. */
  readonly entries: readonly BackupManifestEntry[];
  /** Stored file paths (relative to `files/`) whose file was already missing at backup time. */
  readonly missingFiles: readonly string[];
}
