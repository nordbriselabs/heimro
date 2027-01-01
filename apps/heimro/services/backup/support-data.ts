/**
 * Support data (ADR-0012 §6, §7, §9; #162): the way out of a dead end, so the user can always get
 * photos and invoices out. A ZIP of stored entries written by home-core's STORE-only writer: a
 * small `manifest.json` first, then the known layout of every data folder found
 * (`support-data-sources.ts`). With a working app it can also hold only the copies from before a restore
 * (`copies-before-restore`, ADR-0061 §3). It is no backup – its `format` is `nordbrise-home-support-data`, so
 * the restore rejects it as `backup-not-recognized` (R1) – and not part of format v1.
 *
 * `writeSupportData` runs its steps in a fixed order, all under the data lock with every write
 * blocked (§6), so neither a backup, restore or housekeeping nor a repository write changes the
 * data while it is read – `home.db` and `home.db-wal` are copied as raw bytes:
 * 1. delete the previous support data (a new one replaces it); an entry support data never
 *    writes is left as it is and does not block the new one;
 * 2. checkpoint the live connection (ADR-0028 §2), if one is open and its setup ran, so
 *    `home.db-wal` holds no superseded frames of purged rows; its outcome goes into the manifest
 *    as `wal_checkpoint`, and no outcome, not even a throw, stops the support data (ADR-0012 §9);
 *    the counts of earlier checkpoints that missed go in as `wal_checkpoint_misses`, and the
 *    purged rows' files the purges left on the device as `purge_files_kept` (ADR-0026 §4);
 * 3. find the files and check the space: archive size plus the 200 MB reserve, before anything is
 *    written;
 * 4. read every file once for its CRC-32, each size compared with what `lstat` reported. A file
 *    that cannot be read is left out and counted, like an entry step 3 could not examine
 *    (ADR-0050): the counts go into the manifest as `missing` and to the screen. Only if nothing
 *    is left to pack does the write fail;
 * 5. write `<cache>/support/<random 128-bit name>/<name>.zip.partial`, each file read again and
 *    checked against step 4, then rename it to `<name>.zip`.
 *
 * On any failure everything support data wrote under `<cache>/support/` is deleted again. The data
 * folders are only read.
 *
 * Deleting never goes through a link: `fileStat.lstat` decides (a link is never a folder or a file
 * to it), and `<cache>/support` must resolve to itself. That holds for every removal – before a
 * write, when the user leaves the screen and at app start, where the start cleanup run calls
 * `removeSupportData` under the data lock (ADR-0025 §1). It deletes only files named after
 * `SUPPORT_FILE_BASE_NAMES`, so every file support data ever wrote is found. Errors and their
 * messages hold codes only, never a path or a file name (ADR-0012 §11).
 */
import {
  checkpointWal,
  crc32,
  planStoredZip,
  STORAGE_RESERVE_BYTES,
  storedZipCentralHeader,
  storedZipEndRecords,
  storedZipLocalHeader,
  type StoredZipEntry,
  type StoredZipPlan,
  type SyncDatabase,
} from '@nordbrise/home-core';

import { joinPath } from '../database/paths';
import type { KeptPurgedFilesCounts } from '../housekeeping/kept-purged-files';
import {
  WAL_CHECKPOINT_MISSES,
  type WalCheckpointMissCount,
  type WalCheckpointMissCounts,
} from '../housekeeping/wal-checkpoint-misses';
import { PARTIAL_SUFFIX, ZIP_SUFFIX } from './backup-layout';
import {
  cacheCopyKind,
  isCacheCopyPath,
  randomFolderName,
  removeCacheCopies,
  type CacheCopyFiles,
} from './cache-copies';
import type { JudgedCopies } from './copies-before-restore';
import type { DataLock } from './data-lock';
import { FileTruncatedError, readFileChunks, type ReadableFileHandle } from './file-digest';
import { checkedFreeStorage } from './snapshot-files';
import { isIncomplete, type GapTolerantFiles, type MissingSupportData } from './support-data-gaps';
import {
  findCopiesBeforeRestoreSources,
  findSupportDataSources,
  SupportDataSourceOutsideError,
  type FoundSupportData,
  type SupportDataSource,
} from './support-data-sources';

/** `<cache>/support/`: the one folder support data lives in. */
export const SUPPORT_FOLDER = 'support';

/** The `format` of the support data manifest; anything but `nordbrise-home-backup` (R1). */
export const SUPPORT_DATA_FORMAT = 'nordbrise-home-support-data';

