/**
 * The names of the backup and restore entries in the document directory (ADR-0012, section 6).
 * Permanent: devices keep these names across app versions, and the leftover cleanup finds its
 * leftovers by them.
 */
import type { DeviceId } from '@nordbrise/home-core';

/** `backups/`, which holds `manual/` and `safety/`. */
export const BACKUPS_FOLDER = 'backups';

/** `backups/manual/`: one `<ms>/` folder per manual backup. */
export const MANUAL_BACKUPS_FOLDER = 'manual';

/** `backups/safety/`: `safety.zip`, `kept-<ms>.zip`, and `pending.zip` during a restore. */
export const SAFETY_BACKUPS_FOLDER = 'safety';

/** The safety backup of the last completed restore. */
export const SAFETY_ZIP = 'safety.zip';

/** The safety backup a running restore writes (R8); it becomes `safety.zip` in P2. */
export const PENDING_ZIP = 'pending.zip';

/**
 * `backups/safety/kept-<ms>.zip`: a safety backup that is set aside instead of deleted (ADR-0055
 * §4). Only the user deletes it.
 */
export const KEPT_ZIP_PREFIX = 'kept-';

const KEPT_ZIP_NAME = /^kept-(0|[1-9][0-9]{0,15})\.zip$/;

/** The last ms a `Date` can hold: a later one is from no clock and could not be shown. */
const LATEST_TIME = 8.64e15;

/** `kept-<ms>.zip`. */
export function keptZipFile(keptAt: number): string {
  return `${KEPT_ZIP_PREFIX}${keptAt}${ZIP_SUFFIX}`;
}

/**
 * The `<ms>` of `kept-<ms>.zip`, or null for any other name, also one that only resembles it. It says
 * when the backup was set aside, not when it was made.
 */
export function keptZipTime(name: string): number | null {
  const digits = KEPT_ZIP_NAME.exec(name)?.[1];
  const keptAt = digits === undefined ? null : Number(digits);
  return keptAt === null || keptAt > LATEST_TIME ? null : keptAt;
}

/**
 * Empty regular file in a `backups/manual/<ms>/` folder: that manual backup was written in normal
 * mode (ADR-0034 §1). Its existence is the whole signal; it is never read. Name and meaning are
 * permanent (ADR-0034 §5). Not a restore marker: it stops neither the cleanup nor a restore.
 */
export const NORMAL_MODE_MARKER_FILE = 'normal-mode.mark';

/**
 * Empty regular file in a `backups/manual/<ms>/` folder: that manual backup holds, or may hold,
 * files that are missing on the device (ADR-0048 §2), or nothing shows that the current database holds
 * what it holds (ADR-0054 §2 and addendum of #438), so the app never deletes it on its own. Its
 * existence is the whole signal. Name and meaning are permanent: a later version may keep more, never
 * less.
 */
export const KEEP_MARKER_FILE = 'keep.mark';

/** The origin stands between these two in the name of an origin marker. */
const ORIGIN_MARKER_PREFIX = 'origin-';
const ORIGIN_MARKER_SUFFIX = '.mark';

/** Comes after the origin if the live data was fully synced (`BackupSnapshot.liveDataSynced`). */
const SYNCED_ORIGIN_SUFFIX = '-synced';

/** What the name of an origin marker says. */
export interface MarkedOrigin {
  readonly deviceId: DeviceId;
  /** The number of the last passed restore, or null for data that was never restored. */
  readonly restoreNumber: number | null;
  /** `BackupSnapshot.liveDataSynced`: whether that data keeps what the backup holds. */
  readonly synced: boolean;
}

/**
 * An empty regular file in a `backups/manual/<ms>/` folder that names the data this manual backup was
 * made from (ADR-0054 §1, its addendum, point 1, and its addendum of #438):
 * - `origin-<device_id>-synced.mark`: the database with this `device_id`, never restored;
 * - `origin-<device_id>-<number>-synced.mark`: the data that the restore with this number put in place,
 *   the number in decimal. A restore keeps the `device_id`, so only the number tells the two apart;
 * - either without `-synced`: the same data, but nothing shows that it keeps through a power loss what
 *   the backup holds. So no later backup replaces this one. App versions before #438 wrote only these.
 *
 * The name is the whole signal, so there is no content a power loss could cut short. If the file is
 * lost, the backup stays. It never goes into the ZIP. All names and their meaning are permanent.
 */
export function originMarkerFile({ deviceId, restoreNumber, synced }: MarkedOrigin): string {
  const origin = restoreNumber === null ? deviceId : `${deviceId}-${restoreNumber}`;
  const sync = synced ? SYNCED_ORIGIN_SUFFIX : '';
  return `${ORIGIN_MARKER_PREFIX}${origin}${sync}${ORIGIN_MARKER_SUFFIX}`;
}

/** Whether `name` is the name of an origin marker, whatever database it names. */
export function isOriginMarkerFile(name: string): boolean {
  return name.startsWith(ORIGIN_MARKER_PREFIX) && name.endsWith(ORIGIN_MARKER_SUFFIX);
}

