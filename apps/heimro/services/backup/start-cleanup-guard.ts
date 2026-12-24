/**
 * The crash guard of the start cleanup run (ADR-0025 §5, ADR-0047). The run is the first code at
 * app start that loads the native `FileStat` module. A JavaScript error there is caught, a native
 * crash is not: if one happened on every start, the user could never reach their data again. So the
 * run counts its unfinished attempts per app build in the guard file and skips itself once two runs
 * of the same build did not end.
 *
 * The guard file is a single file in the document directory, written, read and deleted only as a
 * single file (`GuardFile`, `removeGuardFileAfterCleanup`), never through a folder delete.
 *
 * The guard of the start repair (`restore-recovery-guard.ts`, ADR-0046 §3) shares `countRun`,
 * `writeGuard` and `removeGuard`, with its own file name, limit and error.
 */
import { joinPath } from '../database/paths';
import { removeSingleFile, type LeftoverFiles } from './leftover-cleanup';

/** The name of the guard file in the document directory (ADR-0025 §5). Not a restore marker. */
export const START_CLEANUP_GUARD_FILE = 'start-cleanup.started';

/**
 * Unfinished runs of one build after which the run is skipped: a native crash costs at most this
 * many starts per build (ADR-0025 §5).
 */
export const MAX_UNFINISHED_RUNS = 2;

/** The unfinished runs an unreadable guard file stands for: one, of the current build. */
export const UNREADABLE_COUNTS_AS = 1;

/**
 * The build identifier when expo-constants has no app config. For the guards every start then counts
 * as the same build, so their bounds still hold.
 */
export const UNKNOWN_BUILD = 'unknown';

/** What the guard file holds. */
export interface GuardRecord {
  /** The identifier of the app build that wrote the file. */
  readonly build: string;
  /** How many runs of `build` started without ending (deleting the file). */
  readonly attempts: number;
}

/**
 * Adapter: the guard file as a single file, over expo-file-system's `File` in the app and an
 * in-memory fake in tests. Each call throws if it fails.
 */
export interface GuardFile {
  /** The text of the file, or null if no file sits at its name. */
  read(): string | null;
  /** Creates the file with `text`; throws if any entry sits at its name already. */
  create(text: string): void;
  /** Deletes the file, if there is one. Never deletes a folder and never recurses. */
  remove(): void;
}

/** One reading of the guard file. */
export type GuardReading =
  | { readonly kind: 'absent' }
  /** The file is there, but not as a `GuardRecord` (cut short, damaged, unreadable). */
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'record'; readonly record: GuardRecord };

/**
 * The record the run writes before its first `FileStat` use, or null to skip this start:
 * - absent, or another build: a first attempt of `build`;
 * - same build below `limit`: one attempt more;
 * - same build at `limit` or more: skip, and leave the file as it is;
 * - unreadable: it counts as one unfinished run of `build`, so this is the second attempt.
 */
export function nextGuardRecord(
  reading: GuardReading,
  build: string,
  limit: number = MAX_UNFINISHED_RUNS,
): GuardRecord | null {
  if (reading.kind === 'absent') return { build, attempts: 1 };
  if (reading.kind === 'unreadable') return { build, attempts: UNREADABLE_COUNTS_AS + 1 };
  const { record } = reading;
  if (record.build !== build) return { build, attempts: 1 };
  if (record.attempts >= limit) return null;
  return { build, attempts: record.attempts + 1 };
}

/** Parses the text of the guard file; anything but a valid `GuardRecord` is `unreadable`. */
export function parseGuardRecord(text: string): GuardReading {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // Not JSON, e.g. a write cut short: the guard counts it as an unfinished run.
    return { kind: 'unreadable' };
  }
  if (!isGuardRecord(value)) return { kind: 'unreadable' };
  return { kind: 'record', record: { build: value.build, attempts: value.attempts } };
}

function isGuardRecord(value: unknown): value is GuardRecord {
  if (typeof value !== 'object' || value === null) return false;
  const { build, attempts } = value as Record<string, unknown>;
  return (
    typeof build === 'string' &&
    typeof attempts === 'number' &&
    Number.isSafeInteger(attempts) &&
    attempts >= 1
  );
}

/** The steps of a guard that can fail. */
export type GuardStep = 'guard-read' | 'guard-write' | 'guard-read-back' | 'guard-delete';

/** Receives a failed step of a guard and what it threw, if anything. */
export type ReportGuardStep = (step: GuardStep, cause?: unknown) => void;

/**
 * A step of the guard failed; `message` is fixed and holds no path, the original is the `cause`.
 * `guard-read-back` has no `cause` if the file could be read but held something else.
 */
export class StartCleanupGuardError extends Error {
  override readonly name = 'StartCleanupGuardError';
  readonly code = 'startCleanupGuardFailed';

  constructor(
    readonly step: GuardStep,
    cause?: unknown,
  ) {
    super(`start cleanup guard step failed: ${step}`, { cause });
  }
}

/** What `enterGuard` needs. */
export interface EnterGuardOptions {
  readonly file: GuardFile;
  /** The identifier of the installed app build. */
  readonly build: string;
  readonly reportError: (error: StartCleanupGuardError) => void;
}