/** The `format_version` of the support data manifest. */
export const SUPPORT_DATA_FORMAT_VERSION = 1;

/** The first entry, as in a backup, so a reader finds the `format` where it looks first. */
const MANIFEST_ENTRY = 'manifest.json';

/**
 * Every base name support data has ever been written under (`<name>.zip`, `<name>.zip.partial`),
 * one per UI text `supportData.fileName` of any locale and app version. Append-only: never
 * remove or change a name, or support data written under it would no longer be deleted on start
 * and would stay as an unencrypted full copy in the cache (ADR-0012 §6). A name must be plain
 * ASCII (`[A-Za-z0-9][A-Za-z0-9._-]*`) and must never match a backup's name, so deleting by it can
 * never delete a backup. `support-data.test.ts` checks every locale's `supportData.fileName`
 * against this list, so renaming the text fails CI until the new name is appended here.
 */
export const SUPPORT_FILE_BASE_NAMES: readonly string[] = Object.freeze([
  'Wallory-Supportdaten-kein-Backup',
  'Heimro-Supportdaten-kein-Backup',
]);

const SEPARATOR = '/';

/** The support data files in the cache, finished or partial. */
const SUPPORT_COPIES = cacheCopyKind(SUPPORT_FOLDER, SUPPORT_FILE_BASE_NAMES);

/**
 * Whether `path` names a finished support data ZIP, `<cache>/support/<32 hex>/<known name>.zip`. By
 * its name only: it reads nothing.
 */
export function isSupportDataZipPath(cacheDirectory: string, path: string): boolean {
  return isCacheCopyPath(SUPPORT_COPIES, cacheDirectory, path);
}

/**
 * The dead ends of ADR-0012 §9 that offer support data, in the order of the list in ADR-0019 §2
 * (which also takes in ADR-0014 §7.11 and ADR-0017 §3.3), plus `restore-staging-failed` of
 * ADR-0030 §5 and `data-folder-unexpected` of ADR-0051; the manifest's `state`. It says which
 * `state` support data may carry, not when the screen offers it: that follows each code's next step.
 * `backup-too-large` is one for every cap, because while a cap of format v1 is in the way no backup
 * can be made and support data is the only way to get photos and invoices out.
 *
 * `copies-before-restore` is no dead end (ADR-0061 §3): the app works, and the user shares only the copies
 * from before a restore. The values are permanent: support reads files of every app version.
 */
export const SUPPORT_DATA_STATES = [
  'restore-recovery-failed',
  'snapshot-damaged',
  'snapshot-failed',
  'restore-check-failed',
  'archive-failed',
  'backup-too-large',
  'restore-staging-failed',
  'data-folder-unexpected',
  'copies-before-restore',
] as const;

/** What support data is written for: a dead end (ADR-0012 §9), or `copies-before-restore`. */
export type SupportDataState = (typeof SUPPORT_DATA_STATES)[number];

/** The state whose support data also holds `snapshots/`: `data/` may be lost (ADR-0051 §2). */
const STATE_WITH_SNAPSHOTS: SupportDataState = 'data-folder-unexpected';

/** The state whose support data holds only the copies from before a restore (ADR-0061 §3). */
const STATE_WITH_COPIES_ONLY: SupportDataState = 'copies-before-restore';

/**
 * The manifest's `wal_checkpoint` (ADR-0028 §2): what the checkpoint before packing did. The three
 * outcomes of home-core's `checkpointWal`, `failed` for a throw, and `no-connection` when no live
 * connection was open or its setup had not run. A code only: never a path, an ID or an error text.
 */
export const SUPPORT_WAL_CHECKPOINTS = [
  'truncated',
  'blocked',
  'not-wal',
  'failed',
  'no-connection',
] as const;

/** The outcome of the checkpoint before the support data is packed. */
export type SupportWalCheckpoint = (typeof SUPPORT_WAL_CHECKPOINTS)[number];

/** `app.id` and `app.version`: plain ASCII, as the backup manifest writes them. */
const APP_FIELD = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,254}$/;

/** The CRC-32 the space check plans with: the archive's size does not depend on it. */
const UNKNOWN_CRC32 = 0;

/** A file opened for reading; closed on every path. */
export type ReadableFile = ReadableFileHandle & { close(): void };

/** The partial file, created new and opened for writing; closed on every path. */
export interface WritableFile {
  /** Writes `bytes` at the current offset and moves it on. */
  writeBytes(bytes: Uint8Array): Promise<void>;
  close(): void;
}

