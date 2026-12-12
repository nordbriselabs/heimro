/**
 * Writes `manifest.json` of a backup in format v1 (ADR-0012, section 1), ready for the ZIP, and
 * checks the caps of format v1 before anything is hashed or written (B5). Pure: values in, bytes
 * out; the app hashes the entries and writes the archive (B6, B7).
 *
 * Both functions check their input in the same order, and all of it before any text is built:
 * the app fields, the counts (`backup-too-large`), the paths, the sizes (and, when writing, the
 * digests), then the size in bytes (`backup-too-large`). So every value that reaches the text is
 * ASCII and capped in length.
 * Every manifest `encodeBackupManifest` returns has also been read back by `readManifest`, the
 * reader a restore uses, so this app never writes a backup manifest it would refuse to restore.
 */

import type { Result } from '../entities/validation';
import { APP_ID_PATTERN, APP_VERSION_PATTERN } from './app-fields';
import type { BackupTooLargeDetail } from './errors';
import {
  BACKUP_FORMAT,
  DATABASE_ENTRY,
  FILES_PREFIX,
  MANIFEST_MAX_BYTES,
  MAX_ENTRIES,
  MAX_MISSING_FILES,
  SHA256_HEX_LENGTH,
  SHA256_PATTERN,
} from './format';
import { readManifest } from './manifest';
import type { BackupManifest, BackupManifestEntry } from './manifest-types';
import { isStoredFilePath } from './path-rule';
import { encodeUtf8, strictUtf8ByteLength } from './utf8';

/**
 * The format version this writer writes. It stays 1 when a reader for a later version is added;
 * a later version gets a writer of its own.
 */
const WRITTEN_FORMAT_VERSION = 1;

/**
 * Stands in for every SHA-256 digest while the caps are checked, before anything is hashed. Every
 * digest is written as 64 hex characters, so the manifest's size in bytes does not depend on them.
 */
const PLACEHOLDER_DIGEST = '0'.repeat(SHA256_HEX_LENGTH);

/**
 * The backup file size the read-back checks the entries against. The archive does not exist yet,
 * so only sizes whose total leaves the safe integer range fail.
 */
const ANY_FILE_SIZE = Number.MAX_SAFE_INTEGER;

const PATH_SEPARATOR = '/';

/** Everything a manifest of format v1 records, camelCase; the stored JSON names are snake_case. */
export interface BackupManifestInput {
  /** Highest migration version in the snapshot's `schema_migration`. */
  readonly schemaVersion: number;
  /** Time of the snapshot, ms UTC (ADR-0007). */
  readonly createdAt: number;
  /**
   * The app that writes the backup; informational. Both fields must match the patterns of
   * `app-fields.ts` (plain ASCII). No field may identify a device or user.
   */
  readonly app: { readonly id: string; readonly version: string };
  /**
   * Every archive entry after the manifest, in archive order: `database.sqlite` first, then
   * `files/<stored file path>` per present file. Each with its size and SHA-256 digest.
   */
  readonly entries: readonly BackupManifestEntry[];
  /** Referenced stored file paths (relative to `files/`) whose file was missing (B4). */
  readonly missingFiles: readonly string[];
}

/**
 * The parameter type of `checkBackupManifestCaps`, kept as it is: the fields of the backup
 * snapshot (ADR-0012 B2–B4) that the caps depend on, named as the snapshot of #56 names them, so a
 * snapshot is passed as it is.
 */
export interface ManifestCapsSnapshot {
  /** Highest migration version in the snapshot's `schema_migration`. */
  readonly schemaVersion: number;
  /** Time of the snapshot, ms UTC. */
  readonly createdAt: number;
  /** Present referenced files in archive order, each a stored file path with its size in bytes. */
  readonly files: readonly { readonly storedPath: string; readonly size: number }[];
  /** Referenced stored file paths without a file. */
  readonly missingFiles: readonly string[];
}

