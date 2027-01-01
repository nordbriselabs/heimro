/**
 * The model of the safety backups on the device, for the backup screen (ADR-0012 §6, ADR-0055 §4):
 * `safety.zip` and every `kept-<ms>.zip`, also one the app can no longer use, so the user can always
 * delete it. `pending.zip` is left out on purpose: during a restore that has not ended it can be the
 * only copy of the old data, so the list never offers it.
 *
 * It only reads, takes no lock and needs no open database. So a restore that ends meanwhile can
 * change what it reads; the delete (`safety-backup-deletion.ts`) compares the state again under the lock
 * (`readSafetyZipState`), and the screen reads again afterwards.
 *
 * Logs: only `name`, `code` and `step` of each error, through `report`; never a path.
 */
import { END_RECORDS_MAX_LENGTH, hasIntactEndRecord } from '@nordbrise/home-core';

import { joinPath } from '../database/paths';
import { BACKUPS_FOLDER, keptZipTime, SAFETY_ZIP } from './backup-layout';
import {
  codeOfError,
  nameOfError,
  type BackupStepFiles,
  type ReportBackup,
} from './backup-service';
import { EntryTypeRefusedError, UnexpectedEntryKindError } from './entry-errors';
import { createFileHandleByteSource } from './file-handle-byte-source';
import { readManifest } from './manual-backup-protection';
import {
  safetyFolder,
  safetyZipPath,
  type KeptSafetyBackup,
  type SafetyBackup,
} from './safety-backup-copy';
import type { CreateSha256 } from './sha256';

/** A safety backup the user may delete: every one but `pending`. */
export type DeletableSafetyBackup = Exclude<SafetyBackup, 'pending'>;

/**
 * The date of a safety backup.
 * - `data-from`: when it was made, from its manifest.
 * - `set-aside`: when it was set aside, from the name `kept-<ms>.zip`. Its data can be much older.
 */
export interface SafetyBackupDate {
  readonly kind: 'data-from' | 'set-aside';
  /** ms UTC. */
  readonly at: number;
}

/** What a look at a safety backup finds, without its manifest. */
export interface SafetyZipState {
  /** Its size, or null if even that cannot be read. */
  readonly sizeInBytes: number | null;
  /** Whether its end record is intact. False if its start or end cannot be read. */
  readonly endsIntact: boolean;
  /**
   * Recognises this very ZIP, since `safety.zip` keeps its name when a new restore replaces it. It is a
   * SHA-256 over the size, the start and the end of the file. The start of a backup with a readable
   * manifest holds its time and the digest of its database, so two different ones of these never share
   * it. It is no check of the content.
   *
   * Null if the start or end cannot be read. Null recognises nothing and equals nothing, not even
   * another null: a delete never takes it for a match, whatever the sizes say.
   */
  readonly fingerprint: string | null;
}

/**
 * A safety backup the screen shows. The delete is always offered; without a `fingerprint` it needs a
 * second confirmation (`confirm-unreadable` in `safety-backup-deletion.ts`).
 */
export interface SafetyBackupEntry extends Pick<SafetyZipState, 'sizeInBytes' | 'fingerprint'> {
  readonly backup: DeletableSafetyBackup;
  /** Null if neither the manifest nor the name gives a plausible one. */
  readonly date: SafetyBackupDate | null;
  /** Whether sharing and restoring are offered besides deleting: only if its end is intact. */
  readonly canShareAndRestore: boolean;
}

/** What is in `backups/safety/`. */
export type SafetyBackupList =
  /** `safety.zip` first, then those set aside, the latest first. */
  | { readonly status: 'read'; readonly entries: readonly SafetyBackupEntry[] }
  /** `backups/safety/` could not be read: nothing is known, and it may hold backups. */
  | { readonly status: 'unreadable' };

/** What `readSafetyBackups` needs. */
export interface ReadSafetyBackupsOptions {
  readonly files: Pick<
    BackupStepFiles,
    'documentDirectory' | 'kind' | 'list' | 'size' | 'readStart' | 'readEnd' | 'openForReading'
  >;
  readonly createSha256: CreateSha256;
  /** The clock, in ms UTC: a later date is not believed. */
  readonly now: () => number;
  /** Receives every read that failed, for dev logs. */
  readonly report: ReportBackup;
}

/** What `readSafetyZipState` needs. */
export interface SafetyZipStateOptions {
  readonly files: Pick<
    ReadSafetyBackupsOptions['files'],
    'documentDirectory' | 'size' | 'readStart' | 'readEnd'
  >;
  readonly createSha256: CreateSha256;
  readonly reportError: (error: unknown) => void;
}

/** The `step` of the reports. */
const STEP = 'safety-backup-list';

/**
 * How much of the start goes into the fingerprint. The manifest is the first entry of a backup, and its
 * time and the digest of the database are its first fields, so they are well within.
 */
const FINGERPRINT_START_BYTES = 4096;

/** The app was first built in November 2026, so no backup is older. */
const FIRST_BACKUP_TIME = Date.UTC(2026, 10, 1);

/**
 * Every safety backup on the device but `pending.zip`. Never rejects for a failed read: a ZIP that
 * cannot be read is listed as one that can only be deleted, and `backups/safety/` itself gives
 * `unreadable`. A link or a folder under a known name is left out: the app wrote none.
 */
