/**
 * The device self-test of `stored-file-stat` (ADR-0015 §6 and §7, #205): runs every device check
 * of §6 against cases the Debug-only native code creates in a scratch folder, so the checks need
 * neither a Mac nor a shell on the device.
 *
 * - The native functions `createSelfTestFixture` and `removeSelfTestFixture` exist in Debug builds
 *   only (iOS `#if DEBUG`, Android `src/debug/`). This file only reads and checks.
 * - The checks go through the same `FileStat` the backup uses (`loadStoredFileStat`), and through
 *   the raw native module where the native error itself is the subject.
 * - `runSyncToStorageSelfTest` runs the device checks of `syncToStorage` (ADR-0035 §4) as a run of
 *   its own, through the `FileSync` the file service uses (`loadStoredFileSync`), with the
 *   scratch folder as the top folder; it records the time of one call for a 3 MB file.
 * - `removeSelfTestFixture` runs in a `finally` block after every run, a failed one included.
 * - Every result is a check name, passed or not, and a detail built from fixed words, entry types,
 *   sizes, error names and diagnostics – never a path.
 *
 * Pure over its dependencies, so Jest runs it with fakes; `self-test-menu.ts` wires the device.
 */
import type { EntryStat, FileStat } from '../../services/files/file-stat';
import type { FileSync } from '../../services/files/file-sync';
import { FileStatFailedError, FileStatPathRefusedError, nativeDiagnostic } from './index';

/** The platforms the self-test knows the expected diagnostics of. */
export type SelfTestPlatform = 'ios' | 'android';

/** The paths and sizes of the cases, as the Debug-only `createSelfTestFixture` returns them. */
export interface SelfTestFixture {
  /** The scratch folder that holds every case. */
  readonly root: string;
  /** A regular file of `fileSize` bytes inside `folder`. */
  readonly file: string;
  readonly fileSize: number;
  readonly folder: string;
  /** A link to `file`. */
  readonly link: string;
  /** A link to a path that does not exist. */
  readonly danglingLink: string;
  /** One of two links that point at each other. */
  readonly loop: string;
  /** A path with nothing at it. */
  readonly missing: string;
  /** A file inside a folder without search (`x`) permission. */
  readonly unsearchableEntry: string;
  /** A file of `unreadableFileSize` bytes with mode `000`. */
  readonly unreadableFile: string;
  readonly unreadableFileSize: number;
  /** A link to `folder` (ADR-0035 §4: a link among the folders of a synced file). */
  readonly folderLink: string;
  /** `file`, reached through `folderLink`. */
  readonly fileBelowFolderLink: string;
  /** A regular file of `largeFileSize` bytes (3 MB), for the time of one `syncToStorage`. */
  readonly largeFile: string;
  readonly largeFileSize: number;
}

/**
 * The raw native module in a Debug build: the functions of the ports it checks and the two of the
 * self-test. Results are `unknown`: they cross the JS–native border.
 */
export interface SelfTestNative {
  lstat(path: string): unknown;
  realpath(path: string): unknown;
  /** Asynchronous; resolves or rejects (ADR-0035 §2). */
  syncToStorage(filePath: string, topDirectory: string, expectedSize: number): unknown;
  createSelfTestFixture(): unknown;
  removeSelfTestFixture(): unknown;
}

/** What the self-test runs on. Platform things are injected, so Jest runs it with fakes. */
export interface SelfTestDeps {
  readonly native: SelfTestNative;
  /** The port over `native`, as the backup uses it (`loadStoredFileStat`). */
  readonly fileStat: FileStat;
  readonly platform: SelfTestPlatform;
  /** The app's cache directory, as a plain absolute path. */
  readonly cacheDirectory: string;
  /** The data folder `<document>/data`, as a plain absolute path. Only read, never written. */
  readonly dataDirectory: string;
  /** Opens `path` for reading as B6 does, and closes it again; throws if it cannot be opened. */
  openForReading(path: string): void;
}

/** What the `syncToStorage` part of the self-test runs on (ADR-0035 §4). */
export interface SyncSelfTestDeps extends SelfTestDeps {
  /** The port over `native`, as the file service uses it (`loadStoredFileSync`). */
  readonly fileSync: FileSync;
  /** A clock in milliseconds, for the time of one call. */
  now(): number;
}

