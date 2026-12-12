/**
 * The entry order of backup format v1 (ADR-0012, section 1): `manifest.json`, `database.sqlite`,
 * then `files/<stored file path>` per present file, and nothing else. The generic planner takes
 * any name, since support data has other names (`data/home.db`, …); a backup goes through
 * `planBackupZip`, so no backup this app writes breaks the order its strict reader expects.
 */

import { DATABASE_ENTRY, FILES_PREFIX, MANIFEST_ENTRY } from '../format';
import { isStoredFilePath } from '../path-rule';
import {
  planZip,
  ZIP_FIELD_LIMITS,
  type StoredZipEntry,
  type StoredZipPlan,
  type ZipFieldLimits,
} from './plan';

/** Position of the database entry: right after the manifest. */
const DATABASE_INDEX = 1;

/**
 * The entries given for a backup break the order of format v1: the first is not `manifest.json`,
 * the second not `database.sqlite`, or a later one not `files/` plus a stored file path. A wiring
 * error – the names come from the snapshot – so kept out of the public API; `message` and the
 * data hold no name.
 */
export class BackupZipOrderError extends Error {
  override readonly name = 'BackupZipOrderError';
  readonly code = 'backupZipOrder';

  constructor(
    /** Position of the first entry out of order; the list length if an entry is missing. */
    readonly index: number,
  ) {
    super(`backup ZIP entry ${index} breaks the entry order of format v1`);
  }
}

/**
 * The layout of a backup archive in format v1: `planStoredZip` after checking that `entries` are
 * `manifest.json`, `database.sqlite` and then only `files/` plus a stored file path
 * (`isStoredFilePath`). Pass the entries in the order of the manifest's `entries`, with the
 * manifest in front.
 *
 * @throws {BackupZipOrderError} if the entries break the order of format v1.
 * @throws {InvalidZipEntryError} as `planStoredZip` does (a name clash, an invalid size or
 *   CRC-32).
 * @throws {ZipArchiveTooLargeError} as `planStoredZip` does.
 */
export function planBackupZip(entries: readonly StoredZipEntry[]): StoredZipPlan {
  return planBackupZipWithin(entries, ZIP_FIELD_LIMITS);
}

/**
 * `planBackupZip` with the given ZIP64 limits. Internal: the strict reader passes its limits
 * through, so tests can force ZIP64 on small archives; it stays out of `src/index.ts`.
 */
export function planBackupZipWithin(
  entries: readonly StoredZipEntry[],
  limits: ZipFieldLimits,
): StoredZipPlan {
  const outOfOrder = firstOutOfOrder(entries.map(({ name }) => name));
  if (outOfOrder !== null) throw new BackupZipOrderError(outOfOrder);
  return planZip(entries, limits);
}

/** Index of the first name that breaks the order of format v1, or null if none does. */
function firstOutOfOrder(names: readonly string[]): number | null {
  if (names[0] !== MANIFEST_ENTRY) return 0;
  if (names[DATABASE_INDEX] !== DATABASE_ENTRY) return DATABASE_INDEX;
  const index = names.findIndex(
    (name, position) => position > DATABASE_INDEX && !isFileEntry(name),
  );
  return index === -1 ? null : index;
}

function isFileEntry(name: string): boolean {
  return name.startsWith(FILES_PREFIX) && isStoredFilePath(name.slice(FILES_PREFIX.length));
}