/**
 * Adapter: the file access of support data, over expo-file-system on the device and an in-memory
 * fake in tests. Paths are plain absolute paths; each call throws if it fails.
 */
export interface SupportDataFiles extends GapTolerantFiles, CacheCopyFiles {
  /** Creates the folder `path`, whose parent exists; throws if anything sits at `path`. */
  createDirectory(path: string): void;
  /** The free bytes on the volume (`Paths.availableDiskSpace`); null if unknown. */
  availableDiskSpace(): number | null;
  /** Opens the regular file at `path` read-only. */
  openForReading(path: string): ReadableFile;
  /** Creates the file at `path` new – never over an existing entry – and opens it for writing. */
  createNew(path: string): WritableFile;
  /** Renames a file within its folder; throws if anything sits at `to`. */
  rename(from: string, to: string): void;
}

/** The `app` fields of the manifest (`BACKUP_APP` in the app). */
export interface SupportDataApp {
  readonly id: string;
  readonly version: string;
}

/** What `writeSupportData` needs. */
export interface WriteSupportDataOptions {
  /** The app's document directory, a plain absolute path without trailing `/`. */
  readonly documentDirectory: string;
  readonly files: SupportDataFiles;
  /** The app-wide data lock (ADR-0012 B1): no data operation runs while support data is read. */
  readonly lock: DataLock;
  /** The clock, in ms UTC, for `created_at`. */
  readonly now: () => number;
  /** Fills the array with cryptographically random bytes in place (`Crypto.getRandomValues`). */
  readonly randomValues: (array: Uint8Array) => void;
  readonly app: SupportDataApp;
  /** The dead end the user is in (ADR-0012 §9), or `copies-before-restore`. */
  readonly state: SupportDataState;
  /**
   * Which of the entries with these names in `snapshots/` are from before a restore
   * (`judgeCopiesBeforeRestore`). Called only for `copies-before-restore`, once, under the lock.
   */
  readonly judgeCopies: (names: readonly string[]) => Promise<JudgedCopies>;
  /**
   * The file name without `.zip`, from i18n; it says that this is no backup (ADR-0012 §6). Must
   * be one of `SUPPORT_FILE_BASE_NAMES`, so the start can delete it again.
   */
  readonly fileBaseName: string;
  /**
   * The live connection to checkpoint before packing (ADR-0028 §2), or null if none is open or its
   * setup did not run (`checkpointConnection`). Called once, under the lock with writes blocked.
   */
  readonly liveDatabase: () => SyncDatabase | null;
  /**
   * The counts of WAL checkpoints that missed in this session (ADR-0028 §2 "Counting";
   * `sessionWalCheckpointMisses`), for the manifest's `wal_checkpoint_misses`. Called once, after
   * the checkpoint before packing, which it does not count.
   */
  readonly walCheckpointMisses: () => WalCheckpointMissCounts;
  /**
   * The purged rows' files the purges of this session left on the device (ADR-0026 §4; #167;
   * `sessionKeptPurgedFiles`), for the manifest's `purge_files_kept`. Called once; reading never
   * resets the pending note.
   */
  readonly purgeFilesKept: () => KeptPurgedFilesCounts;
}

/** A finished support data file, ready for `shareAsync`. */
export interface WrittenSupportData {
  /** The plain absolute path of the `.zip`. */
  readonly path: string;
  /** Its size in bytes. */
  readonly size: number;
  /** What it lacks, as its manifest says (ADR-0050); the screen tells the user. */
  readonly missing: MissingSupportData;
}

/** Why no support data was written, discriminated by `code`. */
export type SupportDataFailure =
  /**
   * Too little free storage for the archive plus the reserve (ADR-0012 §7). The app offers
   * "Speicher verwalten" only, never to delete a backup: in a dead end a backup may be the only
   * restorable copy.
   */
  | {
      readonly code: 'insufficient-storage';
      readonly bytesNeeded: number;
      readonly bytesAvailable: number;
    }
  | {
      readonly code: 'support-data-failed';
      /**
       * `file-changed`: a file's size or content changed while it was read; trying again can
       * help. `nothing-found`: there is nothing support data packs, and nothing it could not read.
       * `error`: any other failure – an I/O error, a broken port, a bug.
       */
      readonly reason: 'file-changed' | 'nothing-found' | 'error';
    };

/**
 * The only error `writeSupportData` rejects with. The error that caused it is the hidden `cause`
 * (dev logs only, never in a report or on screen: it can name a path).
 */