/** The checks, in the order they run. `setup` and `cleanup` frame the checks of ADR-0015 §6. */
export type SelfTestCheck =
  | 'setup'
  | 'scratch-in-cache'
  | 'lstat-file'
  | 'lstat-directory'
  | 'lstat-symlink'
  | 'lstat-dangling-symlink'
  | 'lstat-missing'
  | 'lstat-unsearchable'
  | 'realpath-unsearchable'
  | 'realpath-loop'
  | 'lstat-unreadable-file'
  | 'read-unreadable-file'
  | 'trailing-slash-refused'
  | 'realpath-data-folder'
  | 'native-error-without-path'
  | 'cleanup'
  // The `syncToStorage` part (ADR-0035 §4), a run of its own with its own setup and cleanup.
  | 'sync-setup'
  | 'sync-file'
  | 'sync-large-file'
  | 'sync-missing'
  | 'sync-size-mismatch'
  | 'sync-symlink-file'
  | 'sync-directory-file'
  | 'sync-symlink-folder'
  | 'sync-native-error-without-path'
  | 'sync-cleanup';

/** The outcome of one check. `detail` never holds a path. */
export interface SelfTestResult {
  readonly check: SelfTestCheck;
  readonly passed: boolean;
  readonly detail: string;
}

/** The fixture the native code returned has not the expected shape. */
export class InvalidSelfTestFixtureError extends Error {
  override readonly name = 'InvalidSelfTestFixtureError';

  constructor() {
    super('the self-test fixture has not the expected shape');
  }
}

/** The diagnostics ADR-0015 §6 expects: errno names on iOS, exception class names on Android. */
const EXPECTED_DIAGNOSTICS: Readonly<
  Record<SelfTestPlatform, { readonly noSearchPermission: string; readonly linkLoop: string }>
> = {
  ios: { noSearchPermission: 'EACCES', linkLoop: 'ELOOP' },
  android: { noSearchPermission: 'AccessDeniedException', linkLoop: 'FileSystemException' },
};

/** Where iOS keeps the app container once `/var` is resolved (ADR-0015 §6). */
const IOS_CANONICAL_PREFIX = '/private/var/';

const SEPARATOR = '/';
const FIXTURE_PATH_KEYS = [
  'root',
  'file',
  'folder',
  'link',
  'danglingLink',
  'loop',
  'missing',
  'unsearchableEntry',
  'unreadableFile',
  'folderLink',
  'fileBelowFolderLink',
  'largeFile',
] as const;
const FIXTURE_SIZE_KEYS = ['fileSize', 'unreadableFileSize', 'largeFileSize'] as const;

/**
 * The diagnostics of `syncToStorage` (ADR-0035 §2): errno names on both platforms (Android maps
 * an `ErrnoException` to its errno name), and the module's fixed words for its own checks.
 */
const SYNC_DIAGNOSTICS = {
  missing: 'ENOENT',
  link: 'ELOOP',
  notAFile: 'NotRegularFile',
  sizeMismatch: 'SizeMismatch',
} as const;

/** An error name that can go into a detail: an identifier, so no part of a path comes through. */
const PRINTABLE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const UNPRINTABLE_NAME = 'Unnamed';

/** What a check found. */
interface Outcome {
  readonly passed: boolean;
  readonly detail: string;
}

const PASSED: Outcome = { passed: true, detail: 'ok' };

/** A check of ADR-0015 §6 over the cases. */
interface CaseCheck {
  readonly check: SelfTestCheck;
  run(fixture: SelfTestFixture, deps: SelfTestDeps): Outcome;
}

