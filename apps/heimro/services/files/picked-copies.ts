/**
 * The copies of picked files in `<cache>/DocumentPicker/` and their clean-up (ADR-0044 "Picking",
 * ADR-0060 §7). An unencrypted backup or document lies there only as long as its owner needs it.
 *
 * - The copies in use are a set in memory. A copy enters it when its pick returns and leaves it when
 *   its owner has released it and nobody reads it any more. After a restart the set is empty.
 * - Every deletion sweeps the folder and spares the set, because a copy that broke off, or one the
 *   process was killed in, has a name the app never learned. The native module gives a copy its final
 *   name from the first byte, so a cut-off copy looks like a whole one and goes the same way.
 * - While a pick runs, its copy may exist without being in the set. Nothing is swept then; only a
 *   released copy goes, by its name. The end of the last pick sweeps the rest. If a pick never ends,
 *   for example because a cloud provider hangs, that rest stays until the next start of the app.
 * - Deleting never goes through a link and never into a folder: `fileStat.lstat` decides.
 *
 * Pure over injected file access; `expo-picked-copies.ts` wires the device.
 */
import { joinPath, nameOf } from '../database/paths';
import { reportingThatNeverThrows, type ReportError } from '../report-safely';
import type { FileStat } from './file-stat';

/** The folder in the cache directory where the module `document-picker` puts its copies. */
export const PICKED_COPIES_FOLDER = 'DocumentPicker';

/** The UUID in front of a copy's name. What follows it is not checked (ADR-0044). */
const STARTS_WITH_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Whether `name` is one the file dialog gives its copies. */
export function isPickedCopyName(name: string): boolean {
  return STARTS_WITH_UUID.test(name);
}

/**
 * Whether the real path of `path` is `realpath(<cache>)/DocumentPicker/<uuid>…`, no deeper. Throws
 * whatever `fileStat` throws.
 */
export function isPickedCopyPath(
  fileStat: Pick<FileStat, 'realpath'>,
  cacheDirectory: string,
  path: string,
): boolean {
  const folder = `${joinPath(fileStat.realpath(cacheDirectory), PICKED_COPIES_FOLDER)}/`;
  const realPath = fileStat.realpath(path);
  if (!realPath.startsWith(folder)) return false;
  const name = realPath.slice(folder.length);
  return !name.includes('/') && isPickedCopyName(name);
}

/** The file access of the clean-up. Paths are plain absolute paths; each call throws if it fails. */
export interface PickedCopyFiles {
  /** The app's cache directory, a plain absolute path without trailing `/`. */
  readonly cacheDirectory: string;
  /** File facts without following links (ADR-0015); may load the native module on first use. */
  readonly fileStat: FileStat;
  /** The names of the entries directly inside the folder `path`. */
  list(path: string): readonly string[];
  /** Deletes the regular file `path`. */
  removeFile(path: string): void;
}

/**
 * The folder is not what the file dialog writes. `not-a-folder`: it is no folder, or not the folder it
 * names (a link); nothing was deleted. `unknown-entry`: it holds an entry of another name or type,
 * which was left as it is; every copy nobody uses was deleted all the same. Holds no path or name.
 */
export class PickedCopiesUnexpectedError extends Error {
  override readonly name = 'PickedCopiesUnexpectedError';
  readonly code = 'pickedCopiesUnexpected';

  constructor(readonly reason: 'not-a-folder' | 'unknown-entry') {
    super(`the folder of picked files is unexpected: ${reason}`);
  }
}

/** One picked copy, held by the owner that picked it. */
export interface PickedCopy {
  /** A plain absolute path. Never put it into a message, a log or a store. */
  readonly path: string;
  /** Runs `read`, which reads the copy. The copy is not deleted before that has settled. */
  whileReading<T>(read: () => Promise<T>): Promise<T>;
  /**
   * The owner needs the copy no more: deletes it, now or once nobody reads it. Never throws; a copy
   * that could not be deleted is reported and goes with a later sweep. Calling it again does nothing.
   */
  release(): void;
}

