/**
 * The restore marker `restore.json`, the commit point of a restore (ADR-0012 R9, §4 and §5):
 * building its content, writing it atomically and reading it back for start-up recovery.
 *
 * **Content** (ADR-0012 §4, permanent like every name of §6): one compact JSON object,
 *
 * ```json
 * {"marker_version":1,"created_at":1798761600000,"safety":"zip",
 *  "files":[{"path":"photo/0194….jpg","size":1834201}],"missing_files":[]}
 * ```
 *
 * - `created_at`: the `<ms>` of the restore, ms UTC (ADR-0007), which names `data.damaged-<ms>/`
 *   in P1 after the folder fallback.
 * - `safety`: `zip` (R8 wrote `pending.zip`) or `folder` (the folder fallback).
 * - `files`: path and size of every staged file under `files/`, which R12 checks. A path is a
 *   stored file path, relative to `files/` like every stored path (ADR-0012 §1), with no `files/`
 *   prefix – never the ZIP entry name `files/<p>`. The manifest lists its entries by ZIP entry
 *   name, so the R9 wiring strips the manifest's `files/` prefix before it builds the marker; the
 *   reader cannot catch a missed strip, since `files/photo/…` passes the path rule as well.
 *   `home.db` is not listed: R12's `quick_check` covers it, and its size changes as soon as R12
 *   opens it.
 * - `missing_files`: the manifest's stored paths whose file was missing at backup time.
 *
 * The marker is never rewritten, only renamed once to `restore-rollback.json` (R12, fail). Under that
 * name it is read only for the message of the start repair (ADR-0055, addendum on #500).
 *
 * **Writing** (R9): `restore.json.partial` is created new, fully written and closed, and only then
 * renamed to `restore.json`, so the final name always means a complete marker. "New" is a check
 * followed by a create, not an atomic exclusive create: `lstat` finds nothing at the name, then
 * `createNew` creates the file (on iOS, expo-file-system's `File.create()` first removes a dangling
 * link at the name, see `expo-start-cleanup.ts`). So the partial file is confirmed after the
 * create: link-safe like the staging (ADR-0015, #175), every decision comes from `lstat`, and the
 * partial file must sit exactly at `realpath(<document>)/restore.json.partial` by `realpath` before
 * a byte is written and before the rename, which catches an entry redirected in between. Nothing is
 * written or renamed through a link; the check on a device is in nordbriselabs/heimro#59. A failure
 * removes the partial file again where it provably is this run's; otherwise it stays
 * (`partialLeft`). The leftover cleanup deletes a regular `*.partial` file in the document directory
 * (ADR-0012 §5); a link or folder at the name is never removed – a link makes that cleanup step fail.
 *
 * **Reading** (§5): an existing marker is `valid`, `unreadable` (empty, truncated, not JSON, wrong
 * types, too large – no `fsync`, so a power loss can cut it short) or of an `unknown-version`. Bad
 * content never throws; only a file that cannot be read at all, or a link at the marker's name,
 * does. The start repair refuses only an unknown version and a link; else the marker decides nothing
 * but its message (ADR-0055 §3).
 *
 * No error holds a path or a value from the marker: messages are fixed, `step` and `reason` are
 * fixed identifiers, and the original error is the hidden `cause` (ADR-0012 §11, ADR-0025 §6).
 */
import { isStoredFilePath } from '@nordbrise/home-core';

import { joinPath } from '../database/paths';
import type { FileStat } from '../files/file-stat';
import type { ReadableFile, WritableFile } from './backup-archive';
import { PARTIAL_SUFFIX, RESTORE_MARKER_FILE, RESTORE_ROLLBACK_MARKER_FILE } from './backup-layout';
import { readFileChunks } from './file-digest';

/** The `marker_version` this app writes and reads (ADR-0012 §4). */
export const RESTORE_MARKER_VERSION = 1;

/**
 * Most bytes a marker may have (16 MiB, the manifest's cap). A marker built from a manifest that
 * fit into its own 16 MiB stays below it: every `files` item is a manifest entry without its
 * `sha256` and `files/` prefix, and `missing_files` is the manifest's own list.
 */
export const RESTORE_MARKER_MAX_BYTES = 16 * 1024 * 1024;

/** Most items `files` and `missing_files` may each have: a backup's entry cap (ADR-0012 §1). */
export const RESTORE_MARKER_MAX_ITEMS = 100_000;

