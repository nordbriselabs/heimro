/**
 * Typed errors of the database layer (ADR-0011, points 2 and 4): the connection setup, the
 * migration runner, reading stored rows, the device ID, the write transaction, the repositories
 * and the backup snapshot of the live database (ADR-0012 §3).
 *
 * A `DatabaseError` carries a code plus the data the app needs for its message and next step,
 * never user-facing text; the app maps the code to a message (`apps/heimro/CLAUDE.md` → "Error
 * messages"). The data holds codes, versions, counts, pragma values and where a row sits (table,
 * id, column), never stored user data.
 */

import type { AlignmentValueFormatError, StoredErrorPxError } from '../entities/alignment-format';
import type { DrawingValueFormatError } from '../entities/drawing-format';
import type { ChangedFieldsFormatError } from '../store/changed-fields';
import type { EntityId, SyncedEntity } from '../sync';
import type { SqlitePrimaryCode } from './driver-error';

/**
 * Why the connection setup refused a connection (ADR-0011, point 5). `actual` is the value SQLite
 * read back; null when it returned no row (a build without foreign key support does that) or a
 * value of another type.
 *
 * What the app does with each reason:
 * - `sqlite-version`: the device's SQLite is too old for this app build; the hint is "App
 *   aktualisieren".
 * - `foreign-keys`, `journal-mode`, `synchronous`, `secure-delete`: a build problem on our side
 *   (the SQLite we ship or how we open it), nothing the user can fix. `secure-delete` is the fifth
 *   setup step (ADR-0028 §1); like the other three, on a backup or restore copy it describes how
 *   the app opened the copy, not the copy: `error` in B2 and B3, `restore-check-failed` in R4–R7,
 *   never damage (ADR-0013, ADR-0014).
 * - `error`: generic; the hint is "Erneut versuchen". Only R8 of a restore decides by its
 *   `resultCode` (ADR-0052); the normal start and the backup checks do not read it.
 */
export type ConnectionSetupFailure =
  | { readonly reason: 'sqlite-version'; readonly actual: string | null }
  | { readonly reason: 'foreign-keys'; readonly actual: number | null }
  | { readonly reason: 'journal-mode'; readonly actual: string | null }
  | { readonly reason: 'synchronous'; readonly actual: number | null }
  | { readonly reason: 'secure-delete'; readonly actual: number | null }
  /**
   * The driver threw; its error is the `cause`. `resultCode` is the primary SQLite result code on
   * its cause chain, or null if there is none: `SQLITE_FULL` means that storage ran out.
   */
  | { readonly reason: 'error'; readonly resultCode: SqlitePrimaryCode | null };

/**
 * Whether a write failed for lack of storage. Only then can "Speicher freigeben" and a retry help,
 * so the app offers them only for `storage-full` (ADR-0012, sections 7 and 9).
 */
export type StorageFailure =
  /**
   * SQLite reported `SQLITE_FULL`. `bytesNeeded` estimates the free storage a retry of the whole
   * run needs, from the database size (`page_count * page_size`): twice the size when the run
   * copies the database first (the copy, then the migration's WAL), once when it does not. It is an
   * estimate, not an upper bound: a migration that adds much data can need more.
   */
  | { readonly reason: 'storage-full'; readonly bytesNeeded: number }
  /** Any other driver or file error; it is the `cause`. */
  | { readonly reason: 'error' };

/** Why the copy before migrating failed (ADR-0011, point 6). No migration ran. */
export type SnapshotFailure =
  | StorageFailure
  /** A file already sits at the copy's path; the runner never overwrites a copy. */
  | { readonly reason: 'target-exists' };

/**
 * The step of a backup snapshot that failed (ADR-0012 §3): writing the working copy of the live
 * database (`B2`), opening and checking the copy (`B3`), or collecting the stored files the copy
 * references (`B4`).
 */