/** The snapshot while a backup runs (B2–B9). */
export const BACKUP_WORK_FOLDER = 'backup-work';

/** The working copy inside `backup-work/`, written by B2's `VACUUM INTO`. */
export const WORKING_COPY_FILE = 'database.sqlite';

/** The backup being restored (R2). */
export const RESTORE_STAGING_FOLDER = 'restore-staging';

/**
 * Empty file: the notice about an interrupted restore was shown for the `restore-staging/` that is
 * still there (ADR-0025 §4). Created only after the root layout showed the notice; deleted by every
 * leftover cleanup in its `restore-staging` step. Not a restore marker.
 */
export const RESTORE_INTERRUPTED_NOTICED_FILE = 'restore-interrupted.noticed';

/** The old data between R11's first rename and P1, or until a failed R12 check is rolled back. */
export const DATA_PREVIOUS_FOLDER = 'data.previous';

/** The restored data after a failed R12 check, between the rollback's renames and its delete. */
export const DATA_FAILED_FOLDER = 'data.failed';

/** The old data after a passed restore (P1); the next leftover cleanup sets it aside. */
export const DATA_DISCARD_FOLDER = 'data.discard';

/** Data set aside by a restore, a start or the leftover cleanup; only the user deletes it. */
export const DATA_DAMAGED_PREFIX = 'data.damaged-';

/**
 * Ends the name of a `restore-staging/` set aside that the app surely never used as its data:
 * `data.damaged-<ms>-unused/` (ADR-0053, addendum). Name and meaning are permanent. Like every
 * `data.damaged-*`, only the user deletes it.
 */
export const UNUSED_STAGING_SUFFIX = '-unused';

const UNUSED_STAGING_NAME = /^data\.damaged-(0|[1-9][0-9]{0,15})-unused$/;

/** Whether `name` is `data.damaged-<ms>-unused`, exactly; a name that only resembles it is not. */
export function isUnusedStagingFolder(name: string): boolean {
  return UNUSED_STAGING_NAME.test(name);
}

/**
 * Ends the name of a `restore-staging/` that the start repair set aside although its header could not be
 * read: `data.damaged-<ms>-unread/` (ADR-0055, addendum on #441). It says that the repair which opens the
 * other data still has to tell the user that newer entries may be in this folder; the repair that does so
 * takes the suffix away. Name and meaning are permanent. Like every `data.damaged-*`, only the user
 * deletes the folder.
 */
export const UNREAD_STAGING_SUFFIX = '-unread';

const UNREAD_STAGING_NAME = /^data\.damaged-(0|[1-9][0-9]{0,15})-unread$/;

/** Whether `name` is `data.damaged-<ms>-unread`, exactly; a name that only resembles it is not. */
export function isUnreadStagingFolder(name: string): boolean {
  return UNREAD_STAGING_NAME.test(name);
}

const DATA_DAMAGED_NAME = /^data\.damaged-(0|[1-9][0-9]{0,15})(?:-unused|-unread)?$/;

/** Whether `name` is `data.damaged-<ms>`, `data.damaged-<ms>-unused` or `data.damaged-<ms>-unread`. */
export function isDataDamagedFolder(name: string): boolean {
  return DATA_DAMAGED_NAME.test(name);
}

/**
 * The `<ms>` of a `data.damaged-*` name: when the folder was set aside, or when the restore that did so
 * began. It says nothing about the age of the data. Null for any other name, and for a number no `Date`
 * can hold.
 */
export function dataDamagedTime(name: string): number | null {
  const digits = DATA_DAMAGED_NAME.exec(name)?.[1];
  const setAsideAt = digits === undefined ? null : Number(digits);
  return setAsideAt === null || setAsideAt > LATEST_TIME ? null : setAsideAt;
}

/**
 * The commit point of a restore (R9): written once as `restore.json.partial`, then renamed; never
 * rewritten (`restore-marker.ts`).
 */
export const RESTORE_MARKER_FILE = 'restore.json';

/**
 * `restore.json` after a failed R12 check, renamed exactly once. For every step its name is enough
 * (ADR-0012 §5); the start repair reads it only if its time decides the message (ADR-0055, addendum on
 * #500).
 */
export const RESTORE_ROLLBACK_MARKER_FILE = 'restore-rollback.json';

/** The marker of a running restore check (R12). */
export const RESTORE_CHECK_STARTED = 'restore-check.started';

/**
 * The crash guard of the start repair (ADR-0046 §3): the app build and how many of its repairs did
 * not end (`restore-recovery-guard.ts`). Not a restore marker. One that stayed is deleted by the
 * next leftover cleanup, as a single file.
 */
export const RESTORE_RECOVERY_GUARD_FILE = 'restore-recovery.started';

/** A file being written; only the final name means complete (B7, R9). */
export const PARTIAL_SUFFIX = '.partial';

/** The extension of a finished backup. */
export const ZIP_SUFFIX = '.zip';
