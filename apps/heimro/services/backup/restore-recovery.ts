/**
 * The start repair of an interrupted restore (ADR-0055 §3): decides which complete data set the app
 * opens, by the number a restore writes into its database once the check has passed (ADR-0055 §1).
 * Runs before the database is opened, under the data lock, and opens no database itself.
 *
 * **Why the number.** Without `fsync`, a power loss can undo renames and deletes, while entries added
 * since are durable. So neither the names of the folders nor the marker say which data was used last.
 * The number is as durable as the entries: restored data with a number wins, without one the old data
 * wins.
 *
 * The steps, in this order. "Aside" means renamed to `data.damaged-<now>/`, with the next free number
 * if the name is taken; only the user deletes such a folder.
 *
 * 1. `restore-staging/` has a number: `data/` aside, if it is there; then `restore-staging/` → `data/`.
 * 2. `data.previous/` is there: if `data/` has a number, `data.previous/` aside. If it has none, `data/`
 *    aside, then `data.previous/` → `data/`; without a `data/`, only the second rename.
 * 3. Still no `data/`, but `data.discard/`: `data.discard/` → `data/`.
 * 4. What is left of `restore-staging/`, `data.failed/` and `data.discard/`: aside. Without a `data/` only
 *    a `restore-staging/` that is the only data set goes aside (see below).
 * 5. Delete `restore-check.started`, `restore-rollback.json` and last `restore.json`.
 *
 * **A `restore-staging/` whose header cannot be read** (ADR-0055, addendum on #441) goes aside before every
 * other rename, if there is other data to open. It may have a number, and then it must win. So if it
 * cannot be moved, nothing else is, and what asked for the repair keeps asking for it: the app stays closed.
 * Its new name is `data.damaged-<now>-unread/`. The run that opens the other data tells the user that newer
 * entries may be in it, also if it is a later one, and as its last step takes the `-unread` away.
 *
 * **Names that cannot be read.** One entry the native `list` cannot classify hides all names, for good.
 * Then nobody knows whether such a folder is there. The automatic run touches nothing, "Erneut versuchen"
 * goes on and tells the user the same as if one were there. No rename depends on the names.
 *
 * **What it deletes** is only those three files, never data or a ZIP. It does not look at
 * `backups/safety/` at all; the leftover cleanup keeps what it finds there (ADR-0055 §4).
 *
 * **The markers do not decide.** Which of the two is there, whether it can be read and what it says
 * changes no step. It is read for the message, and because a `marker_version` of a later app is refused.
 *
 * **"Undone" is said only over data from before the restore** (ADR-0055, addendum on #500). A power loss can
 * bring back what an earlier restore left while the data of a later one is open. So a number in the data
 * that opens is compared with the times of the markers (`judgeOpenedData`). If it is not surely older, the
 * user is only told that entries may be in data that was set aside.
 *
 * **Ended in between,** by a crash, a failed step or a power loss: every state between two steps leads
 * the next run to the same data. Step 1 moves `data/` away only while the staging has a number, and
 * step 2 only while `data.previous/` is there, so one complete data set always stays under a name the
 * steps know. None of them leads back to a state before it, so the starts cannot loop.
 *
 * **A rest that cannot be moved** does not lock the user out (ADR-0012, addendum on #407). If a rename
 * of step 4 or the delete of `restore-check.started` fails, `data/` already is the data to open. So the
 * repair goes on and leaves the entry where it is, for a folder only if `lstat` and `realpath` then show
 * `data/` in place, nothing at `data.previous/`, and the folder at its own path or gone from it. Not for
 * a `restore-staging/` whose header could not be read: it may have a number, and then it must win.
 * Every other failed rename ends the repair, except this one:
 *
 * **`data.previous/` that cannot be set aside** next to a `data/` with a number (ADR-0012, second addendum
 * on #430). The repair goes on if the device then shows `data/` in place, its number read again, and
 * `data.previous/` at its own path or gone. Without a number the old data wins, and nothing changes.
 *
 * **A marker that cannot be deleted** does not lock the user out either (ADR-0012, addenda on #430).
 *
 * **What may stay like that is checked and named.** Before the first delete, if `data.previous/` stays, and
 * after each failed delete of a marker, no other data set may be able to win any more: `data/` in place,
 * nothing at `data.previous/` or the checked rest of this run, what stays at its own path, and no
 * `restore-staging/`, or one whose header was read again and has no number. The outcome names what stays
 * (`markersLeft`), and only this start may open next to it. In doubt the repair ends, and nothing more is
 * deleted. So does the run that set a `restore-staging/` with an unreadable header aside; the next one
 * finds it gone, may go on, and tells about it by the name it got.
 *
 * **A `restore-staging/` that is the only data set** (ADR-0057 §3): `snapshots/` is a folder at its own
 * path, and there is no `data/`, `data.previous/`, `data.failed/`, `data.discard/` and no marker. It is
 * what a restore without existing data leaves, which writes no marker. With a number, step 1 makes it
 * `data/`, and the user is told "restored" without a marker. Without one it is set aside, so the state is
 * the one from before that restore, and the start that follows ends as `data-folder-unexpected` again.
 * Its new name is `data.damaged-<now>-unused/` if the app surely never used it (`stagingWasNeverUsed`),
 * else `data.damaged-<now>/`; nothing in it is deleted. If its header cannot be read, nothing is touched,
 * in both modes: it may be the only data.
 *
 * **The copies in `snapshots/`** may be all that is left of the lost data if neither `data/` nor
 * `data.previous/` is there. So the repair has them kept right before it renames a `restore-staging/` to
 * `data/` then (`keepSnapshots`, ADR-0057 §5), also next to a marker, `data.failed/` or `data.discard/`.
 *
 * **Refused, with nothing touched:** no data set to open, an entry of another type at one of the names,
 * a state or, in the automatic run, a header or the names in the document directory that cannot be read,
 * and an unknown `marker_version`. The header of `data/` next to `data.previous/` is never counted as "no
 * number": an earlier start may have opened that `data/` next to a stuck `data.previous/`, so it can hold
 * new entries.
 *
 * **Logs.** Only `name`, `code` and `step` through `report`, never a path (ADR-0012 §11).
 */
