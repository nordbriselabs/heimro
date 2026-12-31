/**
 * The parts of expo-file-system, expo-sqlite and our native modules that backups use, over a real
 * folder and real SQLite of Node, so a test can run the device wiring from end to end: real files,
 * a real `VACUUM INTO`, a real ZIP. Each `create…` function returns a module for `jest.mock`.
 * It proves the wiring, not the platform: links, `fsync`, timing and the statements expo-sqlite
 * leaves active need a check on a device.
 *
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests
 * only. The app's types leave Node out (`tsconfig.json`), so the few calls used are typed here.
 */
import { jest } from '@jest/globals';

interface NodeStats {
  readonly size: number;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

interface NodeFs {
  closeSync(fd: number): void;
  existsSync(path: string): boolean;
  fstatSync(fd: number): NodeStats;
  lstatSync(path: string, options: { throwIfNoEntry: false }): NodeStats | undefined;
  mkdirSync(path: string): void;
  mkdtempSync(prefix: string): string;
  openSync(path: string, flags: string): number;
  readFileSync(path: string): Uint8Array;
  readSync(
    fd: number,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): number;
  readdirSync(path: string): string[];
  realpathSync(path: string): string;
  renameSync(from: string, to: string): void;
  rmdirSync(path: string): void;
  rmSync(path: string, options: { recursive: true; force?: boolean }): void;
  statSync(path: string): NodeStats;
  symlinkSync(target: string, path: string): void;
  unlinkSync(path: string): void;
  writeSync(
    fd: number,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): number;
}

type SqlValue = string | number | null | Uint8Array;

interface NodeStatement {
  all(...params: SqlValue[]): unknown[];
  setReturnArrays(enabled: boolean): void;
}

interface NodeDatabase {
  prepare(source: string): NodeStatement;
  close(): void;
}

interface NodeSqlite {
  readonly DatabaseSync: new (
    path: string,
    options: { enableForeignKeyConstraints: boolean },
  ) => NodeDatabase;
}

const fs = jest.requireActual<NodeFs>('node:fs');
const { tmpdir } = jest.requireActual<{ tmpdir(): string }>('node:os');
const { execFileSync } = jest.requireActual<{
  execFileSync(file: string, args: readonly string[]): unknown;
}>('node:child_process');
const { DatabaseSync } = jest.requireActual<NodeSqlite>('node:sqlite');

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/'));
const pathOf = (uri: string): string =>
  decodeURIComponent(uri.replace('file://', '')).replace(/(.)\/$/, '$1');

/** One app container on disk; `documents` and `caches` are its two folders. */
export interface NodeContainer {
  readonly root: string;
  readonly documents: string;
  readonly caches: string;
  /** What `Paths.availableDiskSpace` returns. */
  freeBytes: number | null;
  /** Every path written, created, renamed to or deleted, in order. */
  readonly changes: string[];
  /** Folders whose iOS backup exclusion was set. */
  readonly excluded: string[];
  /**
   * Called before every change of a file or folder, every call of a native module of ours and,
   * for a database opened with this container, every open and close. A test that throws from it
   * makes that call fail without effect, for example from the moment the app "ended".
   */
  beforeCall: (call: string) => void;
  /**
   * Called with `open <name>` before a file is opened as a handle, and with `read <name>` and
   * `write <name>` before that handle reads or writes. A test that throws from it makes that call
   * fail. `size <name>` comes before the size of the handle is read, which is null if a test throws.
   */
  beforeHandleCall: (call: string) => void;
  /** The restart latch of `StoredFileStat`; a test frees it when the process ends. */
  latchHeld: boolean;
  /** The open connections of a database opened with this container; calling one closes it. */
  readonly connections: Set<() => void>;
  /** Every entry below the document directory, relative to it, sorted. */
  documentEntries(): string[];
  /** The same for the cache directory. */
  cacheEntries(): string[];
  /** Deletes the container. */
  remove(): void;
}

/** A new container in the temp folder, with an empty document and cache directory. */
export function createNodeContainer(): NodeContainer {
  const root = fs.realpathSync(fs.mkdtempSync(`${tmpdir()}/heimro-container-`));
  const documents = `${root}/Documents`;
  const caches = `${root}/Caches`;
  fs.mkdirSync(documents);
  fs.mkdirSync(caches);
  const below = (folder: string): string[] =>
    fs.readdirSync(folder).flatMap((name) => {
      const path = `${folder}/${name}`;
      const isFolder = fs.lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
      return isFolder ? [path, ...below(path)] : [path];
    });
  const relativeEntries = (folder: string): string[] =>
    below(folder)
      .map((path) => path.slice(folder.length + 1))
      .sort();
  return {
    root,
    documents,
    caches,
    freeBytes: 10_000_000_000,
    changes: [],
    excluded: [],
    beforeCall: () => undefined,
    beforeHandleCall: () => undefined,
    latchHeld: false,
    connections: new Set(),
    documentEntries: () => relativeEntries(documents),
    cacheEntries: () => relativeEntries(caches),
    remove: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

/** Deletes the file or folder at `path` with everything in it. */
export function removeTree(path: string): void {
  fs.rmSync(path, { recursive: true });
}

/** Creates a symbolic link at `path` to `target`. */
export function makeLink(path: string, target: string): void {
  fs.symlinkSync(target, path);
}

/** Creates a named pipe at `path`: an entry that is no file, folder or link. */
export function makePipe(path: string): void {
  // Node has no call for it.
  execFileSync('mkfifo', [path]);
}

/** Creates the folder `path` in a folder that exists. */
export function makeFolder(path: string): void {
  fs.mkdirSync(path);
}

/** Creates the file `path` with `bytes`. */
export function writeBytes(path: string, bytes: Uint8Array): void {
  const fd = fs.openSync(path, 'wx');
  fs.writeSync(fd, bytes, 0, bytes.length, 0);
  fs.closeSync(fd);
}

/** The bytes of the file at `path`. */
export function readBytesOf(path: string): Uint8Array {
  return Uint8Array.from(fs.readFileSync(path));
}

/** `deleteRecursively` of expo-file-system's `JavaFile.kt`, which empties the target of a link too. */
function deleteFollowingLinks(path: string): void {
  if (fs.existsSync(path) && fs.statSync(path).isDirectory()) {
    for (const name of fs.readdirSync(path)) deleteFollowingLinks(`${path}/${name}`);
  }
  if (fs.lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true) fs.rmdirSync(path);
  else fs.unlinkSync(path);
}

/** `expo-file-system` over `container`: `File`, `Directory`, `Paths` and `FileMode`. */
export function createNodeFileSystem(container: NodeContainer) {
  class Entry {
    path: string;
    constructor(...parts: (string | { readonly uri: string })[]) {
      const [first = '', ...names] = parts.map((part) =>
        typeof part === 'string' ? part : part.uri,
      );
      this.path = [pathOf(first), ...names].join('/');
    }
    get name(): string {
      return nameOf(this.path);
    }
    get uri(): string {
      return `file://${this.path}`;
    }
    rename(name: string): void {
      const target = `${parentOf(this.path)}/${name}`;
      container.beforeCall(`rename ${this.name} ${name}`);
      if (fs.existsSync(target)) throw new Error('fake: target exists');
      fs.renameSync(this.path, target);
      container.changes.push(target);
      this.path = target;
    }
  }
  class File extends Entry {
    get exists(): boolean {
      return fs.existsSync(this.path) && fs.statSync(this.path).isFile();
    }
    // Like expo-file-system's: 0 if there is no size to read.
    get size(): number {
      return this.exists ? fs.statSync(this.path).size : 0;
    }
    create(): void {
      container.beforeCall(`create ${this.name}`);
      fs.closeSync(fs.openSync(this.path, 'wx'));
      container.changes.push(this.path);
    }
    /** Like expo-file-system's on Android: a folder at the path goes with everything in it (#577). */
    delete(): void {
      container.beforeCall(`delete ${this.name}`);
      deleteFollowingLinks(this.path);
      container.changes.push(this.path);
    }
    /** Like expo-file-system's without `overwrite`: refuses an existing target. */
    async move(target: File): Promise<void> {
      container.beforeCall(`move ${this.name}`);
      if (fs.existsSync(target.path)) throw new Error('fake: target exists');
      fs.renameSync(this.path, target.path);
      container.changes.push(target.path);
      this.path = target.path;
    }
    async bytes(): Promise<Uint8Array> {
      return readBytesOf(this.path);
    }
    /** Writes `text`, plain ASCII, into the empty file. */
    writeSync(text: string): void {
      container.beforeCall(`write ${this.name}`);
      const fd = fs.openSync(this.path, 'r+');
      const bytes = Uint8Array.from(text, (char) => char.charCodeAt(0));
      fs.writeSync(fd, bytes, 0, bytes.length, 0);
      fs.closeSync(fd);
      container.changes.push(this.path);
    }
    textSync(): string {
      return String.fromCharCode(...fs.readFileSync(this.path));
    }
    open(mode: string) {
      const { name } = this;
      container.beforeHandleCall(`open ${name}`);
      const fd = fs.openSync(this.path, mode === 'r' ? 'r' : 'r+');
      const handle = {
        offset: 0,
        // Like expo-file-system's: null for every error.
        get size(): number | null {
          try {
            container.beforeHandleCall(`size ${name}`);
          } catch {
            return null;
          }
          return fs.fstatSync(fd).size;
        },
        readBytesSync(length: number): Uint8Array {
          const buffer = new Uint8Array(length);
          const read = length === 0 ? 0 : fs.readSync(fd, buffer, 0, length, handle.offset);
          handle.offset += read;
          return buffer.subarray(0, read);
        },
        readBytes: async (length: number): Promise<Uint8Array> => {
          container.beforeHandleCall(`read ${this.name}`);
          return handle.readBytesSync(length);
        },
        writeBytes: async (bytes: Uint8Array): Promise<void> => {
          container.beforeHandleCall(`write ${this.name}`);
          handle.offset += fs.writeSync(fd, bytes, 0, bytes.length, handle.offset);
        },
        close: () => fs.closeSync(fd),
      };
      return handle;
    }
  }
  class Directory extends Entry {
    list(): Entry[] {
      return fs.readdirSync(this.path).map((name) => new Entry(`file://${this.path}/${name}`));
    }
    create({ idempotent = false }: { readonly idempotent?: boolean } = {}): void {
      container.beforeCall(`create ${this.name}`);
      if (idempotent && fs.existsSync(this.path)) return;
      fs.mkdirSync(this.path);
      container.changes.push(this.path);
    }
    delete(): void {
      container.beforeCall(`delete ${this.name}`);
      fs.rmSync(this.path, { recursive: true });
      container.changes.push(this.path);
    }
  }
  const Paths = {
    document: {
      uri: `file://${container.documents}/`,
      list: () => new Directory(`file://${container.documents}`).list(),
    },
    cache: { uri: `file://${container.caches}/` },
    get availableDiskSpace(): number | null {
      return container.freeBytes;
    },
    info: (uri: string) => {
      const path = pathOf(uri);
      if (!fs.existsSync(path)) return { exists: false, isDirectory: null };
      return { exists: true, isDirectory: fs.statSync(path).isDirectory() };
    },
  };
  return { File, Directory, Paths, FileMode: { ReadOnly: 'r', WriteOnly: 'w' } };
}

/** `requireNativeModule` for `StoredFileStat` and `BackupExclusion` over `container`. */
export function createNodeNativeModules(container: NodeContainer) {
  const lstat = (path: string) => {
    const stats = fs.lstatSync(path, { throwIfNoEntry: false });
    if (stats === undefined) return null;
    if (stats.isFile()) return { type: 'file', size: stats.size, mtimeMs: 0 };
    if (stats.isDirectory()) return { type: 'directory' };
    return { type: stats.isSymbolicLink() ? 'symlink' : 'other' };
  };
  const modules: Readonly<Record<string, unknown>> = {
    StoredFileStat: {
      lstat: (path: string) => {
        container.beforeCall(`lstat ${nameOf(path)}`);
        return lstat(path);
      },
      realpath: (path: string) => {
        container.beforeCall(`realpath ${nameOf(path)}`);
        return fs.realpathSync(path);
      },
      list: (path: string) => {
        container.beforeCall(`list ${nameOf(path)}`);
        if (lstat(path)?.type !== 'directory') throw new Error('fake: ENOTDIR');
        return fs.readdirSync(path).map((name) => ({ name, type: lstat(`${path}/${name}`)?.type }));
      },
      unlink: (path: string) => {
        container.beforeCall(`unlink ${nameOf(path)}`);
        fs.unlinkSync(path);
        container.changes.push(path);
      },
      // `rmdir(2)`, as on iOS; Android refuses a link with a check of its own first.
      removeEmptyDirectory: (path: string) => {
        container.beforeCall(`delete ${nameOf(path)}`);
        fs.rmdirSync(path);
        container.changes.push(path);
      },
      createDirectory: (path: string) => {
        container.beforeCall(`create ${nameOf(path)}`);
        fs.mkdirSync(path);
        container.changes.push(path);
      },
      writeNewFile: async (path: string, bytes: Uint8Array) => {
        container.beforeCall(`write ${nameOf(path)}`);
        writeBytes(path, bytes);
        container.changes.push(path);
      },
      copyNewFile: async (from: string, to: string, expectedSize: number) => {
        container.beforeCall(`copy ${nameOf(from)} ${nameOf(to)}`);
        const source = lstat(from);
        if (source?.type !== 'file' || source.size !== expectedSize) {
          throw new Error('fake: refused');
        }
        writeBytes(to, readBytesOf(from));
        container.changes.push(to);
      },
      // Checks what the native code checks; Node's `fsync` would prove nothing here.
      syncToStorage: async (path: string, _topDirectory: string, expectedSize: number) => {
        container.beforeCall(`sync ${nameOf(path)}`);
        const entry = lstat(path);
        if (entry?.type !== 'file' || entry.size !== expectedSize) throw new Error('fake: refused');
      },
      acquireRestoreLatch: () => {
        container.beforeCall('acquire latch');
        const free = !container.latchHeld;
        container.latchHeld = true;
        return free;
      },
      releaseRestoreLatch: () => {
        container.beforeCall('release latch');
        container.latchHeld = false;
      },
    },
    BackupExclusion: {
      setExcludedFromBackup: (path: string, excluded: boolean) => {
        const index = container.excluded.indexOf(path);
        if (index !== -1) container.excluded.splice(index, 1);
        if (excluded) container.excluded.push(path);
      },
      isExcludedFromBackup: (path: string) => container.excluded.includes(path),
    },
  };
  return (name: string): unknown => {
    const found = modules[name];
    if (found === undefined) throw new Error(`fake: no native module ${name}`);
    return found;
  };
}

/**
 * An SQLite error as expo-sqlite throws it: one `code` for all, and the result code only in the
 * message (home-core's `driver-error.ts`).
 */
export function expoSqliteError(resultCode: number, text: string): Error {
  return Object.assign(new Error(`Error code ${resultCode}: ${text}`), {
    code: 'ERR_INTERNAL_SQLITE_ERROR',
  });
}

/**
 * Node's SQLite error, which has its result code in `errcode`, in expo's shape; others as is. No
 * `instanceof`: Node's errors are not of the `Error` class Jest gives its tests.
 */
function asExpoError(error: unknown): unknown {
  const { errcode, message } = error as { readonly errcode?: number; readonly message: string };
  return errcode === undefined ? error : expoSqliteError(errcode, message);
}

/**
 * `expo-sqlite` over Node's SQLite: the calls Drizzle's expo driver and our adapters make.
 *
 * @param container sees every open and close (`beforeCall`, `connections`), if a test needs that.
 */
export function createNodeSqlite(container?: Pick<NodeContainer, 'beforeCall' | 'connections'>) {
  const open = (name: string, directory: string | undefined) => {
    const path = directory === undefined ? name : `${directory}/${name}`;
    container?.beforeCall(`open ${name}`);
    // expo-sqlite starts with SQLite's default, foreign keys off; Node turns them on.
    const database = new DatabaseSync(path, { enableForeignKeyConstraints: false });
    let isOpen = true;
    const end = (): void => {
      database.close();
      isOpen = false;
      container?.connections.delete(end);
    };
    container?.connections.add(end);
    const close = (): void => {
      container?.beforeCall(`close ${name}`);
      end();
    };
    const rows = (source: string, params: SqlValue[], raw: boolean): unknown[] => {
      try {
        const statement = database.prepare(source);
        statement.setReturnArrays(raw);
        return statement.all(...params);
      } catch (error) {
        throw asExpoError(error);
      }
    };
    const execute = (source: string, params: SqlValue[], raw: boolean) => {
      const result = rows(source, params, raw);
      return {
        changes: 0,
        lastInsertRowId: 0,
        getAllSync: () => result,
        getFirstSync: () => result[0] ?? null,
      };
    };
    return {
      prepareSync: (source: string) => ({
        executeSync: (params: SqlValue[] = []) => execute(source, params, false),
        executeForRawResultSync: (params: SqlValue[] = []) => execute(source, params, true),
      }),
      runAsync: async (source: string) => void rows(source, [], false),
      getFirstAsync: async (source: string) => rows(source, [], false)[0] ?? null,
      getAllAsync: async (source: string) => rows(source, [], false),
      isInTransactionSync: () => {
        // Expo's native connection answers until it is closed.
        if (!isOpen) throw new Error('fake: access to a closed resource');
        return false;
      },
      interruptSync: () => undefined,
      closeSync: close,
      closeAsync: async () => close(),
    };
  };
  return {
    openDatabaseSync: (name: string, _options?: unknown, directory?: string) =>
      open(name, directory),
    openDatabaseAsync: async (name: string, _options?: unknown, directory?: string) =>
      open(name, directory),
  };
}
