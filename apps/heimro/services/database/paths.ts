/**
 * Names and paths of the data on the device (ADR-0011 point 8, ADR-0012 sections 5 and 6), and
 * the conversion between expo-file-system's `file://` URIs and the plain absolute paths that
 * SQLite (`VACUUM INTO`) and home-core's `SnapshotFiles` take.
 */
import type { SnapshotRange } from '@nordbrise/home-core';

/** The data folder: `home.db` and `files/`, swapped as one unit by a restore (ADR-0012). */
export const DATA_FOLDER = 'data';

/** The database file inside the data folder. Permanent: every device stores it under this name. */
export const DATABASE_FILE = 'home.db';

/** The copies taken before migrations, outside the data folder (ADR-0011, point 6). */
export const SNAPSHOTS_FOLDER = 'snapshots';

/** The scheme of the URIs expo-file-system hands out for local files. */
const FILE_SCHEME = 'file://';

/** The separator of plain paths on iOS and Android. */
const SEPARATOR = '/';

/** Where the database start reads and writes, as plain absolute paths. */
export interface DatabaseLayout {
  /** `<document>`, the app's document directory. */
  readonly documentDirectory: string;
  /** `<document>/data`. */
  readonly dataDirectory: string;
  /** `<document>/data/home.db`. */
  readonly databasePath: string;
  /** `<document>/snapshots`. */
  readonly snapshotsDirectory: string;
}

/**
 * Converts a `file://` URI, such as `Paths.document.uri`, into a plain absolute path: the scheme
 * dropped, percent escapes decoded and trailing slashes removed.
 *
 * @throws {InvalidFileUriError} if `uri` is not a `file://` URI with an absolute path and no host,
 *   so a `content://` URI is never turned into a wrong path.
 * @throws {URIError} if a percent escape is malformed.
 */
export function fileUriToPath(uri: string): string {
  if (!uri.startsWith(FILE_SCHEME)) throw new InvalidFileUriError();
  const encodedPath = uri.slice(FILE_SCHEME.length);
  if (!encodedPath.startsWith(SEPARATOR)) throw new InvalidFileUriError();
  return withoutTrailingSeparators(decodeURIComponent(encodedPath));
}

/**
 * Converts a plain absolute path back into a `file://` URI for expo-file-system. Each segment is
 * percent-encoded, so a `#`, `?` or `%` in a name stays part of the path.
 *
 * @throws {InvalidFileUriError} if `path` is not absolute.
 */
export function pathToFileUri(path: string): string {
  if (!path.startsWith(SEPARATOR)) throw new InvalidFileUriError();
  return FILE_SCHEME + path.split(SEPARATOR).map(encodeURIComponent).join(SEPARATOR);
}

/**
 * Characters a path handed to expo-sqlite must not contain. expo-sqlite 58 parses the directory
 * of `openDatabaseSync` and `openDatabaseAsync` as a URI on Android (`toUri().path`): `#` and `?`
 * cut the path there and `%` escapes are decoded, so a database could open somewhere other than
 * the folder named. Real document paths hold none of them.
 */
const CHARACTERS_EXPO_SQLITE_MISREADS = /[%#?]/;

/** True if `path` holds a character expo-sqlite could misread (`CHARACTERS_EXPO_SQLITE_MISREADS`). */
export function holdsCharacterExpoSqliteMisreads(path: string): boolean {
  return CHARACTERS_EXPO_SQLITE_MISREADS.test(path);
}

/** `name` inside `directory`, both plain paths. */
export function joinPath(directory: string, name: string): string {
  return `${directory}${SEPARATOR}${name}`;
}

/**
 * The folder that holds `path`, a plain absolute path to an entry.
 *
 * @throws {InvalidFileUriError} if `path` is not absolute or ends with a slash: a trailing slash
 *   is rejected rather than normalized, so no caller renames or deletes an entry it did not name.
 */
export function parentOf(path: string): string {
  return splitPath(path).parent;
}

/**
 * The last segment of `path`, a plain absolute path to an entry.
 *
 * @throws {InvalidFileUriError} like `parentOf`.
 */
export function nameOf(path: string): string {
  return splitPath(path).name;
}

function splitPath(path: string): { readonly parent: string; readonly name: string } {
  if (!path.startsWith(SEPARATOR) || path.endsWith(SEPARATOR)) throw new InvalidFileUriError();
  const index = path.lastIndexOf(SEPARATOR);
  return { parent: path.slice(0, index), name: path.slice(index + 1) };
}

/** The layout below `documentDirectory`, a plain absolute path. */
export function databaseLayout(documentDirectory: string): DatabaseLayout {
  const dataDirectory = joinPath(documentDirectory, DATA_FOLDER);
  return {
    documentDirectory,
    dataDirectory,
    databasePath: joinPath(dataDirectory, DATABASE_FILE),
    snapshotsDirectory: joinPath(documentDirectory, SNAPSHOTS_FOLDER),
  };
}

/**
 * The path of the copy before migrating from `fromVersion` to `toVersion` at `takenAt` (ms UTC):
 * `<snapshots>/pre-migration-<from>-<to>-<ms>.db` (ADR-0011, point 6).
 */
export function snapshotPath(
  snapshotsDirectory: string,
  range: SnapshotRange,
  takenAt: number,
): string {
  const name = `pre-migration-${range.fromVersion}-${range.toVersion}-${takenAt}.db`;
  return joinPath(snapshotsDirectory, name);
}

/**
 * The exact names `snapshotPath` builds: three decimal numbers without leading zeros or sign, at
 * most 16 digits each. Nothing else matches – no `.partial`, `-wal`, `-shm` or `-journal` file.
 */
const SNAPSHOT_NAME =
  /^pre-migration-(0|[1-9][0-9]{0,15})-(0|[1-9][0-9]{0,15})-(0|[1-9][0-9]{0,15})\.db$/;

/** What the name of a copy before migrating says (`pre-migration-<from>-<to>-<ms>.db`). */
export interface SnapshotName {
  readonly fromVersion: number;
  readonly toVersion: number;
  /** When the copy was taken, in ms UTC, as the clock said then. */
  readonly takenAt: number;
}

/**
 * Reads a name `snapshotPath` builds back into its versions and time, or null for any other name.
 * Strict on purpose: the retention deletes only files this accepts, so an unknown file, a
 * `.partial` leftover or an SQLite side file is never taken for a copy. Also null if a number is
 * not a safe integer or `fromVersion` is not below `toVersion`.
 */
export function parseSnapshotName(name: string): SnapshotName | null {
  const match = SNAPSHOT_NAME.exec(name);
  if (match === null) return null;
  // A missing group would give NaN, which the safe-integer check rejects.
  const fromVersion = Number(match[1]);
  const toVersion = Number(match[2]);
  const takenAt = Number(match[3]);
  if (![fromVersion, toVersion, takenAt].every(Number.isSafeInteger)) return null;
  if (fromVersion >= toVersion) return null;
  return { fromVersion, toVersion, takenAt };
}

/**
 * A string is not a local `file://` URI or absolute path. A wiring error (the platform handed out
 * an unexpected URI), not user input; `message` holds no path.
 */
export class InvalidFileUriError extends Error {
  override readonly name = 'InvalidFileUriError';
  readonly code = 'invalidFileUri';

  constructor() {
    super('expected a file:// URI or an absolute path');
  }
}

function withoutTrailingSeparators(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  return trimmed === '' ? SEPARATOR : trimmed;
}