export type BackupSnapshotStep = 'B2' | 'B3' | 'B4';

/**
 * Why a step of a backup snapshot failed (ADR-0012 B2–B4, as amended by ADR-0013 §1). It ends the
 * backup and never causes safe mode; the live database is unchanged.
 */
export type BackupSnapshotFailure =
  /**
   * SQLite or a port reported `SQLITE_FULL`, or the free storage is below B2's estimate.
   * `bytesNeeded` is that estimate: the total free storage the backup needs (the database size,
   * the referenced files and `STORAGE_RESERVE_BYTES`, ADR-0012 §7), never the shortfall. After
   * `SQLITE_FULL` the free storage can already be at or above it, so the app says how much must be
   * free ("etwa X müssen frei sein"), never a gap, which could come out negative. If storage ran
   * out before the estimate was complete, `bytesNeeded` is the part known by then, at least the
   * reserve: a lower bound, worded the same way.
   */
  | { readonly reason: 'storage-full'; readonly bytesNeeded: number }
  /**
   * Neither storage nor damage: a port, the clock, home-core or the device failed (ADR-0013 §2,
   * §3). `resultCode` is the primary SQLite result code on the error's cause chain, or null if
   * there is none. It is a hint for the details of the message and for support only, never a sign
   * of damage: a port's `SQLITE_CORRUPT` is `error` too. The error is the hidden `cause`.
   */
  | { readonly reason: 'error'; readonly resultCode: SqlitePrimaryCode | null }
  /**
   * B2: a file already sits at the working copy's path, or a `-wal`, `-shm` or `-journal` file
   * beside it (SQLite would replay a stale one into the new copy). Nothing was written.
   */
  | { readonly reason: 'target-exists' }
  /**
   * The connection to the working copy did not close, so the copy may not be complete on its own:
   * in B3, closing it rejected (the error is the hidden `cause`); in B4, a `-wal`, `-shm` or
   * `-journal` file sits beside it.
   */
  | { readonly reason: 'not-closed' }
  /**
   * B3: loading the copy's schema did not finish in time (ADR-0012 R4 (a)), so no check ran. The
   * app offers a retry; it never leads to the folder fallback.
   */
  | { readonly reason: 'timeout' };

/**
 * What found the damage behind `snapshot-damaged` (ADR-0013 §1):
 * - `snapshot`: B2 could not read the live database, SQLite reported `SQLITE_CORRUPT` or
 *   `SQLITE_NOTADB`;
 * - a check of B3 (ADR-0012 R4 (b)–(e), R6), from `header` to `path`: it reported a violation in
 *   the copy, or SQLite reported a result code off the list of ADR-0013 §3 while it ran. The same
 *   names as home-core's internal list of checks, spelled out so this public type depends on no
 *   internal one (`check-failure.test.ts` keeps the two in step);
 * - `setup`: such a code during the connection setup of the copy;
 * - `statistics`: such a code while B3 turned on `secure_delete`, dropped the query statistics or
 *   ran the checkpoint after it.
 */
export type SnapshotCheck =
  | 'snapshot'
  | 'header'
  | 'schema'
  | 'integrity'
  | 'history'
  | 'storage-type'
  | 'foreign-key'
  | 'enum'
  | 'json'
  | 'path'
  | 'setup'
  | 'statistics';

/**
 * The step of a run that failed. Every step after `begin` ends with a ROLLBACK, so the database is
 * as it was before the run.
 */
export type MigrationStep =
  /** Reading the history and the database size, before anything is written. */
  | 'read-history'
  /** `BEGIN IMMEDIATE`; no ROLLBACK follows, since no transaction of the runner is open. */
  | 'begin'
  /** One statement of a migration; `statementIndex` names it. */
  | 'statement'
  /** Creating `schema_migration` or inserting a migration's history row. */
  | 'record-history'
  /** `PRAGMA foreign_key_check` after the last migration. */
  | 'foreign-key-check'
  /** `COMMIT`, which also checks deferred foreign keys. */
  | 'commit';

