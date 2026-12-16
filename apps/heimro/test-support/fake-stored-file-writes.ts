/**
 * A fake `StoredFileWrites` for Jest, on top of the fake `FileStat` tree, so what it writes is
 * what the service's `lstat` and `realpath` see. Exclusive like the real one: an entry already at
 * the path (a link included) makes `createDirectory` throw and `writeNewFile` reject. Outside
 * `__tests__/`, because Jest runs every file there as a test file. Import it from tests only.
 */
import type { StoredFileWrites } from '../services/files/stored-files';
import type { FakeFileStat } from './fake-file-stat';

/** A `StoredFileWrites` whose writes tests read and steer. */
export interface FakeStoredFileWrites extends StoredFileWrites {
  /** The bytes written per absolute path, in the order written. */
  readonly written: ReadonlyMap<string, Uint8Array>;
  /** Every call so far, as `createDirectory <path>` or `writeNewFile <path>`, in order. */
  readonly calls: readonly string[];
  /** Makes the next `writeNewFile` reject with `error`, after writing `partialBytes` bytes. */
  failNextWrite(error: Error, partialBytes?: number): void;
  /** Makes the next `writeNewFile` write only `bytes` bytes and still resolve. */
  shortenNextWrite(bytes: number): void;
  /** Makes `createDirectory` throw `error` from now on. */
  failCreateDirectory(error: Error): void;
  /** Runs `hook` at the start of every `writeNewFile`, e.g. to record an order of events. */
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
      tree.addDirectory(path);
    },
    writeNewFile: async (path, bytes) => {
      calls.push(`writeNewFile ${path}`);
      for (const hook of hooks) hook(path);
      if (tree.lstat(path) !== null) throw new FakeEntryExistsError();
      const plan = plans.shift();
      if (plan?.kind === 'fail') {
        if (plan.partialBytes !== undefined) tree.addFile(path, plan.partialBytes);
        throw plan.error;
      }
      const size = plan?.kind === 'short' ? plan.bytes : bytes.length;
      tree.addFile(path, size);
      written.set(path, bytes.slice(0, size));
    },
  };
}
