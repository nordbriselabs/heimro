/**
 * A restore from its start to the marker, R0 to R9 (ADR-0012 §4). Template Method: the steps run in
 * this fixed order, each only after the one before passed, all under one data lock with writes
 * blocked:
 *
 * 1. **R0** `beginRestore`: the checks before the start and the leftover cleanup;
 * 2. **R1–R7** `prepare` (`prepareRestore`): the picked backup, checked, in `restore-staging/`;
 * 3. **R8** `safetyBackup` (`runRestoreSafetyBackup`): `pending.zip`, or the offer of the folder
 *    fallback. After an offer the user is asked (`askFolderFallback`), still under the lock;
 * 4. **R9** the marker: `commitRestore` with `safety` `zip`, or `commitFolderFallback` after the
 *    "yes". After an offer because of unreadable data that is the only way to a marker.
 *
 * Then `afterMarker` runs, under the same lock: R10 to R12 belong there, since nothing may write
 * between the marker and the swap.
 *
 * **Before the marker, every end leaves the data as it was.** Up to R9 no step changes a row or the
 * schema in `data/home.db`, or a file in `data/files/`. If R8 opens a connection of its own, SQLite can
 * still change the header of `home.db`, create or remove `-wal` and `-shm`, and move committed content
 * from the log into the file (`setUpConnection` sets `journal_mode = WAL`; ADR-0046, addendum on #525).
 * `safety.zip` is never touched. What this run made is taken back in this order (`undo`):
 *
 * 1. the connection that R8 opened only for itself is closed and shown closed;
 * 2. `restore-staging/` is deleted. R1–R7 settle only once their check connections are closed;
 * 3. `pending.zip` is deleted, but only if R8 of this run ended `done`: after `target-exists` the
 *    file is someone else's and stays, as does every `pending.zip.partial` (ADR-0055 §4).
 *
 * The staging goes first. Should the app end in between next to a marker of an earlier restore,
 * which R0 rules out, a start then finds no staging to swap in: the live data stays. No start touches
 * a ZIP (ADR-0055 §3), so `safety.zip` stays as well, and the leftover cleanup keeps a `pending.zip`
 * that is left under another name.
 *
 * **Ends that need a full restart of the app.** The database slot then holds
 * `restore-recovery-failed` with `restartRequired`, set before the data lock is released, so neither
 * a retry nor a backup nor the start opens `data/home.db` in this process:
 *
 * | Cause                      | What happened                                             | Deleted         |
 * | -------------------------- | --------------------------------------------------------- | --------------- |
 * | `check-connection`         | a check connection of R4–R7 could not be shown closed     | nothing         |
 * | `safety-backup-connection` | a connection of R8 to `data/home.db` could not be either  | what `undo` may |
 * | `earlier-restore`          | R9: the latch is held, or an earlier marker may be there  | what `undo` may |
 * | `marker-may-exist`         | R9: the marker of this run may have landed                | nothing         |
 * | `unexpected`               | a step threw what no contract names                       | nothing         |
 *
 * After `marker-may-exist` and `unexpected` the connection that R8 opened only for itself is still
 * closed, once the slot is locked: closing is no delete, and no R10 follows in this process.
 *
 * **An error of `afterMarker`** is no outcome: it reaches the caller unchanged. `restore.json` is
 * there then and the swap may be half done, so the slot is locked the same way first, and nothing is
 * deleted or closed: only the next start of the app goes on, by what it finds (ADR-0012 §5).
 *
 * **Cancel.** It counts up to the moment right before R9 and never after: `onCommitting` is called
 * in the same synchronous step as the last look at the signal, so a run never writes a marker and
 * reports `cancelled`. On the folder way that moment is before the manual backups are protected.
 *
 * **Retry.** Every call is a run of its own with its own R0; nothing is kept between two calls but
 * what the database slot and the note of a blocked restore say.
 *
 * Pure over injected dependencies. Only `run-restore.ts` calls it, with R10 to R12 as `afterMarker`: a
 * marker without the swap must never be written. The copy of the picked file is the screen's to delete
 * (#516, ADR-0044).
 *
 * Logs: only `name`, `code` and `step` through `report`; never a path or an error's own text.
 */
