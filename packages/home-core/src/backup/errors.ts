/**
 * Typed errors of backup and restore (ADR-0012, section 9): a code plus the data a message needs,
 * never text and never a value read from the backup beyond the fields named here. The app turns
 * each code into an i18n message with a next step (`apps/heimro/CLAUDE.md` → "Error messages").
 */
import type { SqlitePrimaryCode } from '../database/driver-error';

/**
 * Why a backup counts as corrupted. A fixed list, so the app can map each reason. Every check of
 * a database copy (`DatabaseCheck`) is a reason of its own: `header` for R4 (b) on the header
 * bytes, `storage-type` for the storage types and ranges of R6. `path` covers both an invalid entry
 * path in the manifest (R2) and a file-path column that fails its check in R6 (then `table` and
 * `column` are set). From the restore's R4 (a) (ADR-0014 §4): `timeout` when the open port timed
 * out loading the schema, `open` for a result code off the list of ADR-0013 §3 while the port
 * opened the staged copy, `setup` for one during the hardening read-back or `setUpConnection`.
 */
export type BackupCorruptedReason =
  | 'container'
  | 'manifest'
  | 'path'
  | 'size'
  | 'hash'
  | 'header'
  | 'schema'
  | 'integrity'
  | 'history'
  | 'storage-type'
  | 'foreign-key'
  | 'enum'
  | 'json'
  | 'file-reference'
  | 'timeout'
  | 'open'
  | 'setup';

/** One backup or restore failure; `code` tells which. */
export type BackupErrorDetail =
  /** Not a home backup at all: another file, another format (such as support data). */
  | { readonly code: 'backup-not-recognized' }
  | {
      readonly code: 'backup-corrupted';
      readonly reason: BackupCorruptedReason;
      /** The table a check failed in, when there is one. Never a value from a row. */
      readonly table?: string;
      /** The column a check failed in, when there is one. */
      readonly column?: string;
      /** How many records or entries failed, when counted. */
      readonly count?: number;
    }
  | {
      /** Written by a newer app: the user has to update. */
      readonly code: 'backup-newer';
      /** The manifest's `format_version`. */
      readonly formatVersion: number;
      /** The manifest's `schema_version`; null when it is missing or not a valid version. */
      readonly schemaVersion: number | null;
      /**
       * The manifest's `app.version`, for the message ("created with version …"). Null unless it
       * matches `APP_VERSION_PATTERN` (`app-fields.ts`, `^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$`), so
       * no control or bidi character reaches the UI.
       */
      readonly appVersion: string | null;
    }
  | {
      /**
       * The backup would exceed a cap of format v1 (ADR-0012, section 1): found by B5 before
       * anything is hashed or written, and checked again when the manifest is written. The next
       * step is the same for every cap and in every context, the safety backup of a restore
       * included (ADR-0012, section 9, as amended by ADR-0019): empty the trash and retry, then
       * the ways out of a dead end, support data included. `cap` only changes the wording of the
       * message.
       */
      readonly code: 'backup-too-large';
      /**
       * Which cap: `entries` (the database plus every file), `missing-files` (paths in
       * `missing_files`) or `manifest-bytes` (the size of `manifest.json`).
       */
      readonly cap: 'entries' | 'missing-files' | 'manifest-bytes';
      /**
       * How many the backup would have: entries (the database entry included, so one more than
       * the files), missing files or manifest bytes.
       */
      readonly actual: number;
      /** The cap: `MAX_ENTRIES`, `MAX_MISSING_FILES` or `MANIFEST_MAX_BYTES`. */
      readonly limit: number;
    }
  | {
      /**
       * R5 of a restore (ADR-0012): the runner could not migrate the staged copy, for a reason
       * other than storage (`migration-failed`). The data is unchanged; the next step is to update
       * the app and retry, or contact support. The runner's error is the hidden `cause`.
       */
      readonly code: 'backup-migration-failed';
      /** The backup's schema version (the manifest's `schema_version`), which R5 started from. */
      readonly schemaVersion: number;
      /**
       * The version of the migration the run failed in; null when it failed before any migration
       * (reading the history, `BEGIN`).
       */
      readonly failedVersion: number | null;
    }
  | {
      /**
       * Too little free storage (ADR-0012 §7, §9). From the app's own space checks, and from
       * home-core after `SQLITE_FULL` while a restore checks or migrates its staged copy
       * (ADR-0014 §1, §6).
       */
      readonly code: 'insufficient-storage';
      /** The free storage the whole restore needs (R1's estimate, ADR-0012 §7), never a gap. */
      readonly bytesNeeded: number;
      /** What the app measured; null when home-core reports it after `SQLITE_FULL`. */
      readonly bytesAvailable: number | null;
    }
  | {
      /**
       * A step of the restore's check failed for a reason that is not the backup file's
       * (ADR-0014 §1, §2): a scratch database, a port, home-core or the device. Data and file
       * are unchanged; the next step is "Erneut versuchen". The error is the hidden `cause`.
       */
      readonly code: 'restore-check-failed';
      readonly step: RestoreCheckStep;
      /** `not-closed` when closing the staged connection rejected (R7), else `error`. */
      readonly reason: 'error' | 'not-closed';
      /** The primary SQLite result code on the cause chain, or null. A hint, never damage. */
      readonly resultCode: SqlitePrimaryCode | null;
    };

