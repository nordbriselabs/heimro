/**
 * The note `<cache>/restore-blocked.json`: something in `data/` could not be read, so the last R8
 * ended without a safety backup (ADR-0052, addendum point 4). It holds the kind of the failure and
 * the build, no path, no user data and no time. The next R8 learns from it that the same failure
 * outlived a full restart.
 *
 * A stale note must never help to set healthy data aside, so in doubt a note does not count:
 * - Every R8 takes the note first: it reads it, deletes it and confirms that it is gone. So it counts
 *   for the next R8 only, also if that one is cut short.
 * - Only the first look of this JavaScript runtime can count. A restore starts only in the first
 *   runtime of its process (`earlierRuntime`), so a note found then comes from an earlier process.
 *   Whatever ends or writes a note counts as a look, also if it fails.
 * - It counts only as a regular file at its own path, at most `MAX_BYTES` long, of a known kind and of
 *   the same, known build.
 *
 * Once a failure outlived a restart, this runtime remembers it, so R8 can offer the chosen folder way
 * again after a "no" without another restart. That ends with whatever ends the note, and at the latest
 * with R9: the next R8 takes it, and every function here that deletes the note forgets it first.
 *
 * Only this one file is ever read, written or deleted, never a folder, a link or anything in `data/`.
 * No function here throws; failures are reported. The caller holds the data lock.
 */
import { joinPath } from '../database/paths';
import type { FileStat } from '../files/file-stat';
import { reportingThatNeverThrows } from '../report-safely';
import { codeOfError, nameOfError, type ReportBackup } from './backup-service';
import { EntryNotAFileError } from './entry-errors';
import { confirmNamedEntry } from './named-entry';
import { UNKNOWN_BUILD } from './start-cleanup-guard';
import { isUnreadableKind, type UnreadableKind } from './unreadable-database';

/** The name of the note, directly in the cache directory. */
export const RESTORE_BLOCKED_FILE = 'restore-blocked.json';

/** A longer file is no note of ours and is not read. */
const MAX_BYTES = 1024;

/** The step reported for every failure. */
const STEP = 'restore-blocked-note';

/** The file access of the note. Paths are plain absolute paths; each call throws if it fails. */
export interface BlockedNoteFiles {
  /** The app's cache directory, a plain absolute path without trailing `/`. */
  readonly cacheDirectory: string;
  readonly fileStat: FileStat;
  /** The text of the regular file `path`. */
  readText(path: string): string;
  /** Creates the file `path` with `text`; throws if any entry sits there. */
  createText(path: string, text: string): void;
  /** Deletes the single entry `path`, never a folder. */
  removeFile(path: string): void;
}

/** What every function here needs. */
export interface BlockedNoteOptions {
  /** Creates the file access; may load the native module. */
  readonly loadFiles: () => BlockedNoteFiles;
  readonly report: ReportBackup;
  /** Where the slot lives; `globalThis` in the app. */
  readonly scope?: RestoreBlockedScope;
}

/** What R8 found and did before anything else. */
export interface TakenBlockedNote {
  /**
   * The kind that ended the last R8, in an earlier process with this build, or in this one after it
   * had outlived a restart; null if none counts.
   */
  readonly kind: UnreadableKind | null;
  /** Whether nothing is left at the note's name. If not, `kind` is null. */
  readonly gone: boolean;
}

/**
 * Reads the note, deletes it and confirms that it is gone, whatever it held. What this runtime
 * remembered is used up, too, and counts only if the note is gone.
 */
export function takeBlockedNote(
  options: BlockedNoteOptions & { readonly build: string },
): TakenBlockedNote {
  const isFirstLook = markLooked(options);
  const remembered = forgetOutlivedRestart(options);
  const note = isFirstLook ? attempt(options, null, readNote) : null;
  if (!attempt(options, false, removeNote)) return { kind: null, gone: false };
  const counts = note?.build === options.build && note.build !== UNKNOWN_BUILD;
  return { kind: counts ? note.kind : remembered, gone: true };
}

/**
 * Remembers in this runtime that a failure of `kind` outlived a restart. Only for an offer, or after a
 * "yes" to it that ended before the marker.
 */
export function rememberOutlivedRestart(
  { scope = globalThis }: BlockedNoteOptions,
  kind: UnreadableKind,
): void {
  scope[OUTLIVED_PROPERTY] = kind;
}

/**
 * Writes the note for the next process. Call it only after `takeBlockedNote` or `endBlockedNote` said
 * that nothing is left. Returns whether the note was read back and can count after a restart: false if
 * the write failed, which is only reported, or if the build is unknown.
 */
export function writeBlockedNote(
  options: BlockedNoteOptions & { readonly build: string },
  kind: UnreadableKind,
): boolean {
  markLooked(options);
  return attempt(options, false, (files) => {
    const path = pathOf(files);
    const text = JSON.stringify({ kind, build: options.build } satisfies BlockedNote);
    files.createText(path, text);
    if (files.readText(path) !== text) throw new BlockedNoteNotReadBackError();
    return options.build !== UNKNOWN_BUILD;
  });
}

