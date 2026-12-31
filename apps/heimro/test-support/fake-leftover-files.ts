/**
 * An in-memory `LeftoverFiles` for Jest, so the leftover cleanup runs without expo-file-system.
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests
 * only.
 */
import { clearDirectoryEntries } from '../services/backup/clear-directory';
import { EntryTypeRefusedError } from '../services/backup/entry-errors';
import type { LeftoverFiles } from '../services/backup/leftover-cleanup';
import type { EntryKind } from '../services/database/data-folder';

/** The fake's document directory. */
export const FAKE_DOCUMENT_DIRECTORY = '/fake/Documents';

/** An operation of the fake that a test can make fail for one path. */
export type FakeLeftoverOperation = keyof Omit<LeftoverFiles, 'documentDirectory'>;

/** A `LeftoverFiles` whose entries tests can set up, inspect and make fail. */
export interface FakeLeftoverFiles extends LeftoverFiles {
  /** Adds a file at `path` with `bytes`; its parent folders are added too. */
  addFile(path: string, bytes?: Uint8Array): void;
  /** Adds a directory at `path`; its parent folders are added too. */
  addDirectory(path: string): void;
  /**
   * Adds a symbolic link at `path`; its parent folders are added too. Like the file adapter
   * (#175), `kind` and `removeFile` refuse it with `EntryTypeRefusedError`, `removeDirectory`
   * refuses a tree that holds it before deleting anything, and nothing ever follows it.
   */
  addLink(path: string): void;
  /** Makes `operation` on `path` throw from now on. */
  failOn(operation: FakeLeftoverOperation, path: string): void;
  /** Ends `failOn` for `operation` on `path`: a short read error is over. */
  recover(operation: FakeLeftoverOperation, path: string): void;
  /** Every entry below the document directory, relative to it, sorted. */
  entries(): readonly string[];
  /** The bytes of the file at `path`. */
  bytesOf(path: string): Uint8Array | undefined;
}

type Entry =
  | { readonly kind: 'directory' }
  | { readonly kind: 'file'; readonly bytes: Uint8Array }
  | { readonly kind: 'link' };

/** A fake file system holding only the document directory; it throws like the real one would. */
export function createFakeLeftoverFiles(): FakeLeftoverFiles {
  const tree = new Map<string, Entry>([[FAKE_DOCUMENT_DIRECTORY, { kind: 'directory' }]]);
  const failures = new Set<string>();
  const kind = (path: string): Entry['kind'] | 'missing' => tree.get(path)?.kind ?? 'missing';
  const check = (operation: FakeLeftoverOperation, path: string): void => {
    if (failures.has(`${operation}:${path}`)) throw new Error(`fake: ${operation} failed`);
  };
  const below = (path: string): string[] =>
    [...tree.keys()].filter((entry) => entry === path || entry.startsWith(`${path}/`));
  const addWithParents = (path: string, entry: Entry): void => {
    if (!path.startsWith(`${FAKE_DOCUMENT_DIRECTORY}/`)) throw new Error('fake: outside documents');
    const parent = parentOf(path);
    if (kind(parent) === 'missing') addWithParents(parent, { kind: 'directory' });
    tree.set(path, entry);
  };

  // Named, so `clearDirectory` acts through the same checks and failures as a test's own calls.
  const checkedKind = (path: string): EntryKind => {
    check('kind', path);
    const found = kind(path);
    if (found === 'link') throw new EntryTypeRefusedError();
    return found;
  };
  const list = (path: string): readonly string[] => {
    check('list', path);
    if (kind(path) !== 'directory') throw new Error('fake: not a directory');
    return [...tree.keys()].filter((entry) => parentOf(entry) === path).map(nameOf);
  };
  const removeFile = (path: string): void => {
    check('removeFile', path);
    if (kind(path) === 'link') throw new EntryTypeRefusedError();
    if (kind(path) !== 'file') throw new Error('fake: no regular file');
    tree.delete(path);
  };

  return {
    documentDirectory: FAKE_DOCUMENT_DIRECTORY,
    kind: checkedKind,
    list,
    size: (path) => {
      check('size', path);
      const entry = tree.get(path);
      if (entry?.kind !== 'file') throw new Error('fake: no regular file');
      return entry.bytes.length;
    },
    removeFile,
    removeDirectory: (path) => {
      check('removeDirectory', path);
      if (below(path).some((entry) => kind(entry) === 'link')) throw new EntryTypeRefusedError();
      if (kind(path) !== 'directory') throw new Error('fake: no directory');
      for (const entry of below(path)) tree.delete(entry);
    },
    clearDirectory: (path) => {
      check('clearDirectory', path);
      if (kind(path) === 'link') throw new EntryTypeRefusedError();
      if (kind(path) !== 'directory') throw new Error('fake: no directory');
      return clearDirectoryEntries({ kind: checkedKind, list, removeFile }, path);
    },
    rename: (from, to) => {
      check('rename', from);
      if (kind(from) === 'missing') throw new Error('fake: source missing');
      if (kind(to) !== 'missing') throw new Error('fake: target exists');
      if (parentOf(from) !== parentOf(to)) throw new Error('fake: across folders');
      for (const entry of below(from)) {
        const moved = tree.get(entry);
        tree.delete(entry);
        if (moved !== undefined) tree.set(to + entry.slice(from.length), moved);
      }
    },
    readEnd: (path, maxLength) => {
      check('readEnd', path);
      const entry = tree.get(path);
      if (entry?.kind !== 'file') throw new Error('fake: no regular file');
      const size = entry.bytes.length;
      return { size, tail: entry.bytes.slice(size - Math.min(size, maxLength)) };
    },
    readStart: (path, maxLength) => {
      check('readStart', path);
      const entry = tree.get(path);
      if (entry?.kind !== 'file') throw new Error('fake: no regular file');
      return { size: entry.bytes.length, start: entry.bytes.slice(0, maxLength) };
    },
    addFile: (path, bytes = new Uint8Array()) => addWithParents(path, { kind: 'file', bytes }),
    addDirectory: (path) => addWithParents(path, { kind: 'directory' }),
    addLink: (path) => addWithParents(path, { kind: 'link' }),
    failOn: (operation, path) => {
      failures.add(`${operation}:${path}`);
    },
    recover: (operation, path) => {
      failures.delete(`${operation}:${path}`);
    },
    entries: () =>
      [...tree.keys()]
        .filter((path) => path !== FAKE_DOCUMENT_DIRECTORY)
        .map((path) => path.slice(FAKE_DOCUMENT_DIRECTORY.length + 1))
        .sort(),
    bytesOf: (path) => {
      const entry = tree.get(path);
      return entry?.kind === 'file' ? entry.bytes : undefined;
    },
  };
}

function parentOf(path: string): string {
  return path.slice(0, path.lastIndexOf('/'));
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}