/** The step of a restore's check of its staged copy (ADR-0012 R4–R7). */
export type RestoreCheckStep = 'R4' | 'R5' | 'R6' | 'R7';

/** The code of a backup or restore failure. */
export type BackupErrorCode = BackupErrorDetail['code'];

/** The `backup-corrupted` failure: what the checks of a staged copy return (R4, R6). */
export type BackupCorruptedDetail = Extract<
  BackupErrorDetail,
  { readonly code: 'backup-corrupted' }
>;

/** The `backup-too-large` failure: what the manifest writer and its cap check return. */
export type BackupTooLargeDetail = Extract<
  BackupErrorDetail,
  { readonly code: 'backup-too-large' }
>;

/** The hidden errors a `BackupError` can carry besides its detail. */
export interface BackupErrorOptions {
  /** The error that failed the step. */
  readonly cause?: unknown;
  /**
   * An error of the cleanup after the failure, such as closing the staged connection, which
   * never replaces the first error.
   */
  readonly cleanupError?: unknown;
}

/**
 * A failure of a restore's check that is thrown rather than returned, with the original error as
 * hidden `cause` (ADR-0014 §1, §6): the app checks `instanceof BackupError` and switches on
 * `detail.code`; `message` is the code only, so no text of the backup file reaches a log through
 * it. `cause` and `cleanupError` can hold text of the file (SQLite quotes it in its messages), so
 * they are logged in dev builds only and never shown or put into support data (ADR-0012 §11).
 */
export class BackupError extends Error {
  override readonly name = 'BackupError';
  readonly detail: BackupErrorDetail;

  constructor(detail: BackupErrorDetail, options: BackupErrorOptions = {}) {
    super(detail.code);
    this.detail = detail;
    // As in `DatabaseError`: defined here rather than passed to `super`, so it does not depend on
    // the engine (Hermes) supporting the option, and non-enumerable, so serialising the error
    // leaves the driver's message – text of the file (ADR-0012 §11) – out.
    if ('cause' in options) defineHidden(this, 'cause', options.cause);
    if ('cleanupError' in options) defineHidden(this, 'cleanupError', options.cleanupError);
  }
}

/**
 * The `cleanupError` option, typed through interface merging as in `DatabaseError`: a class field
 * would be an own, enumerable property under some toolchains (Babel in the app).
 */
export interface BackupError {
  readonly cleanupError?: unknown;
}

/** Defines `key` on `error` as a non-enumerable property, so `JSON.stringify` leaves it out. */
function defineHidden(error: Error, key: 'cause' | 'cleanupError', value: unknown): void {
  Object.defineProperty(error, key, { value, writable: true, configurable: true });
}
