/**
 * R1–R3 of a restore (ADR-0012 §4, §7): read and check the manifest of a picked backup, check the
 * space, stage every entry into a new `restore-staging/` and verify every SHA-256. Only a run
 * that passed all three returns `verified`, the one result after which R4 may open the staged
 * database: SQLite never opens an unverified file (R3).
 *
 * Template Method: `stageBackup` runs the steps in this fixed order, each only after the one
 * before passed:
 * 1. **R1** `readBackupManifestBytes` and `readBackupManifest` on the picked file, whose size is
 *    taken from the opened handle, never from the picker's metadata; then the space check of
 *    `restoreBytesNeeded`;
 * 2. **R2** `copyBackupEntries` with the strict reader into a new staging sink
 *    (`createStagingEntrySink`), wrapped by the hashing sink of R3. The first 100 bytes of
 *    `database.sqlite` must pass `checkRestoreHeader` before `home.db` is created (ADR-0055 §2,
 *    `gatedByDatabaseHeader`); else the run ends as `backup-corrupted` with reason `header`;
 * 3. **R3** the result of `copyBackupEntries` first – a CRC-32 or container failure fails even
 *    when every digest matches – then `verifyDigests` against the manifest.
 *
 * On every failure after `restore-staging/` was created, it is deleted again before the result is
 * returned (ADR-0012 R9: no check connection is open in R1–R3, so nothing has to settle first).
 * If that delete fails, it is reported and the folder stays for the leftover cleanup of the next
 * start or R0 (ADR-0012 §5). A cancel ends the run at its next read of the picked file, deletes the
 * staging the same way and is no failure: it wins over one that settles after it. The data folder
 * is never touched, and the picked file only read: its copy in the cache belongs to the restore
 * screen, which may retry with it (ADR-0014 §7, amendment 10).
 *
 * The caller holds the data lock and ran the leftover cleanup (R0, `runDataOperation`).
 *
 * Logs: only `name`, `code` and `step` through `report`; never a `cause`, a `message`, a path or a
 * file name (ADR-0012 §11, ADR-0025 §6).
 */
import {
  copyBackupEntries,
  readBackupManifest,
  readBackupManifestBytes,
  STORAGE_RESERVE_BYTES,
  type BackupErrorDetail,
  type BackupManifest,
  type BackupEntrySink,
  type BackupManifestEntry,
  type CopyBackupEntriesOptions,
  type ManifestVerdict,
  type Result,
  type ZipByteSource,
} from '@nordbrise/home-core';

import { excludeFromDeviceBackup, type BackupExclusion } from '../files/backup-exclusion';
import type { LeftoverFiles } from './leftover-cleanup';
import type { ReadableFile } from './backup-archive';
import { CANCELLED, nameOfError, type CancelSignal, type ReportBackup } from './backup-service';
import { cancellableFile } from './cancellable-reads';
import { createFileHandleByteSource } from './file-handle-byte-source';
import { createHashingEntrySink } from './hashing-entry-sink';
import type { CreateSha256 } from './sha256';
import { checkedFreeStorage } from './snapshot-files';
import { gatedByDatabaseHeader, StagedHeaderRefusedError } from './staged-header-gate';
import {
  createStagingEntrySink,
  DATABASE_ENTRY,
  type StagingEntrySink,
  type StagingFiles,
} from './staging-entry-sink';

/**
 * Port: the backup file the user picked, as a copy in the app's cache, or a backup of the backup screen's
 * lists where it lies (`listed-backup.ts`). The restore opens it once per run, read-only, and closes it on
 * every path; it never deletes it.
 */
export interface PickedBackupFile {
  /**
   * Opens the file read-only. The handle's `size` is the file size R1 and R2 rely on. Throws if
   * it can no longer be read; the screen then asks to pick the file again.
   */
  open(): ReadableFile;
}

/** The step of R1–R3 a failure happened in. */
export type RestoreStagingStep = 'R1' | 'R2' | 'R3';

/**
 * What a failed R1–R3 reports, as home-core's reader and the R3 check return it, or the space
 * check of R1: `backup-not-recognized`, `backup-corrupted` (R1–R3), `backup-newer` (R1) or
 * `insufficient-storage` (R1) – the codes of ADR-0012 §9 as amended by ADR-0014 §6.
 */
export type RestoreStagingFailure = BackupErrorDetail;