/**
 * The bytes of `manifest.json` for `input`: UTF-8 JSON of format v1 without spaces, the keys in
 * the order of ADR-0012 section 1, entries and missing files in the order given. Equal input
 * gives identical bytes. Only the format's fields are written, whatever else the input's objects
 * carry. Returns `backup-too-large` if a cap of format v1 is exceeded.
 *
 * Every error it throws is a bug in the caller (every value comes from the snapshot, the hashes
 * and the app's own build) or in the writer; no manifest is returned then.
 *
 * @throws {InvalidBackupAppError} if `app.id` or `app.version` does not match its pattern in
 *   `app-fields.ts`.
 * @throws {InvalidManifestPathError} if the first entry is not `database.sqlite`, another entry
 *   is not `files/` plus a stored file path, or a missing file is no stored file path.
 * @throws {ManifestPathOverlapError} if the stored file path of a present file names a folder of
 *   another present file.
 * @throws {InvalidManifestSizeError} if an entry's size is no non-negative safe integer.
 * @throws {InvalidManifestDigestError} if an entry's digest is not 64 lower-case hex characters.
 * @throws {ManifestRoundTripError} if the bytes do not read back through `readManifest` as
 *   `input`: another rule of format v1 is broken (a path listed twice, or both as an entry and as
 *   missing; sizes whose total leaves the safe integer range; a schema version or `createdAt` out
 *   of range), or the writer has a bug.
 */
export function encodeBackupManifest(
  input: BackupManifestInput,
): Result<Uint8Array, BackupTooLargeDetail> {
  assertWritableApp(input.app);
  const countFailure = countCapFailure(input.entries.length, input.missingFiles.length);
  if (countFailure !== null) return { ok: false, error: countFailure };
  assertWritableFiles(storedPathsOf(input.entries), input.missingFiles);
  assertWritableEntries(input.entries);

  const text = manifestText(input);
  const sizeFailure = byteCapFailure(strictUtf8ByteLength(text));
  if (sizeFailure !== null) return { ok: false, error: sizeFailure };

  const bytes = encodeUtf8(text);
  if (!readsBackAs(bytes, input)) throw new ManifestRoundTripError();
  return { ok: true, value: bytes };
}

/**
 * B5 (ADR-0012, section 3): whether the manifest for `snapshot` stays within the caps of format
 * v1 – at most `MAX_ENTRIES` entries, `MAX_MISSING_FILES` missing files and `MANIFEST_MAX_BYTES`
 * bytes – checked before anything is hashed or written. Pass the `BackupSnapshot` of
 * `createBackupSnapshot` as it is. The entries are a database entry of `databaseSize` bytes, then
 * the snapshot's files in their order, as the archive holds them.
 *
 * The manifest is measured with a placeholder for every digest. A digest always takes 64
 * characters, so the size is exactly the size `encodeBackupManifest` writes for the same values
 * with the real digests. The app fields, paths and sizes are checked as `encodeBackupManifest`
 * checks them, so a backup that fails one of those checks fails here, before the hashing. Only
 * what the read-back of `encodeBackupManifest` finds – a path listed twice or both present and
 * missing, sizes beyond the safe integer range in total, a schema version or `createdAt` out of
 * range – fails there alone.
 *
 * @returns `backup-too-large` for the first cap exceeded (entries, missing files, bytes), or null.
 * @throws {InvalidBackupAppError} if `app.id` or `app.version` does not match its pattern in
 *   `app-fields.ts`.
 * @throws {InvalidManifestPathError} if a file's `storedPath` or a missing file is no stored file
 *   path.
 * @throws {ManifestPathOverlapError} if the stored file path of a present file names a folder of
 *   another present file.
 * @throws {InvalidManifestSizeError} if `databaseSize` or a file's size is no non-negative safe
 *   integer.
 */
export function checkBackupManifestCaps(
  snapshot: ManifestCapsSnapshot,
  app: BackupManifestInput['app'],
  databaseSize: number,
): BackupTooLargeDetail | null {
  const measured = measureBackupManifest(snapshot, app, databaseSize);
  return measured.ok ? null : measured.error;
}