/** Why a migration failed (ADR-0011, point 4, step 6). */
export type MigrationFailure =
  | StorageFailure
  /** `PRAGMA foreign_key_check` returned rows; `violations` is how many. */
  | { readonly reason: 'foreign-key-violation'; readonly violations: number };

/** Where a run failed. */
export interface MigrationFailurePosition {
  readonly step: MigrationStep;
  /**
   * The version being applied, or the last one of the run for `foreign-key-check` and `commit`;
   * null before the first one (`read-history`, `begin`).
   */
  readonly version: number | null;
  /** The failing statement's position in its migration (see `splitStatements`); else null. */
  readonly statementIndex: number | null;
}

/**
 * Why the history does not fit the bundled migrations (ADR-0011, point 4, step 2). Nothing was
 * written; the database has a schema this app does not know.
 */
export type MigrationHistoryMismatch =
  /** The applied migration `version` has another checksum than the bundled one. */
  | { readonly reason: 'checksum'; readonly version: number }
  /** The history is not 0, 1, 2 … without gaps; `version` is the first one missing. */
  | { readonly reason: 'gap'; readonly version: number }
  /** The database holds tables, indexes, views or triggers but no migration history. */
  | { readonly reason: 'tables-without-history' };

/**
 * Why a failed run kept its copy; each case needs another message in the app.
 *
 * - `commit-uncertain`: the COMMIT threw. In WAL mode, WAL recovery may still replay the commit
 *   after a crash, so the migration may have landed, even when the ROLLBACK succeeded. Takes
 *   precedence over a failed ROLLBACK after it. The app keeps the copy (retention follows
 *   ADR-0012, amendment 3); if `cleanupError` is set, the ROLLBACK failed too, so it treats the
 *   error like `rollback-failed`, otherwise a new run after a restart decides from the history
 *   whether the migration landed.
 * - `rollback-failed`: the ROLLBACK threw, so the database may not be as before the run and the
 *   connection may still be inside the runner's transaction. The app closes this connection,
 *   never retries or writes on it, keeps the copy and asks for a full restart (as ADR-0012 does
 *   for B1/R10).
 * - `remove-failed`: the database is provably unchanged; only removing the copy failed
 *   (`cleanupError`), so the app removes it quietly and the user does not need to act.
 */
export type SnapshotKeptReason = 'commit-uncertain' | 'rollback-failed' | 'remove-failed';

/**
 * The copy a failed run kept (founder decision (A) on #80: it is removed only when the database
 * is provably unchanged). The runner removes its copy after a failed migration once the ROLLBACK
 * succeeded (or no transaction was open), so a retry does not pile up copies; a failing COMMIT
 * never counts as unchanged. A kept copy is named in `snapshotPath`, with the reason in
 * `snapshotKept`: both are present together, or both are absent when the run took no copy or
 * removed it.
 */
export type KeptSnapshot =
  | { readonly snapshotPath: string; readonly snapshotKept: SnapshotKeptReason }
  | { readonly snapshotPath?: never; readonly snapshotKept?: never };

/**
 * The step of a write transaction (`writeTransaction`) that failed.
 *
 * - `begin`: `BEGIN IMMEDIATE`. No ROLLBACK follows, so a transaction that was already open (a
 *   nested call) stays as it was.
 * - `statement`: a read or write inside the transaction; `entity` names its table.
 * - `commit`: `COMMIT`, which also checks deferred foreign keys. The ROLLBACK after it succeeded,
 *   but in WAL mode a commit that failed while syncing may still be replayed after a crash, so
 *   the app reloads what it shows from the database instead of assuming the write is gone. A
 *   retry reuses the same entity ID, so after a replayed commit `insertEntity` throws
 *   `entity-exists` instead of writing the entity twice.
 */