/** How R1–R3 ended. */
export type StageBackupOutcome =
  /** Everything is staged and every SHA-256 matched: ready for R4. */
  | {
      readonly status: 'verified';
      /** The checked manifest and whether R5 has to migrate the staged copy. */
      readonly verdict: ManifestVerdict;
      /** R1's estimate for the whole restore, which every later `insufficient-storage` reports. */
      readonly bytesNeeded: number;
      /** `<document>/restore-staging`. */
      readonly stagingDirectory: string;
      /** `<document>/restore-staging/home.db`, which R4 reads and opens. */
      readonly databasePath: string;
    }
  /** The user cancelled; the staging is deleted. */
  | { readonly status: 'cancelled' }
  /** The backup file was refused, or the space is too small; the staging is deleted. */
  | {
      readonly status: 'failed';
      readonly step: RestoreStagingStep;
      readonly failure: RestoreStagingFailure;
    };

/** What `stageBackup` needs. */
export interface StageBackupOptions {
  readonly picked: PickedBackupFile;
  /** Creates `restore-staging/` and the targets (R2). On the device `createExpoStagingFiles`. */
  readonly stagingFiles: StagingFiles;
  /** Deletes the staging after a failure, never through a link (`createExpoLeftoverFiles`). */
  readonly cleanupFiles: Pick<LeftoverFiles, 'kind' | 'removeDirectory'>;
  readonly createSha256: CreateSha256;
  /** The free bytes on the volume (`Paths.availableDiskSpace`); null if unknown. */
  readonly availableDiskSpace: () => number | null;
  /**
   * The bytes the safety backup of R8 is expected to take: the "safety backup estimate" of
   * ADR-0012 §7, a safe integer ≥ 0. It must be B2's estimate WITHOUT `STORAGE_RESERVE_BYTES`
   * plus the database once more (its copy in the archive): `restoreBytesNeeded` adds the reserve
   * exactly once, so an estimate that already holds it would count it twice.
   *
   * `estimateSafetyBackup` (`safety-backup-estimate.ts`) gives it from the `lstat` sizes of `data/`,
   * with or without a live database handle (R0 allows the restore without one); it never opens
   * `data/home.db` to compute it. If something in `data/` cannot be measured, it is only a lower
   * bound, and so is every `bytesNeeded` then (ADR-0030, addendum of #383).
   */
  readonly safetyBackupBytes: number;
  /**
   * Called while R2 copies: the bytes written to the staging so far and the manifest's total.
   * First with `bytesCopied` 0, then after every written chunk; never decreasing, and on success
   * the last call has `bytesCopied === bytesTotal`. If it throws, the run fails as `internal`
   * through the same path as every other failure, so the staging is deleted.
   */
  readonly onProgress?: (bytesCopied: number, bytesTotal: number) => void;
  /**
   * Keeps `restore-staging/` out of the iOS device backup (ADR-0039 §3), set in R2 right after the
   * folder is created, judged with `stagingFiles.fileStat`. A failure is only reported. R9 clears
   * it again (`includeStagingInDeviceBackup`), so it never reaches `data/`.
   */
  readonly backupExclusion: BackupExclusion;
  /** Once aborted, R1 and R2 stop at their next read of the picked file. */
  readonly signal: CancelSignal;
  readonly report: ReportBackup;
}

/** Where a failure that the backup file did not cause came from; a fixed identifier. */
export type RestoreStagingSource =
  /** Opening, reading or closing the picked file. */
  | 'picked-file'
  /** Creating or writing `restore-staging/` or a target in it. */
  | 'staging'
  /** The platform reported no usable free storage. */
  | 'free-storage'
  /** home-core, the SHA-256 port or another bug. */
  | 'internal';

/**
 * The detail of `restore-staging-failed` (ADR-0030 §1): codes only, for the message and the
 * support email draft. `step` never decides the message; `source` does only to tell
 * `picked-file` from the rest (ADR-0030 §2).
 */
export interface RestoreStagingFailedDetail {
  readonly code: 'restore-staging-failed';
  readonly step: RestoreStagingStep;
  readonly source: RestoreStagingSource;
}

/**
 * R1–R3 failed for a reason that is not the backup file's content: the picked file could not be
 * read, the staging could not be written, the free storage is unknown, or a bug. The staging was
 * deleted (or left for the leftover cleanup). The data folder and the picked file are unchanged.
 *
 * Its code is the app's `restore-staging-failed` (ADR-0030); `detail` holds codes only and is
 * what the message and the support email draft use, as `BackupArchiveError.detail` does.
 * `code`, `step` and `source` repeat the detail for the `report` call and existing callers. The
 * original error is the hidden `cause`: never serialized, never in a message, a report or the
 * support email draft, since it can name a path, and logged only when `__DEV__` is true
 * (ADR-0030 §1). `message` holds no path.
 */