import { checkRestoreHeader, SQLITE_HEADER_BYTES } from '@nordbrise/home-core';

import { DATABASE_FILE, joinPath, SNAPSHOTS_FOLDER } from '../database/paths';
import {
  DATA_PREVIOUS_FOLDER,
  isUnreadStagingFolder,
  RESTORE_MARKER_FILE,
  RESTORE_ROLLBACK_MARKER_FILE,
  UNREAD_STAGING_SUFFIX,
  UNUSED_STAGING_SUFFIX,
} from './backup-layout';
import type { ReportBackup } from './backup-service';
import type { RestoreMarkerName, RestoreMarkerReading } from './restore-marker';
import { readRestoreNumber, type RestoreNumberReading } from './restore-number';
import {
  confirmingEntries,
  databaseLogIn,
  nameOf,
  restorePaths,
  STEP_FAILED_CODE,
  type ConfirmingEntries,
  type RestorePaths,
  type RestoreSwapFiles,
  type SwapEntryKind,
} from './restore-steps';
import { STORED_FILES_FOLDER } from './snapshot-files';

/** Adapter: the file operations of the repair. Each call throws if it fails. */
export interface RestoreRecoveryFiles extends RestoreSwapFiles {
  /** The names of the entries directly inside the directory `path`. */
  list(path: string): readonly string[];
}

/** What `recoverInterruptedRestore` needs. */
export interface RestoreRecoveryOptions {
  readonly files: RestoreRecoveryFiles;
  /**
   * Reads the marker with that name (`readRestoreMarker`); called only if it is there, and for
   * `restore-rollback.json` only if its time decides the message.
   */
  readonly readMarker: (name: RestoreMarkerName) => Promise<RestoreMarkerReading>;
  /** The clock, in ms UTC: the `<ms>` of a folder that is set aside. */
  readonly now: () => number;
  /**
   * What a header that cannot be read means (ADR-0055 §3): `refuse` touches nothing, for the automatic
   * run, so a passing fault sets no data aside. `no-number` goes on, for "Erneut versuchen", so a
   * lasting fault does not lock the user out. Only `data/` next to `data.previous/` is refused all the
   * same, unless the staging has a number: it may hold new entries (see the module comment).
   *
   * It decides in the same way about names in the document directory that cannot be read: `refuse`
   * touches nothing, `no-number` goes on as if a `data.damaged-<ms>-unread/` may be there.
   */
  readonly unreadableHeader: 'refuse' | 'no-number';
  /**
   * From now on no database start of this runtime deletes a copy in `snapshots/`, up to and including
   * the first one that ends as `ready` (`keepSnapshotsUntilReady`, ADR-0057 §5). Called right before a
   * `restore-staging/` becomes `data/` if neither `data/` nor `data.previous/` was found; if it throws,
   * nothing is renamed.
   */
  readonly keepSnapshots: () => void;
  readonly report: ReportBackup;
}

/** A step of the repair: one rename or one delete; a fixed identifier. */
export type RestoreRecoveryStep =
  /** `data/` → `data.damaged-<now>/`. */
  | 'data-aside'
  /** `restore-staging/` → `data/`. */
  | 'staging-to-data'
  /** `data.previous/` → `data.damaged-<now>/`. */
  | 'previous-aside'
  /** `data.previous/` → `data/`. */
  | 'previous-to-data'
  /** `data.discard/` → `data/`. */
  | 'discard-to-data'
  /** `restore-staging/` → `data.damaged-<now>/`, or `data.damaged-<now>-unread/`. */
  | 'staging-aside'
  /** `data.failed/` → `data.damaged-<now>/`. */
  | 'failed-aside'
  /** `data.discard/` → `data.damaged-<now>/`. */
  | 'discard-aside'
  /** `restore-check.started` deleted. */
  | 'delete-check-started'
  /** `restore-rollback.json` deleted. */
  | 'delete-rollback-marker'
  /** `restore.json` deleted. */
  | 'delete-marker'
  /** `data.damaged-<ms>-unread/` → `data.damaged-<now>/`. Reported only: it ends no repair. */
  | 'unread-named';

