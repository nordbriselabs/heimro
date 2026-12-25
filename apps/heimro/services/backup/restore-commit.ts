/**
 * R9 of a restore, its commit point (ADR-0012 §4): writes the marker once everything it promises is
 * shown. The steps run in this fixed order, each only after the one before passed:
 *
 * 1. `restore-staging/` is part of the iOS device backup again (`includeStagingInDeviceBackup`,
 *    ADR-0039 §3), since R11 makes it `data/`;
 * 2. this run takes the restart latch (ADR-0046 §5);
 * 3. the marker (`writeRestoreMarker`).
 *
 * What stays behind:
 *
 * | End                                      | Latch                | Restart |
 * | ---------------------------------------- | -------------------- | ------- |
 * | written                                  | held, for the caller | no      |
 * | staging excluded, or its state not known | not asked            | no      |
 * | latch not known                          | not released         | no      |
 * | latch held by an earlier run             | stays held           | yes     |
 * | a marker of an earlier run exists        | stays held           | yes     |
 * | the look for such a marker failed        | stays held           | yes     |
 * | write failed, no marker of this run      | released             | no      |
 * | the marker may exist                     | stays held           | yes     |
 *
 * With a marker of an earlier run on the device, the next start repairs. The latch stays held so
 * that a mere JavaScript reload cannot start that repair while the connection of this runtime may
 * still be open (ADR-0046 §5: after "restart required" the latch stays held). If the look at
 * `restore.json` or `restore-rollback.json` fails, nobody knows whether such a marker is there, so
 * that end is treated the same (#363): a retry in this process could otherwise go on next to it.
 *
 * This module deletes nothing but its own `restore.json.partial`, never a marker. The caller holds
 * the data lock, with writes blocked, and ran R0 to R8: `restore-to-marker.ts`, directly or through
 * the folder fallback.
 *
 * Logs: every failure has the name and code of a failed marker write (ADR-0039 §3: no new code), and
 * a fixed step; never a path or an error's own text.
 */
import {
  includeStagingInDeviceBackup,
  type BackupExclusion,
  type IsUnavailable,
} from '../files/backup-exclusion';
import { reportingThatNeverThrows } from '../report-safely';
import type { ReportBackup } from './backup-service';
import type { RestoreLatch } from './restore-latch';
import {
  RestoreMarkerInvalidError,
  RestoreMarkerPathRefusedError,
  RestoreMarkerWriteError,
  writeRestoreMarker,
  type RestoreMarker,
  type RestoreMarkerFiles,
} from './restore-marker';

/** What `commitRestore` needs. */
export interface CommitRestoreOptions {
  /** The marker's `files` and `missing_files`, as `prepareRestore` returned them. */
  readonly prepared: Pick<RestoreMarker, 'files' | 'missingFiles'>;
  /**
   * `zip` after R8 wrote `pending.zip`, `folder` after the user confirmed the folder fallback. After
   * an offer because of unreadable data only `commitChosenFolder` (`restore-chosen-folder.ts`) may
   * ask for `folder`.
   */
  readonly safety: RestoreMarker['safety'];
  /** The time in ms UTC, for the marker's `created_at`. */
  readonly now: () => number;
  /**
   * The instance R2 of this restore used (`StageBackupOptions.backupExclusion`), never a new one:
   * it remembers whether the native module could be loaded (ADR-0039 §3).
   */
  readonly backupExclusion: BackupExclusion;
  /** Whether an error of it means "module not loaded" (`isBackupExclusionUnavailable`). */
  readonly isExclusionUnavailable: IsUnavailable;
  /** Loads the native module and returns its latch (`loadRestoreLatch`). May throw. */
  readonly loadLatch: () => RestoreLatch;
  readonly markerFiles: RestoreMarkerFiles;
  readonly report: ReportBackup;
}