export class RestoreStagingError extends Error {
  override readonly name = 'RestoreStagingError';
  readonly code = 'restore-staging-failed';
  readonly step: RestoreStagingStep;
  readonly source: RestoreStagingSource;
  readonly detail: RestoreStagingFailedDetail;

  constructor(step: RestoreStagingStep, source: RestoreStagingSource, cause: unknown) {
    super(`the restore staging failed in ${step}: ${source}`);
    this.step = step;
    this.source = source;
    this.detail = { code: this.code, step, source };
    // Non-enumerable, so serialising the error leaves the cause out; Hermes-safe like home-core.
    Object.defineProperty(this, 'cause', { value: cause, writable: true, configurable: true });
  }
}

/** The `name` reported for a refused backup file or too little space, which no error caused. */
const FAILURE_NAME = 'RestoreStagingFailure';

/** The step reported when the staging could not be deleted after a failure or cancel. */
export const RESTORE_STAGING_CLEANUP_STEP = 'restore-staging-cleanup';

/**
 * ADR-0012 §7, the space check of R1: the manifest's sizes (everything R2 stages), the database
 * once more (R5's migration and the WAL), the safety backup estimate and the reserve. Capped at
 * `Number.MAX_SAFE_INTEGER`, so a huge manifest never compares as a smaller number.
 *
 * @throws {RangeError} if `safetyBackupBytes` is no safe integer ≥ 0 or the manifest has no
 *   database entry (bugs: home-core checks the manifest).
 */
export function restoreBytesNeeded(
  manifest: Pick<BackupManifest, 'entries'>,
  safetyBackupBytes: number,
): number {
  if (!Number.isSafeInteger(safetyBackupBytes) || safetyBackupBytes < 0) {
    throw new RangeError('safetyBackupBytes must be a non-negative safe integer');
  }
  const database = manifest.entries.find((entry) => entry.path === DATABASE_ENTRY);
  if (database === undefined) throw new RangeError('the manifest has no database entry');
  return Math.min(
    stagedBytesTotal(manifest.entries) + database.size + safetyBackupBytes + STORAGE_RESERVE_BYTES,
    Number.MAX_SAFE_INTEGER,
  );
}

/** Everything R2 writes into the staging: the sum of the manifest's entry sizes. */
function stagedBytesTotal(entries: readonly BackupManifestEntry[]): number {
  return entries.reduce((total, entry) => total + entry.size, 0);
}

/**
 * Runs R1 → R2 → R3 on the picked file (Template Method, see the module comment). Opens the
 * picked file once and closes it on every path.
 *
 * Run every call – a retry included – inside its own `runDataOperation({ kind: 'restore' })`,
 * which takes the data lock and first runs R0's leftover cleanup. Without it, a staging a failed
 * or interrupted run left behind stays, and every retry fails with `staging-exists`.
 *
 * @throws {RestoreStagingError} only, after the staging was deleted, for every failure that is
 *   not the backup file's (see there).
 */
export async function stageBackup(options: StageBackupOptions): Promise<StageBackupOutcome> {
  const { signal } = options;
  if (signal.aborted) return CANCELLED;
  const run: StagingRun = { step: 'R1', staging: null };
  let outcome: StageBackupOutcome;
  try {
    outcome = await readingPickedFile(options, (source) => stageFrom(source, options, run));
  } catch (error) {
    removeStaging(run, options);
    if (signal.aborted) return CANCELLED;
    const failure = toStagingError(error, run.step);
    report(options, failure);
    throw failure;
  }
  if (outcome.status === 'verified' && !signal.aborted) return outcome;
  removeStaging(run, options);
  if (signal.aborted) return CANCELLED;
  if (outcome.status === 'failed') {
    options.report({ name: FAILURE_NAME, code: outcome.failure.code, step: outcome.step });
  }
  return outcome;
}

/** The state of one run, for the cleanup and the step of a failure. */
interface StagingRun {
  step: RestoreStagingStep;
  /** `restore-staging/` once this run's `createDirectory` returned for it; null before. */
  staging: string | null;
}

