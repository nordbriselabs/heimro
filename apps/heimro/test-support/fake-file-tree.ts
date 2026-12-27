/**
 * A fake `FileTree` for Jest (ADR-0026 point 5), on top of the fake `FileStat`, so what `unlink`
 * removes is what `lstat` and `realpath` see. `unlink` behaves like `unlink(2)`: it follows links in
 * every component but the last, removes a file, a link itself (never its target) or another entry,
 * and throws for a folder (`EISDIR`) and for a missing entry (`ENOENT`). `list` follows links the
 * same way and throws for anything but a folder (`ENOTDIR`), a link to one included.
 *
 * Tests can run a hook before every call, for example to swap a folder for a link between the
 * service's check and its delete. Outside `__tests__/`, because Jest runs every file there as a
 * test file. Import it from tests only.
 */
import { parentOf, nameOf } from '../services/database/paths';
import type { FileTree, ListedEntry } from '../services/files/file-stat';
import { createFakeFileStat, type FakeFileStat } from './fake-file-stat';

/** The errno names `unlink` and `list` of the fake throw. */
export type FakeUnlinkErrno = 'ENOENT' | 'EISDIR' | 'ENOTDIR';

/** What the fake's `unlink` and `list` throw. Carries the errno name, like the native code; no path. */
export class FakeUnlinkError extends Error {
  override readonly name = 'FakeUnlinkError';
  readonly errno: FakeUnlinkErrno;

  constructor(errno: FakeUnlinkErrno) {
    super(`fake file tree: ${errno}`);
    this.errno = errno;
  }
}

/** A `FileTree` call of the fake. */
export type FakeFileTreeOperation = 'lstat' | 'realpath' | 'list' | 'unlink';

/** A `FileTree` whose entries tests set up through `stat` and whose calls they steer and read. */
export interface FakeFileTree extends FileTree {
  /** The fake file system underneath, to add, remove and move entries. */
  readonly stat: FakeFileStat;
  /** Every `FileTree` call so far, as `<operation> <path>`, in order. */
  readonly calls: readonly string[];
  /** Every path `unlink` removed an entry at, in order. */
  readonly unlinked: readonly string[];
  /** Runs `hook` before every call, before the call looks at the tree. */
  onCall(hook: (operation: FakeFileTreeOperation, path: string) => void): void;
  /** Makes `unlink` on exactly `path` throw `error` from now on, without removing anything. */
  failUnlink(path: string, error: Error): void;
}

/** A fake file tree that holds only the root folder `/` until a test adds entries. */
export function createFakeFileTree(): FakeFileTree {
  const stat = createFakeFileStat();
  const calls: string[] = [];
  const unlinked: string[] = [];
  const hooks: ((operation: FakeFileTreeOperation, path: string) => void)[] = [];
  const unlinkFailures = new Map<string, Error>();

  const record = (operation: FakeFileTreeOperation, path: string): void => {
    calls.push(`${operation} ${path}`);
    for (const hook of hooks) hook(operation, path);
  };

  return {
    stat,
    calls,
    unlinked,
    onCall: (hook) => {
      hooks.push(hook);
    },
    failUnlink: (path, error) => {
      unlinkFailures.set(path, error);
    },
    lstat: (path) => {
      record('lstat', path);
      return stat.lstat(path);
    },
    realpath: (path) => {
      record('realpath', path);
      return stat.realpath(path);
    },
    list: (path): readonly ListedEntry[] => {
      record('list', path);
      const folder = stat.lstat(path);
      if (folder === null) throw new FakeUnlinkError('ENOENT');
      if (folder.type !== 'directory') throw new FakeUnlinkError('ENOTDIR');
      const realPath = stat.realpath(path);
      return stat
        .snapshot()
        .filter(([entry]) => entry !== '/' && parentOf(entry) === realPath)
        .map(([entry, { type }]) => ({ name: nameOf(entry), type }));
    },
    unlink: (path) => {
      record('unlink', path);
      const failure = unlinkFailures.get(path);
      if (failure !== undefined) throw failure;
      const entry = stat.lstat(path);
      if (entry === null) throw new FakeUnlinkError('ENOENT');
      if (entry.type === 'directory') throw new FakeUnlinkError('EISDIR');
      // The parent's links are followed, the last component's never: remove the stored entry.
      stat.remove(`${stat.realpath(parentOf(path))}/${nameOf(path)}`);
      unlinked.push(path);
    },
  };
}
