/**
 * The device self-test of the writing functions of `stored-file-stat` (ADR-0040 §5, #157): runs
 * the device checks of `createDirectory` and `writeNewFile` against cases the Debug-only native
 * code creates in a scratch folder, so the checks need neither a Mac nor a shell on the device.
 *
 * - The native functions `createWriteSelfTestFixture` and `removeWriteSelfTestFixture` exist in
 *   Debug builds only (iOS `#if DEBUG`, Android `src/debug/`). They create a file, a folder, a link
 *   to a file, a link to a folder and a dangling link, and leave three paths free.
 * - The checks write through the same `StoredFileWrites` port the file service uses
 *   (`loadStoredFileWrites`), read through the `FileTree` port, and call the raw native module
 *   where the native error itself is the subject.
 * - A refused write or folder must fail with `EEXIST` and leave the entry, and for a link its
 *   target, as it was: same type, same bytes, an empty folder still empty, no file at the dangling
 *   link's target.
 * - The time of writing 3 MB is recorded as `ms:<n>` in the detail (ADR-0040 §5).
 * - `removeWriteSelfTestFixture` runs in a `finally` block after every run, a failed one included.
 * - Every result is a check name, passed or not, and a detail built from fixed words, entry types,
 *   sizes, durations, error names and diagnostics – never a path.
 *
 * Pure over its dependencies, so Jest runs it with fakes; `write-self-test-menu.ts` wires the
 * device. Apart from the self-test of ADR-0015 (`self-test.ts`), so each has its own scratch folder
 * and dev-menu item.
 */
import type { FileTree } from '../../services/files/file-stat';
import type { StoredFileWrites } from '../../services/files/stored-files';
import { FileStatFailedError, nativeDiagnostic } from './index';
import type { SelfTestPlatform } from './self-test';

/** The paths and size of the cases, as the Debug-only `createWriteSelfTestFixture` returns them. */
export interface WriteSelfTestFixture {
  /** The scratch folder that holds every case. */
  readonly root: string;
  /** A regular file of `fileSize` bytes. */
  readonly file: string;
  readonly fileSize: number;
  /** An empty folder. */
  readonly folder: string;
  /** A link to the regular file `linkTargetFile`. */
  readonly fileLink: string;
  readonly linkTargetFile: string;
  /** A link to the empty folder `linkTargetFolder`. */
  readonly folderLink: string;
  readonly linkTargetFolder: string;
  /** A link to `danglingTarget`, at which nothing is. */
  readonly danglingLink: string;
  readonly danglingTarget: string;
  /** Free paths for the functions under test. */
  readonly newFile: string;
  readonly newFolder: string;
  readonly largeFile: string;
}

/** The raw native module in a Debug build: the two writing functions and the two of the cases. */
export interface WriteSelfTestNative {
  createDirectory(path: string): unknown;
  writeNewFile(path: string, bytes: Uint8Array): unknown;
  createWriteSelfTestFixture(): unknown;
  removeWriteSelfTestFixture(): unknown;
}

/** What the write self-test runs on. Platform things are injected, so Jest runs it with fakes. */
export interface WriteSelfTestDeps {
  readonly native: WriteSelfTestNative;
  /** The port over `native`, as the file service uses it (`loadStoredFileWrites`). */
  readonly writes: StoredFileWrites;
  /** The file facts port over the same module (`loadStoredFileStat`). */
  readonly fileTree: FileTree;
  readonly platform: SelfTestPlatform;
  /** The app's cache directory, as a plain absolute path. */
  readonly cacheDirectory: string;
  /** Reads every byte of the regular file at `path`; rejects if it cannot. */
  readFile(path: string): Promise<Uint8Array>;
  /** The current time in milliseconds, for the duration of the 3 MB write. */
  now(): number;
}

/** The checks, in the order they run. `setup` and `cleanup` frame the checks of ADR-0040 §5. */
export type WriteSelfTestCheck =
  | 'setup'
  | 'scratch-in-cache'
  | 'write-new-file'
  | 'write-refuses-file'
  | 'write-refuses-folder'
  | 'write-refuses-file-link'
  | 'write-refuses-folder-link'
  | 'write-refuses-dangling-link'
  | 'create-directory'
  | 'create-directory-refuses-existing'
  | 'native-error-without-path'
  | 'write-3mb-duration'
  | 'cleanup';

/** The outcome of one check. `detail` never holds a path. */
export interface WriteSelfTestResult {
  readonly check: WriteSelfTestCheck;
  readonly passed: boolean;
  readonly detail: string;
}

