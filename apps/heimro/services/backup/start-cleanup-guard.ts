/**
 * The crash guard of the start cleanup run (ADR-0025 §5, ADR-0047). The run is the first code at
 * app start that loads the native `FileStat` module. A JavaScript error there is caught, a native
 * crash is not: if one happened on every start, the user could never reach their data again. So the
 * run counts its unfinished attempts per app build in the guard file and skips itself once two runs
 * of the same build did not end.
 *
 * The guard file is a single file in the document directory, written, read and deleted only as a
 * single file (`GuardFile`, `removeGuardFileAfterCleanup`), never through a folder delete.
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
const UNREADABLE_COUNTS_AS = 1;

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
 * - same build below `MAX_UNFINISHED_RUNS`: one attempt more;
 * - same build at `MAX_UNFINISHED_RUNS` or more: skip, and leave the file as it is;
 * - unreadable: it counts as one unfinished run of `build`, so this is the second attempt.
 */
export function nextGuardRecord(reading: GuardReading, build: string): GuardRecord | null {
  if (reading.kind === 'absent') return { build, attempts: 1 };
  if (reading.kind === 'unreadable') return { build, attempts: UNREADABLE_COUNTS_AS + 1 };
  const { record } = reading;
  if (record.build !== build) return { build, attempts: 1 };
  if (record.attempts >= MAX_UNFINISHED_RUNS) return null;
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

/**
 * A step of the guard failed; `message` is fixed and holds no path, the original is the `cause`.
 * `guard-read-back` has no `cause` if the file could be read but held something else.
 */
export class StartCleanupGuardError extends Error {
  override readonly name = 'StartCleanupGuardError';
  readonly code = 'startCleanupGuardFailed';

  constructor(
    readonly step: 'guard-read' | 'guard-write' | 'guard-read-back' | 'guard-delete',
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
  const reading = readGuard(file, reportError);
  const next = nextGuardRecord(reading, build);
  if (next === null) return false;
  if (reading.kind !== 'absent' && !removeGuard(file, reportError)) return false;
  return writeGuard(file, next, reportError);
}

/**
 * Creates the guard file with `record` and reads it back (ADR-0047): only a file that holds exactly
 * this build and counter counts the run. Never throws: a failure is reported as step `guard-write`
 * or `guard-read-back`. The file is not deleted then, so an earlier unfinished run is not forgotten.
 *
 * @returns whether the file now holds `record`.
 */
function writeGuard(
  file: GuardFile,
  record: GuardRecord,
  reportError: (error: StartCleanupGuardError) => void,
): boolean {
  try {
    file.create(JSON.stringify(record));
  } catch (error) {
    reportError(new StartCleanupGuardError('guard-write', error));
    return false;
  }
  try {
    if (holdsRecord(file.read(), record)) return true;
    reportError(new StartCleanupGuardError('guard-read-back'));
  } catch (error) {
    reportError(new StartCleanupGuardError('guard-read-back', error));
  }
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
  removeGuard(file, reportError);
}

/**
 * Deletes the guard file. Never throws: a failure is reported as step `guard-delete`.
 *
 * @returns whether the delete succeeded.
 */
function removeGuard(
  file: GuardFile,
  reportError: (error: StartCleanupGuardError) => void,
): boolean {
  try {
    file.remove();
    return true;
  } catch (error) {
    reportError(new StartCleanupGuardError('guard-delete', error));
    return false;
  }
}

function readGuard(
  file: GuardFile,
  reportError: (error: StartCleanupGuardError) => void,
): GuardReading {
  try {
    const text = file.read();
    return text === null ? { kind: 'absent' } : parseGuardRecord(text);
  } catch (error) {
    reportError(new StartCleanupGuardError('guard-read', error));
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