/** Why the repair failed; a fixed identifier. */
export type RestoreRecoveryFailure =
  /** An entry of another type at one of the names; nothing was touched. */
  | 'unknown-state'
  /** No data set is left that could be opened; nothing was touched. */
  | 'no-data'
  /**
   * The state could not be read (`lstat` failed, or `list` in the automatic run); nothing was touched.
   */
  | 'read-state'
  /** A database header that decides could not be read (`unreadableHeader`); nothing was touched. */
  | 'read-number'
  /** `restore.json` has a `marker_version` this app does not know; nothing was touched. */
  | 'marker-version'
  | RestoreRecoveryStep;

/** What the user is told about the data (ADR-0055 §3). */
export type RestoreRecoveryNews =
  /**
   * `data/` has the number of a readable `restore.json`, or the repair made it from a numbered
   * `restore-staging/` that was the only data set (ADR-0057 §3).
   */
  | { readonly status: 'restored' }
  /**
   * What an earlier restore left was set aside, and entries of the user may be in it. The data that opens
   * may be restored data itself, so nothing is said about it.
   */
  | { readonly status: 'entries-aside' }
  /** Restored data without a number was set aside, and data from before that restore opens. */
  | {
      readonly status: 'undone';
      /**
       * True if a folder that was set aside has a `home.db-wal` that is not empty, or a header that
       * could not be read, or if a `restore-staging/` that was the only data set is not surely unused:
       * entries of the user may be in it, so the message must not say that nothing changed (ADR-0055,
       * remaining risk 2).
       */
      readonly entriesAside: boolean;
      /**
       * True if the restore had no data to replace (ADR-0057 §3): no `data/` is there now either, so
       * the message must not say that the earlier data is back. Missing otherwise.
       */
      readonly noEarlierData?: true;
    };

/** How the repair ended. Unless it failed or was not needed, the start opens `data/home.db` now. */
export type RestoreRecoveryOutcome =
  /** Nothing is to be repaired: the start goes on with its own check. Nothing was touched. */
  | { readonly status: 'not-needed'; readonly markersLeft?: undefined }
  /** `repaired`: there is nothing to tell the user. */
  | ((RestoreRecoveryNews | { readonly status: 'repaired' }) & {
      /**
       * The names of the markers that could not be deleted, and `data.previous` if that folder could not
       * be set aside, for the database start right after this run, which may open next to them; missing
       * if there are none.
       */
      readonly markersLeft?: readonly string[];
    })
  /** `restore-recovery-failed`: `data/home.db` must not be opened. */
  | {
      readonly status: 'failed';
      readonly failure: RestoreRecoveryFailure;
      /**
       * What this run did before it failed, for the message of the run that finishes the repair, which
       * finds it done already; null if there is nothing to tell.
       */
      readonly news: RestoreRecoveryNews | null;
    };

/** The code reported for a state that the repair refuses. */
const REFUSED_CODE = 'restoreRecoveryRefused';

/** The `name` reported for a refusal that no error caused. */
const REFUSED_NAME = 'RestoreRecoveryRefused';

/** The code reported for something that could not be read and stops nothing. */
const NOT_READ_CODE = 'restoreRecoveryNotRead';

/**
 * Repairs an interrupted restore; see the module comment. Never throws unless `report` does. Calling
 * it again after `failed` goes on from the state found then.
 *
 * The caller holds the data lock, and no connection to `data/home.db` is open.
 */