/** The fixture the native code returned has not the expected shape. */
export class InvalidWriteSelfTestFixtureError extends Error {
  override readonly name = 'InvalidWriteSelfTestFixtureError';

  constructor() {
    super('the write self-test fixture has not the expected shape');
  }
}

/** The errno name both platforms report for an entry already at the path (ADR-0040 §2). */
const ENTRY_EXISTS = 'EEXIST';

/** The bytes of a small written file and of the large one (a photo's size, ADR-0040 §5). */
const SMALL_SIZE = 1_000;
export const LARGE_SIZE = 3 * 1024 * 1024;

const SEPARATOR = '/';
const FIXTURE_PATH_KEYS = [
  'root',
  'file',
  'folder',
  'fileLink',
  'linkTargetFile',
  'folderLink',
  'linkTargetFolder',
  'danglingLink',
  'danglingTarget',
  'newFile',
  'newFolder',
  'largeFile',
] as const;

/** An error name that can go into a detail: an identifier, so no part of a path comes through. */
const PRINTABLE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const UNPRINTABLE_NAME = 'Unnamed';

/** What a check reports, before it is named. */
interface Outcome {
  readonly passed: boolean;
  readonly detail: string;
}

const PASSED: Outcome = { passed: true, detail: 'ok' };

/** One check: its name and how it runs on the cases. */
interface CaseCheck {
  readonly check: WriteSelfTestCheck;
  run(fixture: WriteSelfTestFixture, deps: WriteSelfTestDeps): Outcome | Promise<Outcome>;
}

const CASE_CHECKS: readonly CaseCheck[] = [
  { check: 'scratch-in-cache', run: checkScratch },
  {
    check: 'write-new-file',
    run: (fixture, deps) => checkWriteNew(fixture.newFile, SMALL_SIZE, deps),
  },
  {
    check: 'write-refuses-file',
    run: ({ file, fileSize }, deps) =>
      expectWriteRefused(file, deps, [[file, `file:${fileSize}`]], { unchangedFile: file }),
  },
  {
    check: 'write-refuses-folder',
    run: ({ folder }, deps) =>
      expectWriteRefused(folder, deps, [[folder, 'directory']], { emptyFolder: folder }),
  },
  {
    check: 'write-refuses-file-link',
    run: ({ fileLink, linkTargetFile, fileSize }, deps) =>
      expectWriteRefused(
        fileLink,
        deps,
        [
          [fileLink, 'symlink'],
          [linkTargetFile, `file:${fileSize}`],
        ],
        { unchangedFile: linkTargetFile },
      ),
  },
  {
    check: 'write-refuses-folder-link',
    run: ({ folderLink, linkTargetFolder }, deps) =>
      expectWriteRefused(
        folderLink,
        deps,
        [
          [folderLink, 'symlink'],
          [linkTargetFolder, 'directory'],
        ],
        { emptyFolder: linkTargetFolder },
      ),
  },
  {
    check: 'write-refuses-dangling-link',
    run: ({ danglingLink, danglingTarget }, deps) =>
      expectWriteRefused(danglingLink, deps, [
        [danglingLink, 'symlink'],
        [danglingTarget, 'null'],
      ]),
  },
  { check: 'create-directory', run: checkCreate },
  { check: 'create-directory-refuses-existing', run: checkCreateRefused },
  { check: 'native-error-without-path', run: checkNativeErrors },
  {
    check: 'write-3mb-duration',
    run: (fixture, deps) => checkWriteNew(fixture.largeFile, LARGE_SIZE, deps, { timed: true }),
  },
];

/**
 * Runs the write self-test: creates the cases, runs every check of ADR-0040 §5 on them, one after
 * the other, and removes them again in a `finally` block, whatever happened before. Never rejects.
 *
 * @returns one result per check, `setup` only if creating the cases failed, `cleanup` last.
 */
export async function runStoredFileWriteSelfTest(
  deps: WriteSelfTestDeps,
): Promise<readonly WriteSelfTestResult[]> {
  const results: WriteSelfTestResult[] = [];
  let root: string | null = null;
  try {
    const fixture = toFixture(deps.native.createWriteSelfTestFixture());
    root = fixture.root;
    for (const { check, run } of CASE_CHECKS) {
      results.push(await result(check, () => run(fixture, deps)));
    }
  } catch (error: unknown) {
    results.push({ check: 'setup', passed: false, detail: describeThrown(error) });
  } finally {
    results.push(await cleanUp(deps, root));
  }
  return results;
}