export class SupportDataError extends Error {
  override readonly name = 'SupportDataError';
  readonly detail: SupportDataFailure;

  constructor(detail: SupportDataFailure, cause?: unknown) {
    super(detail.code);
    this.detail = detail;
    // Non-enumerable, so serialising the error leaves the cause out.
    if (cause !== undefined) {
      Object.defineProperty(this, 'cause', { value: cause, writable: true, configurable: true });
    }
  }
}

/**
 * `<cache>/support` is not what support data writes, and the unexpected entry was left as it is.
 * `not-a-folder`: `<cache>/support` itself is no folder, or not the folder it names (a link);
 * nothing was deleted. `unknown-entry`: it holds an entry of another name or type, or a link;
 * every known entry was deleted all the same. `message` holds no path.
 */
export class SupportFolderUnexpectedError extends Error {
  override readonly name = 'SupportFolderUnexpectedError';
  readonly code = 'supportFolderUnexpected';
  readonly reason: 'not-a-folder' | 'unknown-entry';

  constructor(reason: SupportFolderUnexpectedError['reason']) {
    super(`the support data folder is unexpected: ${reason}`);
    this.reason = reason;
  }
}

/**
 * A file's size or content differed between `lstat`, the CRC-32 pass and the write. Internal;
 * mapped to `support-data-failed` `file-changed`.
 */
class SupportFileChangedError extends Error {
  override readonly name = 'SupportFileChangedError';

  constructor() {
    super('a support data file changed while it was read');
  }
}

/**
 * Something is there, but not one file of it can be read, so the ZIP would hold the manifest alone.
 * Mapped to `support-data-failed` `error`.
 */
export class SupportDataUnreadableError extends Error {
  override readonly name = 'SupportDataUnreadableError';

  constructor() {
    super('no support data file can be read');
  }
}

/**
 * The archive written differs from the one planned. A bug; mapped to `support-data-failed`
 * `error`.
 */
class SupportArchiveMismatchError extends Error {
  override readonly name = 'SupportArchiveMismatchError';

  constructor() {
    super('the support data archive differs from its plan');
  }
}

/**
 * The bytes of `manifest.json`: `format`, `format_version`, `app`, `created_at` (ms UTC), `state`,
 * `wal_checkpoint` and `wal_checkpoint_misses` – no entry list (the central directory has it), so
 * it stays small and R1 always reads it as `backup-not-recognized`, never as too large. ASCII only.
 *
 * `wal_checkpoint_misses` has one object per outcome of `WAL_CHECKPOINT_MISSES` (`blocked`,
 * `not-wal`, `failed`), each `{ "count": <n>, "last_at": <ms UTC or null> }`: counts and times
 * only, never an ID, a path or an error text (ADR-0028 §2).
 *
 * `purge_files_kept` is `{ "manual": <n>, "automatic": <n>, "pending": <n> }`: the purged rows'
 * files the purges of this session left on the device, and those whose note is not shown yet
 * (ADR-0026 §4; #167). Counts only.
 *
 * `missing` is `{ "database_files": <n>, "wal_files": <n>, "stored_files": <n>, "folders": <n> }`
 * (ADR-0050): what is on the device but not in the ZIP. Always written; support data without it is
 * from an older app version. Counts only.
 *
 * @throws {RangeError} if `createdAt` is no safe integer ≥ 0, or `state`, `walCheckpoint`,
 *   a count of `walCheckpointMisses`, `purgeFilesKept` or `missing` or an `app` field is not of its
 *   form.
 */