/** The copies of one runtime. */
export interface PickedCopies {
  /**
   * Sweeps, runs `pickPath`, which resolves with the path of a new copy or null, takes the copy into
   * the set and sweeps again. Call it only once the start cleanup has ended (`startCleanupEnded`).
   * Rejects only as `pickPath` does.
   */
  pick(pickPath: () => Promise<string | null>): Promise<PickedCopy | null>;
  /**
   * Deletes every copy but those in use, for step 1b of the start cleanup. Does nothing while a pick
   * runs, whose end does it.
   *
   * @throws {PickedCopiesUnexpectedError} see there.
   * @throws whatever the file access throws: on one entry only after all were tried.
   */
  empty(): void;
}

/** What the copies need. */
export interface PickedCopiesDeps {
  /** The file access, asked for by each sweep; may throw. */
  readonly files: () => PickedCopyFiles;
  /** Gets every error of a sweep that has no caller. Its text may hold a path. */
  readonly reportError: ReportError;
}

/** The copies of a runtime that has picked nothing yet. */
export function createPickedCopies(deps: PickedCopiesDeps): PickedCopies {
  const reportError = reportingThatNeverThrows(deps.reportError);
  // Names, not paths: the native path may lead to the same cache folder another way.
  const inUse = new Set<string>();
  let runningPicks = 0;

  const empty = (): void => {
    if (runningPicks > 0) return;
    deleteCopies(deps.files(), (name) => !inUse.has(name));
  };
  const safely = (sweep: () => void): void => {
    try {
      sweep();
    } catch (error) {
      reportError(error);
    }
  };

  const hold = (path: string): PickedCopy => {
    const ownName = nameOf(path);
    let readers = 0;
    let isReleased = false;
    inUse.add(ownName);
    const deleteIfUnused = (): void => {
      if (!isReleased || readers > 0 || !inUse.delete(ownName)) return;
      if (runningPicks === 0) safely(empty);
      else safely(() => deleteCopies(deps.files(), (name) => name === ownName));
    };
    return {
      path,
      whileReading: async (read) => {
        readers += 1;
        try {
          return await read();
        } finally {
          readers -= 1;
          deleteIfUnused();
        }
      },
      release: () => {
        isReleased = true;
        deleteIfUnused();
      },
    };
  };

  return {
    pick: async (pickPath) => {
      safely(empty);
      runningPicks += 1;
      try {
        const path = await pickPath();
        return path === null ? null : hold(path);
      } finally {
        runningPicks -= 1;
        safely(empty);
      }
    },
    empty,
  };
}

/**
 * Deletes each regular file directly in the folder that has a name of the file dialog and that
 * `isUnused` names. The folder itself stays. An error on one entry does not stop the others.
 */
function deleteCopies(files: PickedCopyFiles, isUnused: (name: string) => boolean): void {
  const { cacheDirectory, fileStat } = files;
  const folder = joinPath(cacheDirectory, PICKED_COPIES_FOLDER);
  const entry = fileStat.lstat(folder);
  if (entry === null) return;
  // A link in a parent folder is refused, too.
  const expected = joinPath(fileStat.realpath(cacheDirectory), PICKED_COPIES_FOLDER);
  if (entry.type !== 'directory' || fileStat.realpath(folder) !== expected) {
    throw new PickedCopiesUnexpectedError('not-a-folder');
  }
  let hasUnknown = false;
  const failures: unknown[] = [];
  for (const name of files.list(folder)) {
    const path = joinPath(folder, name);
    try {
      const type = fileStat.lstat(path)?.type;
      if (type === undefined) continue;
      if (type !== 'file' || !isPickedCopyName(name)) hasUnknown = true;
      else if (isUnused(name)) files.removeFile(path);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
  if (hasUnknown) throw new PickedCopiesUnexpectedError('unknown-entry');
}
