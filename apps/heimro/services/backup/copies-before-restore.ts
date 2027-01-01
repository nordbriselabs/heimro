/**
 * Which copies in `snapshots/` are from before a restore (ADR-0061 §1). Every copy has the number of the
 * restore its data came from in its header, or none (ADR-0055 §1). So a copy with a lower number than the
 * open data, or without one, was made from other data than the app has open. It is no way back for it.
 *
 * The app's own copies are the only way back from a broken migration. So everything unclear counts as one
 * of them and is left out: the same or a higher number, values no restore writes, a header that cannot be
 * read or is cut short, a link, another name, a `.partial`.
 *
 * A lower number alone is not enough: it is a time of the device, which can be set back between two
 * restores. If a power loss then undoes the second one, its copies have the lower number but the newer
 * entries. Its data is still on the device then, in another data folder. So a copy with a number is held
 * back while another data folder has the same one, or while that is not certain.
 *
 * It only reads, takes no lock and opens no database. It never reads `data/`: the number of the open data
 * comes through its connection.
 *
 * Logs: only `name`, `code` and `step` of an error, through `report`; never a path or a name of an entry.
 */
import {
  readStoredRestoreNumber,
  storedRestoreNumberOf,
  type StoredRestoreNumber,
} from '@nordbrise/home-core';

import { DATABASE_FILE, joinPath, parseSnapshotName, SNAPSHOTS_FOLDER } from '../database/paths';
import type { StartedDatabase } from '../database/start-database';
import type { FileTree } from '../files/file-stat';
import { DATA_DAMAGED_PREFIX } from './backup-layout';
import { codeOfError, nameOfError, type ReportBackup } from './backup-service';
import { RESTORE_FOLDER_FIRST_NAMES } from './data-folders-aside';
import { EntryTypeRefusedError } from './entry-errors';
import { confirmNamedEntry } from './named-entry';
import { readConfirmedHeader, type RestoreNumberFiles } from './restore-number';
import { databaseLogIn } from './restore-steps';

/**
 * A copy from before a restore. The delete (`copies-before-restore-deletion.ts`) recognises the copy that was
 * shown by its name, size and time of change.
 */
export interface CopyBeforeRestore {
  /** Its name in `snapshots/`, never to show or log it. */
  readonly name: string;
  /**
   * When it was taken, in ms UTC, from its name: what the clock said then. It can be in the future, or
   * beyond what a `Date` can hold.
   */
  readonly takenAt: number;
  readonly sizeInBytes: number;
  /** When the file was last written, in ms since the epoch; null if that is not known. */
  readonly modifiedAt: number | null;
}

/** The copies from before a restore. */
export type CopiesBeforeRestore =
  /** The latest first. Empty also while the app has no data open, or data without a restore number. */
  | { readonly status: 'read'; readonly copies: readonly CopyBeforeRestore[] }
  /** `snapshots/` could not be listed: nothing is known, and it may hold such copies. */
  | { readonly status: 'unreadable' };

/** What `judgeCopiesBeforeRestore` found out about the copies it was asked for. */
export type JudgedCopies =
  | {
      readonly status: 'judged';
      /** As in `CopiesBeforeRestore`. */
      readonly copies: readonly CopyBeforeRestore[];
      /**
       * How many have no clear type or header, so they may be such copies too. One that is left out on
       * purpose does not count: a copy with the same or a higher number, or one held back.
       */
      readonly unclear: number;
    }
  /** There can be no such copy: no data is open after a `ready` start, or it has no restore number. */
  | { readonly status: 'none' }
  /** Nothing is known: the number cannot be read, or another start took the slot meanwhile. */
  | { readonly status: 'unknown' };

/** The file access of `readCopiesBeforeRestore`. */
export interface CopiesBeforeRestoreFiles extends RestoreNumberFiles {
  readonly fileStat: Pick<FileTree, 'list' | 'lstat' | 'realpath'>;
}

/** What `readCopiesBeforeRestore` needs. */
export interface ReadCopiesBeforeRestoreOptions {
  readonly files: CopiesBeforeRestoreFiles;
  /** What the database slot holds now (`heldDatabase`). */
  readonly heldStart: () => StartedDatabase | undefined;
  /** Receives every read that failed, for dev logs. */
  readonly report: ReportBackup;
}