const CASE_CHECKS: readonly CaseCheck[] = [
  { check: 'scratch-in-cache', run: checkScratchInCache },
  {
    check: 'lstat-file',
    run: (fixture, { fileStat }) =>
      expectEntry(fileStat.lstat(fixture.file), { type: 'file', size: fixture.fileSize }),
  },
  {
    check: 'lstat-directory',
    run: (fixture, { fileStat }) =>
      expectEntry(fileStat.lstat(fixture.folder), { type: 'directory' }),
  },
  {
    check: 'lstat-symlink',
    run: (fixture, { fileStat }) => expectEntry(fileStat.lstat(fixture.link), { type: 'symlink' }),
  },
  {
    check: 'lstat-dangling-symlink',
    run: (fixture, { fileStat }) =>
      expectEntry(fileStat.lstat(fixture.danglingLink), { type: 'symlink' }),
  },
  {
    check: 'lstat-missing',
    run: (fixture, { fileStat }) => expectEntry(fileStat.lstat(fixture.missing), null),
  },
  {
    check: 'lstat-unsearchable',
    run: (fixture, { fileStat, platform }) =>
      expectFailure(
        () => fileStat.lstat(fixture.unsearchableEntry),
        EXPECTED_DIAGNOSTICS[platform].noSearchPermission,
      ),
  },
  {
    check: 'realpath-unsearchable',
    run: (fixture, { fileStat, platform }) =>
      expectFailure(
        () => fileStat.realpath(fixture.unsearchableEntry),
        EXPECTED_DIAGNOSTICS[platform].noSearchPermission,
      ),
  },
  {
    check: 'realpath-loop',
    run: (fixture, { fileStat, platform }) =>
      expectFailure(() => fileStat.realpath(fixture.loop), EXPECTED_DIAGNOSTICS[platform].linkLoop),
  },
  {
    check: 'lstat-unreadable-file',
    run: (fixture, { fileStat }) =>
      expectEntry(fileStat.lstat(fixture.unreadableFile), {
        type: 'file',
        size: fixture.unreadableFileSize,
      }),
  },
  { check: 'read-unreadable-file', run: checkReadFails },
  {
    check: 'trailing-slash-refused',
    run: (fixture, { fileStat }) =>
      allOf([
        expectRefused(() => fileStat.lstat(fixture.folder + SEPARATOR)),
        expectRefused(() => fileStat.realpath(fixture.folder + SEPARATOR)),
      ]),
  },
  { check: 'realpath-data-folder', run: checkDataFolderResolved },
  {
    check: 'native-error-without-path',
    run: (fixture, { native }) =>
      allOf([
        expectPathFreeError(
          () => native.lstat(fixture.unsearchableEntry),
          fixture,
          'unsearchableEntry',
        ),
        expectPathFreeError(() => native.realpath(fixture.loop), fixture, 'loop'),
      ]),
  },
];

/** A device check of `syncToStorage` (ADR-0035 §4) over the cases. */
interface SyncCaseCheck {
  readonly check: SelfTestCheck;
  run(fixture: SelfTestFixture, deps: SyncSelfTestDeps): Promise<Outcome>;
}

/** The scratch folder is the top folder of every sync, so nothing above it is synced. */
const SYNC_CASE_CHECKS: readonly SyncCaseCheck[] = [
  {
    check: 'sync-file',
    run: async (fixture, { fileSync }) => {
      await fileSync.syncToStorage(fixture.file, fixture.root, fixture.fileSize);
      return PASSED;
    },
  },
  { check: 'sync-large-file', run: checkLargeFileTime },
  {
    check: 'sync-missing',
    run: (fixture, { fileSync }) =>
      expectSyncFailure(
        () => fileSync.syncToStorage(fixture.missing, fixture.root, fixture.fileSize),
        SYNC_DIAGNOSTICS.missing,
      ),
  },
  {
    check: 'sync-size-mismatch',
    run: (fixture, { fileSync }) =>
      expectSyncFailure(
        () => fileSync.syncToStorage(fixture.file, fixture.root, fixture.fileSize + 1),
        SYNC_DIAGNOSTICS.sizeMismatch,
      ),
  },
  {
    check: 'sync-symlink-file',
    run: (fixture, { fileSync }) =>
      expectSyncFailure(
        () => fileSync.syncToStorage(fixture.link, fixture.root, fixture.fileSize),
        SYNC_DIAGNOSTICS.link,
      ),
  },
  {
    check: 'sync-directory-file',
    run: (fixture, { fileSync }) =>
      expectSyncFailure(
        () => fileSync.syncToStorage(fixture.folder, fixture.root, fixture.fileSize),
        SYNC_DIAGNOSTICS.notAFile,
      ),
  },
  {
    // The file itself opens through the link; the folder walk must refuse the link.
    check: 'sync-symlink-folder',
    run: (fixture, { fileSync }) =>
      expectSyncFailure(
        () => fileSync.syncToStorage(fixture.fileBelowFolderLink, fixture.root, fixture.fileSize),
        SYNC_DIAGNOSTICS.link,
      ),
  },
  {
    check: 'sync-native-error-without-path',
    run: async (fixture, { native }) =>
      allOf([
        await expectPathFreeRejection(
          () => native.syncToStorage(fixture.missing, fixture.root, fixture.fileSize),
          fixture,
          'missing',
        ),
        await expectPathFreeRejection(
          () => native.syncToStorage(fixture.fileBelowFolderLink, fixture.root, fixture.fileSize),
          fixture,
          'folderLink',
        ),
      ]),
  },
];