/** The results as log lines: a summary, then one line per check. Holds no path. */
export function formatWriteSelfTestReport(
  platform: SelfTestPlatform,
  results: readonly WriteSelfTestResult[],
): string {
  const passed = results.filter((entry) => entry.passed).length;
  const summary = `stored-file-stat write self-test (${platform}): ${passed} of ${results.length} passed`;
  const lines = results.map(
    (entry) => `${entry.passed ? 'PASS' : 'FAIL'} ${entry.check} (${entry.detail})`,
  );
  return [summary, ...lines].join('\n');
}

/** Runs one check; an error it did not expect fails the check instead of ending the run. */
async function result(
  check: WriteSelfTestCheck,
  run: () => Outcome | Promise<Outcome>,
): Promise<WriteSelfTestResult> {
  try {
    return { check, ...(await run()) };
  } catch (error: unknown) {
    return { check, passed: false, detail: describeThrown(error) };
  }
}

/** Removes the cases and checks that the scratch folder is gone, if its path is known. */
function cleanUp(deps: WriteSelfTestDeps, root: string | null): Promise<WriteSelfTestResult> {
  return result('cleanup', () => {
    deps.native.removeWriteSelfTestFixture();
    if (root === null) return PASSED;
    return deps.fileTree.lstat(root) === null ? PASSED : failed('scratch-left');
  });
}

/** The cases lie in one scratch folder below the cache directory. */
function checkScratch(fixture: WriteSelfTestFixture, deps: WriteSelfTestDeps): Outcome {
  if (!isInside(fixture.root, deps.cacheDirectory)) return failed('scratch-outside-cache');
  const outside = FIXTURE_PATH_KEYS.filter(
    (key) => key !== 'root' && !isInside(fixture[key], fixture.root),
  );
  return outside.length === 0 ? PASSED : failed('case-outside-scratch');
}

/**
 * `writeNewFile` creates a regular file of `size` bytes at the free `path` whose bytes read back
 * equal. With `timed`, the detail is the duration of the write.
 */
async function checkWriteNew(
  path: string,
  size: number,
  deps: WriteSelfTestDeps,
  options: { readonly timed?: boolean } = {},
): Promise<Outcome> {
  const bytes = patternBytes(size);
  const started = deps.now();
  await deps.writes.writeNewFile(path, bytes);
  const duration = Math.round(deps.now() - started);
  const entry = expectType(deps.fileTree, path, `file:${size}`);
  if (!entry.passed) return entry;
  if (!sameBytes(await deps.readFile(path), bytes)) return failed('bytes-differ');
  return options.timed === true ? { passed: true, detail: `ms:${duration}` } : PASSED;
}

/** What a refused write must leave as it was, besides the entry types. */
interface Unchanged {
  /** A file whose bytes must be the ones read before the attempt. */
  readonly unchangedFile?: string;
  /** A folder that must still be empty: no file appeared in it. */
  readonly emptyFolder?: string;
}

/**
 * `writeNewFile` at `path`, where an entry is, rejects with `EEXIST`; afterwards each path of
 * `types` has its expected type (`null`, a type, or `file:<size>`), and `unchanged` holds.
 */
async function expectWriteRefused(
  path: string,
  deps: WriteSelfTestDeps,
  types: readonly (readonly [string, string])[],
  unchanged: Unchanged = {},
): Promise<Outcome> {
  const { unchangedFile, emptyFolder } = unchanged;
  const before = unchangedFile === undefined ? null : await deps.readFile(unchangedFile);
  const refusal = await expectRejection(deps.writes.writeNewFile(path, patternBytes(SMALL_SIZE)));
  if (!refusal.passed) return refusal;
  const after = allOf([
    ...types.map(([typedPath, type]) => expectType(deps.fileTree, typedPath, type)),
    ...(emptyFolder === undefined ? [] : [expectEmptyFolder(deps.fileTree, emptyFolder)]),
  ]);
  if (!after.passed) return after;
  if (before !== null && unchangedFile !== undefined) {
    if (!sameBytes(await deps.readFile(unchangedFile), before)) return failed('target-changed');
  }
  return PASSED;
}

/** `createDirectory` creates one empty folder at the free path. */
function checkCreate(fixture: WriteSelfTestFixture, deps: WriteSelfTestDeps): Outcome {
  deps.writes.createDirectory(fixture.newFolder);
  const created = expectType(deps.fileTree, fixture.newFolder, 'directory');
  return created.passed ? expectEmptyFolder(deps.fileTree, fixture.newFolder) : created;
}

/**
 * `createDirectory` throws `EEXIST` at every existing entry, a link included, and leaves it, and
 * the dangling link's target, as they were.
 */