export async function recoverInterruptedRestore(
  options: RestoreRecoveryOptions,
): Promise<RestoreRecoveryOutcome> {
  const { files, report } = options;
  const paths = restorePaths(files.documentDirectory);
  let found: FoundEntries | 'none' | 'unknown';
  try {
    found = findEntries(files, paths);
  } catch (error) {
    return refused(report, 'read-state', error);
  }
  if (found === 'none') return { status: 'not-needed' };
  if (found === 'unknown') return refused(report, 'unknown-state');

  let untoldFolders: readonly string[] | 'unknown';
  let listError: unknown;
  try {
    untoldFolders = findUnreadStagings(files);
  } catch (error) {
    if (options.unreadableHeader === 'refuse') return refused(report, 'read-state', error);
    untoldFolders = 'unknown';
    listError = error;
  }

  const createdAt = found.marker ? await readCreatedAt(options, RESTORE_MARKER_FILE) : null;
  if (createdAt === 'unknown-version') return refused(report, 'marker-version');

  const numbers: FoundNumbers = { data: NO_NUMBER, staging: NO_NUMBER };
  const unreadable = new Map<string, unknown>();
  for (const folder of ['data', 'staging'] as const) {
    if (!found[folder]) continue;
    const reading = await readRestoreNumber(files, paths[folder]);
    if (reading.status === 'failed') {
      if (options.unreadableHeader === 'refuse') {
        return refused(report, 'read-number', reading.error);
      }
      unreadable.set(paths[folder], reading.error);
    }
    numbers[folder] = reading;
  }
  const numbered = {
    data: numbers.data.status === 'number',
    staging: numbers.staging.status === 'number',
  };
  // Only the number says whether `data/` is what the user worked with last, also next to a
  // `data.previous/` that was stuck. A staging with a number wins over both.
  if (found.previous && !numbered.staging && unreadable.has(paths.data)) {
    return refused(report, 'read-number', unreadable.get(paths.data));
  }
  for (const error of unreadable.values()) {
    report({ name: nameOf(error), code: NOT_READ_CODE, step: 'read-number' });
  }

  const entries = confirmingEntries(files);
  // Unread, it may have a number or not: nothing says which of the two rows of ADR-0057 §3 holds.
  const stagingAlone =
    isOnlyStaging(found) &&
    !unreadable.has(paths.staging) &&
    snapshotsAreInPlace(entries, joinPath(files.documentDirectory, SNAPSHOTS_FOLDER));
  let plan = planRepair(found, numbered, unreadable.has(paths.staging));
  let stagingNeverUsed = false;
  if (plan === null) {
    if (!stagingAlone) return refused(report, 'no-data');
    plan = SET_ONLY_STAGING_ASIDE;
    stagingNeverUsed = await stagingWasNeverUsed(files, paths.staging);
  }
  if (untoldFolders === 'unknown') {
    report({ name: nameOf(listError), code: NOT_READ_CODE, step: 'read-state' });
  }
  const openedData = await judgeOpenedData(options, found, plan, numbers, createdAt);
  const isFirstNews = found.marker || found.rollbackMarker || found.previous;
  return runRepair({
    options,
    paths,
    entries,
    plan,
    unreadable,
    untoldFolders,
    createdAt,
    openedData,
    isFirstNews,
    lacksEarlierData: !found.data && !found.previous,
    stagingAlone,
    stagingNeverUsed,
  });
}

/** Whether `restore-staging/` is the only entry of a restore that was found, next to no marker. */
function isOnlyStaging(found: FoundEntries): boolean {
  const { marker, rollbackMarker, data, previous, staging, failed, discard } = found;
  return staging && ![marker, rollbackMarker, data, previous, failed, discard].some(Boolean);
}

/** True only if `snapshots/` is surely a folder at its own path. */
function snapshotsAreInPlace(entries: ConfirmingEntries, snapshots: string): boolean {
  try {
    return entries.isPresent(snapshots, 'directory');
  } catch {
    return false;
  }
}

/**
 * Whether the app surely never used `staging` as its data: the rule of the leftover cleanup
 * (`stagingWasNeverUsed` in `leftover-cleanup.ts`, ADR-0053, addendum), over the adapters of the
 * repair. It decides only the name of the folder and the message, never whether the folder is kept.
 *
 * True only if `home.db-wal` is missing or empty, and `home.db` has a header as R2 lets it through,
 * which has no number, or is empty without a `files/` next to it. Everything else may have been used,
 * also an empty folder, a `home.db` cut short, and whatever cannot be read. Never rejects.
 *
 * The name `-unused` keeps a folder from counting as earlier data (`showsEarlierData`), so both rules
 * have to agree: `restore-recovery-without-data.test.ts` runs them against the same cases.
 */
async function stagingWasNeverUsed(files: RestoreRecoveryFiles, staging: string): Promise<boolean> {
  try {
    if (mayHoldEntriesInLog(files, staging)) return false;
    const database = joinPath(staging, DATABASE_FILE);
    const entry = files.fileStat.lstat(database);
    if (entry?.type !== 'file') return false;
    if (entry.size === 0) {
      return files.fileStat.lstat(joinPath(staging, STORED_FILES_FOLDER)) === null;
    }
    const header = await files.readHeader(database);
    return header.length === SQLITE_HEADER_BYTES && checkRestoreHeader(header) === null;
  } catch {
    return false;
  }
}

/**
 * The folders an earlier run set aside unread and did not tell the user about, by their names.
 *
 * @throws whatever `list` throws.
 */
function findUnreadStagings({ documentDirectory, list }: RestoreRecoveryFiles): string[] {
  return list(documentDirectory)
    .filter(isUnreadStagingFolder)
    .map((name) => joinPath(documentDirectory, name));
}

/** Which of the entries of a restore are there. */
interface FoundEntries {
  readonly marker: boolean;
  readonly rollbackMarker: boolean;
  readonly data: boolean;
  readonly previous: boolean;
  readonly staging: boolean;
  readonly failed: boolean;
  readonly discard: boolean;
}

/**
 * What the document directory holds. `none` if no restore is to be repaired: neither a marker nor
 * `data.previous/` nor `data.failed/`, and `data/` is there or no folder could take its place.
 * `unknown` if an entry of another type, a link included, sits at one of the names.
 *
 * @throws whatever `lstat` throws.
 */
