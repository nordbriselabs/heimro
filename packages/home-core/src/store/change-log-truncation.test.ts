/**
 * `truncateChangeLog` (#308) on `openExpoLikeDatabase`, which keeps statements active as
 * expo-sqlite does (#127): entries older than 90 days go, younger ones and every data row stay,
 * and a failure leaves the log as it was.
 */
import { randomFillSync } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import type { MigratedDatabase } from '../database/types';
import { runMigrations } from '../migrations/runner';
import { createFloorRepository } from '../repositories/floor-repository';
import { createPropertyRepository } from '../repositories/property-repository';
import { changeLog } from '../schema/change-log';
import { TIMESTAMP_LIMIT } from '../schema/timestamp-columns';
import type { Clock } from '../sync';
import { openExpoLikeDatabase, type ExpoLikeDatabase } from '../testing/expo-like-database';
import {
  databaseErrorOf,
  errorOf,
  steppingClock,
  TEST_START,
  trashRow,
  valueOf,
} from '../testing/repository-test-kit';
import { createUuidV7Generator } from '../uuid';
import { CHANGE_LOG_RETENTION_MS, truncateChangeLog } from './change-log-truncation';
import { ensureDeviceId, type DeviceId } from './device-id';
import { InvalidWriteDeviceIdError, InvalidWriteTimeError, type WriteContext } from './transaction';

// Synthetic data only.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const ENTRY_ENTITY_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000e1';

/** The time of the truncation in most tests: 100 days after the synthetic start. */
const NOW = TEST_START + 100 * 86_400_000;
const CUTOFF = NOW - CHANGE_LOG_RETENTION_MS;

/** Message of the trigger that fails the DELETE. */
const DELETE_FAILURE_MESSAGE = 'synthetic change_log delete failure';

/** A clock that returns `time` and counts its readings. */
function fixedClock(time: number): Clock & { readonly readings: () => number } {
  let readings = 0;
  return {
    readings: () => readings,
    now: () => {
      readings += 1;
      return new Date(time);
    },
  };
}