export function encodeSupportDataManifest(input: {
  readonly app: SupportDataApp;
  readonly createdAt: number;
  readonly state: SupportDataState;
  readonly walCheckpoint: SupportWalCheckpoint;
  readonly walCheckpointMisses: WalCheckpointMissCounts;
  readonly purgeFilesKept: KeptPurgedFilesCounts;
  readonly missing: MissingSupportData;
}): Uint8Array {
  const { app, createdAt, state, walCheckpoint, walCheckpointMisses, purgeFilesKept } = input;
  if (!Number.isSafeInteger(createdAt) || createdAt < 0) {
    throw new RangeError('created_at must be a non-negative safe integer');
  }
  // Checked at runtime too: the types are erased, and the manifest must never hold anything else.
  if (!SUPPORT_DATA_STATES.includes(state)) {
    throw new RangeError('state must be one of SUPPORT_DATA_STATES');
  }
  if (!SUPPORT_WAL_CHECKPOINTS.includes(walCheckpoint)) {
    throw new RangeError('wal_checkpoint must be a code of ADR-0028 §2');
  }
  if (!APP_FIELD.test(app.id) || !APP_FIELD.test(app.version)) {
    throw new RangeError('app.id and app.version must be plain ASCII');
  }
  const json = JSON.stringify({
    format: SUPPORT_DATA_FORMAT,
    format_version: SUPPORT_DATA_FORMAT_VERSION,
    app: { id: app.id, version: app.version },
    created_at: createdAt,
    state,
    wal_checkpoint: walCheckpoint,
    wal_checkpoint_misses: encodedMisses(walCheckpointMisses),
    purge_files_kept: encodedKeptFiles(purgeFilesKept),
    missing: encodedMissing(input.missing),
  });
  // Every character is ASCII (checked above), so one character is one UTF-8 byte.
  return Uint8Array.from(json, (character) => character.charCodeAt(0));
}

/**
 * The manifest's `wal_checkpoint_misses`, built from the known outcomes only, so nothing else of
 * `misses` can reach the manifest.
 *
 * @throws {RangeError} if an outcome is missing or a count or time is no safe integer ≥ 0.
 */
function encodedMisses(
  misses: WalCheckpointMissCounts,
): Record<string, { count: number; last_at: number | null }> {
  const encoded: Record<string, { count: number; last_at: number | null }> = {};
  for (const outcome of WAL_CHECKPOINT_MISSES) {
    const miss: WalCheckpointMissCount | undefined = misses[outcome];
    if (
      miss === undefined ||
      !isCount(miss.count) ||
      (miss.lastAt !== null && !isCount(miss.lastAt))
    ) {
      throw new RangeError('wal_checkpoint_misses must hold a count and a time per outcome');
    }
    encoded[outcome] = { count: miss.count, last_at: miss.lastAt };
  }
  return encoded;
}

/**
 * The manifest's `purge_files_kept`, built from the three known counts only.
 *
 * @throws {RangeError} if a count is no safe integer ≥ 0.
 */
function encodedKeptFiles(kept: KeptPurgedFilesCounts): KeptPurgedFilesCounts {
  const { manual, automatic, pending } = kept;
  if (!isCount(manual) || !isCount(automatic) || !isCount(pending)) {
    throw new RangeError('purge_files_kept must hold three counts');
  }
  return { manual, automatic, pending };
}

/**
 * The manifest's `missing`, built from the four known counts only.
 *
 * @throws {RangeError} if a count is no safe integer ≥ 0.
 */
function encodedMissing(missing: MissingSupportData): Record<string, number> {
  const { databaseFiles, walFiles, storedFiles, folders } = missing;
  if (![databaseFiles, walFiles, storedFiles, folders].every(isCount)) {
    throw new RangeError('missing must hold four counts');
  }
  return {
    database_files: databaseFiles,
    wal_files: walFiles,
    stored_files: storedFiles,
    folders,
  };
}

/** A safe integer ≥ 0. */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Writing support data copies the database as raw bytes: a write in between would tear it. */
const BLOCKS_WRITES = { blocksWrites: true } as const;

/** Deleting support data touches only `<cache>/support/`, never the data a write changes. */
const LETS_WRITES_THROUGH = { blocksWrites: false } as const;

/**
 * Writes new support data and returns where it lies. Runs under `options.lock` and blocks every
 * write until it settles (ADR-0012 §6); the previous support data is deleted first.
 *
 * @throws {SupportDataError} only: `insufficient-storage`, or `support-data-failed` with reason
 *   `file-changed`, `nothing-found` or `error`. What it wrote under `<cache>/support/` is deleted
 *   before it rejects; if that fails too, the next start deletes it.
 */
export function writeSupportData(options: WriteSupportDataOptions): Promise<WrittenSupportData> {
  return options.lock.runExclusive(async () => {
    try {
      return await writeSteps(options);
    } catch (error) {
      throw toSupportDataError(error, () => removeSupportData(options.files));
    }
  }, BLOCKS_WRITES);
}

/**
 * Deletes every support data file and folder under `<cache>/support/`, under `lock`, so it never
 * runs in the middle of a write and a write that started before it is deleted too. For leaving
 * the screen. Decides with `fileStat` like `removeSupportData`. A failed delete is tried once more,
 * still under the same lock: a second turn could delete the file of a write queued in between.
 *
 * @throws {SupportFolderUnexpectedError} as `removeSupportData` does.
 * @throws whatever the file operations throw.
 */