/**
 * B5 (ADR-0012, section 3) with the size the exact space check needs: the checks of
 * `checkBackupManifestCaps`, and on success the size in bytes of the `manifest.json` that
 * `encodeBackupManifest` writes for the same snapshot, app and database size once the digests are
 * known. With it the app plans the archive's exact size (`planBackupZip`) before anything is
 * hashed or written.
 *
 * @returns the manifest's size in bytes, or `backup-too-large` as `checkBackupManifestCaps`.
 * @throws what `checkBackupManifestCaps` throws, in the same cases.
 */
export function measureBackupManifest(
  snapshot: ManifestCapsSnapshot,
  app: BackupManifestInput['app'],
  databaseSize: number,
): Result<number, BackupTooLargeDetail> {
  assertWritableApp(app);
  const countFailure = countCapFailure(snapshot.files.length + 1, snapshot.missingFiles.length);
  if (countFailure !== null) return { ok: false, error: countFailure };
  assertWritableFiles(
    snapshot.files.map(({ storedPath }) => storedPath),
    snapshot.missingFiles,
  );
  if (!isEntrySize(databaseSize) || !snapshot.files.every(({ size }) => isEntrySize(size))) {
    throw new InvalidManifestSizeError();
  }

  const input = withPlaceholderDigests(snapshot, app, databaseSize);
  const byteLength = strictUtf8ByteLength(manifestText(input));
  const sizeFailure = byteCapFailure(byteLength);
  if (sizeFailure !== null) return { ok: false, error: sizeFailure };
  return { ok: true, value: byteLength };
}

/**
 * `app.id` or `app.version` is not of the form this app writes (`app-fields.ts`): plain ASCII,
 * starting with a letter or digit, within its length cap. A wiring error, not a problem of the
 * user's data: kept out of the public API, and `message` holds no value.
 */
export class InvalidBackupAppError extends Error {
  override readonly name = 'InvalidBackupAppError';
  readonly code = 'invalidBackupApp';

  constructor() {
    super('app.id and app.version must match the patterns of app-fields.ts');
  }
}

/**
 * A path of the manifest input is not one the manifest may hold: the first entry is not
 * `database.sqlite`, another entry is not `files/` plus a stored file path, or a missing file is
 * no stored file path. Kept out of the public API; `message` holds no value.
 */
export class InvalidManifestPathError extends Error {
  override readonly name = 'InvalidManifestPathError';
  readonly code = 'invalidManifestPath';

  constructor() {
    super('a backup manifest path breaks the path rule or the order of the entries');
  }
}

/**
 * The stored file path of one present file names a folder of another present file, such as
 * `photo/a` next to `photo/a/b.jpg`. Format v1 does not forbid it and B8 would pass, but a restore
 * creates every entry as a regular file (R2), so such a backup could never be restored. Two
 * present regular files can never sit one below the other on a file system, so this is a bug in
 * B4 or its caller. Kept out of the public API; `message` holds no value.
 *
 * Missing files are left out on purpose: a missing file is never created, so a restore can
 * complete a backup where one lies below another file, and refusing it would fail every later
 * backup, in safe mode too.
 */
export class ManifestPathOverlapError extends Error {
  override readonly name = 'ManifestPathOverlapError';
  readonly code = 'manifestPathOverlap';

  constructor() {
    super('a stored file path of the backup names a folder of another');
  }
}

/**
 * An entry's size, or the database size given to the cap check, is no non-negative safe integer.
 * A wiring error: sizes come from the file system. Kept out of the public API; `message` holds no
 * value.
 */
export class InvalidManifestSizeError extends Error {
  override readonly name = 'InvalidManifestSizeError';
  readonly code = 'invalidManifestSize';

  constructor() {
    super('every backup entry size must be a non-negative safe integer');
  }
}