import { tryClose } from '../database/close-connection';
import { holdRestoreRecoveryFailed } from '../database/hold-restore-recovery-failed';
import { heldDatabase, type SlotScope } from '../database/live-database-slot';
import { joinPath } from '../database/paths';
import type { OpenedDatabase, StartedDatabase } from '../database/start-database';
import { reportingThatNeverThrows } from '../report-safely';
import { RESTORE_STAGING_FOLDER } from './backup-layout';
import {
  CANCELLED,
  nameOfError,
  type BackupStepFiles,
  type BackupStepsFailure,
  type BackupWarning,
  type CancelSignal,
  type ReportBackup,
} from './backup-service';
import {
  commitRestore,
  MARKER_NOT_WRITTEN,
  type CommitRestoreOptions,
  type CommitRestoreOutcome,
} from './restore-commit';
import {
  askFolderFallback,
  commitFolderFallback,
  type CommitFolderFallbackOptions,
  type FolderFallbackOffer,
  type FolderFallbackQuestions,
} from './restore-folder-fallback';
import type { RestoreLatch } from './restore-latch';
import type { RestoreMarker } from './restore-marker';
import type { RestorePreparationFailure, RestorePreparationOutcome } from './restore-preparation';
import { databaseStartReport } from './restore-recovery-log';
import type { RestoreRecoveryScope } from './restore-recovery-slot';
import type { RestoreSafetyBackupOutcome, UnreadableData } from './restore-safety-backup';
import { removeRestoreStaging } from './restore-staging';
import { beginRestore, type BeginRestoreOptions, type RestoreStartRefusal } from './restore-start';

/** What a step of the restore gets from the run. */
export interface RestoreStepRequest {
  /** The cancel of the run. A step that ends on it deletes what it wrote itself. */
  readonly signal: CancelSignal;
  /** A check of a copy hangs for good: the step never settles, and the lock stays held. */
  readonly onStuck: () => void;
}

/** What `runRestoreToMarker` needs. */
export interface RestoreToMarkerOptions<T> {
  /** R0 (`beginRestore`); its `signal` and `scope` are the run's. */
  readonly start: Omit<BeginRestoreOptions, 'signal' | 'scope'>;
  /** R1–R7: `prepareRestore`, bound to the picked file. Rejects only for a bug. */
  readonly prepare: (request: RestoreStepRequest) => Promise<RestorePreparationOutcome>;
  /** R8: `runRestoreSafetyBackup` (`runLiveRestoreSafetyBackup`). Rejects only for a bug. */
  readonly safetyBackup: (request: RestoreStepRequest) => Promise<RestoreSafetyBackupOutcome>;
  /** The second confirmation of the folder fallback; asked while the data lock is held. */
  readonly questions: FolderFallbackQuestions;
  readonly blockedNote: CommitFolderFallbackOptions['blockedNote'];
  /** R9; the run sets what R1–R8 decided, and reports through `report`. */
  readonly commit: Omit<CommitRestoreOptions, 'prepared' | 'safety' | 'report'>;
  /**
   * The document directory: for the `keep.mark` files of the folder fallback, and for deleting
   * `restore-staging/` and `pending.zip`, never through a link (`createExpoManualBackupFiles`).
   */
  readonly files: BackupStepFiles;
  /** Cancels the run, also while it waits for a save or for the data lock; see the module comment. */
  readonly signal: BeginRestoreOptions['signal'];
  /** Passed on to R1–R7 and R8, see `RestoreStepRequest`. */
  readonly onStuck: () => void;
  /**
   * Called at most once, right before R9 starts: from now on a cancel does nothing, and the screen
   * offers none. What it throws is dropped.
   */
  readonly onCommitting: () => void;
  /**
   * R10 to R12, called only once the marker is written, under the same data lock. An error of it
   * reaches the caller unchanged, after the database slot was locked until a full restart.
   */
  readonly afterMarker: (written: WrittenMarker) => Promise<T>;
  readonly report: ReportBackup;
  /** Where the slots of the database and of the repair live; `globalThis` in the app. */
  readonly scope?: SlotScope & RestoreRecoveryScope;
}

/** What R8 or the folder fallback did for the user's earlier data; for the screen (#516). */
export interface RestoreProtection {
  /** How many referenced files the safety backup could not hold; null if there is none. */
  readonly missingFiles: number | null;
  /** The manual backups found or made protected before R9 (ADR-0048). */
  readonly protectedFolders: readonly string[];
  /** Manual backups that could not be protected, and what else R8 warned about. */
  readonly warnings: readonly BackupWarning[];
}

