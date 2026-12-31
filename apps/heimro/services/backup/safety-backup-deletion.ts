/**
 * The backup screen's delete of one safety backup (ADR-0012 §6, ADR-0055 §4): `safety.zip` or a
 * `kept-<ms>.zip`, also one without an intact end. It never deletes `pending.zip` or a `*.partial`,
 * starts no leftover cleanup and touches no other entry. The screen itself is
 * `features/backup/safety-backups-section.tsx` (#514).
 *
 * What it deletes can be the only copy of the data, so in doubt it deletes nothing. Under the data lock
 * of B1 it first asks whether what the confirmation said is still true (`DeletionConfirmation`). Then, in
 * one synchronous step with the delete:
 * 1. The user may have called it off, or a restore may be unfinished (`isUserDeletionLocked`): nothing goes.
 * 2. `lstat` and `realpath` must show a regular file at its own path (`confirmNamedEntry`), before
 *    anything of it is read. `removeFile` checks the same again right before its delete.
 * 3. It must be the ZIP the screen showed: same size, same fingerprint. The name proves nothing. A
 *    restore gives `safety.zip` to another backup, and a `kept-<ms>.zip` can be given again once it was
 *    deleted and the clock was set back.
 *
 * **A ZIP that cannot be read** has no fingerprint, and null never matches, not even null. So the first
 * call deletes nothing and returns what `lstat` sees (`UnreadableZip`). Only a second call with
 * exactly that, after the user confirmed it separately, deletes the ZIP, and only while it still cannot
 * be read and has the same size and modification time. A ZIP that a restore puts there in between was
 * written at another time, so it differs.
 *
 * Logs: only `name`, `code` and `step` of each error, through `report`; never a path (ADR-0012 §11).
 */
import type { FileStat } from '../files/file-stat';
import { keptZipFile, keptZipTime } from './backup-layout';
import { codeOfError, nameOfError, type ReportBackup } from './backup-service';
import type { DataLock } from './data-lock';
import { EntryMissingError, EntryTypeRefusedError, PathRedirectedError } from './entry-errors';
import type { LeftoverFiles } from './leftover-cleanup';
import { confirmNamedEntry, type NamedEntryStat } from './named-entry';
import { safetyZipPath } from './safety-backup-copy';
import {
  readSafetyZipState,
  type DeletableSafetyBackup,
  type SafetyBackupEntry,
} from './safety-backup-list';
import type { CreateSha256 } from './sha256';
import {
  eraseIfConfirmed,
  InvalidBackupDeleteRequestError,
  type DeletionConfirmation,
  type NotErased,
} from './shown-backup-deletion';
import type { UserDeletionLockOptions } from './user-deletion-lock';

/** The entry the user chose, as the screen showed it. */
export type ShownSafetyBackup = Pick<SafetyBackupEntry, 'backup' | 'sizeInBytes' | 'fingerprint'>;

/** What `lstat` says of a ZIP that cannot be read: all there is to recognise it by. */
export interface UnreadableZip {
  readonly sizeInBytes: number;
  /** When it was written, ms since the epoch. A rename keeps it. */
  readonly modifiedAt: number;
}

/** How the delete ended. */
export type SafetyBackupDeletion =
  /**
   * `nothing`: the ZIP was deleted and is gone. `zip`: it is still there, or may be; the screen keeps
   * showing it and offers "Erneut versuchen". `zip` does not say that a delete was tried: it also comes if
   * the ZIP could not be looked at, or if one that cannot be read has no modification time.
   */
  | { readonly status: 'done'; readonly remains: 'nothing' | 'zip' }
  /**
   * Nothing was deleted: the ZIP cannot be read, so nothing shows which backup it is. The screen says so,
   * asks the user separately and then passes `zip` as `confirmedUnreadable`.
   */
  | { readonly status: 'confirm-unreadable'; readonly zip: UnreadableZip }
  /**
   * `reload`: nothing was deleted. What is there now is not what was shown (another ZIP, none, a link, a
   * folder), or it can be read now and could not before, or the other way round, or what the confirmation
   * said is no longer true. The screen reads the list again.
   * `cancelled`: the delete was called off before it began.
   * `restart-required`: a restore may be unfinished; the user has to restart the app.
   */
  | NotErased;

/** What `deleteSafetyBackup` needs. */
export interface DeleteSafetyBackupOptions {
  readonly lock: Pick<DataLock, 'runExclusive'>;
  readonly files: Pick<
    LeftoverFiles,
    'documentDirectory' | 'list' | 'size' | 'readStart' | 'readEnd' | 'removeFile'
  >;
  readonly fileStat: FileStat;
  /** What the database slot holds (`heldDatabase`). Read only once the lock is held. */
  readonly heldStart: UserDeletionLockOptions['heldStart'];
  readonly createSha256: CreateSha256;
  readonly shown: ShownSafetyBackup;
  /**
   * The `zip` of an earlier `confirm-unreadable`, once the user confirmed that delete separately. It has
   * no effect on a ZIP that can be read.
   */
  readonly confirmedUnreadable?: UnreadableZip | undefined;
  readonly confirmation: DeletionConfirmation;
  /** Receives every error the delete goes on after, for dev logs. */
  readonly report: ReportBackup;
}

