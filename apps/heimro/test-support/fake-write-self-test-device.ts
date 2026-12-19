/**
 * A fake device for the Jest tests of the `stored-file-stat` write self-test (ADR-0040 §5): the
 * Debug build's raw native `StoredFileStat` with its writing functions and the write self-test's
 * case functions, over a small in-memory file system with files, folders and links.
 *
 * - `createDirectory` and `writeNewFile` behave as ADR-0040 §2 decides: any entry at the path, a
 *   link included, fails with `EEXIST`, and nothing is followed. Tests switch on faults that a
 *   broken native side would have (writing through links, a wrong diagnostic, a path in the
 *   message, corrupt or short writes).
 * - Native errors look as Expo hands them to JS: code `ERR_FILE_STAT` and the diagnostic marker.
 * - `now` advances by `TICK_MS` on each call, so a duration is known.
 *
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests
 * only. Uses no Node types (`tsconfig.json` has `"types": []`).
 */
import type { SelfTestPlatform } from '../modules/stored-file-stat/self-test';
import type {
  WriteSelfTestFixture,
  WriteSelfTestNative,
} from '../modules/stored-file-stat/write-self-test';

/** The milliseconds `now` advances by on each call. */
export const TICK_MS = 7;

/** The bytes of every regular file of the cases. */
export const CASE_BYTES = new Uint8Array([10, 20, 30, 40, 50, 60, 70]);

type Entry =
  | { readonly kind: 'file'; bytes: Uint8Array }
  | { readonly kind: 'directory' }
  | { readonly kind: 'symlink'; readonly target: string };

/** The raw native module of a Debug build, with the reading functions the ports need. */
export interface FakeWriteNative extends WriteSelfTestNative {
  lstat(path: string): unknown;
  realpath(path: string): unknown;
  list(path: string): unknown;
  unlink(path: string): unknown;
}

/** The fake device. Tests set the mutable fields before the run. */
export interface FakeWriteSelfTestDevice {
  readonly platform: SelfTestPlatform;
  readonly cacheDirectory: string;
  readonly fixture: WriteSelfTestFixture;
  readonly native: FakeWriteNative;
  /** The case and write calls so far, as `create`, `remove`, `mkdir <path>`, `write <path>`. */
  readonly calls: readonly string[];
  /** What `createWriteSelfTestFixture` returns instead of `fixture`, if set. */
  fixtureResult: { readonly value: unknown } | null;
  /** If set, `createWriteSelfTestFixture` throws it (after creating nothing). */
  createError: { readonly thrown: unknown } | null;
  /** If set, `removeWriteSelfTestFixture` throws it (and removes nothing). */
  removeError: { readonly thrown: unknown } | null;
  /** If true, `removeWriteSelfTestFixture` returns but the cases stay. */
  keepScratch: boolean;
  /** Fault: `writeNewFile` writes through a link and over a file instead of refusing. */
  writeThroughExisting: boolean;
  /** Fault: `createDirectory` returns at an existing entry instead of throwing. */
  createOverExisting: boolean;
  /** Fault: the diagnostic of a refusal, instead of `EEXIST`. */
  refusalDiagnostic: string;
  /** Fault: native error messages name the path. */
  pathInErrors: boolean;
  /** Fault: native errors have another code than `ERR_FILE_STAT`. */
  foreignErrorCode: boolean;
  /** Fault: `writeNewFile` stores the bytes with the first one changed. */
  corruptWrites: boolean;
  /** Fault: `writeNewFile` stores one byte less. */
  shortWrites: boolean;
  /** Fault: `readFile` rejects. */
  readFails: boolean;
  /** Reads every byte of the regular file at `path`, following links, as expo-file-system does. */
  readFile(path: string): Promise<Uint8Array>;
  now(): number;
  /** The entry type at `path` (no link followed), or null. */
  typeAt(path: string): string | null;
}

/** The container folders of each platform. */
const CACHE_DIRECTORIES: Readonly<Record<SelfTestPlatform, string>> = {
  ios: '/private/var/mobile/Containers/Data/Application/0A1B2C3D/Library/Caches',
  android: '/data/user/0/app.wallory/cache',
};

const SCRATCH = 'stored-file-write-self-test';