function findEntries(
  { fileStat }: RestoreSwapFiles,
  paths: RestorePaths,
): FoundEntries | 'none' | 'unknown' {
  const typeAt = (path: string) => fileStat.lstat(path)?.type ?? null;
  const markers = [typeAt(paths.marker), typeAt(paths.rollbackMarker)] as const;
  const folders = {
    data: typeAt(paths.data),
    previous: typeAt(paths.previous),
    staging: typeAt(paths.staging),
    failed: typeAt(paths.failed),
    discard: typeAt(paths.discard),
  };
  if ([...markers, folders.previous, folders.failed].every((type) => type === null)) {
    // `data.damaged-<ms>/` without `data/` is left to the start's own check (`data-folder.ts`).
    if (folders.data !== null) return 'none';
    if (folders.staging === null && folders.discard === null) return 'none';
  }
  const hasOnly = (types: readonly (string | null)[], expected: 'file' | 'directory'): boolean =>
    types.every((type) => type === null || type === expected);
  if (!hasOnly([...markers, typeAt(paths.checkStarted)], 'file')) return 'unknown';
  if (!hasOnly(Object.values(folders), 'directory')) return 'unknown';
  return {
    marker: markers[0] !== null,
    rollbackMarker: markers[1] !== null,
    data: folders.data !== null,
    previous: folders.previous !== null,
    staging: folders.staging !== null,
    failed: folders.failed !== null,
    discard: folders.discard !== null,
  };
}

/**
 * The `created_at` of the marker `name`; null if it says nothing. A marker that cannot be read at all
 * stops nothing, since no step depends on it: that is only reported.
 */
async function readCreatedAt(
  { readMarker, report }: RestoreRecoveryOptions,
  name: RestoreMarkerName,
): Promise<number | 'unknown-version' | null> {
  try {
    const reading = await readMarker(name);
    if (reading.status === 'unknown-version') return reading.status;
    return reading.status === 'valid' ? reading.marker.createdAt : null;
  } catch (error) {
    report({ name: nameOf(error), code: NOT_READ_CODE, step: 'read-marker' });
    return null;
  }
}

/** What the headers of the two folders say whose number decides. */
type FoundNumbers = Record<'data' | 'staging', RestoreNumberReading>;

const NO_NUMBER: RestoreNumberReading = { status: 'none' };

/**
 * What the data that opens is, if restored data without a number goes aside:
 * - `earlier`: data from before that restore, or none at all, so "undone" is true;
 * - `restored`: data of a restore that passed later;
 * - `unclear`: one of the two.
 */
type OpenedData = 'earlier' | 'restored' | 'unclear';

/**
 * Judges the data that `plan` opens (ADR-0055, addendum on #500). A number alone does not say that it is
 * of a later restore: data from before a restore can have the number of one before that. So it is compared
 * with the `created_at` of the markers. It decides the message only, never a step.
 */
async function judgeOpenedData(
  options: RestoreRecoveryOptions,
  found: FoundEntries,
  { renames }: RepairPlan,
  numbers: FoundNumbers,
  createdAt: number | null,
): Promise<OpenedData> {
  // Only what a restore replaced gets these names, so its number is of one before that.
  if (renames.includes('previous-to-data') || renames.includes('discard-to-data')) return 'earlier';
  const opened = renames.includes('staging-to-data') ? numbers.staging : numbers.data;
  if (opened.status === 'none') return 'earlier';
  if (opened.status === 'failed') return 'unclear';
  const times = found.marker ? [createdAt] : [];
  if (found.rollbackMarker) {
    const time = await readCreatedAt(options, RESTORE_ROLLBACK_MARKER_FILE);
    times.push(time === 'unknown-version' ? null : time);
  }
  if (times.some((time) => time !== null && time > opened.number)) return 'earlier';
  return times.includes(null) ? 'unclear' : 'restored';
}

/** What the repair does, decided before the first step. */
interface RepairPlan {
  /** The renames of steps 1 to 4, with that of a staging that could not be read before all others. */
  readonly renames: readonly RenameStep[];
  /**
   * Those of them that set restored data without a number aside, or show that an earlier run did: a
   * `data.previous/` without `data/`, `restore-staging/` and `data.failed/`.
   */
  readonly undoes: ReadonlySet<RenameStep>;
}

type RenameStep = Exclude<
  RestoreRecoveryStep,
  'delete-check-started' | 'delete-rollback-marker' | 'delete-marker' | 'unread-named'
>;

/**
 * Steps 1 to 4 for what was found; null if no data set is left to open. `stagingIsUnread` if the header of
 * `restore-staging/` could not be read, so it may have a number.
 */
