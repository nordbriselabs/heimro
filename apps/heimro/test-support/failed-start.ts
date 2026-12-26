/**
 * A held start without a database for Jest, for code that reads only its reason and what it
 * tolerates. Outside `__tests__/`, because Jest runs every file there as a test file. Import it from
 * tests only.
 */
import type { StartedDatabase, StartFailureReason } from '../services/database/start-database';

/** A start that failed with `reason`, without a connection, next to `toleratedMarkers`. */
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
    dataFolder: 'ready',
    ...(toleratedMarkers.length === 0 ? {} : { toleratedMarkers }),
  };
}