export function discardSupportData(files: SupportDataFiles, lock: DataLock): Promise<void> {
  return lock.runExclusive(async () => {
    try {
      removeSupportData(files);
    } catch {
      removeSupportData(files);
    }
  }, LETS_WRITES_THROUGH);
}

/**
 * Deletes every support data file and folder under `<cache>/support/`, then the folder itself;
 * nothing else, and never through a link (`removeCacheCopies`). Call it under the data lock.
 *
 * @throws {SupportFolderUnexpectedError} `not-a-folder` (nothing deleted) or `unknown-entry`
 *   (every known entry deleted).
 * @throws whatever the file operations throw.
 */
export function removeSupportData(files: SupportDataFiles): void {
  const removal = removeCacheCopies(files, SUPPORT_COPIES);
  if (removal !== 'removed') throw new SupportFolderUnexpectedError(removal);
}

/**
 * Step 1: deletes the previous support data. An entry support data never wrote stays and does not
 * block the new file (its folder name is random, 128 bits); only a `<cache>/support` that is no
 * folder of its own ends the write.
 */
function removePreviousSupportData(files: SupportDataFiles): void {
  try {
    removeSupportData(files);
  } catch (error) {
    if (error instanceof SupportFolderUnexpectedError && error.reason === 'unknown-entry') return;
    throw error;
  }
}

/** The write only uses a name the start knows, so the file never outlives the next start. */
function assertKnownFileBaseName(fileBaseName: string): void {
  if (!SUPPORT_FILE_BASE_NAMES.includes(fileBaseName)) {
    throw new RangeError('the support data file name is not in SUPPORT_FILE_BASE_NAMES');
  }
}

/** One packed file after the CRC-32 pass. */
interface CheckedSource extends SupportDataSource {
  readonly crc32: number;
}

/** Steps 1–5 of the module comment. */
async function writeSteps(options: WriteSupportDataOptions): Promise<WrittenSupportData> {
  const { files } = options;
  assertKnownFileBaseName(options.fileBaseName);
  removePreviousSupportData(files);
  // Before the files are found: the checkpoint changes the sizes `lstat` reports.
  const walCheckpoint = checkpointLiveDatabase(options.liveDatabase);

  const facts = {
    app: options.app,
    createdAt: options.now(),
    state: options.state,
    walCheckpoint,
    walCheckpointMisses: options.walCheckpointMisses(),
    purgeFilesKept: options.purgeFilesKept(),
  };
  const found = await findSources(options);
  if (found.sources.length === 0 && !isIncomplete(found.missing)) {
    throw new SupportDataError({ code: 'support-data-failed', reason: 'nothing-found' });
  }
  // Before the long read of step 4, so a full device is reported at once.
  checkSpace(encodeSupportDataManifest({ ...facts, missing: found.missing }), found.sources, files);
  const { checked, missing } = await checksumSources(found, files);
  if (checked.length === 0) throw new SupportDataUnreadableError();
  const manifest = encodeSupportDataManifest({ ...facts, missing });
  // Again: step 4 may have left files out and changed the manifest.
  const checkedSize = checkSpace(manifest, checked, files);
  const plan = planStoredZip(zipEntries(manifest, checked));
  if (plan.archiveSize !== checkedSize) throw new SupportArchiveMismatchError();

  const supportPath = joinPath(files.cacheDirectory, SUPPORT_FOLDER);
  const folderPath = joinPath(supportPath, randomFolderName(options.randomValues));
  // Kept if step 1 left an unknown entry in it; step 1 checked that it is a folder of its own.
  if (files.fileStat.lstat(supportPath) === null) files.createDirectory(supportPath);
  files.createDirectory(folderPath);
  const finalPath = joinPath(folderPath, `${options.fileBaseName}${ZIP_SUFFIX}`);
  const partialPath = `${finalPath}${PARTIAL_SUFFIX}`;
  await writeArchive({ plan, manifest, sources: checked, files, partialPath });
  files.rename(partialPath, finalPath);
  return { path: finalPath, size: plan.archiveSize, missing };
}

/** What support data packs in `state`. */
async function findSources(options: WriteSupportDataOptions): Promise<FoundSupportData> {
  const { documentDirectory, files, state, judgeCopies } = options;
  if (state === STATE_WITH_COPIES_ONLY) {
    return findCopiesBeforeRestoreSources(documentDirectory, files, judgeCopies);
  }
  return findSupportDataSources(documentDirectory, files, {
    withSnapshots: state === STATE_WITH_SNAPSHOTS,
  });
}