/**
 * An entry's digest is not a SHA-256 digest as 64 lower-case hex characters (`SHA256_PATTERN`). A
 * wiring error: digests come from the app's hash port. Kept out of the public API; `message` holds
 * no value.
 */
export class InvalidManifestDigestError extends Error {
  override readonly name = 'InvalidManifestDigestError';
  readonly code = 'invalidManifestDigest';

  constructor() {
    super('every backup entry digest must be 64 lower-case hex characters');
  }
}

/**
 * The manifest written for an input does not read back through `readManifest` as that input (see
 * `encodeBackupManifest`). A programming error, not a problem of the user's data: kept out of the
 * public API, and `message` holds no value.
 */
export class ManifestRoundTripError extends Error {
  override readonly name = 'ManifestRoundTripError';
  readonly code = 'manifestRoundTripFailed';

  constructor() {
    super('the written backup manifest does not read back as its input');
  }
}

/**
 * Whether `manifest`, as `readManifest` returned it, holds exactly `input` in format v1. The
 * read-back check of `encodeBackupManifest`; exported for its tests.
 */
export function isManifestOf(manifest: BackupManifest, input: BackupManifestInput): boolean {
  return (
    manifest.formatVersion === WRITTEN_FORMAT_VERSION &&
    manifest.schemaVersion === input.schemaVersion &&
    manifest.createdAt === input.createdAt &&
    manifest.app.id === input.app.id &&
    manifest.app.version === input.app.version &&
    sameList(manifest.entries, input.entries, sameEntry) &&
    sameList(manifest.missingFiles, input.missingFiles, (read, given) => read === given)
  );
}

function assertWritableApp(app: BackupManifestInput['app']): void {
  if (!APP_ID_PATTERN.test(app.id) || !APP_VERSION_PATTERN.test(app.version)) {
    throw new InvalidBackupAppError();
  }
}

/**
 * The stored file paths of `entries`: the first entry must be the database, every other one
 * `files/` plus a path, which `assertWritableFiles` then checks.
 */
function storedPathsOf(entries: readonly BackupManifestEntry[]): string[] {
  if (entries[0]?.path !== DATABASE_ENTRY) throw new InvalidManifestPathError();
  return entries.slice(1).map(({ path }) => {
    if (!path.startsWith(FILES_PREFIX)) throw new InvalidManifestPathError();
    return path.slice(FILES_PREFIX.length);
  });
}

/**
 * Every present and missing file is a stored file path (`isStoredFilePath` checks the length
 * first, so a long string costs no work), and no present file names a folder of another present
 * one. Missing files take no part in that check (see `ManifestPathOverlapError`).
 */
function assertWritableFiles(present: readonly string[], missing: readonly string[]): void {
  if (!present.every(isStoredFilePath) || !missing.every(isStoredFilePath)) {
    throw new InvalidManifestPathError();
  }
  if (namesFolderOfAnother(present)) throw new ManifestPathOverlapError();
}

/**
 * Every entry's digest matches `SHA256_PATTERN` and its size is a non-negative safe integer. A
 * regular expression anchored at both ends fails a long string after 65 characters, so an
 * oversized digest costs no work.
 */
function assertWritableEntries(entries: readonly BackupManifestEntry[]): void {
  for (const { size, sha256 } of entries) {
    if (!isEntrySize(size)) throw new InvalidManifestSizeError();
    if (!SHA256_PATTERN.test(sha256)) throw new InvalidManifestDigestError();
  }
}

/** Whether `size` is a size format v1 accepts: a non-negative safe integer. */
function isEntrySize(size: number): boolean {
  return Number.isSafeInteger(size) && size >= 0;
}

/**
 * Whether one of `paths` is a folder of another: some path's part before one of its `/` is itself
 * in `paths`. Looked up in a set rather than found by sorting, since `-` and `.` sort before `/`:
 * `photo/a-b.jpg` lies between `photo/a` and `photo/a/b.jpg`. A path has at most 8 segments, so
 * at most 7 lookups each.
 */