/** The `step` of the reports. */
const STEP = 'copies-before-restore';

const NO_COPIES: CopiesBeforeRestore = Object.freeze({ status: 'read', copies: Object.freeze([]) });

/** The number of the open data, or why there is none. */
type OpenNumber =
  | Extract<StoredRestoreNumber, { readonly status: 'number' }>
  | Exclude<JudgedCopies, { readonly status: 'judged' }>;

/** A copy whose header is clear, with the number of the restore its data came from, or null for none. */
interface NumberedCopy {
  readonly copy: CopyBeforeRestore;
  readonly number: number | null;
}

/**
 * Every copy in `snapshots/` from before a restore. Never rejects: an entry that cannot be read is left
 * out, and only `snapshots/` itself gives `unreadable`. None if another start took the slot meanwhile.
 */
export async function readCopiesBeforeRestore(
  options: ReadCopiesBeforeRestoreOptions,
): Promise<CopiesBeforeRestore> {
  // Without a number there is nothing to look for, so no file is looked at.
  if (restoreNumberOfOpenData(options.heldStart(), options).status !== 'number') return NO_COPIES;
  const names = snapshotNames(options);
  if (names === null) return { status: 'unreadable' };
  const judged = await judgeCopiesBeforeRestore(names, options);
  return judged.status === 'judged' ? { status: 'read', copies: judged.copies } : NO_COPIES;
}

/**
 * Which of the entries `names` in `snapshots/` are copies from before a restore, and how many are not
 * clear: support data has to say what it lacks (ADR-0061 §3). Skips every name that is not one of a finished
 * copy. Never rejects.
 *
 * @param names each once.
 */
export async function judgeCopiesBeforeRestore(
  names: readonly string[],
  options: ReadCopiesBeforeRestoreOptions,
): Promise<JudgedCopies> {
  const { heldStart } = options;
  const started = heldStart();
  const open = restoreNumberOfOpenData(started, options);
  if (open.status !== 'number') return open;

  const earlier: NumberedCopy[] = [];
  let unclear = 0;
  for (const name of names) {
    const parsed = parseSnapshotName(name);
    if (parsed === null) continue;
    const found = await readCopy(name, parsed.takenAt, options);
    if (found === null) unclear += 1;
    else if (found.number === null || found.number < open.number) earlier.push(found);
  }
  const offered = await withoutHeldBack(earlier, options);
  // What was compared is the number of data that is not open any more.
  if (heldStart() !== started) return { status: 'unknown' };
  return { status: 'judged', copies: offered.map(({ copy }) => copy).sort(latestFirst), unclear };
}

/** The number in the open database; `none` also if nothing is open after a `ready` start. */
function restoreNumberOfOpenData(
  started: StartedDatabase | undefined,
  options: ReadCopiesBeforeRestoreOptions,
): OpenNumber {
  // In safe mode the app needs its copies, also if the connection is open (ADR-0061, limit 3).
  if (started?.status.kind !== 'ready' || started.connection === null) return { status: 'none' };
  try {
    const stored = readStoredRestoreNumber(started.connection.database);
    return stored.status === 'number' ? stored : { status: 'none' };
  } catch (error) {
    reportError(error, options);
    return { status: 'unknown' };
  }
}

/** The names of finished copies in `snapshots/`, each once; null if it cannot be listed. */
function snapshotNames(options: ReadCopiesBeforeRestoreOptions): readonly string[] | null {
  const { fileStat, documentDirectory } = options.files;
  const folder = joinPath(documentDirectory, SNAPSHOTS_FOLDER);
  try {
    if (fileStat.lstat(folder) === null) return [];
    const names = fileStat.list(folder).map(({ name }) => name);
    // A damaged folder may name an entry twice.
    return [...new Set(names)];
  } catch (error) {
    reportError(error, options);
    return null;
  }
}