function planRepair(
  found: FoundEntries,
  numbered: { readonly data: boolean; readonly staging: boolean },
  stagingIsUnread: boolean,
): RepairPlan | null {
  const renames: RenameStep[] = [];
  const undoes = new Set<RenameStep>(['staging-aside', 'failed-aside']);
  let { data, staging, discard } = found;
  let dataNumbered = numbered.data;
  if (staging && numbered.staging) {
    if (data) renames.push('data-aside');
    renames.push('staging-to-data');
    data = true;
    dataNumbered = true;
    staging = false;
  }
  if (found.previous) {
    if (data && dataNumbered) {
      renames.push('previous-aside');
    } else {
      if (data) {
        renames.push('data-aside');
        undoes.add('data-aside');
      }
      // An earlier run ended after it had set the restored data aside, and told nobody (#500).
      if (!data && !staging && !found.failed) undoes.add('previous-to-data');
      renames.push('previous-to-data');
      data = true;
    }
  }
  if (!data && discard) {
    renames.push('discard-to-data');
    data = true;
    discard = false;
  }
  if (!data) return null;
  if (staging) {
    // Unread, it goes first: if it is stuck, nothing that asks for a repair may be gone already.
    if (stagingIsUnread) renames.unshift('staging-aside');
    else renames.push('staging-aside');
  }
  if (found.failed) renames.push('failed-aside');
  if (discard) renames.push('discard-aside');
  return { renames, undoes };
}

/** The plan for a `restore-staging/` without a number that is the only data set (ADR-0057 §3). */
const SET_ONLY_STAGING_ASIDE: RepairPlan = {
  renames: ['staging-aside'],
  undoes: new Set<RenameStep>(['staging-aside']),
};

/** What `runRepair` works with. */
interface RepairRun {
  readonly options: RestoreRecoveryOptions;
  readonly paths: RestorePaths;
  readonly entries: ConfirmingEntries;
  readonly plan: RepairPlan;
  /**
   * The folders whose header could not be read, with the error: they may have a number, so entries of
   * the user too.
   */
  readonly unreadable: ReadonlyMap<string, unknown>;
  /**
   * What an earlier run set aside unread and did not tell the user about (`findUnreadStagings`);
   * `unknown` if the names could not be read, so there may be such a folder.
   */
  readonly untoldFolders: readonly string[] | 'unknown';
  /** The `created_at` of a readable `restore.json`, or null. */
  readonly createdAt: number | null;
  /** What the data to open is: only over `earlier` data the message may say "undone". */
  readonly openedData: OpenedData;
  /**
   * True if a marker or `data.previous/` was there. A repair that ends removes both or names them
   * (`markersLeft`), so "undone" about a folder that stays is told once and not again at every start. It
   * is not asked for a folder that moves: if `data.failed/` can be set aside at a later start, that run
   * tells "undone" once more.
   */
  readonly isFirstNews: boolean;
  /**
   * True if neither `data/` nor `data.previous/` was found. A marker, `data.failed/` or `data.discard/`
   * does not change it: none of them says that the missing data is still there. Nor does the look at
   * `snapshots/`: if it failed, copies may be there all the same.
   */
  readonly lacksEarlierData: boolean;
  /**
   * True if `restore-staging/` is the only data set, with a header that was read (ADR-0057 §3): the
   * plan then makes it `data/`, or sets it aside and leaves no `data/`.
   */
  readonly stagingAlone: boolean;
  /** With `stagingAlone` and no number: whether the app surely never used it (`stagingWasNeverUsed`). */
  readonly stagingNeverUsed: boolean;
}

/** The renames of step 4. Whether they land or not, `data/` is the data to open. */
const MAY_STAY: ReadonlySet<RenameStep> = new Set([
  'staging-aside',
  'failed-aside',
  'discard-aside',
]);

/**
 * Runs the plan and step 5, each step only after the one before passed or left a rest that may stay
 * (see the module comment).
 */