type ReportError = (error: unknown) => void;

/** The `step` of the reports. */
const STEP = 'delete-safety-backup';

/**
 * Deletes the safety backup `shown` under the data lock if it is still the one the screen showed.
 *
 * @throws {InvalidBackupDeleteRequestError} before the lock is taken, if `shown` names neither
 *   `safety.zip` nor a `kept-<ms>.zip`.
 * @throws whatever listing the document directory or `confirmation` throws, before anything is deleted.
 */
export function deleteSafetyBackup(
  options: DeleteSafetyBackupOptions,
): Promise<SafetyBackupDeletion> {
  if (!isDeletable(options.shown.backup)) {
    return Promise.reject(new InvalidBackupDeleteRequestError());
  }
  return eraseIfConfirmed(options, () => deleteShownZip(options));
}

/** Whether `backup` names a ZIP the list can hold; at runtime too, so `pending` never gets through. */
function isDeletable(backup: DeletableSafetyBackup): boolean {
  if (backup === 'safety') return true;
  const { keptAt } = backup;
  return Number.isSafeInteger(keptAt) && keptZipTime(keptZipFile(keptAt)) === keptAt;
}

/** Steps 2 and 3 of the module comment, then the delete. Synchronous on purpose. */
function deleteShownZip(options: DeleteSafetyBackupOptions): SafetyBackupDeletion {
  const { files, fileStat, shown, createSha256, report } = options;
  const reportError: ReportError = (error) =>
    report({ name: nameOfError(error), code: codeOfError(error), step: STEP });
  const { documentDirectory } = files;
  const path = safetyZipPath(documentDirectory, shown.backup);

  let entry: NamedEntryStat;
  try {
    entry = confirmNamedEntry({ fileStat, documentDirectory, path });
  } catch (error) {
    reportError(error);
    // Any other error says nothing about the entry: the ZIP may well be there.
    return isNoFileInPlace(error) ? { status: 'reload' } : { status: 'done', remains: 'zip' };
  }
  if (entry.type !== 'file') return { status: 'reload' };

  const now = readSafetyZipState(shown.backup, { files, createSha256, reportError });
  if (now.fingerprint === null) {
    const refusal = refusalOfUnreadable(entry, options);
    if (refusal !== null) return refusal;
  } else if (now.fingerprint !== shown.fingerprint || now.sizeInBytes !== shown.sizeInBytes) {
    return { status: 'reload' };
  }

  try {
    files.removeFile(path);
  } catch (error) {
    reportError(error);
  }
  // Asked in both cases: a delete that threw can have landed, and "gone" is said only if it was seen.
  return { status: 'done', remains: isGone(fileStat, path, reportError) ? 'nothing' : 'zip' };
}

/** Whether `error` shows that no regular file sits at the path itself. */
function isNoFileInPlace(error: unknown): boolean {
  return (
    error instanceof EntryMissingError ||
    error instanceof EntryTypeRefusedError ||
    error instanceof PathRedirectedError
  );
}

/** Why a ZIP that cannot be read must stay, or null if the user confirmed the delete of this very one. */
function refusalOfUnreadable(
  entry: Extract<NamedEntryStat, { readonly type: 'file' }>,
  { shown, confirmedUnreadable }: DeleteSafetyBackupOptions,
): SafetyBackupDeletion | null {
  // An unknown shown size is no match either: `lstat` works now, so a reload shows the size.
  if (shown.fingerprint !== null || shown.sizeInBytes !== entry.size) return { status: 'reload' };
  // Without a time the second call could not recognise it. The native module always sets it.
  if (entry.mtimeMs === undefined) return { status: 'done', remains: 'zip' };
  const zip: UnreadableZip = { sizeInBytes: entry.size, modifiedAt: entry.mtimeMs };
  if (confirmedUnreadable === undefined) return { status: 'confirm-unreadable', zip };
  const isConfirmed =
    confirmedUnreadable.sizeInBytes === zip.sizeInBytes &&
    confirmedUnreadable.modifiedAt === zip.modifiedAt;
  return isConfirmed ? null : { status: 'reload' };
}

/** Whether nothing sits at `path`; false (reported) if that cannot be checked. */
function isGone(fileStat: FileStat, path: string, reportError: ReportError): boolean {
  try {
    return fileStat.lstat(path) === null;
  } catch (error) {
    reportError(error);
    return false;
  }
}
