import { describe, expect, it } from '@jest/globals';
import type { DeviceId, MigratedDatabase } from '@nordbrise/home-core';

import {
  checkpointConnection,
  setupRanAtStart,
} from '../../../services/database/checkpoint-connection';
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

/**
 * Every reason of a failed start, sorted into "the setup ran" (true) or "may not have run"
 * (false), independently of the source. A `Record`, so a new code fails the type check until it is
 * sorted here; the cases below then pin the source to the same answer.
 */
const SETUP_RAN_BY_REASON = {
  'database-newer-than-app': true,
  'migration-history-mismatch': true,
  'migration-failed': true,
  'snapshot-failed': true,
  'device-id-invalid': true,
  'write-failed': true,
  'rollback-failed': true,
  'connection-setup-failed': false,
  'data-folder-unexpected': false,
  'restore-recovery-failed': false,
  unexpected: false,
  'snapshot-damaged': false,
  'unknown-enum-value': false,
  'invalid-stored-value': false,
  'entity-not-found': false,
  'entity-deleted': false,
  'entity-exists': false,
  'order-mismatch': false,
  'assignment-mismatch': false,
  'read-failed': false,
  'purge-blocked': false,
  'restore-blocked': false,
  'checkpoint-failed': false,
  'restore-number-failed': false,
} satisfies Record<StartFailureReason, boolean>;

const ALL_REASONS = Object.keys(SETUP_RAN_BY_REASON) as StartFailureReason[];
const SETUP_RAN = ALL_REASONS.filter((reason) => SETUP_RAN_BY_REASON[reason]);
const SETUP_MAY_NOT_HAVE_RUN = ALL_REASONS.filter((reason) => !SETUP_RAN_BY_REASON[reason]);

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

  it.each(SETUP_RAN)(
    'is the connection in safe mode after %s, which only fails after the setup ran',
    (reason) => {
      expect(checkpointConnection(started(failed(reason)))).toBe(DATABASE);
    },
  );

  it.each(SETUP_MAY_NOT_HAVE_RUN)(
    'is null after %s, where the setup may not have run',
    (reason) => {
      expect(checkpointConnection(started(failed(reason)))).toBeNull();
    },
  );

  it('fails closed for a reason outside the type, even a prototype key', () => {
    for (const reason of ['some-future-code', 'toString', '__proto__']) {
      const status = failed(reason as StartFailureReason);
      expect(checkpointConnection(started(status))).toBeNull();
    }
  });

  it('is null after a failed ROLLBACK, while the connection may still be in a transaction', () => {
    expect(checkpointConnection(started(failed('migration-failed', true)))).toBeNull();
  });
});

describe('setupRanAtStart', () => {
  it('is true for a ready start, and for a failed one only if the setup surely ran', () => {
    expect(setupRanAtStart(READY)).toBe(true);
    expect(ALL_REASONS.filter((reason) => setupRanAtStart(failed(reason, true)))).toEqual(
      SETUP_RAN,
    );
  });
});
