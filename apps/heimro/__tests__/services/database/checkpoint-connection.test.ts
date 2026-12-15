import { describe, expect, it } from '@jest/globals';
import type { DeviceId, MigratedDatabase } from '@nordbrise/home-core';

import { checkpointConnection } from '../../../services/database/checkpoint-connection';
import type {
  DatabaseStatus,
  StartedDatabase,
  StartFailureReason,
  SyncDatabase,
} from '../../../services/database/start-database';

const DATABASE = { live: true } as unknown as SyncDatabase;
const DEVICE_ID = '019a0000-0000-7000-8000-0000000000aa' as DeviceId;

const READY: DatabaseStatus = {
  kind: 'ready',
  database: DATABASE as unknown as MigratedDatabase,
  deviceId: DEVICE_ID,
  snapshotPath: null,
};

function failed(reason: StartFailureReason, restartRequired = false): DatabaseStatus {
  return { kind: 'failed', reason, restartRequired, storageFull: false, bytesNeeded: null };
}

function started(status: DatabaseStatus, open = true): StartedDatabase {
  return {
    status,
    connection: open ? { database: DATABASE, close: () => undefined } : null,
    dataFolder: 'ready',
  };
}

describe('checkpointConnection (ADR-0028 §2: open, and its setup ran)', () => {
  it('is null before the first start', () => {
    expect(checkpointConnection(undefined)).toBeNull();
  });

  it('is the live connection of a ready start', () => {
    expect(checkpointConnection(started(READY))).toBe(DATABASE);
  });

  it('is null without an open connection', () => {
    expect(checkpointConnection(started(READY, false))).toBeNull();
    expect(checkpointConnection(started(failed('migration-failed'), false))).toBeNull();
  });

  it.each(['migration-failed', 'snapshot-failed', 'database-newer-than-app'] as const)(
    'is the connection in safe mode after %s, which only fails after the setup ran',
    (reason) => {
      expect(checkpointConnection(started(failed(reason)))).toBe(DATABASE);
    },
  );

  it.each(['connection-setup-failed', 'unexpected', 'data-folder-unexpected'] as const)(
    'is null after %s, where the setup may not have run',
    (reason) => {
      expect(checkpointConnection(started(failed(reason)))).toBeNull();
    },
  );

  it('is null after a failed ROLLBACK, while the connection may still be in a transaction', () => {
    expect(checkpointConnection(started(failed('migration-failed', true)))).toBeNull();
  });
});