/**
 * Runs the `syncToStorage` part of the self-test (ADR-0035 §4) as a run of its own: creates the
 * cases, runs each check after the one before has settled and removes the cases again in a
 * `finally` block, whatever happened before. Never rejects.
 *
 * @returns one result per check, `sync-setup` only if creating the cases failed, `sync-cleanup`
 *   last. `sync-large-file` has the time of one call as `ms:<n>`.
 */
export async function runSyncToStorageSelfTest(
  deps: SyncSelfTestDeps,
): Promise<readonly SelfTestResult[]> {
  const results: SelfTestResult[] = [];
  let root: string | null = null;
  try {
    const fixture = toFixture(deps.native.createSelfTestFixture());
    root = fixture.root;
    for (const { check, run } of SYNC_CASE_CHECKS) {
      // One after the other: the time of one call is measured alone.
      results.push(await asyncResult(check, () => run(fixture, deps)));
    }
  } catch (error: unknown) {
    results.push({ check: 'sync-setup', passed: false, detail: describeThrown(error) });
  } finally {
    results.push(cleanUp(deps, root, 'sync-cleanup'));
  }
  return results;
}

/**
 * Runs the self-test: creates the cases, runs every check of ADR-0015 §6 on them and removes them
 * again in a `finally` block, whatever happened before.
 *
 * @returns one result per check, `setup` only if creating the cases failed, `cleanup` last.
 */
export function runStoredFileStatSelfTest(deps: SelfTestDeps): readonly SelfTestResult[] {
  const results: SelfTestResult[] = [];
  let root: string | null = null;
  try {
    const fixture = toFixture(deps.native.createSelfTestFixture());
    root = fixture.root;
    results.push(...CASE_CHECKS.map(({ check, run }) => result(check, () => run(fixture, deps))));
  } catch (error: unknown) {
    results.push({ check: 'setup', passed: false, detail: describeThrown(error) });
  } finally {
    results.push(cleanUp(deps, root, 'cleanup'));
  }
  return results;
}

/**
 * The results as log lines: a summary, then one line per check. Holds no path, as the results
 * hold none.
 */
export function formatSelfTestReport(
  platform: SelfTestPlatform,
  results: readonly SelfTestResult[],
): string {
  const passed = results.filter((entry) => entry.passed).length;
  const summary = `stored-file-stat self-test (${platform}): ${passed} of ${results.length} passed`;
  const lines = results.map(
    (entry) => `${entry.passed ? 'PASS' : 'FAIL'} ${entry.check} (${entry.detail})`,
  );
  return [summary, ...lines].join('\n');
}

/** Runs one check; an error it did not expect fails the check instead of ending the run. */
function result(check: SelfTestCheck, run: () => Outcome): SelfTestResult {
  try {
    return { check, ...run() };
  } catch (error: unknown) {
    return { check, passed: false, detail: describeThrown(error) };
  }
}

/** Runs one asynchronous check; an error it did not expect fails the check, never the run. */
async function asyncResult(
  check: SelfTestCheck,
  run: () => Promise<Outcome>,
): Promise<SelfTestResult> {
  try {
    return { check, ...(await run()) };
  } catch (error: unknown) {
    return { check, passed: false, detail: describeThrown(error) };
  }
}

