/**
 * A fake `StoredFileWrites` for Jest, on top of the fake `FileStat` tree, so what it writes is
 * what the service's `lstat` and `realpath` see. Exclusive like the real one: an entry already at
 * the path (a link included) makes `createDirectory` throw and `writeNewFile` and `copyNewFile`
 * reject. `copyNewFile` also refuses a source that is a link, no regular file or of another size,
 * before it creates anything. Outside `__tests__/`, because Jest runs every file there as a test
 * file. Import it from tests only.
 */
import type { StoredFileWrites } from '../services/files/stored-files';
import type { FakeFileStat } from './fake-file-stat';

/** A `StoredFileWrites` whose writes tests read and steer. */
export interface FakeStoredFileWrites extends StoredFileWrites {
  /**
   * The bytes written per absolute path, in the order written. A copy is here only if its source
   * is: the tree knows no bytes of a file a test added itself, only its size and text.
   */
  readonly written: ReadonlyMap<string, Uint8Array>;
  /**
   * Every call so far, as `createDirectory <path>`, `writeNewFile <path>` or
   * `copyNewFile <source> <destination> <size>`, in order.
   */
  readonly calls: readonly string[];
  /**
   * Makes the next `writeNewFile` or `copyNewFile` that is not refused reject with `error`, after
   * writing `partialBytes` bytes.
   */
  failNextWrite(error: Error, partialBytes?: number): void;
  /** Makes the next `writeNewFile` or `copyNewFile` write only `bytes` bytes and still resolve. */
  shortenNextWrite(bytes: number): void;
  /** Makes `createDirectory` throw `error` from now on. */
  failCreateDirectory(error: Error): void;
  /**
   * Runs `hook` with the new file's path at the start of every `writeNewFile` and `copyNewFile`,
   * e.g. to record an order of events.
   */
  onWrite(hook: (path: string) => void): void;
}

/** The fake's own error for an entry already at the path. Holds no path. */
export class FakeEntryExistsError extends Error {
  override readonly name = 'FakeEntryExistsError';
  readonly errno = 'EEXIST';

  constructor() {
    super('fake stored file writes: EEXIST');
  }
}

/** The fake's own error for a source `copyNewFile` refuses, with the module's diagnostic. */
export class FakeSourceRefusedError extends Error {
  override readonly name = 'FakeSourceRefusedError';
  readonly diagnostic: 'ENOENT' | 'ELOOP' | 'NotRegularFile' | 'SizeMismatch';

  constructor(diagnostic: FakeSourceRefusedError['diagnostic']) {
    super(`fake stored file writes: ${diagnostic}`);
    this.diagnostic = diagnostic;
  }
}

type WritePlan =
  | { readonly kind: 'fail'; readonly error: Error; readonly partialBytes: number | undefined }
  | { readonly kind: 'short'; readonly bytes: number };

/** A fake that writes into `tree`. */
export function createFakeStoredFileWrites(tree: FakeFileStat): FakeStoredFileWrites {
  const written = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const plans: WritePlan[] = [];
  const hooks: ((path: string) => void)[] = [];
  let directoryFailure: Error | null = null;
  // Like the real calls, links in the parent folder are followed (a link above `data/`, such as
  // `/var` on iOS); only the last component is created as given. Throws if the parent is missing.
  const atRealParent = (path: string): string => {
    const index = path.lastIndexOf('/');
    const parent = index <= 0 ? '/' : path.slice(0, index);
    const realParent = tree.realpath(parent);
    return `${realParent === '/' ? '' : realParent}${path.slice(index)}`;
  };

  /** Throws for a source the module refuses, as its `open` and `fstat` do. */
  const checkSource = (path: string, expectedSize: number): void => {
    const source = tree.lstat(path);
    if (source === null) throw new FakeSourceRefusedError('ENOENT');
    if (source.type === 'symlink') throw new FakeSourceRefusedError('ELOOP');
    if (source.type !== 'file') throw new FakeSourceRefusedError('NotRegularFile');
    if (source.size !== expectedSize) throw new FakeSourceRefusedError('SizeMismatch');
  };

  return {
    written,
    calls,
    failNextWrite: (error, partialBytes) => {
      plans.push({ kind: 'fail', error, partialBytes });
    },
    shortenNextWrite: (bytes) => {
      plans.push({ kind: 'short', bytes });
    },
    failCreateDirectory: (error) => {
      directoryFailure = error;
    },
    onWrite: (hook) => {
      hooks.push(hook);
    },
    createDirectory: (path) => {
      calls.push(`createDirectory ${path}`);
      if (directoryFailure !== null) throw directoryFailure;
      if (tree.lstat(path) !== null) throw new FakeEntryExistsError();
      tree.addDirectory(atRealParent(path));
    },
    writeNewFile: async (path, bytes) => {
      calls.push(`writeNewFile ${path}`);
      for (const hook of hooks) hook(path);
      if (tree.lstat(path) !== null) throw new FakeEntryExistsError();
      const plan = plans.shift();
      if (plan?.kind === 'fail') {
        if (plan.partialBytes !== undefined) tree.addFile(atRealParent(path), plan.partialBytes);
        throw plan.error;
      }
      const size = plan?.kind === 'short' ? plan.bytes : bytes.length;
      tree.addFile(atRealParent(path), size);
      written.set(path, bytes.slice(0, size));
    },
    copyNewFile: async (sourcePath, destinationPath, expectedSize) => {
      calls.push(`copyNewFile ${sourcePath} ${destinationPath} ${expectedSize}`);
      for (const hook of hooks) hook(destinationPath);
      checkSource(sourcePath, expectedSize);
      if (tree.lstat(destinationPath) !== null) throw new FakeEntryExistsError();
      const plan = plans.shift();
      const destination = atRealParent(destinationPath);
      if (plan?.kind === 'fail') {
        if (plan.partialBytes !== undefined) tree.addFile(destination, plan.partialBytes);
        throw plan.error;
      }
      const size = plan?.kind === 'short' ? plan.bytes : expectedSize;
      const text = tree.textAt(tree.realpath(sourcePath));
      if (text === null) tree.addFile(destination, size);
      else tree.addTextFile(destination, text.slice(0, size));
      const bytes = written.get(sourcePath);
      if (bytes !== undefined) written.set(destinationPath, bytes.slice(0, size));
    },
  };
}
