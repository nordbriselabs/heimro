/**
 * An in-memory `FileStat` for Jest (ADR-0015 §6), so the backup adapters run without the native
 * module. It models folders, regular files, symbolic links (absolute or relative, dangling or
 * looping) and other entries, and resolves paths the POSIX way:
 *
 * - `lstat` follows links in every component but the last, and returns null only for `ENOENT`.
 * - A path below a file throws `ENOTDIR`; more than `MAX_LINK_HOPS` links throws `ELOOP`.
 * - `realpath` follows every link and throws on every error, `ENOENT` included.
 *
 * Tests can make a call on one path throw any error (`EACCES`, `EIO`, a race), which works as
 * root too, where `chmod` would not. Outside `__tests__/`, because Jest runs every file there as a
 * test file. Import it from tests only. Uses no Node types (`tsconfig.json` has `"types": []`).
 */
import type { EntryStat, FileStat } from '../services/files/file-stat';

/** The errno names the fake throws itself. */
export type FakeErrno = 'ENOENT' | 'ENOTDIR' | 'ELOOP';

/** Linux's limit of symbolic links followed while resolving one path (`MAXSYMLINKS`). */
export const MAX_LINK_HOPS = 40;

/** What the fake throws for its own POSIX errors. Carries the errno name, like the native code. */
export class FakeFileStatError extends Error {
  override readonly name = 'FakeFileStatError';
  readonly errno: FakeErrno;

  constructor(errno: FakeErrno) {
    super(`fake file stat: ${errno}`);
    this.errno = errno;
  }
}

/** A `FileStat` call of the fake. */
export type FakeFileStatOperation = keyof FileStat;

/** A `FileStat` whose entries tests set up, whose calls they read and that they make fail. */
export interface FakeFileStat extends FileStat {
  /** Adds a folder at `path`; missing parent folders are added too. */
  addDirectory(path: string): void;
  /**
   * Adds a regular file of `size` bytes at `path`; missing parent folders are added too. `lstat`
   * reports an `mtimeMs` only if one is given.
   */
  addFile(path: string, size: number, mtimeMs?: number): void;
  /**
   * Adds a regular file that holds `text`, one byte per character, or replaces the one at `path`.
   * The text belongs to the entry: `move`, `remove`, `snapshot` and `restore` carry it.
   */
  addTextFile(path: string, text: string): void;
  /** The text of the file stored at exactly `path`; null if none was given, or it is no file. */
  textAt(path: string): string | null;
  /** Replaces the tag of the file or folder stored at exactly `path`; it moves with the entry. */
  setTag(path: string, tag: FakeEntryTag): void;
  /** The tag of the entry stored at exactly `path`; empty if it has none, or nothing is there. */
  tagAt(path: string): FakeEntryTag;
  /** Adds a symbolic link at `path` pointing to `target` (absolute, or relative to its folder). */
  addSymlink(path: string, target: string): void;
  /** Adds an entry of another type (a socket, a device) at `path`. */
  addOther(path: string): void;
  /**
   * Removes the entry stored at exactly `path` and everything below it, without resolving links:
   * `path` is a path as added, never one through a link.
   *
   * @throws {FakeFileStatError} `ENOENT` if nothing is stored at `path`.
   */
  remove(path: string): void;
  /**
   * Moves the entry stored at exactly `from`, and everything below it, to `to`, without resolving
   * links (paths as added). Like `rename(2)` within one folder tree; no check of `to`'s parent.
   *
   * @throws {FakeFileStatError} `ENOENT` if nothing is stored at `from`.
   */
  move(from: string, to: string): void;
  /** Every entry stored, for `restore`; plain data that never changes. */
  snapshot(): FakeFileStatSnapshot;
  /** Replaces every entry by those of `snapshot`. */
  restore(snapshot: FakeFileStatSnapshot): void;
  /** Makes `operation` on exactly `path` throw `error` from now on, before resolving anything. */
  failOn(operation: FakeFileStatOperation, path: string, error: Error): void;
  /** Every call so far, as `lstat <path>` or `realpath <path>`, in order. */
  readonly calls: readonly string[];
}