async function runRepair(run: RepairRun): Promise<RestoreRecoveryOutcome> {
  const { options, paths, entries, plan } = run;
  const { files, report } = options;
  const actions = renameActions(run);
  let undoes = false;
  let entriesAside = false;
  /** Whether this run renamed or deleted anything. */
  let hasChanged = false;
  /** Whether `data.previous/` could not be set aside, although `data/` has the number. */
  let previousStays = false;
  // Next to restored data that wins now, such a folder keeps its name: this run does not tell about it.
  const tellsAboutEarlier = !plan.renames.includes('staging-to-data');
  const mayHaveUnlisted = tellsAboutEarlier && run.untoldFolders === 'unknown';
  const untold = tellsAboutEarlier && run.untoldFolders !== 'unknown' ? [...run.untoldFolders] : [];
  /** Whether the staging that is the only data set goes aside, so that no `data/` is left. */
  const leavesNoData = run.stagingAlone && !plan.renames.includes('staging-to-data');
  const asideNews = (): RestoreRecoveryNews | null => {
    if (!undoes) return null;
    if (run.openedData !== 'earlier') {
      // Unclear, a restore may have been undone: the user is not left without a word.
      const tells = entriesAside || run.openedData === 'unclear';
      return tells ? { status: 'entries-aside' } : null;
    }
    return { status: 'undone', entriesAside, ...(leavesNoData ? { noEarlierData: true } : {}) };
  };

  for (const step of plan.renames) {
    const { from, to } = actions[step];
    // Looked at before the rename, noted only after it.
    const mayHoldEntries =
      to === 'aside'
        ? leavesNoData
          ? !run.stagingNeverUsed
          : run.unreadable.has(from) || mayHoldEntriesInLog(files, from)
        : // An earlier run set the folder aside, so nobody looks at its log any more.
          plan.undoes.has(step);
    const noteMoved = (): void => {
      entriesAside ||= mayHoldEntries;
      undoes ||= plan.undoes.has(step);
    };
    const isUnreadStaging = step === 'staging-aside' && run.unreadable.has(from);
    try {
      const suffix = isUnreadStaging
        ? UNREAD_STAGING_SUFFIX
        : leavesNoData && run.stagingNeverUsed
          ? UNUSED_STAGING_SUFFIX
          : '';
      const target = to === 'aside' ? asideName(run, suffix) : to;
      // Before the rename: it can land and still report a failure, and the next run finds nothing to do.
      if (run.lacksEarlierData && step === 'staging-to-data') options.keepSnapshots();
      entries.rename(from, target, 'directory');
      if (isUnreadStaging) untold.push(target);
    } catch (error) {
      // It can have landed although it reported a failure; the next run does not see it then.
      const hasMoved = isGone(files, from);
      if (hasMoved) noteMoved();
      hasChanged ||= hasMoved;
      // The only data set is `data/` now, although nobody said so: the next run finds nothing to do.
      const hasRestored = run.stagingAlone && step === 'staging-to-data' && hasMoved;
      const told = hasRestored ? ({ status: 'restored' } as const) : asideNews();
      const failure = stepFailed(report, step, error, told);
      if (step === 'previous-aside') {
        if (!(await dataHasNumber(run))) return failure;
        previousStays = !hasMoved;
      } else if (!MAY_STAY.has(step) || run.unreadable.has(from)) return failure;
      if (!isSettled(run, from, previousStays)) return failure;
      if (!hasMoved && run.isFirstNews) noteMoved();
      continue;
    }
    noteMoved();
    hasChanged = true;
  }

  const tellsOfUnread = mayHaveUnlisted || untold.length > 0;
  if (tellsOfUnread) {
    undoes = true;
    entriesAside = true;
  }
  // While `restore.json` is still there to speak of. A restore without existing data writes none: its
  // number in what was the only data set says the same (ADR-0057 §3).
  const isRestored = (run.stagingAlone && !leavesNoData) || (await dataIsFromMarker(run));
  const news = isRestored ? ({ status: 'restored' } as const) : asideNews();

  const markersLeft: string[] = [];
  if (previousStays) {
    // Before the first delete: in doubt everything stays for the next run. Its failure is reported.
    const rest = { path: paths.previous, kind: 'directory' } as const;
    const left = await lookNextTo(run, rest, previousStays);
    if (left === 'unclear') return { status: 'failed', failure: 'previous-aside', news };
    if (left === 'left') markersLeft.push(DATA_PREVIOUS_FOLDER);
  }

  const hadCheckStarted = !isGone(files, paths.checkStarted);
  try {
    entries.removeIfPresent(paths.checkStarted, 'file');
  } catch (error) {
    // Without a marker it is no sign of anything to repair; the leftover cleanup tries again.
    stepFailed(report, 'delete-check-started', error, news);
  }
  hasChanged ||= hadCheckStarted && isGone(files, paths.checkStarted);

  const markers = [
    ['delete-rollback-marker', paths.rollbackMarker, RESTORE_ROLLBACK_MARKER_FILE],
    ['delete-marker', paths.marker, RESTORE_MARKER_FILE],
  ] as const;
  for (const [step, path, name] of markers) {
    const hadMarker = !isGone(files, path);
    try {
      entries.removeIfPresent(path, 'file');
    } catch (error) {
      const failure = stepFailed(report, step, error, news);
      const left = await lookNextTo(run, { path, kind: 'file' }, previousStays);
      if (left === 'unclear') return failure;
      if (left === 'left') markersLeft.push(name);
    }
    hasChanged ||= hadMarker && isGone(files, path);
  }
  // Last, since every end before this one leaves the message to a later run.
  if (news !== null && news.status !== 'restored' && tellsOfUnread) {
    takeUnreadNamesAway(run, untold);
    // Told even if a folder kept its name or could not be listed: rather twice than never.
    hasChanged = true;
  }
  if (markersLeft.length === 0) return news ?? { status: 'repaired' };
  // What stays would bring the same news at every start. So only a run that renamed a folder or deleted
  // `restore-check.started` or a marker tells it: later runs find that done.
  const told = hasChanged ? news : null;
  return { ...(told ?? { status: 'repaired' }), markersLeft };
}

/**
 * What the device shows of `rest`, a marker or `data.previous/`, after it could not be deleted or set
 * aside. `unclear` unless `data/` is surely the only data set that can win, now and at the next start:
 * see the module comment. `data.previous/` may be there only if `previousStays`, next to a number.
 */