/** R1 → R3 on `source`. */
async function stageFrom(
  pickedFile: ZipByteSource,
  options: StageBackupOptions,
  run: StagingRun,
): Promise<StageBackupOutcome> {
  const source = taggedSource(pickedFile);
  const manifestBytes = await readBackupManifestBytes(source);
  if (!manifestBytes.ok) return failed('R1', manifestBytes.error);
  const verdict = readBackupManifest(manifestBytes.value, { fileSize: source.size });
  if (!verdict.ok) return failed('R1', verdict.error);
  const { entries } = verdict.value.manifest;
  const space = checkSpace(verdict.value.manifest, options);
  if (!space.ok) return failed('R1', space.error);

  run.step = 'R2';
  const staging = createStaging(options, run);
  const progress = reportingProgress(gatedByDatabaseHeader(taggedStaging(staging)), {
    bytesTotal: stagedBytesTotal(entries),
    onProgress: options.onProgress,
  });
  const sink = createHashingEntrySink(progress, options.createSha256);
  const copied = await copyEntries({
    source,
    manifestBytes: manifestBytes.value,
    entries,
    sink,
  });
  if (!copied.ok) return failed('R2', copied.error);

  run.step = 'R3';
  const digests = sink.verifyDigests(entries);
  if (!digests.ok) return failed('R3', digests.error);
  return {
    status: 'verified',
    verdict: verdict.value,
    bytesNeeded: space.value,
    stagingDirectory: staging.stagingDirectory,
    databasePath: staging.databasePath,
  };
}

/** `copyBackupEntries`, with a refused database header as the file's failure, as R4 (b) has it. */
async function copyEntries(
  options: CopyBackupEntriesOptions,
): Promise<Result<null, RestoreStagingFailure>> {
  try {
    return await copyBackupEntries(options);
  } catch (error) {
    if (!(error instanceof StagedHeaderRefusedError)) throw error;
    return { ok: false, error: { code: 'backup-corrupted', reason: 'header' } };
  }
}

/** R1's space check; `bytesNeeded` if there is enough free storage. */
function checkSpace(
  manifest: BackupManifest,
  options: StageBackupOptions,
): Result<number, RestoreStagingFailure> {
  const bytesNeeded = restoreBytesNeeded(manifest, options.safetyBackupBytes);
  let bytesAvailable: number;
  try {
    bytesAvailable = checkedFreeStorage(options.availableDiskSpace());
  } catch (error) {
    throw new SourcedFailure('free-storage', error);
  }
  if (bytesAvailable < bytesNeeded) {
    return { ok: false, error: { code: 'insufficient-storage', bytesNeeded, bytesAvailable } };
  }
  return { ok: true, value: bytesNeeded };
}

/**
 * Creates the staging sink and records the folder for the cleanup only once this run's
 * `createDirectory` returned for it. A refusal or a failed create (also one because a folder
 * appeared at the path meanwhile) leaves `run.staging` null: that folder is not this run's and is
 * never deleted by it. The created folder gets the device backup attribute before the first entry
 * is written (ADR-0039 §3); a failure to set it is only reported.
 */
function createStaging(options: StageBackupOptions, run: StagingRun): StagingEntrySink {
  const files: StagingFiles = options.stagingFiles;
  try {
    return createStagingEntrySink(files, {
      onStagingCreated: (stagingDirectory) => {
        run.staging = stagingDirectory;
        excludeFromDeviceBackup(
          {
            documentDirectory: files.documentDirectory,
            fileStat: files.fileStat,
            exclusion: options.backupExclusion,
          },
          stagingDirectory,
          options.report,
        );
      },
    });
  } catch (error) {
    throw new SourcedFailure('staging', error);
  }
}

/** What `reportingProgress` reports against. */
interface ProgressOptions {
  readonly bytesTotal: number;
  readonly onProgress: StageBackupOptions['onProgress'];
}

/**
 * Decorator: `sink` with R2's progress reported to `onProgress` – once with 0 now, so even an
 * empty staging ends with a call where both numbers match, then after every chunk `sink`
 * accepted. A throwing `onProgress` is not tagged, so it fails the run as `internal`.
 */
function reportingProgress(
  sink: BackupEntrySink,
  { bytesTotal, onProgress }: ProgressOptions,
): BackupEntrySink {
  if (onProgress === undefined) return sink;
  let bytesCopied = 0;
  onProgress(bytesCopied, bytesTotal);
  return {
    openEntry: async (entry) => {
      const writer = await sink.openEntry(entry);
      return {
        write: async (chunk) => {
          await writer.write(chunk);
          bytesCopied += chunk.length;
          onProgress(bytesCopied, bytesTotal);
        },
        close: () => writer.close(),
      };
    },
  };
}