export async function readSafetyBackups(
  options: ReadSafetyBackupsOptions,
): Promise<SafetyBackupList> {
  const { files, createSha256, report } = options;
  const reportError = (error: unknown): void =>
    report({ name: nameOfError(error), code: codeOfError(error), step: STEP });
  let backups: readonly DeletableSafetyBackup[];
  try {
    backups = listBackups(files);
  } catch (error) {
    reportError(error);
    return { status: 'unreadable' };
  }

  const entries: SafetyBackupEntry[] = [];
  for (const backup of backups) {
    if (!mayBeFile(backup, files, reportError)) continue;
    // Before the manifest: if a restore replaces the ZIP in between, the state is the older one, and the
    // delete finds another state instead of deleting a backup whose date was never shown.
    const state = readSafetyZipState(backup, { files, createSha256, reportError });
    const { sizeInBytes, endsIntact, fingerprint } = state;
    const madeAt = endsIntact ? await madeAtOf(backup, options, reportError) : null;
    entries.push({
      backup,
      date: dateOf(backup, madeAt, options.now()),
      canShareAndRestore: endsIntact,
      sizeInBytes,
      fingerprint,
    });
  }
  return { status: 'read', entries };
}

/**
 * The state of the ZIP of `backup` now. The delete calls it again under the data lock and compares
 * `sizeInBytes` and `fingerprint` with the shown entry. A `fingerprint` of null matches nothing, not even
 * null, also if both sizes are equal or unknown. Never throws: a failed read is reported.
 *
 * It opens whatever the path leads to, also through a link, so the delete checks the path itself first.
 */
export function readSafetyZipState(
  backup: DeletableSafetyBackup,
  { files, createSha256, reportError }: SafetyZipStateOptions,
): SafetyZipState {
  const path = safetyZipPath(files.documentDirectory, backup);
  try {
    return readZipState(path, { files, createSha256 });
  } catch (error) {
    reportError(error);
    return { sizeInBytes: sizeOf(path, files, reportError), endsIntact: false, fingerprint: null };
  }
}

/**
 * The state of the ZIP at `path`, which can also be a manual backup (`listed-backup.ts`). It opens whatever
 * the path leads to, also through a link, so the caller checks the path itself first.
 *
 * @throws whatever reading the start or the end throws.
 */
export function readZipState(
  path: string,
  { files, createSha256 }: Pick<SafetyZipStateOptions, 'files' | 'createSha256'>,
): SafetyZipState {
  const { start } = files.readStart(path, FINGERPRINT_START_BYTES);
  const { size, tail } = files.readEnd(path, END_RECORDS_MAX_LENGTH);
  const hash = createSha256();
  hash.update(Uint8Array.from(`${size}:`, (char) => char.charCodeAt(0)));
  hash.update(start);
  hash.update(tail);
  return {
    sizeInBytes: size,
    endsIntact: hasIntactEndRecord(tail, size),
    fingerprint: hash.digestHex(),
  };
}

/**
 * The safety backups by their names in `backups/safety/`; none if that folder is missing.
 *
 * @throws whatever checking or listing the folder throws, also if something else has its name.
 */
function listBackups(files: ReadSafetyBackupsOptions['files']): readonly DeletableSafetyBackup[] {
  const { documentDirectory } = files;
  const folder = safetyFolder(documentDirectory);
  for (const path of [joinPath(documentDirectory, BACKUPS_FOLDER), folder]) {
    const kind = files.kind(path);
    if (kind === 'missing') return [];
    if (kind !== 'directory') throw new UnexpectedEntryKindError('directory');
  }
  const names = files.list(folder);
  const kept = names
    .map(keptZipTime)
    .filter((keptAt) => keptAt !== null)
    .sort((a, b) => b - a)
    .map((keptAt): KeptSafetyBackup => ({ keptAt }));
  return names.includes(SAFETY_ZIP) ? ['safety', ...kept] : kept;
}

/** Whether `backup` is a regular file, or could not be checked: then it stays in the list. */
function mayBeFile(
  backup: DeletableSafetyBackup,
  files: ReadSafetyBackupsOptions['files'],
  reportError: (error: unknown) => void,
): boolean {
  try {
    return files.kind(safetyZipPath(files.documentDirectory, backup)) === 'file';
  } catch (error) {
    reportError(error);
    return !(error instanceof EntryTypeRefusedError);
  }
}

function sizeOf(
  path: string,
  files: SafetyZipStateOptions['files'],
  reportError: (error: unknown) => void,
): number | null {
  try {
    return files.size(path);
  } catch (error) {
    reportError(error);
    return null;
  }
}

/**
 * The time in the manifest of `backup`, or null if there is none to show: the manifest cannot be read
 * (a throw is reported), or its time lies before the first version of the app or in the future.
 */
async function madeAtOf(
  backup: DeletableSafetyBackup,
  { files, now }: ReadSafetyBackupsOptions,
  reportError: (error: unknown) => void,
): Promise<number | null> {
  try {
    const file = files.openForReading(safetyZipPath(files.documentDirectory, backup));
    try {
      const manifest = await readManifest(createFileHandleByteSource(file));
      if (manifest === null) return null;
      const { createdAt } = manifest;
      return isPlausibleTime(createdAt, now()) ? createdAt : null;
    } finally {
      file.close();
    }
  } catch (error) {
    reportError(error);
    return null;
  }
}

/** The date to show. A name can give an impossible one if the clock was wrong then: no date is shown. */
function dateOf(
  backup: DeletableSafetyBackup,
  madeAt: number | null,
  now: number,
): SafetyBackupDate | null {
  if (madeAt !== null) return { kind: 'data-from', at: madeAt };
  if (backup === 'safety' || !isPlausibleTime(backup.keptAt, now)) return null;
  return { kind: 'set-aside', at: backup.keptAt };
}

/** Whether the app can have written something at `at`: not before its first version nor in the future. */
export function isPlausibleTime(at: number, now: number): boolean {
  return at >= FIRST_BACKUP_TIME && at <= now;
}