/** The commit point is passed: what R10 to R12 go on with. */
export interface WrittenMarker {
  /** The marker as R9 wrote it. */
  readonly marker: RestoreMarker;
  /** The latch R9 took; the caller releases it by the rule of ADR-0046 §5. */
  readonly latch: RestoreLatch;
  /**
   * What the slot holds now, read after R8 and R9: R8 may have closed the connection a start left,
   * so what R0 saw can be out of date.
   */
  readonly started: StartedDatabase | undefined;
  /** The connection R8 opened only for itself, still open: R10 closes it. Null if there is none. */
  readonly safetyBackupConnection: OpenedDatabase | null;
  readonly protection: RestoreProtection;
}

/** Why only a full restart of the app helps; see the table in the module comment. */
export type RestartCause =
  | 'check-connection'
  | 'safety-backup-connection'
  | 'earlier-restore'
  | 'marker-may-exist'
  | 'unexpected';

/** The step a restore failed in, with what that step says about it. */
export type RestoreFailure =
  | { readonly step: 'R1-R7'; readonly failure: RestorePreparationFailure }
  | {
      readonly step: 'R8';
      readonly failure: BackupStepsFailure;
      /** What in `data/` could not be read, or null if the failure was another. */
      readonly unreadable: UnreadableData | null;
      /**
       * True if the user should close the app completely and try again, since R8 then offers to
       * keep the old data as a folder. Another way out than a plain retry.
       */
      readonly restartFirst: boolean;
    }
  | {
      readonly step: 'R9';
      readonly failure: typeof MARKER_NOT_WRITTEN;
      /** What stays protected although no marker was written. */
      readonly protection: RestoreProtection;
    };

/** How the run ended. Only `marker-written` changed anything the next start acts on. */
export type RestoreToMarkerOutcome<T> =
  /** R0 let no restore start; nothing was touched. */
  | RestoreStartRefusal
  /** The user cancelled before R9. */
  | { readonly status: 'cancelled' }
  /** A step failed before the marker; a new run may be tried. */
  | ({ readonly status: 'failed' } & RestoreFailure)
  /** R8 offered the folder fallback for the reason in `offer`, and got no explicit "yes". */
  | { readonly status: 'folder-fallback-declined'; readonly offer: FolderFallbackOffer }
  /** The slot is locked until the app was closed completely. */
  | {
      readonly status: 'restart-required';
      readonly cause: RestartCause;
      /** Null if the run ended before R8 did anything of it. */
      readonly protection: RestoreProtection | null;
    }
  /** `restore.json` is there, and `afterMarker` returned `value`. */
  | { readonly status: 'marker-written'; readonly written: WrittenMarker; readonly value: T };

/** How R0 to R9 ended, before `afterMarker`. */
type Reached =
  | Exclude<
      RestoreToMarkerOutcome<never>,
      RestoreStartRefusal | { readonly status: 'marker-written' }
    >
  | { readonly status: 'marker-written'; readonly written: WrittenMarker };

/** What this run made that an end before the marker takes back. */
interface Run {
  readonly options: RestoreToMarkerOptions<unknown>;
  readonly scope: SlotScope & RestoreRecoveryScope;
  /** Never throws. */
  readonly report: ReportBackup;
  /** `pending.zip` once R8 of this run ended `done`. */
  pendingZip: string | null;
  /** The connection R8 opened only for itself. */
  connection: OpenedDatabase | null;
  /** The time R9 asked for, which it writes as `created_at`; set before a marker can exist. */
  markerCreatedAt: number;
}

/** The step reported if `pending.zip` of this run cannot be deleted before the marker. */
export const PENDING_ZIP_CLEANUP_STEP = 'pending-zip-cleanup';

/** The step reported if the connection of R8 cannot be closed at the end of the run. */
const CLOSE_STEP = 'R8-close';

/** Reported if a step threw what no contract names: only fixed names, as its error can be anything. */
const UNEXPECTED = Object.freeze({
  name: 'RestoreStepUnexpectedError',
  code: 'restoreStepUnexpected',
  step: 'R1-R9',
});

/**
 * Runs R0 to R9 and, after the marker, `afterMarker`; see the module comment.
 *
 * @throws what `beginRestore` throws for a wiring error, and what `afterMarker` rejects with,
 *   unchanged: the database slot is then locked until a full restart, before the data lock is
 *   released. No failure of R1 to R9 rejects: each is in the outcome.
 */