/** What a test knows about an entry and no call of `FileStat` shows. */
export interface FakeEntryTag {
  /** Which entry it is, whatever its name is now. */
  readonly id?: string;
  /** The number of a restore in the header of this database file (ADR-0055 §1). */
  readonly restoreNumber?: number;
  /** True for a folder the app has used as its data: no code may ever delete it (ADR-0055 §4). */
  readonly used?: true;
}

type Entry =
  | { readonly type: 'directory'; readonly tag?: FakeEntryTag }
  | {
      readonly type: 'file';
      readonly size: number;
      readonly mtimeMs?: number;
      readonly text?: string;
      readonly tag?: FakeEntryTag;
    }
  | { readonly type: 'symlink'; readonly target: string }
  | { readonly type: 'other' };

/** The entries of a fake by path, sorted, so equal trees give equal snapshots. */
export type FakeFileStatSnapshot = readonly (readonly [string, Entry])[];

const SEPARATOR = '/';
const ROOT = '/';

/** A fake file system that holds only the root folder `/` until a test adds entries. */
export function createFakeFileStat(): FakeFileStat {
  const tree = new Map<string, Entry>([[ROOT, { type: 'directory' }]]);
  const failures = new Map<string, Error>();
  const calls: string[] = [];

  const add = (path: string, entry: Entry): void => {
    const parent = parentOf(requireAbsolute(path));
    if (!tree.has(parent)) add(parent, { type: 'directory' });
    tree.set(path, entry);
  };
  const tagAt = (path: string): FakeEntryTag => {
    const entry = tree.get(path);
    return entry?.type === 'file' || entry?.type === 'directory' ? (entry.tag ?? {}) : {};
  };
  /** Adds a file, or writes the one at `path` anew: it is the same entry then. */
  const addFile = (
    path: string,
    content: { readonly size: number; readonly mtimeMs?: number; readonly text?: string },
  ) => {
    const isSame = tree.get(path)?.type === 'file' && Object.keys(tagAt(path)).length > 0;
    add(path, { type: 'file', ...content, ...(isSame ? { tag: tagAt(path) } : {}) });
  };
  const record = (operation: FakeFileStatOperation, path: string): void => {
    calls.push(`${operation} ${path}`);
    const failure = failures.get(`${operation} ${path}`);
    if (failure !== undefined) throw failure;
    requireAbsolute(path);
  };

  return {
    addDirectory: (path) => add(path, { type: 'directory' }),
    addFile: (path, size, mtimeMs) => addFile(path, { size, ...timeOf({ mtimeMs }) }),
    addTextFile: (path, text) => addFile(path, { size: text.length, text }),
    setTag: (path, tag) => {
      const entry = tree.get(path);
      if (entry?.type !== 'file' && entry?.type !== 'directory') {
        throw new FakeFileStatError('ENOENT');
      }
      tree.set(path, { ...entry, tag });
    },
    tagAt,
    textAt: (path) => {
      const entry = tree.get(path);
      return entry?.type === 'file' ? (entry.text ?? null) : null;
    },
    addSymlink: (path, target) => add(path, { type: 'symlink', target }),
    addOther: (path) => add(path, { type: 'other' }),
    remove: (path) => {
      for (const stored of storedBelow(tree, path)) tree.delete(stored);
    },
    move: (from, to) => {
      for (const stored of storedBelow(tree, from)) {
        const entry = tree.get(stored);
        tree.delete(stored);
        if (entry !== undefined) tree.set(to + stored.slice(from.length), entry);
      }
    },
    snapshot: () => [...tree].sort(([one], [other]) => (one < other ? -1 : 1)),
    restore: (snapshot) => {
      tree.clear();
      for (const [path, entry] of snapshot) tree.set(path, entry);
    },
    failOn: (operation, path, error) => {
      failures.set(`${operation} ${path}`, error);
    },
    calls,
    lstat: (path) => {
      record('lstat', path);
      const resolved = resolve(tree, path, { followLast: false });
      return resolved === null ? null : toEntryStat(resolved.entry);
    },
    realpath: (path) => {
      record('realpath', path);
      const resolved = resolve(tree, path, { followLast: true });
      if (resolved === null) throw new FakeFileStatError('ENOENT');
      return resolved.path;
    },
  };
}

