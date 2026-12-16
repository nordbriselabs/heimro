/**
 * A fake device for the Jest tests of the `stored-file-stat` self-test (#205): the Debug build's
 * raw native `StoredFileStat` with its self-test functions and `syncToStorage`, over the POSIX fake of
 * `fake-file-stat.ts`, and the folders of an iOS or Android app container.
 *
 * - The cases exist only between `createSelfTestFixture` and `removeSelfTestFixture`.
 * - Native errors look as Expo hands them to JS: code `ERR_FILE_STAT` and the diagnostic marker,
 *   with the errno name on iOS and the exception class name on Android.
 * - Tests change single answers (`override`), make the self-test functions fail, keep the scratch
 *   folder after removal, or let the mode-`000` file open.
 *
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests
 * only. Uses no Node types (`tsconfig.json` has `"types": []`).
 */
import type {
  SelfTestFixture,
  SelfTestNative,
  SelfTestPlatform,
} from '../modules/stored-file-stat/self-test';
import type { EntryStat } from '../services/files/file-stat';
import { createFakeFileStat, FakeFileStatError, type FakeErrno } from './fake-file-stat';

/** The size of every regular file of the cases. */
export const FAKE_FILE_SIZE = 27;

/** A native answer a test puts in place of the fake file system's. */
export type FakeNativeAnswer = { readonly returns: unknown } | { readonly throws: unknown };

/** The size of the 3 MB file of the `syncToStorage` cases. */
export const FAKE_LARGE_FILE_SIZE = 3 * 1024 * 1024;

/**
 * A raw native function of the ports. An answer for `syncToStorage` is keyed by its `filePath`;
 * `returns` resolves with the value, `throws` rejects with it.
 */
export type FakeNativeOperation = 'lstat' | 'realpath' | 'syncToStorage';

/** The fake device. Tests set the mutable fields before the run. */
export interface FakeSelfTestDevice {
  readonly platform: SelfTestPlatform;
  readonly cacheDirectory: string;
  readonly documentDirectory: string;
  readonly dataDirectory: string;
  /** The cases `createSelfTestFixture` creates and, by default, returns. */
  readonly fixture: SelfTestFixture;
  readonly native: SelfTestNative;
  /**
   * The native calls so far, as `create`, `remove`, `lstat <path>`, `realpath <path>` or
   * `syncToStorage <filePath> <topDirectory> <expectedSize>`.
   */
  readonly calls: readonly string[];
  /** What `createSelfTestFixture` returns instead of `fixture`, if set. */
  fixtureResult: { readonly value: unknown } | null;
  /** If set, `createSelfTestFixture` throws it (after creating nothing). */
  createError: { readonly thrown: unknown } | null;
  /** If set, `removeSelfTestFixture` throws it (and removes nothing). */
  removeError: { readonly thrown: unknown } | null;
  /** If true, `removeSelfTestFixture` returns but the cases stay. */
  keepScratch: boolean;
  /** If true, the mode-`000` file opens for reading. */
  unreadableOpens: boolean;
  /** Makes the native `operation` on exactly `path` give `answer`. */
  override(operation: FakeNativeOperation, path: string, answer: FakeNativeAnswer): void;
  /** Opens a file for reading as B6 does; throws for the mode-`000` file and missing paths. */
  openForReading(path: string): void;
}

/** The container folders of each platform, with the link the platform puts above them. */
const LAYOUTS: Readonly<
  Record<
    SelfTestPlatform,
    {
      readonly link: { readonly path: string; readonly target: string };
      readonly document: string;
      readonly cache: string;
    }
  >
> = {
  ios: {
    link: { path: '/var', target: '/private/var' },
    document: '/var/mobile/Containers/Data/Application/A1B2/Documents',
    cache: '/var/mobile/Containers/Data/Application/A1B2/Library/Caches',
  },
  android: {
    link: { path: '/data/user/0', target: '/data/data' },
    document: '/data/user/0/de.nordbriselabs.wallory/files',
    cache: '/data/user/0/de.nordbriselabs.wallory/cache',
  },
};