/**
 * Opens the picked file, runs `stage` on a byte source over it and closes it, also after a
 * failure. A failure of `stage` wins over a failure to close after it. Once the signal is aborted,
 * the source refuses every read.
 */
async function readingPickedFile<T>(
  { picked, signal }: Pick<StageBackupOptions, 'picked' | 'signal'>,
  stage: (source: ZipByteSource) => Promise<T>,
): Promise<T> {
  let handle: ReadableFile;
  try {
    handle = cancellableFile(picked.open(), signal);
  } catch (error) {
    throw new SourcedFailure('picked-file', error);
  }
  let result: T;
  try {
    result = await stage(pickedSource(handle));
  } catch (error) {
    closeAfterFailure(handle);
    throw error;
  }
  try {
    handle.close();
  } catch (error) {
    throw new SourcedFailure('picked-file', error);
  }
  return result;
}

/** The byte source over the opened picked file; its size comes from the handle. */
function pickedSource(handle: ReadableFile): ZipByteSource {
  try {
    return createFileHandleByteSource(handle);
  } catch (error) {
    throw new SourcedFailure('picked-file', error);
  }
}

/**
 * Closes `handle` after a failure. An error of the close is dropped on purpose: the failure is the
 * one the app acts on, the handle is read-only, and nothing was written through it.
 */
function closeAfterFailure(handle: ReadableFile): void {
  try {
    handle.close();
  } catch {
    // Dropped, see above: the caller rethrows the first failure.
  }
}

/** A failure whose source is known, tagged where it happened; unwrapped by `toStagingError`. */
class SourcedFailure extends Error {
  override readonly name = 'SourcedFailure';

  constructor(
    readonly source: Exclude<RestoreStagingSource, 'internal'>,
    readonly failure: unknown,
  ) {
    super(`a restore staging port failed: ${source}`);
  }
}

/** `source` with every failed read tagged as the picked file's. */
function taggedSource(source: ZipByteSource): ZipByteSource {
  return {
    size: source.size,
    read: (offset, length) => taggedAs('picked-file', () => source.read(offset, length)),
  };
}

/** `sink` with every failure of `openEntry`, `write` and `close` tagged as the staging's. */
function taggedStaging(sink: BackupEntrySink): BackupEntrySink {
  return {
    openEntry: async (entry) => {
      const writer = await taggedAs('staging', () => sink.openEntry(entry));
      return {
        write: (chunk) => taggedAs('staging', () => writer.write(chunk)),
        close: () => taggedAs('staging', () => writer.close()),
      };
    },
  };
}

/** Runs `call` and tags whatever it throws or rejects with, also a synchronous throw. */
async function taggedAs<T>(
  source: Exclude<RestoreStagingSource, 'internal'>,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw new SourcedFailure(source, error);
  }
}

function toStagingError(error: unknown, step: RestoreStagingStep): RestoreStagingError {
  if (error instanceof SourcedFailure) {
    return new RestoreStagingError(step, error.source, error.failure);
  }
  return new RestoreStagingError(step, 'internal', error);
}

/** Deletes `restore-staging/` if this run created it. */
function removeStaging(run: StagingRun, options: StageBackupOptions): void {
  if (run.staging === null) return;
  removeRestoreStaging(options.cleanupFiles, run.staging, options.report);
}

/**
 * Deletes `restore-staging/`, which the calling restore created and no connection has open. A
 * failure is reported, never thrown, and the folder stays for the leftover cleanup (ADR-0012 §5),
 * which runs before any later restore.
 */
export function removeRestoreStaging(
  files: StageBackupOptions['cleanupFiles'],
  stagingDirectory: string,
  report: ReportBackup,
): void {
  try {
    if (files.kind(stagingDirectory) === 'directory') files.removeDirectory(stagingDirectory);
  } catch (error) {
    report({ name: nameOfError(error), code: 'error', step: RESTORE_STAGING_CLEANUP_STEP });
  }
}

function report(options: StageBackupOptions, error: RestoreStagingError): void {
  options.report({ name: error.name, code: error.code, step: error.step });
}

function failed(step: RestoreStagingStep, failure: RestoreStagingFailure): StageBackupOutcome {
  return { status: 'failed', step, failure };
}
