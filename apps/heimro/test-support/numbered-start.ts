/**
 * A database header and a held start that carry the number of a restore (ADR-0055 §1), for tests of the
 * copies from before a restore. Outside `__tests__/`, because Jest runs every file there as a test file.
 * Import it from tests only.
 */
import type { DeviceId, MigratedDatabase } from '@nordbrise/home-core';

import type { StartedDatabase } from '../services/database/start-database';
import { craftDatabase, HEADER_OFFSETS } from './crafted-backup';
import { failedStart } from './failed-start';

/** A database header with `number` in its two fields; 0 is "no number". */
export function headerWith(number: number): Uint8Array {
  return craftDatabase(100, {
    [HEADER_OFFSETS.applicationId]: Math.floor(number / 2 ** 32),
    [HEADER_OFFSETS.userVersion]: number % 2 ** 32,
  });
}

/** A start whose open database answers the two header pragmas with `number`. */
export function startWith(
  number: number,
  kind: 'ready' | 'safe-mode' = 'ready',
  toleratedMarkers: readonly string[] = [],
): StartedDatabase {
  const database = {
    all: () => [{ application_id: Math.floor(number / 2 ** 32), user_version: number | 0 }],
  } as unknown as MigratedDatabase;
  const connection = { database, close: () => undefined };
  if (kind === 'safe-mode') return { ...failedStart('migration-failed'), connection };
  return {
    status: { kind, database, deviceId: 'synthetic' as DeviceId, snapshotPath: null },
    connection,
    dataFolder: 'ready',
    toleratedMarkers,
  };
}