/**
 * Highest `created_at`, in ms UTC: the bound of every stored ms timestamp (ADR-0012 R6,
 * home-core's `TIMESTAMP_LIMIT`). Never negative, since it names `data.damaged-<ms>/`.
 */
const CREATED_AT_MAX = 8.64e15;

/** Bytes turned into a string per call, well below every engine's argument limit. */
const DECODE_CHUNK_BYTES = 0x2000;

/** Where the restore kept the old data's safety copy (R8). */
export type RestoreSafety =
  /** `backups/safety/pending.zip`, which becomes `safety.zip` in P2. */
  | 'zip'
  /** The folder fallback: the old `data/` becomes `data.damaged-<created_at>/` in P1. */
  | 'folder';

/** A staged file under `files/`, as R12 checks it. */
export interface RestoreMarkerFile {
  /** A stored file path, relative to `files/` (ADR-0012 §1). */
  readonly path: string;
  /** Its size in bytes, as staged. */
  readonly size: number;
}

/** What `restore.json` holds, besides its `marker_version`. */
export interface RestoreMarker {
  /** ms UTC: the `<ms>` of `data.damaged-<ms>/`. */
  readonly createdAt: number;
  readonly safety: RestoreSafety;
  /** Every staged file under `files/`, each path once. */
  readonly files: readonly RestoreMarkerFile[];
  /** The manifest's `missing_files`: stored paths, each once, none of them in `files`. */
  readonly missingFiles: readonly string[];
}

/** Why an existing marker is unreadable; a fixed identifier, never a value from the file. */
export type RestoreMarkerUnreadableReason =
  /** The file holds no byte. */
  | 'empty'
  /** The file is larger than `RESTORE_MARKER_MAX_BYTES`, which no marker of this app is. */
  | 'too-large'
  /** Not a JSON object: truncated, cut short, or no JSON at all. */
  | 'syntax'
  /** No `marker_version` of a known kind, or a version-1 field is missing, mistyped or invalid. */
  | 'content';

/** What the bytes of an existing marker are (ADR-0012 §5). */
export type RestoreMarkerClassification =
  /** A marker of version 1 that passed every check. */
  | { readonly status: 'valid'; readonly marker: RestoreMarker }
  /** Says nothing, and stops nothing: a start does not decide by the marker (ADR-0055 §3). */
  | { readonly status: 'unreadable'; readonly reason: RestoreMarkerUnreadableReason }
  /** A positive `marker_version` this app does not know: `restore-recovery-failed`. */
  | { readonly status: 'unknown-version'; readonly markerVersion: number };

/** The names a marker can have. */
export type RestoreMarkerName = typeof RESTORE_MARKER_FILE | typeof RESTORE_ROLLBACK_MARKER_FILE;

/** What `readRestoreMarker` found at the name. */
export type RestoreMarkerReading =
  /** No entry at the name. */
  { readonly status: 'missing' } | RestoreMarkerClassification;

/**
 * Adapter: the file access of the marker, over expo-file-system on the device
 * (`expo-restore-marker-files.ts`). Paths are plain absolute paths; each call throws if it fails.
 */
export interface RestoreMarkerFiles {
  /** The app's document directory, a plain absolute path without trailing `/`. */
  readonly documentDirectory: string;
  /** File facts without following links (ADR-0015). */
  readonly fileStat: FileStat;
  /**
   * Creates the file at `path` and opens it for writing; throws for an existing file or folder.
   * Not an atomic exclusive create (see `expo-restore-marker-files.ts`): the caller checks with
   * `lstat` before and confirms the result after.
   */
  createNew(path: string): WritableFile;
  /** Opens the regular file at `path` read-only. */
  openForReading(path: string): ReadableFile;
  /** Renames a file within its folder, never through a link; throws if anything sits at `to`. */
  rename(from: string, to: string): void;
  /** Deletes the regular file `path`, never through a link. */
  removeFile(path: string): void;
}

/** Why the marker module refused a path; a fixed identifier, never the path. */
export type RestoreMarkerPathRefusal =
  /** `restore.json` or `restore-rollback.json` exists already. */
  | 'marker-exists'
  /** `restore.json.partial` exists already; the leftover cleanup has not removed it. */
  | 'partial-exists'
  /** The entry is no regular file: a link, a folder or another type. */
  | 'not-a-file'
  /** The entry does not resolve to the path it is named by: a link on the way. */
  | 'redirected';

/** A path was refused before anything was written, read or renamed through it. */
export class RestoreMarkerPathRefusedError extends Error {
  override readonly name = 'RestoreMarkerPathRefusedError';
  readonly code = 'restoreMarkerPathRefused';
  readonly reason: RestoreMarkerPathRefusal;

