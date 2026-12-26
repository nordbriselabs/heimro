/**
 * A held start without a database for Jest, for code that reads only its reason and what it
 * tolerates. Outside `__tests__/`, because Jest runs every file there as a test file. Import it from
 * tests only.
 *
 * For a start that could not check the data folder (`dataFolder: null`), use the app's own
 * `UNEXPECTED_START` (`retry-database-start.ts`).
 */
import type { StartedDatabase, StartFailureReason } from '../services/database/start-database';

/**
 * A start that failed with `reason`, without a connection, next to `toleratedMarkers`. Its data
 * folder passed the check, except with `data-folder-unexpected`.
 */
export function failedStart(
  reason: StartFailureReason,
  toleratedMarkers: readonly string[] = [],
): StartedDatabase {
  return {
    status: {
      kind: 'failed',
      reason,
      restartRequired: false,
      storageFull: false,
      bytesNeeded: null,
    },
    connection: null,
    dataFolder: reason === 'data-folder-unexpected' ? 'unexpected' : 'ready',
    ...(toleratedMarkers.length === 0 ? {} : { toleratedMarkers }),
  };
}