/** The diagnostic Android's native code gives for an errno (ADR-0015 §3); iOS gives the errno. */
const ANDROID_DIAGNOSTICS: Readonly<Record<FakeErrno | 'EACCES', string>> = {
  ENOENT: 'NoSuchFileException',
  ENOTDIR: 'FileSystemException',
  ELOOP: 'FileSystemException',
  EACCES: 'AccessDeniedException',
};

/** A native error as Expo hands it to JS, carrying `diagnostic` in its marker. */
export function fakeNativeError(diagnostic: string): Error {
  const error = new Error(
    `Calling the native function has failed\n→ Caused by: file stat failed [diagnostic: ${diagnostic}]`,
  ) as Error & { code: string };
  error.code = 'ERR_FILE_STAT';
  return error;
}

/** A fake device of `platform` whose self-test passes every check until a test changes it. */
export function createFakeSelfTestDevice(platform: SelfTestPlatform): FakeSelfTestDevice {
  const layout = LAYOUTS[platform];
  const files = createFakeFileStat();
  const calls: string[] = [];
  const overrides = new Map<string, FakeNativeAnswer>();
  const diagnosticOf = (errno: FakeErrno | 'EACCES'): string =>
    platform === 'ios' ? errno : ANDROID_DIAGNOSTICS[errno];

  // Entries are added at their canonical path, below the link's target; the paths the device
  // reports, and the fixture's, start with the link, as on a real device.
  const canonical = (path: string): string =>
    layout.link.target + path.slice(layout.link.path.length);
  files.addSymlink(layout.link.path, layout.link.target);
  const dataDirectory = `${layout.document}/data`;
  files.addDirectory(canonical(dataDirectory));
  files.addDirectory(canonical(layout.cache));

  const root = `${layout.cache}/stored-file-stat-self-test`;
  const fixture: SelfTestFixture = {
    root,
    file: `${root}/folder/file.txt`,
    fileSize: FAKE_FILE_SIZE,
    folder: `${root}/folder`,
    link: `${root}/link`,
    danglingLink: `${root}/dangling`,
    loop: `${root}/loop-a`,
    missing: `${root}/missing`,
    unsearchableEntry: `${root}/locked/entry.txt`,
    unreadableFile: `${root}/unreadable.txt`,
    unreadableFileSize: FAKE_FILE_SIZE,
    folderLink: `${root}/folder-link`,
    fileBelowFolderLink: `${root}/folder-link/file.txt`,
    largeFile: `${root}/large.bin`,
    largeFileSize: FAKE_LARGE_FILE_SIZE,
  };
  files.addFile(canonical(fixture.file), FAKE_FILE_SIZE);
  files.addSymlink(canonical(fixture.link), fixture.file);
  files.addSymlink(canonical(fixture.danglingLink), `${root}/nowhere`);
  files.addSymlink(canonical(fixture.loop), `${root}/loop-b`);
  files.addSymlink(canonical(`${root}/loop-b`), fixture.loop);
  files.addFile(canonical(fixture.unsearchableEntry), FAKE_FILE_SIZE);
  files.failOn('lstat', fixture.unsearchableEntry, fakeNativeError(diagnosticOf('EACCES')));
  files.failOn('realpath', fixture.unsearchableEntry, fakeNativeError(diagnosticOf('EACCES')));
  files.addFile(canonical(fixture.unreadableFile), FAKE_FILE_SIZE);
  files.addSymlink(canonical(fixture.folderLink), fixture.folder);
  files.addFile(canonical(fixture.largeFile), FAKE_LARGE_FILE_SIZE);

  let casesExist = false;
  const isCase = (path: string): boolean => path === root || path.startsWith(`${root}/`);

  /**
   * What the native `syncToStorage` does, over the fake file system: the file is opened without
   * following its last component (`ELOOP` for a link), must be a regular file of `expectedSize`,
   * and every folder from its parent up to `topDirectory` is opened the same way. Resolves with
   * `undefined` on iOS and `null` on Android, as Expo does for a function without result.
   */
  const syncSteps = (filePath: string, topDirectory: string, expectedSize: number): unknown => {
    if (isCase(filePath) && !casesExist) throw fakeNativeError('ENOENT');
    if (!filePath.startsWith(`${topDirectory}/`)) throw fakeNativeError('OutsideTopDirectory');
    const opened = (path: string): EntryStat => {
      let entry: EntryStat | null;
      try {
        entry = files.lstat(path);
      } catch (error: unknown) {
        if (error instanceof FakeFileStatError) throw fakeNativeError(error.errno);
        throw error;
      }
      if (entry === null) throw fakeNativeError('ENOENT');
      if (entry.type === 'symlink') throw fakeNativeError('ELOOP');
      return entry;
    };
    const file = opened(filePath);
    if (file.type !== 'file') throw fakeNativeError('NotRegularFile');
    if (file.size !== expectedSize) throw fakeNativeError('SizeMismatch');
    let folder = filePath;
    while (folder !== topDirectory) {
      folder = folder.slice(0, folder.lastIndexOf('/'));
      if (opened(folder).type !== 'directory') throw fakeNativeError('NotDirectory');
    }
    return platform === 'ios' ? undefined : null;
  };
  const syncToStorage = (
    filePath: string,
    topDirectory: string,
    expectedSize: number,
  ): Promise<unknown> => {
    calls.push(`syncToStorage ${filePath} ${topDirectory} ${expectedSize}`);
    const answer = overrides.get(`syncToStorage ${filePath}`);
    if (answer !== undefined) {
      return 'throws' in answer ? Promise.reject(answer.throws) : Promise.resolve(answer.returns);
    }
    try {
      return Promise.resolve(syncSteps(filePath, topDirectory, expectedSize));
    } catch (error: unknown) {
      return Promise.reject(error);
    }
  };

  const nativeCall = (operation: 'lstat' | 'realpath', path: string): unknown => {
    calls.push(`${operation} ${path}`);
    const answer = overrides.get(`${operation} ${path}`);
    if (answer !== undefined) {
      if ('throws' in answer) throw answer.throws;
      return answer.returns;
    }
    try {
      if (isCase(path) && !casesExist) throw new FakeFileStatError('ENOENT');
      return files[operation](path);
    } catch (error: unknown) {
      if (!(error instanceof FakeFileStatError)) throw error;
      if (operation === 'lstat' && error.errno === 'ENOENT') return null;
      throw fakeNativeError(diagnosticOf(error.errno));
    }
  };

  const device: FakeSelfTestDevice = {
    platform,
    cacheDirectory: layout.cache,
    documentDirectory: layout.document,
    dataDirectory,
    fixture,
    calls,
    fixtureResult: null,
    createError: null,
    removeError: null,
    keepScratch: false,
    unreadableOpens: false,
    native: {
      lstat: (path) => nativeCall('lstat', path),
      realpath: (path) => nativeCall('realpath', path),
      syncToStorage,
      createSelfTestFixture: () => {
        calls.push('create');
        if (device.createError !== null) throw device.createError.thrown;
        casesExist = true;
        return device.fixtureResult === null ? fixture : device.fixtureResult.value;
      },
      removeSelfTestFixture: () => {
        calls.push('remove');
        if (device.removeError !== null) throw device.removeError.thrown;
        if (!device.keepScratch) casesExist = false;
        return undefined;
      },
    },
    override: (operation, path, answer) => {
      overrides.set(`${operation} ${path}`, answer);
    },
    openForReading: (path) => {
      if (path === fixture.unreadableFile && !device.unreadableOpens) {
        throw new Error('fake: permission denied');
      }
      if (files.lstat(path)?.type !== 'file') throw new Error('fake: no such file');
    },
  };
  return device;
}