/** How R9 ended. */
export type CommitRestoreOutcome =
  /** `restore.json` is there: no way back but the rollback. The caller goes on with R10. */
  | {
      readonly status: 'written';
      /** The latch this run holds; the caller releases it by the rule of ADR-0046 §5. */
      readonly latch: RestoreLatch;
    }
  /**
   * This run wrote no marker and `data/` is unchanged. The caller may delete `restore-staging/`,
   * and `pending.zip` only if R8 of this restore ended `done` (ADR-0055 §4), never a marker.
   */
  | {
      readonly status: 'not-written';
      /**
       * True if only closing the app completely helps: latch held, or an earlier run's marker is
       * there or cannot be ruled out.
       */
      readonly restartRequired: boolean;
    }
  /** The marker may exist: delete nothing. The repair at the next start decides (ADR-0012 §5). */
  | { readonly status: 'marker-may-exist'; readonly restartRequired: true };

/** Name and code of every failure of R9 that is reported; the step tells which. */
export const MARKER_NOT_WRITTEN = Object.freeze({
  name: 'RestoreMarkerWriteError',
  code: 'restoreMarkerWriteFailed',
} as const);

/**
 * R9, see the module comment.
 *
 * Never rejects: every failure is in the outcome, and what `report` throws is dropped.
 */
export async function commitRestore(options: CommitRestoreOptions): Promise<CommitRestoreOutcome> {
  const report: ReportBackup = (entry) =>
    reportingThatNeverThrows(() => options.report(entry))(entry);
  const reportStep = (step: string): void => report({ ...MARKER_NOT_WRITTEN, step: `R9-${step}` });

  try {
    includeStagingInDeviceBackup(
      {
        documentDirectory: options.markerFiles.documentDirectory,
        exclusion: options.backupExclusion,
      },
      options.isExclusionUnavailable,
      report,
    );
  } catch {
    reportStep('include-staging');
    return notWritten(false);
  }

  const latch = takeLatch(options.loadLatch);
  if (typeof latch === 'string') {
    reportStep(latch);
    return notWritten(latch === 'latch-held');
  }

  // From here on this run holds the latch, so it is the one that may release it.
  try {
    const { prepared, safety, now, markerFiles } = options;
    const { files, missingFiles } = prepared;
    await writeRestoreMarker(markerFiles, { createdAt: now(), safety, files, missingFiles });
    return { status: 'written', latch };
  } catch (error) {
    const failure = judgeFailure(error);
    reportStep(failure.step);
    if (failure.left === 'maybe-marker')
      return { status: 'marker-may-exist', restartRequired: true };
    if (failure.left === 'earlier-marker') return notWritten(true);
    try {
      latch.release();
    } catch {
      // The next run in this process finds the latch held and asks for a restart (ADR-0046 §5).
      reportStep('release-latch');
    }
    return notWritten(false);
  }
}

function notWritten(restartRequired: boolean): CommitRestoreOutcome {
  return { status: 'not-written', restartRequired };
}

/** The latch if this run took it, else why not. */
function takeLatch(
  load: () => RestoreLatch,
): RestoreLatch | 'load-latch' | 'take-latch' | 'latch-held' {
  let latch: RestoreLatch;
  try {
    latch = load();
  } catch {
    return 'load-latch';
  }
  try {
    return latch.acquire() ? latch : 'latch-held';
  } catch {
    return 'take-latch';
  }
}

/** What a failed write means for the restore. */
interface WriteFailure {
  readonly step: string;
  /** Which marker may be on the device now. */
  readonly left: 'no-marker' | 'earlier-marker' | 'maybe-marker';
}

function judgeFailure(error: unknown): WriteFailure {
  if (error instanceof RestoreMarkerInvalidError) return { step: 'invalid', left: 'no-marker' };
  // Against the contract of `writeRestoreMarker`, so nothing is known: the careful answer.
  if (!(error instanceof RestoreMarkerWriteError))
    return { step: 'unexpected', left: 'maybe-marker' };
  const { step, cause, markerMayExist } = error;
  if (markerMayExist) return { step, left: 'maybe-marker' };
  if (step !== 'check') return { step, left: 'no-marker' };
  const refusal = cause instanceof RestoreMarkerPathRefusedError ? cause.reason : null;
  if (refusal === 'marker-exists') return { step: refusal, left: 'earlier-marker' };
  // Only its own partial file is shown to be the one in the way. After a look that failed, a marker
  // of an earlier run may be there.
  if (refusal === 'partial-exists') return { step, left: 'no-marker' };
  return { step: 'check-unknown', left: 'earlier-marker' };
}