/**
 * Deletes the note, whatever it holds: a backup got through the database and every stored file, or the
 * chosen folder way is about to write its marker. Returns whether nothing is left at its name; false if
 * that is not known.
 */
export function endBlockedNote(options: BlockedNoteOptions): boolean {
  markLooked(options);
  forgetOutlivedRestart(options);
  return attempt(options, false, removeNote);
}

/**
 * Deletes the note unless it is about files in `data/files/`: `data/home.db` was opened and set up,
 * which says nothing about those. A note that breaks a rule is deleted too, if it is a file. Without a
 * note about stored files this runtime forgets everything: in doubt the user restarts once more.
 */
export function endDatabaseNote(options: BlockedNoteOptions): void {
  if (attempt(options, null, readNote)?.kind === 'stored-files') return;
  endBlockedNote(options);
}

/** The note was written, but reads back as something else. */
class BlockedNoteNotReadBackError extends Error {
  override readonly name = 'BlockedNoteNotReadBackError';

  constructor() {
    super('the note does not read back as written');
  }
}

/** What the file holds. */
interface BlockedNote {
  readonly kind: UnreadableKind;
  readonly build: string;
}

const pathOf = ({ cacheDirectory }: BlockedNoteFiles): string =>
  joinPath(cacheDirectory, RESTORE_BLOCKED_FILE);

/** Runs `action`; a failure is reported and gives `otherwise`. */
function attempt<T>(
  { loadFiles, report }: BlockedNoteOptions,
  otherwise: T,
  action: (files: BlockedNoteFiles) => T,
): T {
  try {
    return action(loadFiles());
  } catch (error) {
    const entry = { name: nameOfError(error), code: codeOfError(error), step: STEP };
    reportingThatNeverThrows(() => report(entry))(error);
    return otherwise;
  }
}

/**
 * The size of the note, or null if nothing sits at its name.
 *
 * @throws for anything but a regular file at its own path, and whatever the file facts throw.
 */
function noteSize(files: BlockedNoteFiles): number | null {
  const { cacheDirectory, fileStat } = files;
  const path = pathOf(files);
  if (fileStat.lstat(path) === null) return null;
  const entry = confirmNamedEntry({ fileStat, documentDirectory: cacheDirectory, path });
  if (entry.type !== 'file') throw new EntryNotAFileError();
  return entry.size;
}

function readNote(files: BlockedNoteFiles): BlockedNote | null {
  const size = noteSize(files);
  return size === null || size > MAX_BYTES ? null : parseNote(files.readText(pathOf(files)));
}

/** Deletes the note and returns whether nothing is left at its name. */
function removeNote(files: BlockedNoteFiles): boolean {
  if (noteSize(files) === null) return true;
  files.removeFile(pathOf(files));
  return files.fileStat.lstat(pathOf(files)) === null;
}

/** Null for anything but a note this app may have written, e.g. a write cut short. */
function parseNote(text: string): BlockedNote | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { kind, build } = value as Record<string, unknown>;
  return isUnreadableKind(kind) && typeof build === 'string' ? { kind, build } : null;
}

/** The `globalThis` properties. Named for the app, so no library can collide with them. */
const SLOT_PROPERTY = '__nordbriseHeimroRestoreBlockedLooked';
const OUTLIVED_PROPERTY = '__nordbriseHeimroRestoreBlockedOutlived';

declare global {
  /** True once this runtime read, wrote or ended the note; see `restore-blocked-note.ts`. */
  var __nordbriseHeimroRestoreBlockedLooked: true | undefined;
  /** The failure that outlived a restart, while R8 may offer again; see `restore-blocked-note.ts`. */
  var __nordbriseHeimroRestoreBlockedOutlived: UnreadableKind | undefined;
}

/** Where both live: `globalThis` in the app, a plain object in tests. */
export type RestoreBlockedScope = Partial<
  Pick<typeof globalThis, typeof SLOT_PROPERTY | typeof OUTLIVED_PROPERTY>
>;

/** Forgets the failure that outlived a restart, before anything can fail, and returns it. */
function forgetOutlivedRestart({ scope = globalThis }: BlockedNoteOptions): UnreadableKind | null {
  const kind = scope[OUTLIVED_PROPERTY] ?? null;
  scope[OUTLIVED_PROPERTY] = undefined;
  return kind;
}

/** Remembers the look, before anything can fail, and returns whether it is the first one. */
function markLooked({ scope = globalThis }: BlockedNoteOptions): boolean {
  const isFirst = scope[SLOT_PROPERTY] === undefined;
  scope[SLOT_PROPERTY] = true;
  return isFirst;
}