/**
 * Reads the guard file, writes the next record before the run uses `FileStat` and reads it back.
 * Never throws. A failed first read counts as `unreadable`. To update the file it deletes it and
 * creates it anew, so it never writes into an existing entry.
 *
 * @returns true if the run may go on; false to skip this start: two runs of this build did not
 *   end, or the old file could not be deleted (step `guard-delete`), or the new one not written
 *   (step `guard-write`) or not read back exactly (step `guard-read-back`, ADR-0047). Without the
 *   read-back, a file that can be written but never read would count as one unfinished run on every
 *   start, and the limit would never be reached.
 */
export function enterGuard({ file, build, reportError }: EnterGuardOptions): boolean {
  const report: ReportGuardStep = (step, cause) =>
    reportError(new StartCleanupGuardError(step, cause));
  return countRun({ file, build, limit: MAX_UNFINISHED_RUNS, report }).counted;
}

/** What `countRun` needs. */
export interface CountRunOptions {
  readonly file: GuardFile;
  /** The identifier of the installed app build. */
  readonly build: string;
  /** Unfinished runs of `build` at which no further run is counted. */
  readonly limit: number;
  readonly report: ReportGuardStep;
}

/** What `countRun` found and did. */
export interface CountedRun {
  /** The guard file as it was before. */
  readonly found: GuardReading;
  /**
   * Whether the earlier state is gone: the old file was deleted, or there was none and a new one
   * was attempted. False at the limit and after a failed delete.
   */
  readonly touched: boolean;
  /** Whether the file now holds exactly this run's record. */
  readonly counted: boolean;
}

/**
 * Reads a guard file and replaces it by the next record (`nextGuardRecord`), read back
 * (`writeGuard`). Never throws unless `report` does.
 */
export function countRun({ file, build, limit, report }: CountRunOptions): CountedRun {
  const found = readGuard(file, report);
  const next = nextGuardRecord(found, build, limit);
  if (next === null) return { found, touched: false, counted: false };
  if (found.kind !== 'absent' && !removeGuard(file, report)) {
    return { found, touched: false, counted: false };
  }
  return { found, touched: true, counted: writeGuard(file, next, report) };
}

/**
 * Creates the guard file with `record` and reads it back (ADR-0047): only a file that holds exactly
 * this build and counter counts the run. A failure is reported as step `guard-write` or
 * `guard-read-back`, not thrown. The file is not deleted then, so an earlier unfinished run is not
 * forgotten.
 *
 * @returns whether the file now holds `record`.
 */
export function writeGuard(file: GuardFile, record: GuardRecord, report: ReportGuardStep): boolean {
  try {
    file.create(JSON.stringify(record));
  } catch (error) {
    report('guard-write', error);
    return false;
  }
  let readBack: string | null;
  try {
    readBack = file.read();
  } catch (error) {
    report('guard-read-back', error);
    return false;
  }
  if (holdsRecord(readBack, record)) return true;
  report('guard-read-back');
  return false;
}

/** Whether `text` is a guard record with exactly the build and counter of `expected`. */
function holdsRecord(text: string | null, expected: GuardRecord): boolean {
  if (text === null) return false;
  const reading = parseGuardRecord(text);
  return (
    reading.kind === 'record' &&
    reading.record.build === expected.build &&
    reading.record.attempts === expected.attempts
  );
}

/**
 * Deletes the guard file when the run ends, in every outcome. Never throws: a failed delete is
 * reported, and the next start counts it as an unfinished run.
 */
export function leaveGuard(
  file: GuardFile,
  reportError: (error: StartCleanupGuardError) => void,
): void {
  removeGuard(file, (step, cause) => reportError(new StartCleanupGuardError(step, cause)));
}

/**
 * Deletes the guard file. A failure is reported as step `guard-delete`, not thrown.
 *
 * @returns whether the delete succeeded.
 */
export function removeGuard(file: GuardFile, report: ReportGuardStep): boolean {
  try {
    file.remove();
    return true;
  } catch (error) {
    report('guard-delete', error);
    return false;
  }
}

function readGuard(file: GuardFile, report: ReportGuardStep): GuardReading {
  try {
    const text = file.read();
    return text === null ? { kind: 'absent' } : parseGuardRecord(text);
  } catch (error) {
    report('guard-read', error);
    return { kind: 'unreadable' };
  }
}

/**
 * Deletes the guard file after a leftover cleanup of B1 or R0 that ended `done` (ADR-0025 §5), so
 * the start cleanup runs again on the next start. Goes through the link-safe `LeftoverFiles`
 * adapter (#175) with `removeSingleFile`: a folder at the name is refused (`EntryNotAFileError`),
 * and a link or another entry type is refused by `kind` (`EntryTypeRefusedError`), so neither is
 * deleted or followed. Nothing at the name is fine. The caller reports a failure with its own
 * step (`start-cleanup-guard`), which tells it apart from the cleanup's single-file delete.
 *
 * @throws {EntryNotAFileError} if a folder sits at the name.
 * @throws whatever `files` throws, before or instead of the delete.
 */
export function removeGuardFileAfterCleanup(files: LeftoverFiles): void {
  removeSingleFile(files, joinPath(files.documentDirectory, START_CLEANUP_GUARD_FILE));
}