export type WriteStep = 'begin' | 'statement' | 'commit';

/**
 * Whether a write failed for lack of storage. Only `storage-full` gets "Speicher freigeben" and a
 * retry; `error` is generic, and the driver's error is the `cause`.
 */
export type WriteFailureReason = 'storage-full' | 'error';

/**
 * Where a stored value sits that home-core cannot read (ADR-0011, point 10). Never the value
 * itself: it may be user data, and the location is enough to find the row.
 */
export interface StoredValueLocation {
  readonly table: string;
  /** The row's primary key: a UUID for entity tables, the sequential number for `change_log`. */
  readonly id: EntityId | number;
  readonly column: string;
}

/**
 * The step of `writeRestoreNumber` that failed (ADR-0055 §1):
 * - `number`: the number is no whole number from 1 to 8.64e15. Nothing ran on the database;
 * - `full-sync-on`: turning `checkpoint_fullfsync` on, or reading it back. Nothing was written;
 * - `write`: the transaction that sets both header fields and reads them back. If its COMMIT
 *   threw, the number may have landed all the same;
 * - `checkpoint`: the number is committed, but was not shown to be in the file.
 */
export type RestoreNumberStep = 'number' | 'full-sync-on' | 'write' | 'checkpoint';

/** What went wrong, discriminated by `code`. */
export type DatabaseErrorDetail =
  | ({ readonly code: 'connection-setup-failed' } & ConnectionSetupFailure)
  | {
      readonly code: 'database-newer-than-app';
      /** The highest version in the database's history. */
      readonly databaseVersion: number;
      /** The version the run migrates to: `targetVersion`, else the highest bundled one. */
      readonly appVersion: number | null;
    }
  | ({ readonly code: 'migration-history-mismatch' } & MigrationHistoryMismatch)
  /**
   * The copy before migrating failed (ADR-0011, point 6). It has no `step` and no `resultCode`, so
   * a backup's detail that lacks either does not type-check as this one.
   */
  | ({
      readonly code: 'snapshot-failed';
      readonly step?: never;
      readonly resultCode?: never;
    } & SnapshotFailure)
  /**
   * A step of a backup snapshot failed (ADR-0013 §1). `step` tells it apart from the copy before
   * migrating, which has none. The app offers a retry: for `storage-full`, after freeing storage or
   * deleting the previous backup (ADR-0012 §7); for `timeout`, as it is; for every other reason
   * (`error`, `target-exists`, `not-closed`), together with the ways out of ADR-0012 §9
   * (ADR-0013 §5).
   */
  | ({
      readonly code: 'snapshot-failed';
      readonly step: BackupSnapshotStep;
    } & BackupSnapshotFailure)
  /**
   * The user's data looks damaged (ADR-0013 §1): in B2, SQLite reported `SQLITE_CORRUPT` or
   * `SQLITE_NOTADB` while it read or copied the live database; in B3, a check reported a violation
   * in the working copy, or SQLite reported a result code off the list of ADR-0013 §3 on the copy
   * (`SnapshotCheck` names the step). That is evidence, not proof: a
   * passing `EIO` of the storage reads as `SQLITE_CORRUPT` too (ADR-0013 §3). Ends the backup like
   * `snapshot-failed` and never causes safe mode. The app offers "Erneut versuchen" and the ways
   * out (ADR-0013 §7, amendment 6; §8, #58). A restore offers the folder fallback only once the
   * damage came back on a fresh copy (ADR-0013 §6). `table`, `column` and `count` name where a
   * check found the damage, as far as it knows (never a stored value, and only names in
   * lower-case snake_case); all three are null for a result code. The driver's error, if any, is
   * the hidden `cause`.
   */
  | {
      readonly code: 'snapshot-damaged';
      readonly check: SnapshotCheck;
      readonly table: string | null;
      readonly column: string | null;
      readonly count: number | null;
    }
  | ({ readonly code: 'migration-failed' } & MigrationFailurePosition &
      MigrationFailure &
      KeptSnapshot)
  /**
   * A stored enum value is not in home-core's list (ADR-0011, D1). Raised instead of mapping it to
   * another value, so a later save cannot overwrite its meaning.
   */
  | ({ readonly code: 'unknown-enum-value' } & StoredValueLocation)
  /**
   * A stored value breaks its documented format, e.g. `change_log.changed_fields` or a drawing
   * JSON column (`annotation.points`, `calibration.point_a`/`point_b`, ADR-0041 §6), or a column of
   * `photo_alignment` (`transform`, `control_points`, `error_px`; ADR-0043 §6).
   */
  | ({
      readonly code: 'invalid-stored-value';
      /**
       * Which rule of the format the value breaks, for developers: a code, never the value. Set
       * for `change_log.changed_fields` (`ChangedFieldsFormatError`), the drawing JSON columns
       * (`DrawingValueFormatError`), `photo_alignment.transform`/`control_points`
       * (`AlignmentValueFormatError`) and `photo_alignment.error_px` (`StoredErrorPxError`).
       */
      readonly reason?:
        | ChangedFieldsFormatError
        | DrawingValueFormatError
        | AlignmentValueFormatError
        | StoredErrorPxError;
    } & StoredValueLocation)
  /**
   * The `device_local` row `device_id` is missing, or its value is not a lowercase UUID v7, after
   * `ensureDeviceId` inserted or replaced it (ADR-0011, point 9; an invalid stored value is
   * replaced, decision (c) on #50). A build or storage problem on our side, nothing the user can
   * fix; the detail never carries the value.
   * Used instead of `invalid-stored-value` for `device_local.device_id`.
   */
  | { readonly code: 'device-id-invalid' }
  /**
   * A write did not happen: the driver threw while writing (ADR-0011, point 2). In a write
   * transaction, every write made through its Writer (`Writer.run`, the only way to write in
   * one) was rolled back: after a failed statement the Writer runs no other, so none committed
   * on its own. The detail never carries a stored or written value.
   */
  | {
      readonly code: 'write-failed';
      readonly step: WriteStep;
      readonly reason: WriteFailureReason;
      /**
       * The table of the failing statement, such as `room` or `change_log`; null for `begin` and
       * `commit`, and for `device_local` (written outside the entity tables). So `statement`
       * with null is the device setup at start (`ensureDeviceId`), storing the last backup time
       * after a manual backup (`recordLastBackupAt`) or marking a hint as seen
       * (`HintRepository.markSeen`), not a save by the user: the app words it differently from
       * "Speichern fehlgeschlagen", by the call that threw.
       */
      readonly entity: SyncedEntity | 'change_log' | null;
    }
  /**
   * A write named an entity row that does not exist (`entity-not-found`), or one that is in the
   * trash (`entity-deleted`), which only a restore (M2) may change. Or an insert named an ID that
   * is already stored, active or in the trash (`entity-exists`): after a retry, a COMMIT that
   * reported failure landed after all, so the app treats it as "already saved". Raised before
   * anything is written, so the transaction is unchanged; the app reloads what it shows. `id` is
   * the row's UUID, never a stored value; the app uses it to find the row but never logs or
   * sends it, since it links log lines to one user's data.
   *
   * For a write below a parent (the chain check of a create or reorder), `entity` and `id` name
   * the first row of the chain that fails, which may lie above the parent the caller gave: e.g.
   * the `property` of an active Floor. The app names that row, and for `entity-deleted` offers to
   * restore it from the trash.
   */
  | {
      readonly code: 'entity-not-found' | 'entity-deleted' | 'entity-exists';
      readonly entity: SyncedEntity;
      readonly id: EntityId;
    }
  /**
   * A reorder did not name exactly the active children of its parent (`entity` is the table of
   * the children, e.g. `floor`): one is left out, unknown, in the trash, below another parent, or
   * named twice. The list the app showed is out of date. Raised before anything is written, so
   * the order is as before. The app keeps the order the user chose: it reloads the active
   * children, keeps those still there in the user's order (new ones after them) and saves that
   * order again, so the user does not have to sort a second time. It re-saves once only: if that
   * fails again, it shows the fresh list.
   */
  | { readonly code: 'order-mismatch'; readonly entity: SyncedEntity }
  /**
   * A write would store a parent ID that the stored rows contradict (spec → "Data model": the
   * repositories check that the chain is consistent). `entity` is the table being written,
   * `column` the column whose given ID disagrees with the stored chain:
   * - `photo` / `room_id`: the wall belongs to another room, or a wall was given without its room;
   * - `photo` / `property_id`: the room lies in another property;
   * - `device` / `property_id`: the same for a device;
   * - `document` / `property_id`: the document's device or room lies in another property;
   * - `document` / `room_id`: the document's device does not stand in the given room;
   * - `property` / `cover_photo_id`: the photo chosen as cover belongs to another property.
   *
   * Setting a cover photo also checks the photo's stored chain, so a photo whose stored row
   * contradicts its chain (stored by an older or faulty version) is refused with `photo` and
   * `room_id` or `property_id`, although the write was for the `property`.
   *
   * Raised before anything is written. Carries no ID and no value. The app reloads what it shows
   * and lets the user choose the assignment again.
   */
  | { readonly code: 'assignment-mismatch'; readonly entity: SyncedEntity; readonly column: string }
  /**
   * A repository read did not happen: the driver threw while selecting rows of `entity` outside
   * a write transaction; null stands for `device_local` (`HintRepository.isSeen`), as in
   * `write-failed`. Nothing was written. The driver's error is the hidden `cause`; the detail
   * never carries a stored value or an ID. The app offers to try again; if the retry fails too, it
   * offers a backup (ADR-0012) and a restart of the app, never a dead end.
   */
  | { readonly code: 'read-failed'; readonly entity: SyncedEntity | null }
  /**
   * A purge refused to delete a trash group for good, because a row outside the group still
   * references one of its members (ADR-0026, point 2): through a NOT NULL `parent` reference, or
   * through an `assignment` from an active row. Raised before anything is written, so the group
   * and every other row are unchanged. `entity` and `id` name the blocked group's root,
   * `reference` the blocking row's table and column, and `blockedBy` the blocking row: an active
   * one itself (`state` `active`, a sign that a soft-delete cascade missed it), a trashed one by
   * the root of its group (`state` `trashed`). Only names and UUIDs, never a stored value or file
   * path. The app names the other item in plain words and opens it – in the trash if it is
   * trashed, where it lives if it is active – and never offers to purge it.
   */
  | {
      readonly code: 'purge-blocked';
      readonly entity: SyncedEntity;
      readonly id: EntityId;
      readonly reference: { readonly entity: SyncedEntity; readonly column: string };
      readonly blockedBy: {
        readonly state: 'active' | 'trashed';
        readonly entity: SyncedEntity;
        readonly id: EntityId;
      };
    }
  /**
   * A restore refused to bring a trash group back (ADR-0026, point 6). Raised before anything is
   * written, so the group and every other row are unchanged. `entity` and `id` name the group's
   * root. Two cases:
   *
   * - `reference` names a member's NOT NULL parent column (table, column) that points to a row
   *   trashed outside the group, e.g. a Device whose Property lies in another trash group, or a
   *   link row (`event_photo`, `photo_alignment` …) with no group to move to. `blockedBy` is that
   *   row's group root (`state` `trashed`), or the row itself if its group has no root.
   * - `reference` is null: restoring a member would break a partial unique index (one active
   *   calibration per photo, one active reminder per document …). `blockedBy` is the active row
   *   that holds the key (`state` `active`).
   *
   * Only names and UUIDs, never a stored value. The app names the other item in plain words and
   * may offer to restore the blocking group first, as its own action the user confirms by name.
   */
  | {
      readonly code: 'restore-blocked';
      readonly entity: SyncedEntity;
      readonly id: EntityId;
      readonly reference: { readonly entity: SyncedEntity; readonly column: string } | null;
      readonly blockedBy: {
        readonly state: 'active' | 'trashed';
        readonly entity: SyncedEntity;
        readonly id: EntityId;
      };
    }
  /**
   * The ROLLBACK after a failed write threw, so the database may hold part of the transaction and
   * the connection may still be inside it. The first error is the `cause`, the ROLLBACK's error
   * the `cleanupError`. The app closes this connection, never retries or writes on it, and asks
   * for a full restart (as for the migration runner's `rollback-failed`).
   */
  | { readonly code: 'rollback-failed' }
  /**
   * `PRAGMA wal_checkpoint(TRUNCATE)` (`checkpointWal`, ADR-0028 §2) threw, or answered with a
   * result of another shape than one row `(busy, log, checkpointed)`. The driver's error, if any,
   * is the hidden `cause`. No committed data is lost: SQLite truncates the log only after a
   * successful checkpoint. The callers (purge, the housekeeping round, the support data) catch it,
   * record it as `failed` and go on; the user never sees it. In B3 it ends the backup instead, as
   * the `cause` of `snapshot-failed` or `snapshot-damaged`.
   */
  | { readonly code: 'checkpoint-failed' }
  /**
   * Writing the number of a passed restore (`writeRestoreNumber`, ADR-0055 §1) failed at `step`;
   * the error behind it, if any, is the hidden `cause`. The user added no entry yet, and the number
   * may be in the database all the same. So whatever the step, the restore closes the connection
   * first, then reads the header and the size of `-wal`, and only then rolls back or asks for a
   * restart.
   */
  | { readonly code: 'restore-number-failed'; readonly step: RestoreNumberStep };

