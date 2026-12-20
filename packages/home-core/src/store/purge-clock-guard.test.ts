/**
 * The clock guard of the automatic purge (#338; ADR-0026, point 3, "Clock guard"): the newest
 * stored time, the 14-day boundary and the in-memory skip counter. Synthetic data only.
 */
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import { contactRow, insertRow, moveToTrash, SEEDED_AT } from '../testing/trash-seed';
import {
  CLOCK_GUARD_THRESHOLD_MS,
  clockGuardVerdict,
  createInMemoryPurgeSkipCounter,
  earlierStoredTime,
  readNewestStoredTime,
} from './purge-clock-guard';

const CONTACT_A = '019a8f3c-5e2b-7d41-9c3a-0000000000c1';
const CONTACT_B = '019a8f3c-5e2b-7d41-9c3a-0000000000c2';

describe('readNewestStoredTime', () => {
  let opened: MigratedTestDatabase;

  beforeEach(() => {
    opened = openMigratedDatabase();
  });

  afterEach(() => {
    opened.client.close();
  });

  /** Adds a `change_log` entry at `changedAt`, by hand. */
  function logEntry(changedAt: number): void {
    opened.database.run(
      sql`INSERT INTO change_log (entity, entity_id, op, changed_fields, changed_at, device_id)
          VALUES ('contact', ${CONTACT_A}, 'insert', NULL, ${changedAt}, ${opened.deviceId})`,
    );
  }

  it('is unreadable without any row or change_log entry, with no cause', () => {
    expect(readNewestStoredTime(opened.database)).toEqual({ readable: false, cause: undefined });
  });

  it('takes the largest updated_at of every synced table, trashed rows included', () => {
    const { database: db } = opened;
    insertRow(db, 'contact', contactRow(CONTACT_A));
    insertRow(db, 'contact', contactRow(CONTACT_B));
    moveToTrash(db, 'contact', CONTACT_B, { marker: CONTACT_B, deletedAt: SEEDED_AT + 5 });

    expect(readNewestStoredTime(db)).toEqual({ readable: true, newest: SEEDED_AT + 5 });
  });

  it('takes change_log.changed_at when it is newer, or the only time', () => {
    logEntry(SEEDED_AT + 9);
    expect(readNewestStoredTime(opened.database)).toEqual({
      readable: true,
      newest: SEEDED_AT + 9,
    });

    insertRow(opened.database, 'contact', contactRow(CONTACT_A));
    expect(readNewestStoredTime(opened.database)).toEqual({
      readable: true,
      newest: SEEDED_AT + 9,
    });
  });

  it('is unreadable when the largest value is no safe integer', () => {
    const { database: db } = opened;
    insertRow(db, 'contact', contactRow(CONTACT_A));
    db.run(sql`UPDATE contact SET updated_at = 'damaged' WHERE id = ${CONTACT_A}`);

    expect(readNewestStoredTime(db)).toEqual({ readable: false, cause: undefined });
  });

  it('is unreadable when a read fails, with the driver error as cause', () => {
    opened.client.close();

    const stored = readNewestStoredTime(opened.database);

    expect(stored.readable).toBe(false);
    expect(stored.readable ? undefined : stored.cause).toBeInstanceOf(Error);
  });
});

describe('clockGuardVerdict', () => {
  const NEWEST = SEEDED_AT;
  const stored = { readable: true, newest: NEWEST } as const;

  it('purges at exactly 14 days after the newest stored time', () => {
    expect(clockGuardVerdict(NEWEST + CLOCK_GUARD_THRESHOLD_MS, stored)).toEqual({ purge: true });
  });

  it('skips one millisecond later, for the reason clock', () => {
    expect(clockGuardVerdict(NEWEST + CLOCK_GUARD_THRESHOLD_MS + 1, stored)).toEqual({
      purge: false,
      reason: 'clock',
    });
  });

  it('purges when now lies before the newest stored time (a clock moved back)', () => {
    expect(clockGuardVerdict(NEWEST - CLOCK_GUARD_THRESHOLD_MS * 10, stored)).toEqual({
      purge: true,
    });
  });

  it('skips an unreadable time, for the reason unreadable', () => {
    expect(clockGuardVerdict(NEWEST, { readable: false, cause: undefined })).toEqual({
      purge: false,
      reason: 'unreadable',
    });
  });

  it('uses a threshold of 14 days in ms', () => {
    expect(CLOCK_GUARD_THRESHOLD_MS).toBe(14 * 86_400_000);
  });
});

describe('earlierStoredTime', () => {
  const read = { readable: true, newest: SEEDED_AT } as const;

  it('keeps the value read when no earlier value was given', () => {
    expect(earlierStoredTime(read, undefined)).toBe(read);
  });

  it('takes the smaller of two readable values', () => {
    const before = { readable: true, newest: SEEDED_AT - 1 } as const;
    expect(earlierStoredTime(read, before)).toEqual(before);
    const after = { readable: true, newest: SEEDED_AT + 1 } as const;
    expect(earlierStoredTime(read, after)).toEqual(read);
  });

  it('is unreadable when either value is, keeping that value and its cause', () => {
    const cause = new Error('synthetic');
    const unreadable = { readable: false, cause } as const;
    expect(earlierStoredTime(read, unreadable)).toBe(unreadable);
    expect(earlierStoredTime(unreadable, read)).toBe(unreadable);
    const empty = { readable: false, cause: undefined } as const;
    expect(earlierStoredTime(unreadable, empty)).toBe(unreadable);
  });
});

describe('createInMemoryPurgeSkipCounter', () => {
  it('starts empty and counts each skip with the latest time and reason', () => {
    const counter = createInMemoryPurgeSkipCounter();
    expect(counter.read()).toEqual({ count: 0, lastSkippedAt: null, lastReason: null });

    counter.record('clock', SEEDED_AT);
    counter.record('unreadable', SEEDED_AT + 1);

    expect(counter.read()).toEqual({
      count: 2,
      lastSkippedAt: SEEDED_AT + 1,
      lastReason: 'unreadable',
    });
  });
});
