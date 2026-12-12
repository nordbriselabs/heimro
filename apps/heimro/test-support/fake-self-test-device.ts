/**
 * A fake device for the Jest tests of the `stored-file-stat` self-test (#205): the Debug build's
 * raw native `StoredFileStat` with its self-test functions, over the POSIX fake of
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
import { createFakeFileStat, FakeFileStatError, type FakeErrno } from './fake-file-stat';

/** The size of every regular file of the cases. */
export const FAKE_FILE_SIZE = 27;

/** A native answer a test puts in place of the fake file system's. */
export type FakeNativeAnswer = { readonly returns: unknown } | { readonly throws: unknown };

/** A raw native function of the port. */
export type FakeNativeOperation = 'lstat' | 'realpath';

/** The fake device. Tests set the mutable fields before the run. */
export interface FakeSelfTestDevice {
  readonly platform: SelfTestPlatform;
  readonly cacheDirectory: string;
  readonly documentDirectory: string;
  readonly dataDirectory: string;
  /** The cases `createSelfTestFixture` creates and, by default, returns. */
  readonly fixture: SelfTestFixture;
  readonly native: SelfTestNative;
  /** The native calls so far, as `create`, `remove`, `lstat <path>` or `realpath <path>`. */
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

  let casesExist = false;
  const isCase = (path: string): boolean => path === root || path.startsWith(`${root}/`);
  const nativeCall = (operation: FakeNativeOperation, path: string): unknown => {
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
