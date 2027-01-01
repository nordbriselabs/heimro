/**
 * A backup of the backup screen's lists as the source of a restore (#517, ADR-0034 §4, ADR-0055 §4): every
 * manual backup and every safety backup whose end is intact.
 *
 * - **The source is only read.** It is no copy in the cache: nothing here can delete, move or give it up,
 *   and the clean-up of picked files (`picked-copies.ts`) never learns its path.
 * - **It is the backup the user chose.** Its state is taken before the confirmation and compared right
 *   before the restore starts and again when the restore, under the data lock, opens it. A safety backup is
 *   also compared with what the list showed, since `safety.zip` keeps its name when a restore replaces it; the
 *   folder of a manual backup never holds another one later (ADR-0044).
 * - **Never through a link:** before each read, `confirmNamedEntry` confirms the path.
 *
 * Logs: only `name`, `code` and `step`, through `report`; never a path.
 */
import { isKnownMoment } from '../../i18n/format';
import { joinPath, nameOf, parentOf } from '../database/paths';
import type { FileStat } from '../files/file-stat';
import type { ReadableFile } from './backup-archive';
import { PickedBackupUnreadableError, type ChosenBackupFile } from './backup-file-choice';
import { BACKUPS_FOLDER, MANUAL_BACKUPS_FOLDER, ZIP_SUFFIX } from './backup-layout';
import { codeOfError, nameOfError, type ReportBackup } from './backup-service';
import { EntryNotAFileError } from './entry-errors';
import type { KeptManualBackups } from './kept-manual-backups';
import { confirmNamedEntry } from './named-entry';
import type { RestoreSource } from './restore-swap';
import { safetyZipPath } from './safety-backup-copy';
import {
  readZipState,
  type SafetyBackupEntry,
  type SafetyBackupList,
  type SafetyZipStateOptions,
} from './safety-backup-list';
import { isSameBackup } from './safety-deletion-facts';

/** A backup of the lists that the user wants to restore. */
export type ListedBackup =
  | {
      readonly kind: 'manual';
      /** The `<ms>` of its folder. */
      readonly takenAt: number;
      /** Its ZIP, `KeptBackup.shareablePath`. Never put it into a message, a log or a store. */
      readonly zipPath: string;
    }
  /** The entry as the list showed it. */
  | { readonly kind: 'safety'; readonly entry: SafetyBackupEntry };

/** What the restore is told: only `safety.zip` itself would be replaced by it (`restore-swap.ts`). */
export function restoreSourceOf(listed: ListedBackup | null): RestoreSource {
  return listed?.kind === 'safety' && listed.entry.backup === 'safety' ? 'safety-zip' : 'other';
}

/** The backup is gone, has changed or cannot be read right now. Nothing was started. Holds no path. */
export class ListedBackupChangedError extends Error {
  override readonly name = 'ListedBackupChangedError';
  readonly code = 'listedBackupChanged';

  constructor() {
    super('the backup is no longer the one of the list');
  }
}

/** What `takeListedBackup` needs; it can only read. */
export interface ListedBackupDeps {
  readonly files: SafetyZipStateOptions['files'];
  readonly fileStat: FileStat;
  readonly createSha256: SafetyZipStateOptions['createSha256'];
  /** Opens the file at `path`, a plain absolute path, read-only. Its error may hold the path. */
  readonly openForReading: (path: string) => ReadableFile;
  readonly report: ReportBackup;
}

/** The `step` of the reports. */
const STEP = 'listed-backup';

/**
 * The backup `listed` as the file of a restore, or null if it is gone, is not the one of the list any more,
 * does not end intact or cannot be read right now.
 *
 * `restore` of the result throws `ListedBackupChangedError`, before it calls `run`, if that is so by then.
 * The result never goes stale by itself: there is no copy to give up.
 */
