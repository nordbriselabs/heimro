/**
 * The link check shared by the restore's Expo adapters (`expo-restore-swap-files.ts`,
 * `expo-restored-database.ts`): an entry is acted on only if `lstat` shows a regular file or a
 * folder at the path itself and `realpath` shows it at exactly the path it is named by below
 * `realpath(<document>)` (ADR-0015). Unlike the leftover cleanup's check, `data/` is allowed: the
 * swap renames it and R12 opens `data/home.db`.
 *
 * `confirmBelowDocumentDirectory` and `namedRealPath` are the core both this check and the
 * leftover cleanup's (`expo-leftover-files.ts`) compare with; the cleanup adds its `data/` guard.
 */
import type { EntryStat, FileStat } from '../files/file-stat';
import { EntryMissingError, EntryTypeRefusedError, PathRedirectedError } from './entry-errors';

/** An entry the restore acts on: a regular file with its size, or a folder. */
export type NamedEntryStat =
  Extract<EntryStat, { readonly type: 'file' }> | { readonly type: 'directory' };

/** A folder carries no facts beyond its type, so one frozen value serves every call. */
const DIRECTORY: NamedEntryStat = Object.freeze({ type: 'directory' });

/** What `confirmNamedEntry` and `namedRealPath` check. */
export interface NamedEntryCheck {
  readonly fileStat: FileStat;
  /** The app's document directory, a plain absolute path without trailing `/`. */
  readonly documentDirectory: string;
  /** A plain absolute path below `documentDirectory`. */
  readonly path: string;
}

/**
 * Throws unless `path` lies below `documentDirectory`; it checks the names only, no file facts.
 *
 * @throws {PathRedirectedError} if `path` is not below `documentDirectory`.
 */
export function confirmBelowDocumentDirectory(documentDirectory: string, path: string): void {
  if (!path.startsWith(`${documentDirectory}/`)) throw new PathRedirectedError();
}

/**
 * The real path `path` must have if no link sits on the way below the document directory:
 * `path` re-rooted on `realpath(documentDirectory)`. Links at or above the document directory
 * (`/var` → `/private/var` on iOS) belong to the platform and are fine, so the document directory
 * gets no `lstat`: it is only the base of the comparison.
 *
 * @throws whatever `fileStat.realpath` throws.
 */
export function namedRealPath({ fileStat, documentDirectory, path }: NamedEntryCheck): string {
  return fileStat.realpath(documentDirectory) + path.slice(documentDirectory.length);
}

/**
 * The entry at `path`, confirmed to sit there without a link on the way.
 *
 * @throws {PathRedirectedError} if `path` is not below `documentDirectory`, or a link sits on the
 *   way to it.
 * @throws {EntryMissingError} if nothing sits at `path`.
 * @throws {EntryTypeRefusedError} for a link or another entry type at `path` itself.
 * @throws whatever `fileStat` throws; nothing is changed in any case.
 */
export function confirmNamedEntry(check: NamedEntryCheck): NamedEntryStat {
  const { fileStat, documentDirectory, path } = check;
  confirmBelowDocumentDirectory(documentDirectory, path);
  const entry = fileStat.lstat(path);
  if (entry === null) throw new EntryMissingError();
  if (entry.type === 'symlink' || entry.type === 'other') throw new EntryTypeRefusedError();
  const expected = namedRealPath(check);
  if (fileStat.realpath(path) !== expected) throw new PathRedirectedError();
  return entry.type === 'file' ? entry : DIRECTORY;
}