/** Creates a fake device of `platform` with its cache folder and nothing else. */
export function createFakeWriteSelfTestDevice(platform: SelfTestPlatform): FakeWriteSelfTestDevice {
  const cacheDirectory = CACHE_DIRECTORIES[platform];
  const root = `${cacheDirectory}/${SCRATCH}`;
  const fixture: WriteSelfTestFixture = {
    root,
    file: `${root}/file.txt`,
    fileSize: CASE_BYTES.length,
    folder: `${root}/folder`,
    fileLink: `${root}/file-link`,
    linkTargetFile: `${root}/target.txt`,
    folderLink: `${root}/folder-link`,
    linkTargetFolder: `${root}/target-folder`,
    danglingLink: `${root}/dangling`,
    danglingTarget: `${root}/nowhere`,
    newFile: `${root}/new.bin`,
    newFolder: `${root}/new-folder`,
    largeFile: `${root}/large.bin`,
  };
  const entries = new Map<string, Entry>();
  const calls: string[] = [];
  let clock = 1_000;

  const folders = cacheDirectory.split('/').slice(1);
  folders.forEach((_segment, index) => {
    entries.set(`/${folders.slice(0, index + 1).join('/')}`, { kind: 'directory' });
  });

  const nativeError = (diagnostic: string, path: string): Error => {
    const named = device.pathInErrors ? ` ${path}` : '';
    const error = new Error(`file stat failed${named} [diagnostic: ${diagnostic}]`) as Error & {
      code: string;
    };
    error.code = device.foreignErrorCode ? 'ERR_OTHER' : 'ERR_FILE_STAT';
    return error;
  };

  const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/'));

  /** Follows links from `path` to the entry's own path. */
  const resolve = (path: string): string => {
    let current = path;
    for (let hops = 0; hops < 40; hops += 1) {
      const entry = entries.get(current);
      if (entry?.kind !== 'symlink') return current;
      current = entry.target;
    }
    throw nativeError('ELOOP', path);
  };

  const store = (path: string, bytes: Uint8Array): void => {
    let stored = bytes.slice();
    if (device.corruptWrites && stored.length > 0) stored[0] = (stored[0] ?? 0) ^ 0xff;
    if (device.shortWrites) stored = stored.slice(0, Math.max(0, stored.length - 1));
    entries.set(path, { kind: 'file', bytes: stored });
  };

  const native: FakeWriteNative = {
    lstat(path) {
      const entry = entries.get(path);
      if (entry === undefined) return null;
      return entry.kind === 'file'
        ? { type: 'file', size: entry.bytes.length, mtimeMs: 0 }
        : { type: entry.kind };
    },
    realpath(path) {
      return resolve(path);
    },
    list(path) {
      if (entries.get(path)?.kind !== 'directory') throw nativeError('ENOTDIR', path);
      return [...entries.entries()]
        .filter(([entryPath]) => parentOf(entryPath) === path)
        .map(([entryPath, entry]) => ({
          name: entryPath.slice(path.length + 1),
          type: entry.kind === 'file' ? 'file' : entry.kind,
        }));
    },
    unlink(path) {
      entries.delete(path);
      return null;
    },
    createDirectory(path) {
      calls.push(`mkdir ${path}`);
      if (entries.has(path)) {
        if (device.createOverExisting) return null;
        throw nativeError(device.refusalDiagnostic, path);
      }
      if (entries.get(parentOf(path))?.kind !== 'directory') throw nativeError('ENOENT', path);
      entries.set(path, { kind: 'directory' });
      return null;
    },
    writeNewFile(path, bytes) {
      calls.push(`write ${path}`);
      const existing = entries.get(path);
      if (existing !== undefined) {
        if (device.writeThroughExisting && existing.kind !== 'directory') {
          store(resolve(path), bytes);
          return Promise.resolve(null);
        }
        return Promise.reject(nativeError(device.refusalDiagnostic, path));
      }
      if (entries.get(parentOf(path))?.kind !== 'directory') {
        return Promise.reject(nativeError('ENOENT', path));
      }
      store(path, bytes);
      return Promise.resolve(null);
    },
    createWriteSelfTestFixture() {
      calls.push('create');
      if (device.createError !== null) throw device.createError.thrown;
      entries.set(root, { kind: 'directory' });
      entries.set(fixture.file, { kind: 'file', bytes: CASE_BYTES.slice() });
      entries.set(fixture.folder, { kind: 'directory' });
      entries.set(fixture.linkTargetFile, { kind: 'file', bytes: CASE_BYTES.slice() });
      entries.set(fixture.fileLink, { kind: 'symlink', target: fixture.linkTargetFile });
      entries.set(fixture.linkTargetFolder, { kind: 'directory' });
      entries.set(fixture.folderLink, { kind: 'symlink', target: fixture.linkTargetFolder });
      entries.set(fixture.danglingLink, { kind: 'symlink', target: fixture.danglingTarget });
      return device.fixtureResult === null ? { ...fixture } : device.fixtureResult.value;
    },
    removeWriteSelfTestFixture() {
      calls.push('remove');
      if (device.removeError !== null) throw device.removeError.thrown;
      if (device.keepScratch) return null;
      for (const path of [...entries.keys()]) {
        if (path === root || path.startsWith(`${root}/`)) entries.delete(path);
      }
      return null;
    },
  };

  const device: FakeWriteSelfTestDevice = {
    platform,
    cacheDirectory,
    fixture,
    native,
    calls,
    fixtureResult: null,
    createError: null,
    removeError: null,
    keepScratch: false,
    writeThroughExisting: false,
    createOverExisting: false,
    refusalDiagnostic: 'EEXIST',
    pathInErrors: false,
    foreignErrorCode: false,
    corruptWrites: false,
    shortWrites: false,
    readFails: false,
    readFile(path) {
      if (device.readFails) return Promise.reject(new Error(`cannot read ${path}`));
      const entry = entries.get(resolve(path));
      if (entry?.kind !== 'file') return Promise.reject(new Error(`no file at ${path}`));
      return Promise.resolve(entry.bytes.slice());
    },
    now() {
      clock += TICK_MS;
      return clock;
    },
    typeAt(path) {
      return entries.get(path)?.kind ?? null;
    },
  };
  return device;
}