  constructor(reason: RestoreMarkerPathRefusal) {
    super(`the restore marker refused a path: ${reason}`);
    this.reason = reason;
  }
}

/** Why a marker could not be built; a fixed identifier, never a value. */
export type RestoreMarkerInvalidReason =
  /** A field breaks the rules of version 1 (path rule, sizes, duplicates, `created_at`). */
  | 'content'
  /** The encoded marker would exceed `RESTORE_MARKER_MAX_BYTES`. */
  | 'too-large';

/**
 * The marker to write breaks the rules of version 1. A bug of the caller: R1 and R6 checked every
 * path and size it comes from. Nothing was written.
 */
export class RestoreMarkerInvalidError extends Error {
  override readonly name = 'RestoreMarkerInvalidError';
  readonly code = 'restoreMarkerInvalid';
  readonly reason: RestoreMarkerInvalidReason;

  constructor(reason: RestoreMarkerInvalidReason) {
    super(`the restore marker is invalid: ${reason}`);
    this.reason = reason;
  }
}

/** The step of writing the marker that failed. */
export type RestoreMarkerWriteStep =
  /** Checking that neither marker nor partial file exists yet. */
  | 'check'
  /** Creating `restore.json.partial` and confirming where it landed. */
  | 'create'
  /** Writing its bytes. */
  | 'write'
  /** Closing it. */
  | 'close'
  /** Renaming it to `restore.json`. */
  | 'rename';

/**
 * Writing the marker failed; the restore has not reached its commit point unless
 * `markerMayExist` says otherwise. The original error is the hidden `cause`, never serialized;
 * `message` holds no path.
 */
export class RestoreMarkerWriteError extends Error {
  override readonly name = 'RestoreMarkerWriteError';
  readonly code = 'restoreMarkerWriteFailed';
  readonly step: RestoreMarkerWriteStep;
  /**
   * Whether an entry may still sit at `restore.json.partial`. A regular file there is removed by
   * the next leftover cleanup; a link or folder never is – a link makes that cleanup step fail.
   */
  readonly partialLeft: boolean;
  /**
   * Whether this run's write may have reached the commit point: true only if the rename failed
   * and `restore.json` could not be shown to be absent afterwards. Then the caller deletes nothing
   * and asks for a restart, so start-up recovery decides from the marker and the folders
   * (ADR-0012 §5).
   *
   * False says only that this run's marker did not land, not that no marker exists: a `check`
   * failure whose `cause` is `RestoreMarkerPathRefusedError` with reason `marker-exists` means a
   * `restore.json` or `restore-rollback.json` from an earlier run is there (not expected, since R0
   * does not start while one exists). The R9 caller then deletes nothing beyond R9's normal cleanup
   * before the commit point (`restore-staging/`, `pending.zip`, the picked file's copy), never the
   * marker, and asks for a restart (ADR-0012 §5), which leaves that marker to start-up recovery.
   */
  readonly markerMayExist: boolean;

  constructor(failure: WriteFailure, cause: unknown) {
    super(`the restore marker could not be written in ${failure.step}`);
    this.step = failure.step;
    this.partialLeft = failure.partialLeft;
    this.markerMayExist = failure.markerMayExist;
    // Non-enumerable, so serialising the error leaves the cause out; Hermes-safe like home-core.
    Object.defineProperty(this, 'cause', { value: cause, writable: true, configurable: true });
  }
}

/** What a failed write left behind. */
interface WriteFailure {
  readonly step: RestoreMarkerWriteStep;
  readonly partialLeft: boolean;
  readonly markerMayExist: boolean;
}

/** The step of reading the marker that failed. */
export type RestoreMarkerReadStep =
  /** `lstat` and `realpath` of `restore.json`, before it is opened. */
  | 'check'
  /** Opening, reading or closing it. */
  | 'read';

/**
 * The marker could not be read at all – a link or folder at its name, or an I/O error – so its
 * content is unknown. The start repair refuses a link or folder there before it reads; an I/O error
 * it only reports and goes on, since the marker decides no step (ADR-0055 §3). The original error is
 * the hidden `cause`; `message` holds no path.
 */
export class RestoreMarkerReadError extends Error {
  override readonly name = 'RestoreMarkerReadError';
  readonly code = 'restoreMarkerReadFailed';
  readonly step: RestoreMarkerReadStep;