export async function runRestoreToMarker<T>(
  options: RestoreToMarkerOptions<T>,
): Promise<RestoreToMarkerOutcome<T>> {
  const scope = options.scope ?? globalThis;
  const begun = await beginRestore(
    { ...options.start, signal: options.signal, scope },
    async (): Promise<RestoreToMarkerOutcome<T>> => {
      const reached = await reachMarker(options, scope);
      if (reached.status !== 'marker-written') return reached;
      try {
        return { ...reached, value: await options.afterMarker(reached.written) };
      } catch (error) {
        // `restore.json` is there and the swap may be half done: nothing may open `data/home.db` in
        // this process once the data lock is free.
        holdRestoreRecoveryFailed({ restartRequired: true, scope });
        throw error;
      }
    },
  );
  return begun.status === 'done' ? begun.value : begun;
}

/** R1 to R9 under the data lock. Never rejects. */
async function reachMarker(
  options: RestoreToMarkerOptions<unknown>,
  scope: SlotScope & RestoreRecoveryScope,
): Promise<Reached> {
  const report: ReportBackup = (entry) =>
    reportingThatNeverThrows(() => options.report(entry))(entry);
  const run: Run = {
    options,
    scope,
    report,
    pendingZip: null,
    connection: null,
    markerCreatedAt: 0,
  };
  try {
    return await runSteps(run);
  } catch {
    // Nobody knows which connection is open or whether a marker landed, so nothing is deleted.
    report(UNEXPECTED);
    return restartKeepingFiles(run, 'unexpected', null);
  }
}

/** R1–R7, R8 and then the way to the marker that R8 opened. */
async function runSteps(run: Run): Promise<Reached> {
  const { options } = run;
  const request: RestoreStepRequest = { signal: options.signal, onStuck: options.onStuck };

  const prepared = await options.prepare(request);
  if (prepared.status !== 'prepared') {
    // R1–R7 deleted their staging themselves, unless a connection may be open on it.
    if (prepared.connectionMayBeOpen) return restartRequired(run, 'check-connection', null);
    if (prepared.status === 'cancelled') return CANCELLED;
    return { status: 'failed', step: 'R1-R7', failure: prepared.failure };
  }
  // From here on `restore-staging/` is this run's to delete.
  if (options.signal.aborted) return undo(run, CANCELLED);

  const backup = await options.safetyBackup(request);
  switch (backup.status) {
    case 'cancelled':
      return undo(run, CANCELLED);
    case 'failed':
      return undo(run, {
        status: 'failed',
        step: 'R8',
        failure: backup.failure,
        unreadable: 'unreadable' in backup ? backup.unreadable : null,
        restartFirst: 'restartFirst' in backup && backup.restartFirst,
      });
    case 'restart-required':
      // R8 does not lock the slot for a connection of its own; that is this run's to do.
      return undo(run, restartRequired(run, 'safety-backup-connection', null));
    case 'folder-fallback-offered':
      return commitByFolder(run, prepared, backup);
    case 'done': {
      run.pendingZip = backup.zipPath;
      run.connection = backup.safetyBackupConnection;
      const { missingFiles, protectedFolders, warnings } = backup;
      const protection: RestoreProtection = { missingFiles, protectedFolders, warnings };
      if (!startCommitting(run)) return undo(run, CANCELLED);
      const committed = await commitRestore({ ...commitOptions(run, prepared), safety: 'zip' });
      return afterCommit(run, committed, { ...prepared, safety: 'zip' }, protection);
    }
  }
}

type Prepared = Extract<RestorePreparationOutcome, { readonly status: 'prepared' }>;

/** What R9 gets, whichever way leads to it. It notes the time R9 asks for. */
function commitOptions(run: Run, prepared: Prepared): Omit<CommitRestoreOptions, 'safety'> {
  const { files, missingFiles } = prepared;
  return {
    ...run.options.commit,
    prepared: { files, missingFiles },
    now: () => {
      run.markerCreatedAt = run.options.commit.now();
      return run.markerCreatedAt;
    },
    report: run.report,
  };
}

/** The folder fallback: the question, then the protection of the manual backups and R9. */
async function commitByFolder(
  run: Run,
  prepared: Prepared,
  offer: FolderFallbackOffer,
): Promise<Reached> {
  const { options, report } = run;
  const { questions, signal, files, blockedNote } = options;
  const answer = await askFolderFallback({ offer, questions, signal, report });
  if (answer.status === 'cancelled') return undo(run, CANCELLED);
  if (answer.status === 'declined') return undo(run, { status: 'folder-fallback-declined', offer });
  // Nobody looks at the signal between the answer and R9 but this.
  if (!startCommitting(run)) return undo(run, CANCELLED);
  const { commit, protectedFolders, warnings } = await commitFolderFallback({
    confirmed: answer,
    files,
    blockedNote,
    commit: commitOptions(run, prepared),
  });
  const protection: RestoreProtection = { missingFiles: null, protectedFolders, warnings };
  return afterCommit(run, commit, { ...prepared, safety: 'folder' }, protection);
}