/** The copy `name`, taken at `takenAt`; null if its type or its header is not clear. */
async function readCopy(
  name: string,
  takenAt: number,
  options: ReadCopiesBeforeRestoreOptions,
): Promise<NumberedCopy | null> {
  const { files } = options;
  const path = joinPath(joinPath(files.documentDirectory, SNAPSHOTS_FOLDER), name);
  try {
    const { entry, header } = await readConfirmedHeader(files, path);
    const stored = storedRestoreNumberOf(header);
    if (stored === null || stored.status === 'invalid') return null;
    return {
      copy: {
        name,
        takenAt,
        sizeInBytes: entry.size,
        modifiedAt: entry.mtimeMs ?? null,
      },
      number: stored.status === 'number' ? stored.number : null,
    };
  } catch (error) {
    reportError(error, options);
    return null;
  }
}

/** `copies` without those whose number another data folder has, or may have (ADR-0061 §1, step 4). */
async function withoutHeldBack(
  copies: readonly NumberedCopy[],
  options: ReadCopiesBeforeRestoreOptions,
): Promise<readonly NumberedCopy[]> {
  if (copies.every(({ number }) => number === null)) return copies;
  const taken = await numbersOfOtherDataFolders(options);
  return copies.filter(({ number }) => number === null || (taken !== null && !taken.has(number)));
}

/** The restore numbers of every data folder but `data/`; null if one of them is not certain. */
async function numbersOfOtherDataFolders(
  options: ReadCopiesBeforeRestoreOptions,
): Promise<ReadonlySet<number> | null> {
  const { files } = options;
  const numbers = new Set<number>();
  try {
    for (const { name } of files.fileStat.list(files.documentDirectory)) {
      if (!isOtherDataFolder(name)) continue;
      const stored = await numberInFolder(files, joinPath(files.documentDirectory, name));
      if (stored === null || stored.status === 'invalid') return null;
      if (stored.status === 'number') numbers.add(stored.number);
    }
  } catch (error) {
    reportError(error, options);
    return null;
  }
  return numbers;
}

/**
 * Whether `name` is that of a data folder set aside, or of a rest of a restore. Every name that starts
 * like one set aside counts, also one the app does not write.
 */
function isOtherDataFolder(name: string): boolean {
  return name.startsWith(DATA_DAMAGED_PREFIX) || RESTORE_FOLDER_FIRST_NAMES.includes(name);
}

/**
 * The number of the data in `folder`; `none` only if it surely has none. Null if that is not certain:
 * `home.db` is no database, or there is a log with content that can still hold a number, with or without
 * a `home.db`. `readRestoreNumber` is not enough here: it says `none` in these cases too.
 *
 * @throws if `folder` is no folder, or something in it cannot be read.
 */
async function numberInFolder(
  files: CopiesBeforeRestoreFiles,
  folder: string,
): Promise<StoredRestoreNumber | null> {
  const { fileStat } = files;
  const path = joinPath(folder, DATABASE_FILE);
  confirmDirectory(files, folder);
  if (fileStat.lstat(path) !== null) {
    const stored = storedRestoreNumberOf((await readConfirmedHeader(files, path)).header);
    if (stored?.status !== 'none') return stored;
  }
  if (!isLogEmpty(files, databaseLogIn(folder))) return null;
  // A folder renamed during the read would look like one without a database.
  confirmDirectory(files, folder);
  return { status: 'none' };
}

/** Whether nothing or an empty file sits at `log`. Throws for another entry there. */
function isLogEmpty({ fileStat, documentDirectory }: RestoreNumberFiles, log: string): boolean {
  if (fileStat.lstat(log) === null) return true;
  const entry = confirmNamedEntry({ fileStat, documentDirectory, path: log });
  if (entry.type !== 'file') throw new EntryTypeRefusedError();
  return entry.size === 0;
}

function confirmDirectory({ fileStat, documentDirectory }: RestoreNumberFiles, path: string): void {
  const { type } = confirmNamedEntry({ fileStat, documentDirectory, path });
  if (type !== 'directory') throw new EntryTypeRefusedError();
}

function latestFirst(a: CopyBeforeRestore, b: CopyBeforeRestore): number {
  if (a.takenAt !== b.takenAt) return b.takenAt - a.takenAt;
  return a.name < b.name ? 1 : -1;
}

function reportError(error: unknown, { report }: ReadCopiesBeforeRestoreOptions): void {
  report({ name: nameOfError(error), code: codeOfError(error), step: STEP });
}
