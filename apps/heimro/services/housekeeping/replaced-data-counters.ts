/**
 * What becomes of the session's counters when a restore put other data in the place of the app's
 * (#365). They live in memory for the session (ADR-0026 §4 "Counters"), so without this the screens and
 * the support data would speak of data that was replaced:
 *
 * - `sessionKeptPurgedFiles` is reset, with the note not shown yet: the files it counts were moved away
 *   with the old `data/`, so "N Dateien bleiben vorerst auf dem Gerät" says nothing about the new data.
 *   That does not mean they are deleted: they can stay in `data.damaged-<ms>/` until the user deletes
 *   that folder.
 * - `sessionWalCheckpointMisses` is reset: a miss means that the log of this database may still hold
 *   purged rows. That log went with the old `data/`, but the support data would write the miss next to
 *   the new database and its log.
 * - `sessionPurgeSkips` (`expo-start-housekeeping.ts`) is kept: it counts that the round of this session
 *   did not purge, and the round runs once per runtime, so never again over the new data. Nothing reads
 *   it today; whoever puts it into the support data (#241) decides again.
 *
 * After a restore that was undone every counter stays: the data are the same.
 */
import { sessionKeptPurgedFiles } from './kept-purged-files';
import { sessionWalCheckpointMisses } from './wal-checkpoint-misses';

/**
 * Resets the counters that speak of the replaced data. Call it once the restored data is final, or if
 * a repair may have finished the restore, and before the screens get their new data access: a screen built anew takes the pending note at once.
 * Under the data lock, or before anything else can use the database. Never throws.
 */
export function resetCountersOfReplacedData(): void {
  sessionKeptPurgedFiles.reset();
  sessionWalCheckpointMisses.reset();
}