  constructor(step: RestoreMarkerReadStep, cause: unknown) {
    super(`the restore marker could not be read in ${step}`);
    this.step = step;
    Object.defineProperty(this, 'cause', { value: cause, writable: true, configurable: true });
  }
}

/**
 * The bytes of `marker` as `restore.json` stores them: compact JSON in a fixed key order. Every
 * value is a number or passes the path rule, so the text is ASCII and each character one byte.
 *
 * @throws {RestoreMarkerInvalidError} if `marker` breaks the rules of version 1 – the same rules
 *   `classifyRestoreMarker` reads by – or would exceed `RESTORE_MARKER_MAX_BYTES`.
 */
export function encodeRestoreMarker(marker: RestoreMarker): Uint8Array {
  const json = {
    marker_version: RESTORE_MARKER_VERSION,
    created_at: marker.createdAt,
    safety: marker.safety,
    files: marker.files.map((file) => ({ path: file.path, size: file.size })),
    missing_files: [...marker.missingFiles],
  };
  if (readMarkerV1(json) === null) throw new RestoreMarkerInvalidError('content');
  const text = JSON.stringify(json);
  if (text.length > RESTORE_MARKER_MAX_BYTES) throw new RestoreMarkerInvalidError('too-large');
  return Uint8Array.from(text, (character) => character.charCodeAt(0));
}

/**
 * What the bytes of an existing `restore.json` are (ADR-0012 §5). Pure; never throws.
 *
 * The bytes are read as Latin-1, one character per byte, so the version of any JSON object is
 * found whatever its encoding: JSON's structure is ASCII, and other bytes can only sit inside
 * strings. Version 1 allows ASCII only (the path rule, the `safety` values), so a byte above 0x7F
 * makes it `unreadable`, while a newer version stays `unknown-version`.
 *
 * Unknown fields of a version-1 marker are ignored, like unknown manifest fields (ADR-0012 §1):
 * a newer app may add one an older one can safely skip; anything else needs a new
 * `marker_version`. Only a positive safe integer other than 1 counts as an unknown version; a
 * missing or malformed `marker_version` is `unreadable` (`content`).
 */
export function classifyRestoreMarker(bytes: Uint8Array): RestoreMarkerClassification {
  if (bytes.length === 0) return unreadable('empty');
  if (bytes.length > RESTORE_MARKER_MAX_BYTES) return unreadable('too-large');
  const json = parseJsonObject(latin1(bytes));
  if (json === null) return unreadable('syntax');
  const version = field(json, 'marker_version');
  if (version === RESTORE_MARKER_VERSION) {
    const marker = readMarkerV1(json);
    return marker === null ? unreadable('content') : { status: 'valid', marker };
  }
  if (typeof version === 'number' && Number.isSafeInteger(version) && version > 0) {
    return { status: 'unknown-version', markerVersion: version };
  }
  return unreadable('content');
}

/**
 * R9: writes `restore.json` for `marker` – as `restore.json.partial`, created new, fully written
 * and closed, then renamed. Returns once the rename has landed: the restore's commit point.
 *
 * The caller holds the data lock and ran R0's leftover cleanup, so neither marker nor partial file
 * exists; if one does, nothing is written.
 *
 * @throws {RestoreMarkerInvalidError} if `marker` breaks the rules of version 1 (nothing touched).
 * @throws {RestoreMarkerWriteError} for every other failure, with what it left behind.
 */
export async function writeRestoreMarker(
  files: RestoreMarkerFiles,
  marker: RestoreMarker,
): Promise<void> {
  const bytes = encodeRestoreMarker(marker);
  const run: WriteRun = { step: 'check', partial: null, handle: null };
  try {
    await writeSteps(files, bytes, run);
  } catch (error) {
    throw failedWrite(files, run, error);
  }
}

/**
 * Reads the marker `name` and classifies it (`classifyRestoreMarker`). Never follows a link: the
 * entry must be a regular file by `lstat` at exactly `realpath(<document>)/<name>`.
 *
 * @throws {RestoreMarkerReadError} if a link or another entry sits at the name, or the file
 *   cannot be read; bad content never throws.
 */
