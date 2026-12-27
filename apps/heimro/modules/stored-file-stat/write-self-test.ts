/**
 * The device self-test of the writing functions of `stored-file-stat` (ADR-0040 §5, #157;
 * ADR-0060 §10, #550): runs the device checks of `createDirectory`, `writeNewFile` and `copyNewFile`
 * against cases the Debug-only native code creates in a scratch folder, so the checks need neither a
 * Mac nor a shell on the device.
 *
 * - The native functions `createWriteSelfTestFixture` and `removeWriteSelfTestFixture` exist in
 *   Debug builds only (iOS `#if DEBUG`, Android `src/debug/`). They create a file, a folder, a link
 *   to a file, a link to a folder, a dangling link and a file of 50 MiB, and leave the paths of the
 *   new entries free.
 * - The checks write through the same `StoredFileWrites` port the file service uses
 *   (`loadStoredFileWrites`), read through the `FileTree` port, and call the raw native module
 *   where the native error itself is the subject.
 * - A refused write, copy or folder must fail with `EEXIST` and leave the entry, and for a link its
 *   target, as it was: same type, same bytes, an empty folder still empty, no file at the dangling
 *   link's target. A copy whose source is refused must create nothing.
 * - The time of writing 3 MB (ADR-0040 §5) and of copying 50 MiB (ADR-0060 §10) is recorded as
 *   `ms:<n>` in the detail. The 50 MiB are compared in chunks, so the comparison does not hide the
 *   copy's peak memory in the platform's profiler.
 * - A source that grows between its `fstat` and the last `read` is not covered: no check can time
 *   that. A source longer than the size it is given is.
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

/** The paths and sizes of the cases, as the Debug-only `createWriteSelfTestFixture` returns them. */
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
  readonly newCopy: string;
  /** Free, and still free after every refused copy. */
  readonly refusedCopy: string;
  readonly largeCopy: string;
  /** A regular file of `largeSourceSize` bytes, 50 MiB on a device (ADR-0060 §10). */
  readonly largeSource: string;
  readonly largeSourceSize: number;
}

/** The raw native module in a Debug build: the writing functions and the two of the cases. */
export interface WriteSelfTestNative {
  createDirectory(path: string): unknown;
  writeNewFile(path: string, bytes: Uint8Array): unknown;
  copyNewFile(sourcePath: string, destinationPath: string, expectedSize: number): unknown;
  createWriteSelfTestFixture(): unknown;
  removeWriteSelfTestFixture(): unknown;
}

/** A file open for reading, as expo-file-system's `FileHandle` is. */
export interface SelfTestReadHandle {
  /** The next bytes, at most `length`; none at the end of the file. */
  readBytes(length: number): Promise<Uint8Array>;
  close(): void;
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
  /** Opens the regular file at `path` for reading; throws if it cannot. */
  openForReading(path: string): SelfTestReadHandle;
  /** The current time in milliseconds, for the duration of the 3 MB write and the 50 MiB copy. */
  now(): number;
}

/** The entries of the cases at which no function may create anything. */
type ExistingEntryName = 'file' | 'folder' | 'file-link' | 'folder-link' | 'dangling-link';

/**
 * The checks, in the order they run. `setup` and `cleanup` frame the checks of ADR-0040 §5 and,
 * for `copyNewFile`, ADR-0060 §10.
 */
export type WriteSelfTestCheck =
  | 'setup'
  | 'scratch-in-cache'
  | 'write-new-file'
  | `write-refuses-${ExistingEntryName}`
  | 'create-directory'
  | 'create-directory-refuses-existing'
  | 'native-error-without-path'
  | 'write-3mb-duration'
  | 'copy-new-file'
  | `copy-refuses-${ExistingEntryName}`
  | 'copy-refuses-source-link'
  | 'copy-refuses-source-folder'
  | 'copy-refuses-wrong-size'
  | 'copy-refuses-long-source'
  | 'copy-50mb-duration'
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
/** What the native code reports for a `copyNewFile` source it refuses (ADR-0060 §3). */
const SOURCE_IS_LINK = 'ELOOP';
const SOURCE_IS_NO_FILE = 'NotRegularFile';
const SOURCE_HAS_OTHER_SIZE = 'SizeMismatch';