/** Every code a `DatabaseError` can carry. */
export type DatabaseErrorCode = DatabaseErrorDetail['code'];

/** Options of a `DatabaseError`, like those of a standard `Error`. */
export interface DatabaseErrorOptions {
  /** The driver's error, for developers only: the app never shows or sends it (ADR-0012 §11). */
  readonly cause?: unknown;
  /**
   * An error from cleaning up after `cause`, such as a failing ROLLBACK, or a partial copy or a
   * failed run's copy that could not be removed. Kept apart, so it never hides the first error.
   */
  readonly cleanupError?: unknown;
}

/**
 * An error of the database layer. The app checks `instanceof DatabaseError` and switches on
 * `detail.code`; `message` is the code only.
 */
export class DatabaseError extends Error {
  override readonly name = 'DatabaseError';
  readonly detail: DatabaseErrorDetail;

  constructor(detail: DatabaseErrorDetail, options?: DatabaseErrorOptions) {
    super(detail.code);
    this.detail = detail;
    if (options === undefined) return;
    // Defined here rather than passed to `super`, so it does not depend on the engine (Hermes on
    // the device) supporting the `cause` option. Non-enumerable like the native one, so
    // serialising the error leaves the driver's message out.
    if ('cause' in options) defineHidden(this, 'cause', options.cause);
    if ('cleanupError' in options) defineHidden(this, 'cleanupError', options.cleanupError);
  }
}

/**
 * The `cleanupError` option, typed through interface merging rather than a class field: a field
 * would be initialised as an own, enumerable property by some toolchains (Babel in the app), and
 * `declare` fields are not supported by every one of them.
 */
export interface DatabaseError {
  readonly cleanupError?: unknown;
}

function defineHidden(error: DatabaseError, key: 'cause' | 'cleanupError', value: unknown): void {
  Object.defineProperty(error, key, { value, writable: true, configurable: true });
}