/** Removes the cases and checks that the scratch folder is gone, if its path is known. */
function cleanUp(
  deps: SelfTestDeps,
  root: string | null,
  check: 'cleanup' | 'sync-cleanup',
): SelfTestResult {
  return result(check, () => {
    deps.native.removeSelfTestFixture();
    if (root === null) return PASSED;
    return deps.fileStat.lstat(root) === null ? PASSED : failed('scratch-left');
  });
}

/** The cases lie in one scratch folder below the cache directory (#205 AC 3). */
function checkScratchInCache(fixture: SelfTestFixture, deps: SelfTestDeps): Outcome {
  if (!isInside(fixture.root, deps.cacheDirectory)) return failed('scratch-outside-cache');
  const outside = FIXTURE_PATH_KEYS.filter(
    (key) => key !== 'root' && !isInside(fixture[key], fixture.root),
  );
  return outside.length === 0 ? PASSED : failed('case-outside-scratch');
}

/** A mode-`000` file fails when it is opened for reading, as in B6 (ADR-0015 §3). */
function checkReadFails(fixture: SelfTestFixture, deps: SelfTestDeps): Outcome {
  try {
    deps.openForReading(fixture.unreadableFile);
  } catch (error: unknown) {
    return { passed: true, detail: `threw:${errorName(error)}` };
  }
  return failed('opened');
}

/**
 * `realpath` of the data folder gives its canonical path: `/var` resolved to `/private/var` on
 * iOS, `/data/user/0` to the folder it stands for on Android. Canonical means `realpath` keeps it
 * as it is and it is a folder; whether the path changed is in the detail.
 */
function checkDataFolderResolved(_fixture: SelfTestFixture, deps: SelfTestDeps): Outcome {
  const { fileStat, dataDirectory, platform } = deps;
  const canonical = fileStat.realpath(dataDirectory);
  if (fileStat.realpath(canonical) !== canonical) return failed('not-canonical');
  if (fileStat.lstat(canonical)?.type !== 'directory') return failed('not-a-directory');
  if (platform === 'ios' && !canonical.startsWith(IOS_CANONICAL_PREFIX)) {
    return failed('not-under-private-var');
  }
  return { passed: true, detail: canonical === dataDirectory ? 'unchanged' : 'resolved' };
}

/**
 * The time of one `syncToStorage` of the 3 MB file, recorded as the detail (ADR-0035 §4). Passes
 * once the call resolved; there is no limit to hold.
 */
async function checkLargeFileTime(
  fixture: SelfTestFixture,
  deps: SyncSelfTestDeps,
): Promise<Outcome> {
  const started = deps.now();
  await deps.fileSync.syncToStorage(fixture.largeFile, fixture.root, fixture.largeFileSize);
  const elapsed = Math.max(0, Math.round(deps.now() - started));
  return { passed: true, detail: `ms:${elapsed}` };
}

/** `call` rejects with the port's `FileStatFailedError` carrying `diagnostic`. */
async function expectSyncFailure(
  call: () => Promise<unknown>,
  diagnostic: string,
): Promise<Outcome> {
  try {
    await call();
  } catch (error: unknown) {
    return outcomeOfFailure(error, diagnostic);
  }
  return failed('no-error');
}

/** `actual` is the entry expected; the detail names what came instead. */
function expectEntry(actual: EntryStat | null, expected: EntryStat | null): Outcome {
  const found = describeEntry(actual);
  return found === describeEntry(expected) ? PASSED : failed(`got:${found}`);
}

/** `call` throws the port's `FileStatFailedError` with `diagnostic`. */
function expectFailure(call: () => unknown, diagnostic: string): Outcome {
  try {
    call();
  } catch (error: unknown) {
    return outcomeOfFailure(error, diagnostic);
  }
  return failed('no-error');
}

/** Passed if `error` is the port's `FileStatFailedError` with `diagnostic`. */
function outcomeOfFailure(error: unknown, diagnostic: string): Outcome {
  if (!(error instanceof FileStatFailedError)) return failed(describeThrown(error));
  return error.diagnostic === diagnostic
    ? PASSED
    : failed(`diagnostic:${error.diagnostic ?? 'none'}`);
}

