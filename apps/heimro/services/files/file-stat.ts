/**
 * The file facts port of the app (ADR-0015, section 1): `lstat` without following links and
 * `realpath`, over plain absolute paths. Adapters such as the backup's `BackupSnapshotFiles` (#152)
 * get it injected, so their tests run against a fake and never load the native module. The
 * implementation is the local Expo module `modules/stored-file-stat`.
 *
 * ADR-0026 point 5 ("Module change") adds `mtimeMs` on `file` entries and the functions `list` and
 * `unlink`. They sit in `FileTree`, which extends `FileStat`, so adapters that only read file facts
 * keep depending on the two functions they use.
 */

/** The type of an entry as `lstat` reports it; a symbolic link is never followed. */
export type EntryType = 'file' | 'directory' | 'symlink' | 'other';

/** What `lstat` reports about the entry at a path itself, never following a link. */
export type EntryStat =
  | {
      readonly type: 'file';
      /** Bytes, as `lstat` reports them. */
      readonly size: number;
      /**
       * The modification time in whole milliseconds since the epoch, as `lstat` reports it
       * (ADR-0026 point 5). The native module always sets it; it is optional so that a caller who
       * decides a deletion by it (ADR-0026 D5) has to treat a missing value as "cannot be read"
       * and keep the file.
       */
      readonly mtimeMs?: number;
    }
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

/** One entry of a folder as `list` reports it: its name and its `lstat` type. */
export interface ListedEntry {
  /** The entry's name inside the folder: never empty, `.` or `..`, never holds a `/`. */
  readonly name: string;
  readonly type: EntryType;
}

/**
 * `FileStat` plus the listing that throws on every error, for adapters that delete by what a
 * listing says: expo-file-system reports an unreadable folder as empty on Android (#333).
 */
export type ListingFileStat = FileStat & Pick<FileTree, 'list'>;

/**
 * `FileStat` plus listing a folder and deleting a single file (ADR-0026 point 5), for the purge's
 * file step and the orphan cleanup. Every error throws, and no error holds the path.
 */
export interface FileTree extends FileStat {
  /**
   * The entries of the folder at `path`, in no particular order, without `.` and `..`. Never
   * follows a link: not the folder itself (a link there throws), and not an entry (reported as
   * `symlink`). Throws on every error, ENOENT included.
   */
  list(path: string): readonly ListedEntry[];
  /**
   * Removes the single entry at `path` – a file, or a link itself, never its target. Never
   * removes a folder (that throws) and never recurses. Throws on every error, ENOENT included.
   */
  unlink(path: string): void;
}