function namesFolderOfAnother(paths: readonly string[]): boolean {
  const all = new Set(paths);
  return paths.some((path) => {
    for (
      let end = path.indexOf(PATH_SEPARATOR);
      end !== -1;
      end = path.indexOf(PATH_SEPARATOR, end + 1)
    ) {
      if (all.has(path.slice(0, end))) return true;
    }
    return false;
  });
}

/**
 * The manifest as JSON text without spaces. `JSON.stringify` writes keys in insertion order, so
 * the object is built field by field in the order of ADR-0012 section 1, from the format's fields
 * only. Called after the checks: app fields, paths and digests are plain ASCII and sizes are safe
 * integers, so the text is ASCII.
 */
function manifestText(input: BackupManifestInput): string {
  return JSON.stringify({
    format: BACKUP_FORMAT,
    format_version: WRITTEN_FORMAT_VERSION,
    schema_version: input.schemaVersion,
    app: { id: input.app.id, version: input.app.version },
    created_at: input.createdAt,
    entries: input.entries.map(({ path, size, sha256 }) => ({ path, size, sha256 })),
    missing_files: input.missingFiles,
  });
}

/** The manifest input for `snapshot`, with the placeholder for every digest. */
function withPlaceholderDigests(
  snapshot: ManifestCapsSnapshot,
  app: BackupManifestInput['app'],
  databaseSize: number,
): BackupManifestInput {
  const fileEntries = snapshot.files.map(({ storedPath, size }) => ({
    path: FILES_PREFIX + storedPath,
    size,
    sha256: PLACEHOLDER_DIGEST,
  }));
  return {
    schemaVersion: snapshot.schemaVersion,
    createdAt: snapshot.createdAt,
    app,
    entries: [
      { path: DATABASE_ENTRY, size: databaseSize, sha256: PLACEHOLDER_DIGEST },
      ...fileEntries,
    ],
    missingFiles: snapshot.missingFiles,
  };
}

/** `backup-too-large` for the first count cap exceeded, entries before missing files. */
function countCapFailure(entryCount: number, missingCount: number): BackupTooLargeDetail | null {
  if (entryCount > MAX_ENTRIES) return tooLarge('entries', entryCount, MAX_ENTRIES);
  if (missingCount > MAX_MISSING_FILES) {
    return tooLarge('missing-files', missingCount, MAX_MISSING_FILES);
  }
  return null;
}

/** `backup-too-large` if a manifest of `byteLength` bytes exceeds the byte cap. */
function byteCapFailure(byteLength: number): BackupTooLargeDetail | null {
  if (byteLength <= MANIFEST_MAX_BYTES) return null;
  return tooLarge('manifest-bytes', byteLength, MANIFEST_MAX_BYTES);
}

function tooLarge(
  cap: BackupTooLargeDetail['cap'],
  actual: number,
  limit: number,
): BackupTooLargeDetail {
  return { code: 'backup-too-large', cap, actual, limit };
}

/**
 * Whether `bytes` read back through `readManifest` as `input`: at the input's own schema version,
 * so the verdict is `current` – a restore by this app would take the backup as it is.
 */
function readsBackAs(bytes: Uint8Array, input: BackupManifestInput): boolean {
  const verdict = readManifest(bytes, {
    fileSize: ANY_FILE_SIZE,
    appSchemaVersion: input.schemaVersion,
  });
  return (
    verdict.ok && verdict.value.kind === 'current' && isManifestOf(verdict.value.manifest, input)
  );
}

function sameEntry(read: BackupManifestEntry, given: BackupManifestEntry): boolean {
  return read.path === given.path && read.size === given.size && read.sha256 === given.sha256;
}

/** Whether both lists have the same length and `same` holds for the items at each index. */
function sameList<T>(
  read: readonly T[],
  given: readonly T[],
  same: (read: T, given: T) => boolean,
): boolean {
  if (read.length !== given.length) return false;
  return read.every((item, index) => {
    const other = given[index];
    return other !== undefined && same(item, other);
  });
}
