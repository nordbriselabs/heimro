/**
 * The file facts port of the app (ADR-0015, section 1): `lstat` without following links and
 * `realpath`, over plain absolute paths. Adapters such as the backup's `BackupSnapshotFiles` (#152)
 * get it injected, so their tests run against a fake and never load the native module. The
 * implementation is the local Expo module `modules/stored-file-stat`.
 */

/** What `lstat` reports about the entry at a path itself, never following a link. */
export type EntryStat =
  | { readonly type: 'file'; readonly size: number } // bytes, as lstat reports them
  | { readonly type: 'directory' | 'symlink' | 'other' };

/**
 * File facts the backup decides on. Every error except "no entry" throws, so an unreadable file
 * never looks missing (ADR-0015, section 3). No error holds the path.
 */
export interface FileStat {
  /** The entry at `path` itself, never following a link. null only if there is no entry. */
  lstat(path: string): EntryStat | null;
  /** The canonical absolute path, every link resolved. Throws on every error, ENOENT included. */
  realpath(path: string): string;
}