/** The bytes of a small written file and of the large one (a photo's size, ADR-0040 §5). */
const SMALL_SIZE = 1_000;
export const LARGE_SIZE = 3 * 1024 * 1024;
/** How much of each file is held at a time while a copy is compared with its source. */
const COMPARE_CHUNK_SIZE = 1024 * 1024;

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
  'newCopy',
  'refusedCopy',
  'largeCopy',
  'largeSource',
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

/** What a refused call must leave as it was. */
interface Unchanged {
  /** Paths with the type each must have afterwards: `null`, a type, or `file:<size>`. */
  readonly types: readonly (readonly [string, string])[];
  /** A file whose bytes must be the ones read before the attempt. */
  readonly unchangedFile?: string;
  /** A folder that must still be empty: no file appeared in it. */
  readonly emptyFolder?: string;
}

/** An entry of the cases at which nothing may be created. */
interface ExistingEntry extends Unchanged {
  readonly path: string;
}

const EXISTING_ENTRIES: readonly {
  readonly name: ExistingEntryName;
  entry(fixture: WriteSelfTestFixture): ExistingEntry;
}[] = [
  {
    name: 'file',
    entry: ({ file, fileSize }) => ({
      path: file,
      types: [[file, `file:${fileSize}`]],
      unchangedFile: file,
    }),
  },
  {
    name: 'folder',
    entry: ({ folder }) => ({
      path: folder,
      types: [[folder, 'directory']],
      emptyFolder: folder,
    }),
  },
  {
    name: 'file-link',
    entry: ({ fileLink, linkTargetFile, fileSize }) => ({
      path: fileLink,
      types: [
        [fileLink, 'symlink'],
        [linkTargetFile, `file:${fileSize}`],
      ],
      unchangedFile: linkTargetFile,
    }),
  },
  {
    name: 'folder-link',
    entry: ({ folderLink, linkTargetFolder }) => ({
      path: folderLink,
      types: [
        [folderLink, 'symlink'],
        [linkTargetFolder, 'directory'],
      ],
      emptyFolder: linkTargetFolder,
    }),
  },
  {
    name: 'dangling-link',
    entry: ({ danglingLink, danglingTarget }) => ({
      path: danglingLink,
      types: [
        [danglingLink, 'symlink'],
        [danglingTarget, 'null'],
      ],
    }),
  },
];