function checkCreateRefused(fixture: WriteSelfTestFixture, deps: WriteSelfTestDeps): Outcome {
  const cases: readonly (readonly [string, string])[] = [
    [fixture.file, `file:${fixture.fileSize}`],
    [fixture.folder, 'directory'],
    [fixture.fileLink, 'symlink'],
    [fixture.folderLink, 'symlink'],
    [fixture.danglingLink, 'symlink'],
  ];
  return allOf([
    ...cases.flatMap(([path, type]) => [
      expectThrow(() => deps.writes.createDirectory(path)),
      expectType(deps.fileTree, path, type),
    ]),
    expectType(deps.fileTree, fixture.danglingTarget, 'null'),
    expectEmptyFolder(deps.fileTree, fixture.linkTargetFolder),
  ]);
}

/**
 * The raw native `writeNewFile` and `createDirectory` at an existing file give an `ERR_FILE_STAT`
 * error whose message names neither the scratch folder nor the case (ADR-0040 §3).
 */
async function checkNativeErrors(
  fixture: WriteSelfTestFixture,
  deps: WriteSelfTestDeps,
): Promise<Outcome> {
  const fragments = [lastSegment(fixture.root), lastSegment(fixture.file)];
  let written: Outcome;
  try {
    await deps.native.writeNewFile(fixture.file, patternBytes(SMALL_SIZE));
    written = failed('no-error');
  } catch (error: unknown) {
    written = pathFree(error, fragments);
  }
  let created: Outcome;
  try {
    deps.native.createDirectory(fixture.file);
    created = failed('no-error');
  } catch (error: unknown) {
    created = pathFree(error, fragments);
  }
  return allOf([written, created]);
}

/** A raw native error with the module's code whose message holds none of `fragments`. */
function pathFree(error: unknown, fragments: readonly string[]): Outcome {
  if (nativeDiagnostic(error) === null) return failed(`not-file-stat-error:${errorName(error)}`);
  const text = error instanceof Error ? error.message : String(error);
  return fragments.some((fragment) => text.includes(fragment)) ? failed('path-in-error') : PASSED;
}

/** `promise` rejects with the port's `FileStatFailedError` with diagnostic `EEXIST`. */
async function expectRejection(promise: Promise<void>): Promise<Outcome> {
  try {
    await promise;
  } catch (error: unknown) {
    return expectEntryExists(error);
  }
  return failed('no-error');
}

/** `call` throws the port's `FileStatFailedError` with diagnostic `EEXIST`. */
function expectThrow(call: () => void): Outcome {
  try {
    call();
  } catch (error: unknown) {
    return expectEntryExists(error);
  }
  return failed('no-error');
}

function expectEntryExists(error: unknown): Outcome {
  if (!(error instanceof FileStatFailedError)) return failed(describeThrown(error));
  return error.diagnostic === ENTRY_EXISTS
    ? PASSED
    : failed(`diagnostic:${error.diagnostic ?? 'none'}`);
}

/** The entry at `path` is `expected`: `null`, a type, or `file:<size>`. */
function expectType(fileTree: FileTree, path: string, expected: string): Outcome {
  const entry = fileTree.lstat(path);
  const found = entry === null ? 'null' : entry.type === 'file' ? `file:${entry.size}` : entry.type;
  return found === expected ? PASSED : failed(`got:${found}`);
}

/** The folder at `path` holds nothing: no file appeared in it. */
function expectEmptyFolder(fileTree: FileTree, path: string): Outcome {
  const entries = fileTree.list(path);
  return entries.length === 0 ? PASSED : failed(`entries:${entries.length}`);
}

/** The first failed outcome, or passed if all passed. */
function allOf(outcomes: readonly Outcome[]): Outcome {
  return outcomes.find((outcome) => !outcome.passed) ?? PASSED;
}

function failed(detail: string): Outcome {
  return { passed: false, detail };
}

/** `size` bytes that are not all alike, so a write at a wrong offset shows. */
export function patternBytes(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index += 1) bytes[index] = index % 251;
  return bytes;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/** Checks what the native code returned; anything but absolute paths and a numeric size throws. */
function toFixture(value: unknown): WriteSelfTestFixture {
  if (typeof value !== 'object' || value === null) throw new InvalidWriteSelfTestFixtureError();
  const record = value as Readonly<Record<string, unknown>>;
  const pathsValid = FIXTURE_PATH_KEYS.every((key) => isAbsolutePath(record[key]));
  if (!pathsValid || typeof record.fileSize !== 'number') {
    throw new InvalidWriteSelfTestFixtureError();
  }
  return value as WriteSelfTestFixture;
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