/**
 * The stored paths at `path` and below it, `path` first.
 *
 * @throws {FakeFileStatError} `ENOENT` if nothing is stored at `path`, or `path` is the root,
 *   which the fake always keeps.
 */
function storedBelow(tree: ReadonlyMap<string, Entry>, path: string): string[] {
  if (path === ROOT || !tree.has(path)) throw new FakeFileStatError('ENOENT');
  return [...tree.keys()].filter((stored) => stored === path || stored.startsWith(`${path}/`));
}

/** An entry found at its resolved, link-free path. */
interface Resolved {
  readonly path: string;
  readonly entry: Entry;
}

/** Resolution state shared by nested link targets, so the hop limit counts every link. */
interface Walk {
  hops: number;
}

/**
 * Resolves `path` component by component, following links in every component but the last, and
 * in the last too if `followLast`. Returns null for `ENOENT`.
 *
 * @throws {FakeFileStatError} `ENOTDIR` below a non-folder, `ELOOP` past `MAX_LINK_HOPS` links.
 */
function resolve(
  tree: ReadonlyMap<string, Entry>,
  path: string,
  options: { readonly followLast: boolean },
  walk: Walk = { hops: 0 },
): Resolved | null {
  const segments = segmentsOf(path);
  let current: Resolved = { path: ROOT, entry: { type: 'directory' } };
  for (const [index, segment] of segments.entries()) {
    if (current.entry.type !== 'directory') throw new FakeFileStatError('ENOTDIR');
    const isLast = index === segments.length - 1;
    const next = stepInto(current.path, segment);
    const entry = tree.get(next);
    if (entry === undefined) return null;
    if (entry.type !== 'symlink' || (isLast && !options.followLast)) {
      current = { path: next, entry };
      continue;
    }
    walk.hops += 1;
    if (walk.hops > MAX_LINK_HOPS) throw new FakeFileStatError('ELOOP');
    const target = entry.target.startsWith(SEPARATOR)
      ? entry.target
      : `${current.path === ROOT ? '' : current.path}${SEPARATOR}${entry.target}`;
    const followed = resolve(tree, target, { followLast: true }, walk);
    if (followed === null) return null;
    current = followed;
  }
  return current;
}

/** The path of `segment` inside the resolved folder `folder`; `..` and `.` handled the POSIX way. */
function stepInto(folder: string, segment: string): string {
  if (segment === '.') return folder;
  if (segment === '..') return parentOf(folder);
  return folder === ROOT ? `${ROOT}${segment}` : `${folder}${SEPARATOR}${segment}`;
}

/** The non-empty segments of an absolute path. */
function segmentsOf(path: string): string[] {
  return path.split(SEPARATOR).filter((segment) => segment !== '');
}

function parentOf(path: string): string {
  const index = path.lastIndexOf(SEPARATOR);
  return index <= 0 ? ROOT : path.slice(0, index);
}

function requireAbsolute(path: string): string {
  if (!path.startsWith(SEPARATOR)) throw new Error('fake file stat: path is not absolute');
  return path;
}

/** `mtimeMs` alone, or nothing if there is none. */
function timeOf({ mtimeMs }: { readonly mtimeMs?: number | undefined }): {
  readonly mtimeMs?: number;
} {
  return mtimeMs === undefined ? {} : { mtimeMs };
}

function toEntryStat(entry: Entry): EntryStat {
  switch (entry.type) {
    case 'file':
      return { type: 'file', size: entry.size, ...timeOf(entry) };
    case 'directory':
    case 'symlink':
    case 'other':
      return { type: entry.type };
  }
}