const CASE_CHECKS: readonly CaseCheck[] = [
  { check: 'scratch-in-cache', run: checkScratch },
  {
    check: 'write-new-file',
    run: (fixture, deps) => checkWriteNew(fixture.newFile, SMALL_SIZE, deps),
  },
  ...EXISTING_ENTRIES.map(({ name, entry }): CaseCheck => ({
    check: `write-refuses-${name}`,
    run: (fixture, deps) => {
      const existing = entry(fixture);
      const write = () => deps.writes.writeNewFile(existing.path, patternBytes(SMALL_SIZE));
      return expectRefused(write, ENTRY_EXISTS, existing, deps);
    },
  })),
  { check: 'create-directory', run: checkCreate },
  { check: 'create-directory-refuses-existing', run: checkCreateRefused },
  { check: 'native-error-without-path', run: checkNativeErrors },
  {
    check: 'write-3mb-duration',
    run: (fixture, deps) => checkWriteNew(fixture.largeFile, LARGE_SIZE, deps, { timed: true }),
  },
  {
    check: 'copy-new-file',
    run: ({ file, newCopy, fileSize }, deps) => checkCopyNew(file, newCopy, fileSize, deps),
  },
  // The large file as the source: it differs in size from every entry of the cases, so a copy
  // that went through shows, and a refused one never reads it.
  ...EXISTING_ENTRIES.map(({ name, entry }): CaseCheck => ({
    check: `copy-refuses-${name}`,
    run: (fixture, deps) => {
      const existing = entry(fixture);
      const copy = () =>
        deps.writes.copyNewFile(fixture.largeSource, existing.path, fixture.largeSourceSize);
      return expectRefused(copy, ENTRY_EXISTS, existing, deps);
    },
  })),
  {
    check: 'copy-refuses-source-link',
    run: async (fixture, deps) =>
      allOf([
        await expectSourceRefused(
          fixture.fileLink,
          fixture.fileSize,
          SOURCE_IS_LINK,
          fixture,
          deps,
        ),
        await expectSourceRefused(fixture.danglingLink, 0, SOURCE_IS_LINK, fixture, deps),
      ]),
  },
  {
    check: 'copy-refuses-source-folder',
    run: (fixture, deps) =>
      expectSourceRefused(fixture.folder, 0, SOURCE_IS_NO_FILE, fixture, deps),
  },
  {
    check: 'copy-refuses-wrong-size',
    run: (fixture, deps) =>
      expectSourceRefused(fixture.file, fixture.fileSize + 1, SOURCE_HAS_OTHER_SIZE, fixture, deps),
  },
  {
    check: 'copy-refuses-long-source',
    run: (fixture, deps) =>
      expectSourceRefused(fixture.file, fixture.fileSize - 1, SOURCE_HAS_OTHER_SIZE, fixture, deps),
  },
  {
    check: 'copy-50mb-duration',
    run: ({ largeSource, largeCopy, largeSourceSize }, deps) =>
      checkCopyNew(largeSource, largeCopy, largeSourceSize, deps, { timed: true }),
  },
];

/**
 * Runs the write self-test: creates the cases, runs every check on them, one after the other, and
 * removes them again in a `finally` block, whatever happened before. Never rejects.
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

/**
 * `copyNewFile` creates a regular file of `size` bytes at the free `destination` whose bytes equal
 * those of `source`, and leaves `source` with its size. With `timed`, the detail is the duration of
 * the copy.
 */
async function checkCopyNew(
  source: string,
  destination: string,
  size: number,
  deps: WriteSelfTestDeps,
  options: { readonly timed?: boolean } = {},
): Promise<Outcome> {
  const started = deps.now();
  await deps.writes.copyNewFile(source, destination, size);
  const duration = Math.round(deps.now() - started);
  const entries = allOf([
    expectType(deps.fileTree, destination, `file:${size}`),
    expectType(deps.fileTree, source, `file:${size}`),
  ]);
  if (!entries.passed) return entries;
  if (!(await sameContent(source, destination, deps))) return failed('bytes-differ');
  return options.timed === true ? { passed: true, detail: `ms:${duration}` } : PASSED;
}

/**
 * `copyNewFile` from `source` with `size` rejects with `diagnostic`, leaves the entry at `source`
 * and creates nothing at the free destination.
 */
function expectSourceRefused(
  source: string,
  size: number,
  diagnostic: string,
  fixture: WriteSelfTestFixture,
  deps: WriteSelfTestDeps,
): Promise<Outcome> {
  const { refusedCopy } = fixture;
  return expectRefused(
    () => deps.writes.copyNewFile(source, refusedCopy, size),
    diagnostic,
    {
      types: [
        [refusedCopy, 'null'],
        [source, typeOf(deps.fileTree, source)],
      ],
    },
    deps,
  );
}

/** `attempt` rejects with `diagnostic`, and afterwards everything `unchanged` names holds. */
async function expectRefused(
  attempt: () => Promise<void>,
  diagnostic: string,
  { types, unchangedFile, emptyFolder }: Unchanged,
  deps: WriteSelfTestDeps,
): Promise<Outcome> {
  const before = unchangedFile === undefined ? null : await deps.readFile(unchangedFile);
  const refusal = await expectRejection(attempt(), diagnostic);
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
 * The raw native `writeNewFile`, `createDirectory` and `copyNewFile` at an existing file give an
 * `ERR_FILE_STAT` error whose message names neither the scratch folder nor the case (ADR-0040 §3).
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
  let copied: Outcome;
  try {
    await deps.native.copyNewFile(fixture.linkTargetFile, fixture.file, fixture.fileSize);
    copied = failed('no-error');
  } catch (error: unknown) {
    copied = pathFree(error, [...fragments, lastSegment(fixture.linkTargetFile)]);
  }
  return allOf([written, created, copied]);
}