/** The archive size, checked against the free storage with the reserve (ADR-0012 §7). */
function checkSpace(
  manifest: Uint8Array,
  sources: readonly SupportDataSource[],
  files: SupportDataFiles,
): number {
  const unknownChecksums = sources.map((source) => ({ ...source, crc32: UNKNOWN_CRC32 }));
  const { archiveSize } = planStoredZip(zipEntries(manifest, unknownChecksums));
  const bytesNeeded = Math.min(archiveSize + STORAGE_RESERVE_BYTES, Number.MAX_SAFE_INTEGER);
  const bytesAvailable = checkedFreeStorage(files.availableDiskSpace());
  if (bytesAvailable < bytesNeeded) {
    throw new SupportDataError({ code: 'insufficient-storage', bytesNeeded, bytesAvailable });
  }
  return archiveSize;
}

/** The archive's entries: the manifest, then every source in order. */
function zipEntries(
  manifest: Uint8Array,
  sources: readonly CheckedSource[],
): readonly StoredZipEntry[] {
  return [
    { name: MANIFEST_ENTRY, size: manifest.length, crc32: crc32(manifest) },
    ...sources.map(({ name, size, crc32: checksum }) => ({ name, size, crc32: checksum })),
  ];
}

/**
 * Step 2: `checkpointWal` on the live connection, or `no-connection` without one. Never throws:
 * a throw – of the checkpoint or of finding the connection – is `failed`, and the support data is
 * packed as before (ADR-0028 §2). The error itself is dropped: it can name a path or a value, and
 * the manifest holds the code only (ADR-0012 §11).
 */
function checkpointLiveDatabase(liveDatabase: () => SyncDatabase | null): SupportWalCheckpoint {
  try {
    const database = liveDatabase();
    return database === null ? 'no-connection' : checkpointWal(database);
  } catch {
    return 'failed';
  }
}

/**
 * Step 4: one read per file for its CRC-32; a size other than `lstat`'s is a changed file. A file
 * that cannot be read is left out and added to what `found` is missing (ADR-0050).
 *
 * @throws as `assertLeavingOut` does.
 */
async function checksumSources(
  found: FoundSupportData,
  files: SupportDataFiles,
): Promise<{ checked: CheckedSource[]; missing: MissingSupportData }> {
  const checked: CheckedSource[] = [];
  const unreadable = { databaseFiles: 0, walFiles: 0, storedFiles: 0 };
  for (const source of found.sources) {
    try {
      checked.push({ ...source, crc32: await checksumOf(source, files) });
    } catch (error) {
      assertLeavingOut(source, error);
      unreadable[source.kind] += 1;
    }
  }
  const missing: MissingSupportData = {
    databaseFiles: found.missing.databaseFiles + unreadable.databaseFiles,
    walFiles: found.missing.walFiles + unreadable.walFiles,
    storedFiles: found.missing.storedFiles + unreadable.storedFiles,
    folders: found.missing.folders,
  };
  return { checked, missing };
}

/** The CRC-32 of the whole file. */
async function checksumOf(source: SupportDataSource, files: SupportDataFiles): Promise<number> {
  let checksum = 0;
  const size = await readingSource(files, source, (handle) =>
    readFileChunks(handle, (chunk) => {
      checksum = crc32(chunk, checksum);
    }),
  );
  if (size !== source.size) throw new SupportFileChangedError();
  return checksum;
}

/**
 * Returns if `source`, whose read failed with `error`, may be left out, and throws `error` if not:
 * - a file outside its data folder always ends the support data;
 * - so does a file that may change and did, `home.db` or its WAL, since trying again can still get
 *   it. A file that never changes once written is damaged if it has another size
 *   (`SupportDataSource.neverChanges`).
 */
function assertLeavingOut(source: SupportDataSource, error: unknown): void {
  const failure = firstFailure(error);
  if (failure instanceof SupportDataSourceOutsideError) throw error;
  if (!source.neverChanges && isFileChange(failure)) throw error;
}

/** Whether a file's size or content changed while it was read. */
function isFileChange(failure: unknown): boolean {
  return failure instanceof SupportFileChangedError || failure instanceof FileTruncatedError;
}

