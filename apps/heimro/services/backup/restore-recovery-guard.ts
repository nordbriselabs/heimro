/**
 * The crash guard of the start repair (ADR-0046 §3): the repair of an interrupted restore loads
 * native modules before the database is open, so a native crash there would come back at every
 * start. `restore-recovery.started` counts the unfinished runs per app build; at the limit no
 * automatic run starts any more. A run the user asked for is always allowed (ADR-0046 §4).
 *
 * It uses the code of the start cleanup's guard with its own file (`RESTORE_RECOVERY_GUARD_FILE`),
 * limit and error, so the two never count each other's crashes.
 *
 * A run enters the guard before its first native call. None of the three functions throws. What
 * ends the run (`run-restore-recovery.ts`):
 * - `mayRun: true`: exactly one of `putBackRecoveryGuard`, if the restart latch was held, and
 *   `leaveRecoveryGuard` in every other case, also after a failed repair.
 * - `mayRun: false`: never `leaveRecoveryGuard`, also not in a `finally`. It would delete the
 *   count at the limit, and the crash loop would be back. `putBackRecoveryGuard` is right here: at
 *   the limit it changes nothing, and after a failed write it brings back the earlier count.
 */
import { reportingThatNeverThrows } from '../report-safely';
import {
  countRun,
  removeGuard,
  UNREADABLE_COUNTS_AS,
  writeGuard,
  type GuardFile,
  type GuardReading,
  type GuardRecord,
  type GuardStep,
  type ReportGuardStep,
} from './start-cleanup-guard';

/**
 * Unfinished runs of one build after which no automatic run starts. Three, not two: a crash in the
 * restore check uses one and the rollback after it the next, which leaves one for a user or a
 * system that simply ends the app (ADR-0046 §3).
 */
export const MAX_UNFINISHED_RECOVERIES = 3;

/** Who started the run: the app at start, or the user with "Erneut versuchen". */
export type RecoveryTrigger = 'automatic' | 'requested';

/**
 * A step of the guard failed; `message` is fixed and holds no path, the original is the `cause`.
 * `guard-read-back` has no `cause` if the file could be read but held something else.
 */
export class RestoreRecoveryGuardError extends Error {
  override readonly name = 'RestoreRecoveryGuardError';
  readonly code = 'restoreRecoveryGuardFailed';

  constructor(
    readonly step: GuardStep,
    cause?: unknown,
  ) {
    super(`restore recovery guard step failed: ${step}`, { cause });
  }
}

/** What each function of the guard needs. */
export interface RecoveryGuardOptions {
  readonly file: GuardFile;
  /** The identifier of the installed app build. */
  readonly build: string;
  /** Receives every failure as a `RestoreRecoveryGuardError`. */
  readonly reportError: (error: RestoreRecoveryGuardError) => void;
}

/** What entering the guard decided, and what `putBackRecoveryGuard` needs to undo it. */
export interface RecoveryGuardEntry {
  /** Whether the repair may run. */
  readonly mayRun: boolean;
  /** The guard file before the run, or null if the run left it untouched. */
  readonly replaced: GuardReading | null;
}

/**
 * Counts this run in the guard file, before the first native call of the repair.
 *
 * An automatic run may go on only if the file now holds its count: not at the limit, where the
 * file stays as it is, and not if the file could not be deleted, written or read back exactly. A
 * requested run counts the same way, but always may go on.
 */
export function enterRecoveryGuard(
  options: RecoveryGuardOptions & { readonly trigger: RecoveryTrigger },
): RecoveryGuardEntry {
  const { found, touched, counted } = countRun({
    file: options.file,
    build: options.build,
    limit: MAX_UNFINISHED_RECOVERIES,
    report: reporterOf(options),
  });
  return {
    mayRun: counted || options.trigger === 'requested',
    replaced: touched ? found : null,
  };
}

/**
 * Deletes the guard file when a run ends, whatever its outcome, also one it left as it was at the
 * limit. Not for a run that found the restart latch held (`putBackRecoveryGuard`), and never after
 * `mayRun: false`. A failed delete is only reported: the leftover cleanup deletes the file later.
 */
export function leaveRecoveryGuard(options: RecoveryGuardOptions): void {
  removeGuard(options.file, reporterOf(options));
}

/**
 * Puts the guard file back as the run found it, for a run that did no repair step: the restart
 * latch was held, or the guard itself stopped it because the file could not be written or read
 * back. Such a run proves nothing, so it must not change the count. No file if there was none, else
 * the earlier build and counter; an unreadable file becomes counter 1 of this build. A file the run
 * did not touch, as at the limit, stays as it is. A failure is only reported.
 */
export function putBackRecoveryGuard(
  entry: RecoveryGuardEntry,
  options: RecoveryGuardOptions,
): void {
  if (entry.replaced === null) return;
  const report = reporterOf(options);
  const earlier = earlierRecord(entry.replaced, options.build);
  if (!removeGuard(options.file, report)) return;
  if (earlier !== null) writeGuard(options.file, earlier, report);
}

/** The record that stands for `reading`, or null for no file. */
function earlierRecord(reading: GuardReading, build: string): GuardRecord | null {
  if (reading.kind === 'absent') return null;
  return reading.kind === 'record' ? reading.record : { build, attempts: UNREADABLE_COUNTS_AS };
}

function reporterOf({ reportError }: RecoveryGuardOptions): ReportGuardStep {
  return (step, cause) => {
    const error = new RestoreRecoveryGuardError(step, cause);
    reportingThatNeverThrows(() => reportError(error))(error);
  };
}