/** A raw native error with the module's code whose message holds none of `fragments`. */
function pathFree(error: unknown, fragments: readonly string[]): Outcome {
  if (nativeDiagnostic(error) === null) return failed(`not-file-stat-error:${errorName(error)}`);
  const text = error instanceof Error ? error.message : String(error);
  return fragments.some((fragment) => text.includes(fragment)) ? failed('path-in-error') : PASSED;
}

/** `promise` rejects with the port's `FileStatFailedError` with `diagnostic`. */
async function expectRejection(promise: Promise<void>, diagnostic: string): Promise<Outcome> {
  try {
    await promise;
  } catch (error: unknown) {
    return expectDiagnostic(error, diagnostic);
  }
  return failed('no-error');
}

/** `call` throws the port's `FileStatFailedError` with diagnostic `EEXIST`. */
function expectThrow(call: () => void): Outcome {
  try {
    call();
  } catch (error: unknown) {
    return expectDiagnostic(error, ENTRY_EXISTS);
  }
  return failed('no-error');
}

function expectDiagnostic(error: unknown, diagnostic: string): Outcome {
  if (!(error instanceof FileStatFailedError)) return failed(describeThrown(error));
  return error.diagnostic === diagnostic
    ? PASSED
    : failed(`diagnostic:${error.diagnostic ?? 'none'}`);
}

/** The entry at `path` is `expected`: `null`, a type, or `file:<size>`. */
function expectType(fileTree: FileTree, path: string, expected: string): Outcome {
  const found = typeOf(fileTree, path);
  return found === expected ? PASSED : failed(`got:${found}`);
}

/** The entry at `path`: `null`, its type, or `file:<size>`. */
function typeOf(fileTree: FileTree, path: string): string {
  const entry = fileTree.lstat(path);
  if (entry === null) return 'null';
  return entry.type === 'file' ? `file:${entry.size}` : entry.type;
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

/** True if two files hold the same bytes; holds one chunk of each at a time. */
async function sameContent(
  leftPath: string,
  rightPath: string,
  deps: WriteSelfTestDeps,
): Promise<boolean> {
  const left = deps.openForReading(leftPath);
  try {
    const right = deps.openForReading(rightPath);
    try {
      for (;;) {
        const chunk = await readChunk(left);
        if (!sameBytes(chunk, await readChunk(right))) return false;
        if (chunk.length === 0) return true;
      }
    } finally {
      right.close();
    }
  } finally {
    left.close();
  }
}

/** The next `COMPARE_CHUNK_SIZE` bytes, fewer only at the end of the file. */
async function readChunk(handle: SelfTestReadHandle): Promise<Uint8Array> {
  const chunk = new Uint8Array(COMPARE_CHUNK_SIZE);
  let filled = 0;
  while (filled < chunk.length) {
    const part = await handle.readBytes(chunk.length - filled);
    if (part.length === 0) break;
    chunk.set(part, filled);
    filled += part.length;
  }
  return chunk.subarray(0, filled);
}

/** Checks what the native code returned; anything but absolute paths and numeric sizes throws. */
function toFixture(value: unknown): WriteSelfTestFixture {
  if (typeof value !== 'object' || value === null) throw new InvalidWriteSelfTestFixtureError();
  const record = value as Readonly<Record<string, unknown>>;
  const pathsValid = FIXTURE_PATH_KEYS.every((key) => isAbsolutePath(record[key]));
  const sizesValid =
    typeof record.fileSize === 'number' && typeof record.largeSourceSize === 'number';
  if (!pathsValid || !sizesValid) {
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