/**
 * The last moment for a cancel: false if the run was cancelled, else the caller is told that R9
 * starts. One synchronous step, so no cancel can fall between the look and the word.
 */
function startCommitting({ options }: Run): boolean {
  if (options.signal.aborted) return false;
  reportingThatNeverThrows(() => options.onCommitting())(undefined);
  return true;
}

/** What follows from how R9 ended. */
function afterCommit(
  run: Run,
  committed: CommitRestoreOutcome,
  { safety, files, missingFiles }: Omit<RestoreMarker, 'createdAt'>,
  protection: RestoreProtection,
): Reached {
  if (committed.status === 'written') {
    return {
      status: 'marker-written',
      written: {
        marker: { createdAt: run.markerCreatedAt, safety, files, missingFiles },
        latch: committed.latch,
        started: heldDatabase(run.scope),
        safetyBackupConnection: run.connection,
        protection,
      },
    };
  }
  if (committed.status === 'marker-may-exist') {
    // Nothing is deleted: the next start decides by what it finds (ADR-0012 §5).
    return restartKeepingFiles(run, 'marker-may-exist', protection);
  }
  if (committed.restartRequired) {
    return undo(run, restartRequired(run, 'earlier-restore', protection));
  }
  return undo(run, { status: 'failed', step: 'R9', failure: MARKER_NOT_WRITTEN, protection });
}

/**
 * Takes back what this run made, in the order of the module comment, and returns `ended`; or the
 * need for a restart if the connection of R8 could not be shown closed. Only called once R1–R7
 * ended `prepared`: before that the staging is theirs, or someone else's.
 */
function undo(run: Run, ended: Reached): Reached {
  const closed = closeOwnConnection(run);
  const { files } = run.options;
  const staging = joinPath(files.documentDirectory, RESTORE_STAGING_FOLDER);
  removeRestoreStaging(files, staging, run.report);
  if (run.pendingZip !== null) removePendingZip(run, run.pendingZip);
  if (closed || ended.status === 'restart-required') return ended;
  return restartRequired(run, 'safety-backup-connection', protectionOf(ended));
}

/** What `ended` says was protected, so that it is not lost if the end becomes a restart. */
function protectionOf(ended: Reached): RestoreProtection | null {
  return 'protection' in ended ? ended.protection : null;
}

/**
 * Closes the connection R8 opened only for itself, if there is one. Its `close` is the confirmed
 * one, so true means that it is shown closed. A failure is reported with fixed names only, as R8
 * reports it: the `name` of a driver error can carry a path.
 */
function closeOwnConnection(run: Run): boolean {
  if (run.connection === null) return true;
  const close = tryClose(run.connection);
  if (close.closed) {
    run.connection = null;
    return true;
  }
  run.report({ ...databaseStartReport(close.error), step: CLOSE_STEP });
  return false;
}

/**
 * Deletes the `pending.zip` that R8 of this run wrote. A failure is reported, never thrown: the
 * leftover cleanup of the next start or R0 keeps the file under another name (ADR-0055 §4).
 */
function removePendingZip({ options, report }: Run, zipPath: string): void {
  try {
    if (options.files.kind(zipPath) === 'file') options.files.removeFile(zipPath);
  } catch (error) {
    report({ name: nameOfError(error), code: 'error', step: PENDING_ZIP_CLEANUP_STEP });
  }
}

/**
 * The end that deletes nothing, and still closes the connection R8 opened only for itself. The slot
 * is locked first, so whatever closing does, nothing opens `data/home.db` in this process.
 */
function restartKeepingFiles(
  run: Run,
  cause: 'marker-may-exist' | 'unexpected',
  protection: RestoreProtection | null,
): Reached {
  const ended = restartRequired(run, cause, protection);
  closeOwnConnection(run);
  return ended;
}

/**
 * Locks the database slot for this runtime and returns the end that says so. The caller still
 * holds the data lock, so nothing opens `data/home.db` in between.
 */
function restartRequired(
  { scope }: Run,
  cause: RestartCause,
  protection: RestoreProtection | null,
): Reached {
  holdRestoreRecoveryFailed({ restartRequired: true, scope });
  return { status: 'restart-required', cause, protection };
}
