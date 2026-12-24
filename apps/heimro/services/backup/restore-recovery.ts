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
 * 4. What is left of `restore-staging/`, `data.failed/` and `data.discard/`: aside.
 * 5. Delete `restore-check.started`, `restore-rollback.json` and last `restore.json`.
 *
 * **What it deletes** is only those three files, never data or a ZIP. It does not look at
 * `backups/safety/` at all; the leftover cleanup keeps what it finds there (ADR-0055 §4).
 *
 * **The markers do not decide.** Which of the two is there, whether it can be read and what it says
 * changes no step. It is read for the message, and because a `marker_version` of a later app is refused.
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
 * Every other failed rename ends the repair.
 *
 * **A marker that cannot be deleted** does not either (ADR-0012, addendum on #430), if no other data set
 * can win any more: after the failed delete the device must show `data/` in place, nothing at
 * `data.previous/`, the marker at its own path or gone, and no `restore-staging/`, or one whose header
 * was read again and has no number. The outcome names the marker (`markersLeft`), and only this start may
 * open next to it. In doubt the repair ends, and nothing more is deleted. So does the run that set a
 * `restore-staging/` with an unreadable header aside; the next one finds it gone and may go on. While
 * `data.previous/` cannot be moved, the repair ends before it gets to the markers.
 *
 * **Refused, with nothing touched:** no data set to open, an entry of another type at one of the names,
 * a state or, in the automatic run, a header that cannot be read, and an unknown `marker_version`.
 *
 * **Logs.** Only `name`, `code` and `step` through `report`, never a path (ADR-0012 §11).
 */
import { RESTORE_MARKER_FILE, RESTORE_ROLLBACK_MARKER_FILE } from './backup-layout';
import type { ReportBackup } from './backup-service';
import type { RestoreMarkerReading } from './restore-marker';
import { readRestoreNumber } from './restore-number';
import {
  confirmingEntries,
  databaseLogIn,
  nameOf,
  restorePaths,
  STEP_FAILED_CODE,
  type ConfirmingEntries,
  type RestorePaths,
  type RestoreSwapFiles,
} from './restore-steps';

/** What `recoverInterruptedRestore` needs. */
export interface RestoreRecoveryOptions {
  readonly files: RestoreSwapFiles;
  /** Reads `restore.json` (`readRestoreMarker`); called only if it is there. */
  readonly readMarker: () => Promise<RestoreMarkerReading>;
  /** The clock, in ms UTC: the `<ms>` of a folder that is set aside. */
  readonly now: () => number;
  /**
   * What a header that cannot be read means (ADR-0055 §3): `refuse` touches nothing, for the automatic
   * run, so a passing fault sets no data aside. `no-number` goes on, for "Erneut versuchen", so a
   * lasting fault does not lock the user out.
   */
  readonly unreadableHeader: 'refuse' | 'no-number';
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
  /** `restore-staging/` → `data.damaged-<now>/`. */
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
  | 'delete-marker';

/** Why the repair failed; a fixed identifier. */
export type RestoreRecoveryFailure =
  /** An entry of another type at one of the names; nothing was touched. */
  | 'unknown-state'
  /** No data set is left that could be opened; nothing was touched. */
  | 'no-data'
  /** The state could not be read (`lstat` failed); nothing was touched. */
  | 'read-state'
  /** A database header could not be read (`unreadableHeader`); nothing was touched. */
  | 'read-number'
  /** `restore.json` has a `marker_version` this app does not know; nothing was touched. */
  | 'marker-version'
  | RestoreRecoveryStep;

/** What the user is told about the data (ADR-0055 §3). */
export type RestoreRecoveryNews =
  /** `data/` has the number of a readable `restore.json`. */
  | { readonly status: 'restored' }
  /** Restored data without a number was set aside. */
  | {
      readonly status: 'undone';
      /**
       * True if a folder that was set aside has a `home.db-wal` that is not empty, or a header that
       * could not be read: entries of the user may be in it, so the message must not say that nothing
       * changed (ADR-0055, remaining risk 2).
       */
      readonly entriesAside: boolean;
    };

/** How the repair ended. Unless it failed or was not needed, the start opens `data/home.db` now. */
export type RestoreRecoveryOutcome =
  /** Nothing is to be repaired: the start goes on with its own check. Nothing was touched. */
  | { readonly status: 'not-needed'; readonly markersLeft?: undefined }
  /** `repaired`: there is nothing to tell the user. */
  | ((RestoreRecoveryNews | { readonly status: 'repaired' }) & {
      /**
       * The names of the markers that could not be deleted, for the database start right after this run,
       * which may open next to them; missing if there are none.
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

  const createdAt = found.marker ? await readCreatedAt(options) : null;
  if (createdAt === 'unknown-version') return refused(report, 'marker-version');

  const numbered = { data: false, staging: false };
  const unreadable = new Set<string>();
  for (const folder of ['data', 'staging'] as const) {
    if (!found[folder]) continue;
    const reading = await readRestoreNumber(files, paths[folder]);
    if (reading.status === 'failed') {
      if (options.unreadableHeader === 'refuse') {
        return refused(report, 'read-number', reading.error);
      }
      report({ name: nameOf(reading.error), code: NOT_READ_CODE, step: 'read-number' });
      unreadable.add(paths[folder]);
    }
    numbered[folder] = reading.status === 'number';
  }

  const plan = planRepair(found, numbered);
  if (plan === null) return refused(report, 'no-data');
  const entries = confirmingEntries(files);
  const isFirstNews = found.marker || found.rollbackMarker || found.previous;
  return runRepair({ options, paths, entries, plan, unreadable, createdAt, isFirstNews });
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
 * The `created_at` of `restore.json`; null if it says nothing. A marker that cannot be read at all
 * stops nothing, since no step depends on it: that is only reported.
 */
async function readCreatedAt({
  readMarker,
  report,
}: RestoreRecoveryOptions): Promise<number | 'unknown-version' | null> {
  try {
    const reading = await readMarker();
    if (reading.status === 'unknown-version') return reading.status;
    return reading.status === 'valid' ? reading.marker.createdAt : null;
  } catch (error) {
    report({ name: nameOf(error), code: NOT_READ_CODE, step: 'read-marker' });
    return null;
  }
}

/** What the repair does, decided before the first step. */
interface RepairPlan {
  /** The renames of steps 1 to 4. */
  readonly renames: readonly RenameStep[];
  /** Those of them that set restored data without a number aside. */
  readonly undoes: ReadonlySet<RenameStep>;
}

type RenameStep = Exclude<
  RestoreRecoveryStep,
  'delete-check-started' | 'delete-rollback-marker' | 'delete-marker'
>;

/** Steps 1 to 4 for what was found; null if no data set is left to open. */
function planRepair(
  found: FoundEntries,
  numbered: { readonly data: boolean; readonly staging: boolean },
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
  if (staging) renames.push('staging-aside');
  if (found.failed) renames.push('failed-aside');
  if (discard) renames.push('discard-aside');
  return { renames, undoes };
}

/** What `runRepair` works with. */
interface RepairRun {
  readonly options: RestoreRecoveryOptions;
  readonly paths: RestorePaths;
  readonly entries: ConfirmingEntries;
  readonly plan: RepairPlan;
  /** The folders whose header could not be read: they may have a number, so entries of the user too. */
  readonly unreadable: ReadonlySet<string>;
  /** The `created_at` of a readable `restore.json`, or null. */
  readonly createdAt: number | null;
  /**
   * True if a marker or `data.previous/` was there. A repair that ends removes both, so "undone" about a
   * folder that stays is told once and not again at every start. It is not asked for a folder that
   * moves: if `data.failed/` can be set aside at a later start, that run tells "undone" once more.
   */
  readonly isFirstNews: boolean;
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
  const undoneNews = (): RestoreRecoveryNews | null =>
    undoes ? { status: 'undone', entriesAside } : null;

  for (const step of plan.renames) {
    const { from, to } = actions[step];
    // Looked at before the rename, noted only after it.
    const mayHoldEntries =
      to === 'aside' && (run.unreadable.has(from) || mayHoldEntriesInLog(files, from));
    const noteMoved = (): void => {
      entriesAside ||= mayHoldEntries;
      undoes ||= plan.undoes.has(step);
    };
    try {
      entries.rename(from, to === 'aside' ? asideName(run) : to, 'directory');
    } catch (error) {
      // It can have landed although it reported a failure; the next run does not see it then.
      const hasMoved = isGone(files, from);
      if (hasMoved) noteMoved();
      hasChanged ||= hasMoved;
      const failure = stepFailed(report, step, error, undoneNews());
      if (!MAY_STAY.has(step) || run.unreadable.has(from) || !isSettled(run, from)) return failure;
      if (!hasMoved && run.isFirstNews) noteMoved();
      continue;
    }
    noteMoved();
    hasChanged = true;
  }

  // While `restore.json` is still there to speak of.
  const news = (await dataIsFromMarker(run)) ? ({ status: 'restored' } as const) : undoneNews();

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
  const markersLeft: string[] = [];
  for (const [step, path, name] of markers) {
    const hadMarker = !isGone(files, path);
    try {
      entries.removeIfPresent(path, 'file');
    } catch (error) {
      const failure = stepFailed(report, step, error, news);
      const left = await lookNextToMarker(run, path);
      if (left === 'unclear') return failure;
      if (left === 'marker-left') markersLeft.push(name);
    }
    hasChanged ||= hadMarker && isGone(files, path);
  }
  if (markersLeft.length === 0) return news ?? { status: 'repaired' };
  // The marker would bring the same news at every start. So only a run that renamed a folder or deleted
  // `restore-check.started` or the other marker tells it: later runs find that done.
  const told = hasChanged ? news : null;
  return { ...(told ?? { status: 'repaired' }), markersLeft };
}

/**
 * What the device shows after the delete of the marker at `path` failed. `unclear` unless `data/` is
 * surely the only data set that can win, now and at the next start: see the module comment.
 */
async function lookNextToMarker(
  { options, paths, entries, unreadable }: RepairRun,
  path: string,
): Promise<'marker-gone' | 'marker-left' | 'unclear'> {
  try {
    if (entries.isPresent(paths.staging, 'directory')) {
      const reading = await readRestoreNumber(options.files, paths.staging);
      if (reading.status === 'number' || reading.status === 'failed') return 'unclear';
    }
    entries.confirm(paths.data, 'directory');
    entries.confirmAbsent(paths.previous);
    if (!entries.isPresent(path, 'file')) return 'marker-gone';
    // This run set the staging aside unread. A power loss can undo that, and then it may have a number.
    return unreadable.has(paths.staging) ? 'unclear' : 'marker-left';
  } catch {
    return 'unclear';
  }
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

function asideName({ options, paths, entries }: RepairRun): string {
  return entries.freeName(options.now(), (ms) => `${paths.damagedPrefix}${ms}`);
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
 * `data.previous/`, and the folder `rest` at its own path or gone from it.
 */
function isSettled({ paths, entries }: RepairRun, rest: string): boolean {
  try {
    entries.confirm(paths.data, 'directory');
    entries.confirmAbsent(paths.previous);
    entries.isPresent(rest, 'directory');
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