describe('truncateChangeLog on expo-sqlite (#308)', () => {
  let opened: ExpoLikeDatabase;
  let database: MigratedDatabase;
  let deviceId: DeviceId;

  /** A write context for `truncateChangeLog` whose clock reads `clock`. */
  const contextAt = (clock: Clock): WriteContext => ({ db: database, clock, deviceId });

  /** Inserts one synthetic `change_log` entry per time, in the given order, as raw rows. */
  const insertEntries = (...changedAt: readonly number[]): void => {
    for (const time of changedAt) {
      database
        .insert(changeLog)
        .values({
          entity: 'property',
          entityId: ENTRY_ENTITY_ID,
          op: 'update',
          changedFields: '["name"]',
          changedAt: time,
          deviceId,
        })
        .run();
    }
  };

  /** Every `change_log` entry, in id order. */
  const entries = () => database.select().from(changeLog).orderBy(changeLog.id).all();

  /** The `changed_at` of every entry, in id order. */
  const changedAtValues = () => entries().map(({ changedAt }) => changedAt);

  beforeEach(() => {
    opened = openExpoLikeDatabase(':memory:');
    setUpConnection(opened.db);
    const setupClock = steppingClock();
    const migrated = runMigrations(opened.db, {
      clock: setupClock,
      copyBeforeMigrating: { kind: 'none' },
    }).database;
    if (migrated === null) throw new Error('the bundled migrations did not run to the end');
    database = migrated;
    deviceId = ensureDeviceId(
      database,
      createUuidV7Generator({ clock: setupClock, randomValues: (bytes) => randomFillSync(bytes) }),
    );
  });

  afterEach(() => {
    opened.close();
  });

  it('keeps 90 days and its last ms: older entries go, exactly 90 days and younger stay', () => {
    insertEntries(CUTOFF - 1, CUTOFF, CUTOFF + 1, 0, NOW, CUTOFF - 86_400_000, NOW + 86_400_000);

    truncateChangeLog(contextAt(fixedClock(NOW)));

    expect(changedAtValues()).toEqual([CUTOFF, CUTOFF + 1, NOW, NOW + 86_400_000]);
    expect(opened.activeStatements()).toBe(0);
  });

  it('leaves the remaining entries exactly as they were', () => {
    insertEntries(CUTOFF - 1, CUTOFF);
    const kept = entries()[1];

    truncateChangeLog(contextAt(fixedClock(NOW)));

    expect(entries()).toEqual([kept]);
  });

  it('empties a log whose entries are all older than 90 days, and writes no entry itself', () => {
    insertEntries(TEST_START, TEST_START + 1);

    truncateChangeLog(contextAt(fixedClock(NOW)));

    expect(entries()).toEqual([]);
  });

  it('runs on an empty log without error', () => {
    truncateChangeLog(contextAt(fixedClock(NOW)));

    expect(entries()).toEqual([]);
    expect(opened.activeStatements()).toBe(0);
  });

  it('deletes nothing in the first 90 days after 1970, where the cutoff is negative', () => {
    insertEntries(0, 1);

    truncateChangeLog(contextAt(fixedClock(1_000)));

    expect(changedAtValues()).toEqual([0, 1]);
  });

  it('reads the clock exactly once', () => {
    const clock = fixedClock(NOW);

    truncateChangeLog(contextAt(clock));

    expect(clock.readings()).toBe(1);
  });

  it('leaves every data row untouched, active and trashed, while their entries go', () => {
    const writeClock = steppingClock();
    const writeContext = contextAt(writeClock);
    valueOf(createPropertyRepository(writeContext).create(PROPERTY_ID, { name: 'Haus am See' }));
    const floors = createFloorRepository(writeContext);
    valueOf(floors.create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'Erdgeschoss' }));
    trashRow(writeContext, 'floor', FLOOR_ID);
    const dataRows = () => ({
      property: database.all(sql`SELECT * FROM property ORDER BY id`),
      floor: database.all(sql`SELECT * FROM floor ORDER BY id`),
      deviceLocal: database.all(sql`SELECT * FROM device_local ORDER BY key`),
    });
    const before = dataRows();
    expect(before.property).toHaveLength(1);
    expect(before.floor).toHaveLength(1);
    expect(entries()).toHaveLength(3);

    truncateChangeLog(contextAt(fixedClock(NOW)));

    expect(entries()).toEqual([]);
    expect(dataRows()).toEqual(before);
  });

  it('leaves the log unchanged and throws write-failed when the DELETE fails', () => {
    insertEntries(CUTOFF - 2, CUTOFF - 1, CUTOFF);
    const before = entries();
    // Fails the DELETE at its second row, after the first one is gone within the statement.
    database.run(
      sql.raw(`CREATE TEMP TRIGGER fail_change_log_delete BEFORE DELETE ON change_log
        WHEN OLD.changed_at = ${CUTOFF - 1}
        BEGIN SELECT RAISE(ABORT, '${DELETE_FAILURE_MESSAGE}'); END`),
    );

    const error = databaseErrorOf(() => truncateChangeLog(contextAt(fixedClock(NOW))));

    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'statement',
      reason: 'error',
      entity: 'change_log',
    });
    expect(String(error.cause)).toContain(DELETE_FAILURE_MESSAGE);
    expect(entries()).toEqual(before);
    expect(opened.activeStatements()).toBe(0);

    // The transaction was rolled back: once the trigger is gone, the next run deletes as usual.
    database.run(sql`DROP TRIGGER fail_change_log_delete`);
    truncateChangeLog(contextAt(fixedClock(NOW)));
    expect(changedAtValues()).toEqual([CUTOFF]);
  });

  it('leaves the log unchanged and throws write-failed at begin inside another transaction', () => {
    insertEntries(CUTOFF - 1, CUTOFF);
    const before = entries();
    database.run(sql`BEGIN`);

    const error = databaseErrorOf(() => truncateChangeLog(contextAt(fixedClock(NOW))));

    database.run(sql`ROLLBACK`);
    expect(error.detail).toMatchObject({ code: 'write-failed', step: 'begin', entity: null });
    expect(entries()).toEqual(before);
  });

  it.each([
    ['an invalid Date', Number.NaN],
    ['a time before 1970', -1],
    ['a time after TIMESTAMP_LIMIT', TIMESTAMP_LIMIT + 1],
  ])('refuses %s before BEGIN and deletes nothing', (_name, time) => {
    insertEntries(TEST_START, CUTOFF);
    const before = entries();
    const clock: Clock = { now: () => ({ getTime: () => time }) as Date };

    const error = errorOf(() => truncateChangeLog(contextAt(clock)), InvalidWriteTimeError);

    expect(Object.is(error.timestamp, time)).toBe(true);
    expect(entries()).toEqual(before);
  });

  it('refuses a device ID that is no lowercase UUID v7 and deletes nothing', () => {
    insertEntries(TEST_START);
    const context = { ...contextAt(fixedClock(NOW)), deviceId: 'not-a-device-id' as DeviceId };

    errorOf(() => truncateChangeLog(context), InvalidWriteDeviceIdError);

    expect(changedAtValues()).toEqual([TEST_START]);
  });
});