export async function readRestoreMarker(
  files: RestoreMarkerFiles,
  name: RestoreMarkerName = RESTORE_MARKER_FILE,
): Promise<RestoreMarkerReading> {
  const path = joinPath(files.documentDirectory, name);
  let size: number;
  try {
    if (files.fileStat.lstat(path) === null) return { status: 'missing' };
    size = confirmRegularFile(files, path);
  } catch (error) {
    throw new RestoreMarkerReadError('check', error);
  }
  if (size > RESTORE_MARKER_MAX_BYTES) return unreadable('too-large');
  let bytes: Uint8Array | null;
  try {
    bytes = await readAll(files.openForReading(path));
  } catch (error) {
    throw new RestoreMarkerReadError('read', error);
  }
  return bytes === null ? unreadable('too-large') : classifyRestoreMarker(bytes);
}

/** The state of one write, for the cleanup and the step of a failure. */
interface WriteRun {
  step: RestoreMarkerWriteStep;
  /** `restore.json.partial` once this run created it and confirmed it is a file there. */
  partial: string | null;
  /** The open partial file until it is closed. */
  handle: WritableFile | null;
}

/** The marker's paths in the document directory. */
interface MarkerPaths {
  readonly marker: string;
  readonly rollback: string;
  readonly partial: string;
}

function markerPaths(documentDirectory: string): MarkerPaths {
  const marker = joinPath(documentDirectory, RESTORE_MARKER_FILE);
  return {
    marker,
    rollback: joinPath(documentDirectory, RESTORE_ROLLBACK_MARKER_FILE),
    partial: `${marker}${PARTIAL_SUFFIX}`,
  };
}

/** Check → create → write → close → rename, each only after the one before passed. */
async function writeSteps(
  files: RestoreMarkerFiles,
  bytes: Uint8Array,
  run: WriteRun,
): Promise<void> {
  const { fileStat } = files;
  const paths = markerPaths(files.documentDirectory);
  if (fileStat.lstat(paths.marker) !== null || fileStat.lstat(paths.rollback) !== null) {
    throw new RestoreMarkerPathRefusedError('marker-exists');
  }
  if (fileStat.lstat(paths.partial) !== null) {
    throw new RestoreMarkerPathRefusedError('partial-exists');
  }

  run.step = 'create';
  run.handle = files.createNew(paths.partial);
  confirmRegularFile(files, paths.partial);
  run.partial = paths.partial;

  run.step = 'write';
  await run.handle.writeBytes(bytes);

  run.step = 'close';
  const handle = run.handle;
  run.handle = null;
  handle.close();

  run.step = 'rename';
  confirmRegularFile(files, paths.partial);
  files.rename(paths.partial, paths.marker);
}

/**
 * Throws unless the entry at `path` – directly in the document directory – is a regular file by
 * `lstat` and resolves to exactly `realpath(<document>)/<name>`, so no link sits at it or on the
 * way to it. Links above the document directory (`/var` → `/private/var` on iOS) are fine.
 *
 * @returns the file's size by `lstat`.
 */
function confirmRegularFile(files: RestoreMarkerFiles, path: string): number {
  const { fileStat, documentDirectory } = files;
  const entry = fileStat.lstat(path);
  if (entry?.type !== 'file') throw new RestoreMarkerPathRefusedError('not-a-file');
  const expected = fileStat.realpath(documentDirectory) + path.slice(documentDirectory.length);
  if (fileStat.realpath(path) !== expected) throw new RestoreMarkerPathRefusedError('redirected');
  return entry.size;
}

/**
 * Cleans up after a failed step and describes what is left: closes the partial file if it is
 * still open, removes it if this run created it there, and checks `restore.json` after a failed
 * rename.
 */
function failedWrite(
  files: RestoreMarkerFiles,
  run: WriteRun,
  error: unknown,
): RestoreMarkerWriteError {
  closeAfterFailure(run);
  const markerPath = markerPaths(files.documentDirectory).marker;
  const partialLeft = !removedOwnPartial(files, run);
  const markerMayExist = run.step === 'rename' && !isProvablyAbsent(files.fileStat, markerPath);
  return new RestoreMarkerWriteError({ step: run.step, partialLeft, markerMayExist }, error);
}

/**
 * Closes the partial file after a failure. An error of this close is dropped on purpose: the
 * failure that got here is the one reported, and the partial file is removed or left for the
 * leftover cleanup either way – it never becomes the marker.
 */
function closeAfterFailure(run: WriteRun): void {
  const handle = run.handle;
  run.handle = null;
  if (handle === null) return;
  try {
    handle.close();
  } catch {
    // Dropped, see above.
  }
}

/**
 * Removes `restore.json.partial` if this run created it and it is still a regular file there,
 * reached without a link. Returns whether no partial file is left; false if it stays, also when
 * removing it failed – the leftover cleanup removes it then.
 */