/** `call` is refused before any native call (ADR-0015 §1). */
function expectRefused(call: () => unknown): Outcome {
  try {
    call();
  } catch (error: unknown) {
    return error instanceof FileStatPathRefusedError ? PASSED : failed(describeThrown(error));
  }
  return failed('not-refused');
}

/**
 * The raw native `call` throws an `ERR_FILE_STAT` error whose message names neither the scratch
 * folder nor the case (ADR-0015 §3). The stack is not checked: it holds the JS frames of the
 * caller, which say nothing about the native message.
 */
function expectPathFreeError(
  call: () => unknown,
  fixture: SelfTestFixture,
  key: (typeof FIXTURE_PATH_KEYS)[number],
): Outcome {
  try {
    call();
  } catch (error: unknown) {
    return pathFreeOutcome(error, fixture, key);
  }
  return failed('no-error');
}

/** As `expectPathFreeError`, for an asynchronous native `call` that rejects (ADR-0035 §4). */
async function expectPathFreeRejection(
  call: () => unknown,
  fixture: SelfTestFixture,
  key: (typeof FIXTURE_PATH_KEYS)[number],
): Promise<Outcome> {
  try {
    await call();
  } catch (error: unknown) {
    return pathFreeOutcome(error, fixture, key);
  }
  return failed('no-error');
}

/**
 * Passed if `error` is an `ERR_FILE_STAT` error whose message names neither the scratch folder
 * nor the case `key`.
 */
function pathFreeOutcome(
  error: unknown,
  fixture: SelfTestFixture,
  key: (typeof FIXTURE_PATH_KEYS)[number],
): Outcome {
  if (nativeDiagnostic(error) === null) return failed(`not-file-stat-error:${errorName(error)}`);
  const fragments = [lastSegment(fixture.root), lastSegment(fixture[key])];
  const text = errorMessage(error);
  return fragments.some((fragment) => text.includes(fragment)) ? failed('path-in-error') : PASSED;
}

/** The first failed outcome, or passed if all passed. */
function allOf(outcomes: readonly Outcome[]): Outcome {
  return outcomes.find((outcome) => !outcome.passed) ?? PASSED;
}

function failed(detail: string): Outcome {
  return { passed: false, detail };
}

/** Checks what the native code returned; anything but absolute paths and numeric sizes throws. */
function toFixture(value: unknown): SelfTestFixture {
  if (typeof value !== 'object' || value === null) throw new InvalidSelfTestFixtureError();
  const record = value as Readonly<Record<string, unknown>>;
  const pathsValid = FIXTURE_PATH_KEYS.every((key) => isAbsolutePath(record[key]));
  const sizesValid = FIXTURE_SIZE_KEYS.every((key) => typeof record[key] === 'number');
  if (!pathsValid || !sizesValid) throw new InvalidSelfTestFixtureError();
  return value as SelfTestFixture;
}

function isAbsolutePath(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(SEPARATOR);
}

/** True if `path` lies below `folder`; compared with a separator, so `cache-old` is not inside. */
function isInside(path: string, folder: string): boolean {
  return path.startsWith(folder + SEPARATOR);
}

function lastSegment(path: string): string {
  return path.slice(path.lastIndexOf(SEPARATOR) + SEPARATOR.length);
}

/** `null`, a type, or `file:<size>` – never a path. */
function describeEntry(entry: EntryStat | null): string {
  if (entry === null) return 'null';
  return entry.type === 'file' ? `file:${entry.size}` : entry.type;
}

/** An error's name and, for the port's error, its operation and diagnostic – never its message. */
function describeThrown(error: unknown): string {
  if (error instanceof FileStatFailedError) {
    return `threw:${error.name}:${error.operation}:${error.diagnostic ?? 'none'}`;
  }
  const diagnostic = nativeDiagnostic(error);
  return `threw:${errorName(error)}${diagnostic === null ? '' : `:${diagnostic}`}`;
}

function errorName(error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error;
  return PRINTABLE_NAME.test(name) ? name : UNPRINTABLE_NAME;
}

/** The message of a thrown value, or its text if it is no Error. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