async function lookNextTo(
  run: RepairRun,
  rest: { readonly path: string; readonly kind: SwapEntryKind },
  previousStays: boolean,
): Promise<'gone' | 'left' | 'unclear'> {
  const { options, paths, entries, unreadable } = run;
  try {
    if (entries.isPresent(paths.staging, 'directory')) {
      const reading = await readRestoreNumber(options.files, paths.staging);
      if (reading.status === 'number' || reading.status === 'failed') return 'unclear';
    }
    if (previousStays && !(await dataHasNumber(run))) return 'unclear';
    confirmDataInPlace(run, previousStays);
    if (!entries.isPresent(rest.path, rest.kind)) return 'gone';
    // This run set the staging aside unread. A power loss can undo that, and then it may have a number.
    return unreadable.has(paths.staging) ? 'unclear' : 'left';
  } catch {
    return 'unclear';
  }
}

/** Whether the header of `data/`, read now, surely has a number. */
async function dataHasNumber({ options, paths }: RepairRun): Promise<boolean> {
  return (await readRestoreNumber(options.files, paths.data)).status === 'number';
}

/**
 * Throws unless `data/` is in place and nothing sits at `data.previous/`, or, if `previousStays`, nothing
 * but that folder itself.
 */
function confirmDataInPlace({ paths, entries }: RepairRun, previousStays: boolean): void {
  entries.confirm(paths.data, 'directory');
  if (previousStays) entries.isPresent(paths.previous, 'directory');
  else entries.confirmAbsent(paths.previous);
}

/** What each rename moves; `aside` stands for a free `data.damaged-<ms>/`. */
function renameActions({
  paths,
}: RepairRun): Readonly<Record<RenameStep, { readonly from: string; readonly to: string }>> {
  const { data, staging, previous, failed, discard } = paths;
  return {
    'data-aside': { from: data, to: 'aside' },
    'staging-to-data': { from: staging, to: data },
    'previous-aside': { from: previous, to: 'aside' },
    'previous-to-data': { from: previous, to: data },
    'discard-to-data': { from: discard, to: data },
    'staging-aside': { from: staging, to: 'aside' },
    'failed-aside': { from: failed, to: 'aside' },
    'discard-aside': { from: discard, to: 'aside' },
  };
}

function asideName({ options, paths, entries }: RepairRun, suffix = ''): string {
  return entries.freeName(options.now(), (ms) => `${paths.damagedPrefix}${ms}${suffix}`);
}

/**
 * Gives each of `folders` a plain `data.damaged-<ms>/`, now that this run tells about them. A failure is
 * only reported: the folder keeps its name, and the next repair tells about it once more.
 */
function takeUnreadNamesAway(run: RepairRun, folders: readonly string[]): void {
  for (const folder of folders) {
    try {
      run.entries.rename(folder, asideName(run), 'directory');
    } catch (error) {
      run.options.report({ name: nameOf(error), code: STEP_FAILED_CODE, step: 'unread-named' });
    }
  }
}

/** False only if the `home.db-wal` in `folder` is surely missing or an empty file. */
function mayHoldEntriesInLog({ fileStat }: RestoreSwapFiles, folder: string): boolean {
  try {
    const log = fileStat.lstat(databaseLogIn(folder));
    return log !== null && (log.type !== 'file' || log.size > 0);
  } catch {
    return true;
  }
}

/** True only if surely nothing sits at `path` any more. */
function isGone({ fileStat }: RestoreSwapFiles, path: string): boolean {
  try {
    return fileStat.lstat(path) === null;
  } catch {
    return false;
  }
}

/**
 * True only if the device surely shows the data to open in `data/`, with nothing left at
 * `data.previous/` unless `previousStays`, and the folder `rest` at its own path or gone from it.
 */
function isSettled(run: RepairRun, rest: string, previousStays: boolean): boolean {
  try {
    confirmDataInPlace(run, previousStays);
    run.entries.isPresent(rest, 'directory');
    return true;
  } catch {
    return false;
  }
}

/** Whether `data/`, as it is now, has the number of a readable `restore.json`. */
async function dataIsFromMarker({ options, paths, createdAt }: RepairRun): Promise<boolean> {
  if (createdAt === null) return false;
  const reading = await readRestoreNumber(options.files, paths.data);
  return reading.status === 'number' && reading.number === createdAt;
}

function stepFailed(
  report: ReportBackup,
  step: RestoreRecoveryStep,
  error: unknown,
  news: RestoreRecoveryNews | null,
): RestoreRecoveryOutcome {
  report({ name: nameOf(error), code: STEP_FAILED_CODE, step });
  return { status: 'failed', failure: step, news };
}

/** Reports why the repair touched nothing. `error` is what made it refuse, if anything threw. */
function refused(
  report: ReportBackup,
  failure: Exclude<RestoreRecoveryFailure, RestoreRecoveryStep>,
  error?: unknown,
): RestoreRecoveryOutcome {
  const name = error === undefined ? REFUSED_NAME : nameOf(error);
  report({ name, code: REFUSED_CODE, step: failure });
  return { status: 'failed', failure, news: null };
}