/** What step 5 writes. */
interface ArchiveToWrite {
  readonly plan: StoredZipPlan;
  readonly manifest: Uint8Array;
  readonly sources: readonly CheckedSource[];
  readonly files: SupportDataFiles;
  readonly partialPath: string;
}

/**
 * Step 5: creates the partial file and writes each entry's local header and data, the central
 * directory and the end records. Each file is read again and must give step 4's size and CRC-32.
 */
async function writeArchive(archive: ArchiveToWrite): Promise<void> {
  const { plan, files } = archive;
  const target = files.createNew(archive.partialPath);
  let written = 0;
  const write = async (bytes: Uint8Array): Promise<void> => {
    await target.writeBytes(bytes);
    written += bytes.length;
  };
  try {
    for (const [index, planned] of plan.entries.entries()) {
      await write(storedZipLocalHeader(planned));
      // The manifest comes first; planned entry i + 1 is source i.
      if (index === 0) await write(archive.manifest);
      else await copySource(archive.sources[index - 1], files, write);
    }
    for (const planned of plan.entries) await write(storedZipCentralHeader(planned));
    await write(storedZipEndRecords(plan));
    if (written !== plan.archiveSize) throw new SupportArchiveMismatchError();
  } catch (error) {
    throw closeAfterFailure(target, error);
  }
  target.close();
}

/** Copies one file into the archive, checking it against step 4 while it streams. */
async function copySource(
  source: CheckedSource | undefined,
  files: SupportDataFiles,
  write: (bytes: Uint8Array) => Promise<void>,
): Promise<void> {
  if (source === undefined) throw new SupportArchiveMismatchError();
  await readingSource(files, source, async (handle) => {
    // A file that grew would otherwise be written past its planned size before it is noticed.
    if (handle.size !== source.size) throw new SupportFileChangedError();
    let checksum = 0;
    const copied = await readFileChunks(handle, async (chunk) => {
      checksum = crc32(chunk, checksum);
      await write(chunk);
    });
    if (copied !== source.size || checksum !== source.crc32) throw new SupportFileChangedError();
  });
}

/**
 * Opens the source, checks again that it lies inside its data folder (a link swapped in since
 * `findSupportDataSources` would show here), runs `read` on it and closes it, also on failure.
 */
async function readingSource<T>(
  files: SupportDataFiles,
  source: SupportDataSource,
  read: (handle: ReadableFile) => Promise<T>,
): Promise<T> {
  const handle = files.openForReading(source.path);
  let result: T;
  try {
    if (!files.fileStat.realpath(source.path).startsWith(`${source.folderRealPath}${SEPARATOR}`)) {
      throw new SupportDataSourceOutsideError();
    }
    result = await read(handle);
  } catch (error) {
    throw closeAfterFailure(handle, error);
  }
  handle.close();
  return result;
}

/**
 * Closes `handle` after `failure` and returns what to throw: the failure itself, or, if closing
 * failed too, both together, so neither is lost and the failure still decides the mapping.
 */
function closeAfterFailure(handle: { close(): void }, failure: unknown): unknown {
  try {
    handle.close();
  } catch (closeError) {
    return new FollowUpFailedError(failure, closeError);
  }
  return failure;
}

/**
 * A failure, and a second error from cleaning up after it (closing a handle, deleting the partial
 * output). Internal; the first failure decides the mapping, the second stays for dev logs.
 */
class FollowUpFailedError extends Error {
  override readonly name = 'FollowUpFailedError';

  constructor(
    readonly failure: unknown,
    readonly followUpError: unknown,
  ) {
    super('cleaning up after a support data failure failed too');
  }
}

/**
 * Maps any failure to `SupportDataError` after running `cleanUp`. The first failure decides the
 * code; a failed close or clean-up stays in the hidden cause, never in its place.
 */
function toSupportDataError(error: unknown, cleanUp: () => void): SupportDataError {
  let cause: unknown = error;
  try {
    cleanUp();
  } catch (cleanupError) {
    cause = new FollowUpFailedError(error, cleanupError);
  }
  const failure = firstFailure(error);
  if (failure instanceof SupportDataError) {
    return cause === failure ? failure : new SupportDataError(failure.detail, cause);
  }
  return new SupportDataError(
    { code: 'support-data-failed', reason: isFileChange(failure) ? 'file-changed' : 'error' },
    cause,
  );
}

/** The failure that came first, without the errors of cleaning up after it. */
function firstFailure(error: unknown): unknown {
  let failure = error;
  while (failure instanceof FollowUpFailedError) failure = failure.failure;
  return failure;
}