export function takeListedBackup(
  listed: ListedBackup,
  deps: ListedBackupDeps,
): ChosenBackupFile | null {
  const path = pathOf(listed, deps.files.documentDirectory);
  const taken = path === null ? null : fingerprintOf(path, deps);
  if (path === null || taken === null) return null;
  if (listed.kind === 'safety' && listed.entry.fingerprint !== taken) return null;
  const isUnchanged = (): boolean => fingerprintOf(path, deps) === taken;
  return {
    restore: (run) => {
      if (!isUnchanged()) throw new ListedBackupChangedError();
      return run({
        open: () => {
          // Asked again: the restore may have waited for the data lock since.
          if (!isUnchanged()) throw new PickedBackupUnreadableError();
          try {
            return deps.openForReading(path);
          } catch {
            throw new PickedBackupUnreadableError();
          }
        },
      });
    },
  };
}

/** Null for a manual backup whose ZIP is not directly in its own folder. */
function pathOf(listed: ListedBackup, documentDirectory: string): string | null {
  if (listed.kind === 'safety') return safetyZipPath(documentDirectory, listed.entry.backup);
  const { takenAt, zipPath } = listed;
  const manual = joinPath(joinPath(documentDirectory, BACKUPS_FOLDER), MANUAL_BACKUPS_FOLDER);
  const isInPlace =
    parentOf(zipPath) === joinPath(manual, String(takenAt)) && nameOf(zipPath).endsWith(ZIP_SUFFIX);
  return isInPlace ? zipPath : null;
}

/** Recognises the ZIP at `path` with its size; null (reported) unless it is a readable one that ends intact. */
function fingerprintOf(path: string, deps: ListedBackupDeps): string | null {
  const { files, fileStat, createSha256, report } = deps;
  try {
    const { documentDirectory } = files;
    const { type } = confirmNamedEntry({ fileStat, documentDirectory, path });
    if (type !== 'file') throw new EntryNotAFileError();
    const { endsIntact, fingerprint } = readZipState(path, { files, createSha256 });
    return endsIntact ? fingerprint : null;
  } catch (error) {
    report({ name: nameOfError(error), code: codeOfError(error), step: STEP });
    return null;
  }
}

/** What the confirmation says about a newer backup in the lists. */
export type LaterBackup =
  /** Another one has a later date than `at`, the date of the chosen one. */
  | { readonly kind: 'later'; readonly at: number }
  /** There are others, and nobody knows from when the data in the chosen one is. */
  | { readonly kind: 'unknown' };

/**
 * Whether the lists have a later backup than `listed`; null if not. A list that could not be read and a
 * backup without a date say nothing. The date of one that was set aside is not that of its data, so it is a
 * later date of another one, but never the date of `listed`.
 */
export function laterBackupThan(
  listed: ListedBackup,
  { kept, safety }: { readonly kept: KeptManualBackups; readonly safety: SafetyBackupList },
): LaterBackup | null {
  const manual = kept.status === 'read' ? kept.backups : [];
  const entries = safety.status === 'read' ? safety.entries : [];
  const others: readonly (number | null)[] = [
    ...manual
      .filter(({ takenAt }) => listed.kind !== 'manual' || takenAt !== listed.takenAt)
      .map(({ takenAt }) => takenAt),
    ...entries
      .filter(
        ({ backup }) => listed.kind !== 'safety' || !isSameBackup(backup, listed.entry.backup),
      )
      .map(({ date }) => date?.at ?? null),
  ];
  const at = madeAtOf(listed);
  if (at === null) return others.length > 0 ? { kind: 'unknown' } : null;
  return others.some((other) => other !== null && other > at) ? { kind: 'later', at } : null;
}

/** When the data in `listed` was backed up, or null if that is not known. */
function madeAtOf(listed: ListedBackup): number | null {
  if (listed.kind === 'manual') return isKnownMoment(listed.takenAt) ? listed.takenAt : null;
  const { date } = listed.entry;
  return date?.kind === 'data-from' ? date.at : null;
}
