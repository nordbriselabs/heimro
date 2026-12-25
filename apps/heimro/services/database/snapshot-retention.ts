/**
 * The retention of the copies taken before migrating (ADR-0011 point 6, as amended by ADR-0012
 * amendment 3): after a successful migration of the live database the app keeps the newest three
 * copies and deletes older ones, and also any copy older than 180 days except the newest.
 *
 * "Newest" and "age" come from the `<ms>` in the file name, never from the file's modification
 * time, and the reference time is the `<ms>` of the copy just taken. Only names that
 * `parseSnapshotName` accepts are ever deleted: deleting the wrong file cannot be undone.
 */
import { DATA_FAILED_FOLDER } from '../backup/backup-layout';
import { prepareDataFolder, type DatabaseFiles } from './data-folder';
import {
  joinPath,
  nameOf,
  parentOf,
  parseSnapshotName,
  type DatabaseLayout,
  type SnapshotName,
} from './paths';

/** How many copies stay after a migration, the one just taken included. */
export const SNAPSHOTS_KEPT = 3;

/** How much older than the copy just taken another copy may be and still stay: 180 days. */
export const SNAPSHOT_MAX_AGE_MS = 180 * 86_400_000;

/** What the retention needs from the file system: listing `snapshots/` and deleting a file. */
export type SnapshotRetentionFiles = Pick<DatabaseFiles, 'list' | 'remove'>;

interface Candidate extends SnapshotName {
  readonly name: string;
}

/**
 * The names in `names` to delete, given that `newestName` is the copy just taken. Pure.
 *
 * The copy just taken always stays and counts as the newest, whatever its `<ms>` (the clock may
 * have gone backwards). Of the other copies, sorted by `<ms>` descending and ties by name
 * descending, at most two stay, and of those only the ones at most 180 days older than the copy
 * just taken (exactly 180 days stays). A copy dated after the new one has a negative age: it is
 * never too old and counts among the three. Names `parseSnapshotName` rejects are never returned.
 *
 * Returns nothing if `newestName` is no copy name or is missing from `names`: without a known
 * newest copy the retention cannot tell what to keep.
 */
export function snapshotsToDelete(names: readonly string[], newestName: string): readonly string[] {
  const newest = parseSnapshotName(newestName);
  if (newest === null || !names.includes(newestName)) return [];
  const others = names
    .filter((name) => name !== newestName)
    .flatMap((name): Candidate[] => {
      const parsed = parseSnapshotName(name);
      return parsed === null ? [] : [{ ...parsed, name }];
    })
    .sort(newestFirst);
  const isRecentEnough = (candidate: Candidate): boolean =>
    newest.takenAt - candidate.takenAt <= SNAPSHOT_MAX_AGE_MS;
  const kept = new Set(
    others
      .slice(0, SNAPSHOTS_KEPT - 1)
      .filter(isRecentEnough)
      .map((candidate) => candidate.name),
  );
  return others.map((candidate) => candidate.name).filter((name) => !kept.has(name));
}

function newestFirst(a: Candidate, b: Candidate): number {
  if (a.takenAt !== b.takenAt) return b.takenAt - a.takenAt;
  if (a.name === b.name) return 0;
  return a.name < b.name ? 1 : -1;
}

/**
 * Deletes the copies in `snapshotsDirectory` that `snapshotsToDelete` names, with `newestPath` as
 * the copy just taken. Never throws: a failed listing deletes nothing, a failed deletion is
 * reported and the others go on; every error reaches `reportError` as a
 * `SnapshotRemovalFailedError`. Deletes nothing if `newestPath` does not lie directly in
 * `snapshotsDirectory` (reported only if it is malformed).
 *
 * Call it only after a successful migration of the live database that took a copy. For restored
 * data that is after the restore passed (P3), in the handover of its connection
 * (`start-after-restore.ts`). Never for the staged copy, and never to free storage (ADR-0012
 * section 7): the copies are the only way back from a broken migration.
 *
 * ADR-0012 amendment 3 says "an import never deletes one" of the staged copy, which R5 migrates
 * without a copy. That holds: a migration in R12 is one of the live database, pending only if the
 * app was updated after R5. So the same amendment's rule for a live migration applies, and older
 * copies are deleted, but only after P3. If the restore is undone instead, none of them is, and the
 * copy of the backup's data goes (`removeUndoneSnapshot`), so it never displaces one of the user's.
 *
 * One exception (ADR-0057 §5): after the start repair finished a restore without existing data, the
 * copies may be all that is left of the lost data. Then nobody calls this up to and including the first
 * start that ends as `ready` (`snapshot-keeping.ts`, asked by `finishStart`).
 */
export function pruneSnapshots(
  files: SnapshotRetentionFiles,
  snapshotsDirectory: string,
  newestPath: string,
  reportError: (error: unknown) => void,
): void {
  let newestName: string;
  let names: readonly string[];
  try {
    if (parentOf(newestPath) !== snapshotsDirectory) return;
    newestName = nameOf(newestPath);
    names = files.list(snapshotsDirectory);
  } catch (error) {
    reportError(new SnapshotRemovalFailedError(error));
    return;
  }
  for (const name of snapshotsToDelete(names, newestName)) {
    try {
      files.remove(joinPath(snapshotsDirectory, name));
    } catch (error) {
      reportError(new SnapshotRemovalFailedError(error));
    }
  }
}

/**
 * Deletes `path`, the copy R12 took of a backup's data, after that restore was rolled back. Left
 * there, it would count as one of the newest three and could displace a copy of the user's own data
 * (#353). It holds only data of the backup, which the rollback has just removed from the device too.
 *
 * Only for a path the runner of this very run named as its copy, and only after the outcome
 * `undone`. It never looks for copies: one that an earlier run left stays, since nothing tells it
 * from a copy of the user's data. In doubt this one stays too. It is deleted only if
 * - `path` lies directly in `snapshots/` and has the name of a finished copy, and
 * - the old data is in place: `data/home.db` is a file, with no restore marker or
 *   `data.previous/` (`prepareDataFolder`, which creates nothing while `data/` exists), and no
 *   `data.failed/`, which the start tolerates but a finished rollback has deleted.
 *
 * Never throws: an error keeps the copy and reaches `reportError` as a `SnapshotRemovalFailedError`.
 */
export function removeUndoneSnapshot(
  files: DatabaseFiles,
  layout: DatabaseLayout,
  path: string,
  reportError: (error: unknown) => void,
): void {
  try {
    if (parentOf(path) !== layout.snapshotsDirectory) return;
    if (parseSnapshotName(nameOf(path)) === null) return;
    if (files.kind(layout.databasePath) !== 'file') return;
    if (files.kind(joinPath(layout.documentDirectory, DATA_FAILED_FOLDER)) !== 'missing') return;
    if (prepareDataFolder(files, layout) !== 'ready') return;
    files.remove(path);
  } catch (error) {
    reportError(new SnapshotRemovalFailedError(error));
  }
}

/**
 * Listing `snapshots/` or deleting an old copy failed after a successful migration (or the path
 * of the copy just taken was malformed, a wiring error), or the copy of an undone restore could not
 * be deleted. Reported for development logs only; the result of the start or the repair stays the
 * same. `message` is fixed and holds no path; the original error is the `cause`.
 */
export class SnapshotRemovalFailedError extends Error {
  override readonly name = 'SnapshotRemovalFailedError';
  readonly code = 'snapshotRemovalFailed';

  constructor(cause: unknown) {
    super('a copy before migrating could not be deleted', { cause });
  }
}
