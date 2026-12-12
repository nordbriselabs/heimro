/**
 * An in-memory `PipelineFolderFiles` for Jest, for step 1a of the start cleanup run (ADR-0027 §8):
 * the entries live in a `FakeFileStat`, which models links, and the fake lists, deletes and
 * records over the same tree. The deletes refuse anything but what they name – `removeFile` only a
 * regular file by `lstat`, `removeEmptyDirectory` only a folder without entries – so a test sees
 * a wrong delete as an error instead of a silent loss. Outside `__tests__/`, because Jest runs
 * every file there as a test file. Import it from tests only.
 */
import type { PipelineFolderFiles } from '../services/photos/photo-pipeline-cleanup';
import { createFakeFileStat, type FakeFileStat } from './fake-file-stat';

/** A `PipelineFolderFiles` whose entries tests set up and whose calls they read. */
export interface FakePipelineFolderFiles extends PipelineFolderFiles {
  readonly stat: FakeFileStat;
  /** Adds a folder, with missing parent folders. */
  addDirectory(path: string): void;
  /** Adds a regular file, with missing parent folders. */
  addFile(path: string): void;
  /** Adds a symbolic link at `path` pointing to `target`. */
  addSymlink(path: string, target: string): void;
  /** Adds an entry of another type (a socket, a device). */
  addOther(path: string): void;
  /** Whether an entry is stored at exactly `path`, without following a link. */
  has(path: string): boolean;
  /** Every `list`, `removeFile` and `removeEmptyDirectory` call so far, in order. */
  readonly calls: string[];
}

const SEPARATOR = '/';

/** A fake whose cache directory is `cacheDirectory`, which exists as a folder. */
export function createFakePipelineFolderFiles(cacheDirectory: string): FakePipelineFolderFiles {
  const stat = createFakeFileStat();
  const stored = new Set<string>();
  const calls: string[] = [];
  const remember = (path: string): void => {
    for (let end = path.indexOf(SEPARATOR, 1); end !== -1; end = path.indexOf(SEPARATOR, end + 1)) {
      stored.add(path.slice(0, end));
    }
    stored.add(path);
  };
  const childrenOf = (path: string): string[] =>
    [...stored].filter(
      (entry) =>
        entry.startsWith(`${path}${SEPARATOR}`) &&
        !entry.slice(path.length + 1).includes(SEPARATOR),
    );
  const fake: FakePipelineFolderFiles = {
    stat,
    cacheDirectory,
    get fileStat() {
      return stat;
    },
    calls,
    addDirectory: (path) => {
      stat.addDirectory(path);
      remember(path);
    },
    addFile: (path) => {
      stat.addFile(path, 1);
      remember(path);
    },
    addSymlink: (path, target) => {
      stat.addSymlink(path, target);
      remember(path);
    },
    addOther: (path) => {
      stat.addOther(path);
      remember(path);
    },
    has: (path) => stored.has(path),
    list: (path) => {
      calls.push(`list ${path}`);
      return childrenOf(path).map((entry) => entry.slice(path.length + 1));
    },
    removeFile: (path) => {
      calls.push(`removeFile ${path}`);
      if (stat.lstat(path)?.type !== 'file') throw new Error('fake: not a regular file');
      stat.remove(path);
      stored.delete(path);
    },
    removeEmptyDirectory: (path) => {
      calls.push(`removeEmptyDirectory ${path}`);
      if (stat.lstat(path)?.type !== 'directory') throw new Error('fake: not a folder');
      if (childrenOf(path).length > 0) throw new Error('fake: folder not empty');
      stat.remove(path);
      stored.delete(path);
    },
  };
  fake.addDirectory(cacheDirectory);
  return fake;
}