function removedOwnPartial(files: RestoreMarkerFiles, run: WriteRun): boolean {
  const partialPath = markerPaths(files.documentDirectory).partial;
  if (run.partial === null) return isProvablyAbsent(files.fileStat, partialPath);
  try {
    if (files.fileStat.lstat(partialPath) === null) return true;
    confirmRegularFile(files, partialPath);
    files.removeFile(partialPath);
    return true;
  } catch {
    // Not dropped: the result says the partial file is left, which the caller reports.
    return false;
  }
}

/** Whether `lstat` shows that nothing sits at `path`; false if it cannot tell. */
function isProvablyAbsent(fileStat: FileStat, path: string): boolean {
  try {
    return fileStat.lstat(path) === null;
  } catch {
    // Not dropped: "cannot tell" is the answer, and the caller treats it as present.
    return false;
  }
}

/**
 * Reads the whole file and closes it, also after a failure. Returns null, without reading, if its
 * size exceeds `RESTORE_MARKER_MAX_BYTES`. A failure of the read wins over a failure to close.
 */
async function readAll(handle: ReadableFile): Promise<Uint8Array | null> {
  let bytes: Uint8Array | null;
  try {
    bytes = await readWithinCap(handle);
  } catch (error) {
    try {
      handle.close();
    } catch {
      // Dropped: the read's error is the one reported, and nothing was written.
    }
    throw error;
  }
  handle.close();
  return bytes;
}

async function readWithinCap(handle: ReadableFile): Promise<Uint8Array | null> {
  const size = handle.size;
  if (size !== null && size > RESTORE_MARKER_MAX_BYTES) return null;
  const chunks: Uint8Array[] = [];
  const length = await readFileChunks(handle, (chunk) => {
    chunks.push(chunk);
  });
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function unreadable(reason: RestoreMarkerUnreadableReason): RestoreMarkerClassification {
  return { status: 'unreadable', reason };
}

/** One character per byte (Latin-1); see `classifyRestoreMarker`. */
function latin1(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let start = 0; start < bytes.length; start += DECODE_CHUNK_BYTES) {
    parts.push(String.fromCharCode(...bytes.subarray(start, start + DECODE_CHUNK_BYTES)));
  }
  return parts.join('');
}

/** The JSON object `text` holds, or null if it is no JSON or no object (an array included). */
function parseJsonObject(text: string): object | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    // Not dropped: "no JSON" is the answer, which the caller reports as `syntax`.
    return null;
  }
  return isObject(json) ? json : null;
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The value of `key` in `json`, or `undefined`. */
function field(json: object, key: string): unknown {
  return Reflect.get(json, key) as unknown;
}

/**
 * The marker a version-1 object holds, or null at the first rule it breaks. Unknown fields are
 * ignored. The arrays are checked against their cap before any element is looked at.
 */
function readMarkerV1(json: object): RestoreMarker | null {
  const createdAt = field(json, 'created_at');
  const safety = field(json, 'safety');
  if (!isCreatedAt(createdAt) || (safety !== 'zip' && safety !== 'folder')) return null;
  const files = readFiles(field(json, 'files'));
  const missingFiles = readMissingFiles(field(json, 'missing_files'));
  if (files === null || missingFiles === null) return null;
  const staged = new Set(files.map((file) => file.path));
  if (missingFiles.some((path) => staged.has(path))) return null;
  return { createdAt, safety, files, missingFiles };
}

function isCreatedAt(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= CREATED_AT_MAX
  );
}

function isSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** `files`: at most the cap, each a stored path with a size, each path once. */
function readFiles(value: unknown): RestoreMarkerFile[] | null {
  if (!Array.isArray(value) || value.length > RESTORE_MARKER_MAX_ITEMS) return null;
  const files: RestoreMarkerFile[] = [];
  const seen = new Set<string>();
  for (const item of value as readonly unknown[]) {
    if (!isObject(item)) return null;
    const path = field(item, 'path');
    const size = field(item, 'size');
    if (!isStoredFilePath(path) || !isSize(size) || seen.has(path)) return null;
    seen.add(path);
    files.push({ path, size });
  }
  return files;
}

/** `missing_files`: at most the cap, each a stored path, each once. */
function readMissingFiles(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > RESTORE_MARKER_MAX_ITEMS) return null;
  const paths = value as readonly unknown[];
  if (!paths.every(isStoredFilePath)) return null;
  return new Set(paths).size === paths.length ? [...paths] : null;
}
