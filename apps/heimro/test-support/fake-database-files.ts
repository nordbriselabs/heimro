/**
 * An in-memory `DatabaseFiles` for Jest, so the database start runs without expo-file-system.
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests
 * only.
 */
import type { DatabaseFiles, EntryKind } from '../services/database/data-folder';

/** The fake's document directory. */
export const FAKE_DOCUMENT_DIRECTORY = '/fake/Documents';

/** A `DatabaseFiles` whose entries tests can set up and inspect. */
export interface FakeDatabaseFiles extends DatabaseFiles {
  /**
   * Adds a file of `size` bytes (default 1) at `path`, a plain absolute path; its parent folders are
   * added too.
   */
  addFile(path: string, size?: number): void;
  /** Adds a directory at `path`; its parent folders are added too. */
  addDirectory(path: string): void;
  /** Every entry below the document directory, relative to it, sorted. */
  entries(): readonly string[];
}

/**
 * A fake file system holding only the document directory. Every operation throws like the real
 * one would: a missing parent, an existing target, a directory given to `remove`.
 */
export function createFakeDatabaseFiles(): FakeDatabaseFiles {
  const tree = new Map<string, Exclude<EntryKind, 'missing'>>([
    [FAKE_DOCUMENT_DIRECTORY, 'directory'],
  ]);
  const sizes = new Map<string, number>();
  const kind = (path: string): EntryKind => tree.get(path) ?? 'missing';
  const requireParent = (path: string): void => {
    if (kind(parentOf(path)) !== 'directory') throw new Error('fake: parent missing');
  };
  const addWithParents = (path: string, entryKind: 'file' | 'directory'): void => {
    if (!path.startsWith(`${FAKE_DOCUMENT_DIRECTORY}/`)) throw new Error('fake: outside documents');
    const parent = parentOf(path);
    if (kind(parent) === 'missing') addWithParents(parent, 'directory');
    tree.set(path, entryKind);
  };

  return {
    documentDirectory: FAKE_DOCUMENT_DIRECTORY,
    kind,
    exists: (path) => kind(path) !== 'missing',
    list: (path) => {
      if (kind(path) !== 'directory') throw new Error('fake: not a directory');
      return [...tree.keys()].filter((entry) => parentOf(entry) === path).map(nameOf);
    },
    size: (path) => {
      const size = kind(path) === 'file' ? sizes.get(path) : undefined;
      if (size === undefined) throw new Error('fake: no regular file');
      return size;
    },
    createDirectory: (path) => {
      requireParent(path);
      if (kind(path) !== 'missing') throw new Error('fake: exists');
      tree.set(path, 'directory');
    },
    rename: (from, to) => {
      if (kind(from) !== 'file') throw new Error('fake: source is no file');
      if (kind(to) !== 'missing') throw new Error('fake: target exists');
      requireParent(to);
      tree.delete(from);
      tree.set(to, 'file');
      sizes.set(to, sizes.get(from) ?? 1);
    },
    remove: (path) => {
      if (kind(path) !== 'file') throw new Error('fake: no regular file');
      tree.delete(path);
    },
    addFile: (path, size = 1) => {
      addWithParents(path, 'file');
      sizes.set(path, size);
    },
    addDirectory: (path) => addWithParents(path, 'directory'),
    entries: () =>
      [...tree.keys()]
        .filter((path) => path !== FAKE_DOCUMENT_DIRECTORY)
        .map((path) => path.slice(FAKE_DOCUMENT_DIRECTORY.length + 1))
        .sort(),
  };
}

function parentOf(path: string): string {
  return path.slice(0, path.lastIndexOf('/'));
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}
