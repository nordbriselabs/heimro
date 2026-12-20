/**
 * The automatic purge and "Papierkorb leeren" (#338) on `openExpoLikeDatabase`, which keeps
 * statements active as expo-sqlite does (#127): the clock guard's reads, the group listing, the
 * purges and the truncation leave no statement active. Synthetic data only.
 */
import { randomFillSync } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import { runMigrations } from '../migrations/runner';
import type { Clock } from '../sync';
import { openExpoLikeDatabase, type ExpoLikeDatabase } from '../testing/expo-like-database';
import {
  contactRow,
  floorRow,
  insertRow,
  moveToTrash,
  propertyRow,
  roomRow,
  TRASHED_AT,
  wallRow,
} from '../testing/trash-seed';
import { createUuidV7Generator } from '../uuid';
import { ensureDeviceId } from './device-id';
import { createInMemoryPurgeSkipCounter, readNewestStoredTime } from './purge-clock-guard';
import { TRASH_RETENTION_MS } from './trash-groups';
import { emptyTrash, runAutomaticPurge } from './trash-purge';
import type { WriteContext } from './transaction';

const PROPERTY_A = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';
const FLOOR_A = '019a8f3c-5e2b-7d41-9c3a-0000000000a2';
const ROOM_A = '019a8f3c-5e2b-7d41-9c3a-0000000000a3';
const WALL_A = '019a8f3c-5e2b-7d41-9c3a-0000000000a4';
const RECENT_CONTACT = '019a8f3c-5e2b-7d41-9c3a-0000000000c1';
const RUN_AT = TRASHED_AT + TRASH_RETENTION_MS;

/** A clock that moves one second per call from `RUN_AT`. */
function runClock(): Clock {
  let calls = 0;
  return { now: () => new Date(RUN_AT + 1_000 * calls++) };
}

describe('trash purge on the expo-sqlite stand-in', () => {
  let opened: ExpoLikeDatabase;
  let context: WriteContext;

  beforeEach(() => {
    opened = openExpoLikeDatabase(':memory:');
    setUpConnection(opened.db);
    const clock = runClock();
    const database = runMigrations(opened.db, {
      clock,
      copyBeforeMigrating: { kind: 'none' },
    }).database;
    if (database === null) throw new Error('the bundled migrations did not run to the end');
    const deviceId = ensureDeviceId(
      database,
      createUuidV7Generator({ clock, randomValues: (bytes) => randomFillSync(bytes) }),
    );
    context = { db: database, clock: runClock(), deviceId };

    insertRow(database, 'property', propertyRow(PROPERTY_A));
    insertRow(database, 'floor', floorRow(FLOOR_A, PROPERTY_A));
    insertRow(database, 'room', roomRow(ROOM_A, FLOOR_A));
    insertRow(database, 'wall', wallRow(WALL_A, ROOM_A));
    insertRow(database, 'contact', {
      ...contactRow(RECENT_CONTACT),
      updated_at: RUN_AT - 86_400_000,
    });
    // The Room's group sorts first and is blocked by the Wall's until that one is purged.
    moveToTrash(database, 'room', ROOM_A, { marker: ROOM_A });
    moveToTrash(database, 'wall', WALL_A, { marker: WALL_A });
  });

  afterEach(() => {
    opened.close();
  });

  it('runs the automatic purge and the truncation and leaves no statement active', () => {
    const outcome = runAutomaticPurge(context, { skipCounter: createInMemoryPurgeSkipCounter() });

    expect(outcome).toMatchObject({
      kind: 'ran',
      purge: { purgedGroups: 1, walCheckpoint: 'not-wal' },
      changeLogTruncated: true,
    });
    expect(opened.activeStatements()).toBe(0);
    expect(opened.db.all(sql`SELECT id FROM wall`)).toEqual([]);
  });

  it('reads the newest stored time at start on its own and leaves no statement active', () => {
    const atStart = readNewestStoredTime(context.db);

    expect(atStart).toEqual({ readable: true, newest: RUN_AT - 86_400_000 });
    expect(opened.activeStatements()).toBe(0);

    const outcome = runAutomaticPurge(context, {
      skipCounter: createInMemoryPurgeSkipCounter(),
      newestStoredTimeAtStart: atStart,
    });

    expect(outcome.kind).toBe('ran');
    expect(opened.activeStatements()).toBe(0);
  });

  it('empties the trash in two passes and leaves no statement active', async () => {
    const result = await emptyTrash(context);

    expect(result).toMatchObject({
      purgedGroups: 2,
      blocked: [],
      failed: [],
      walCheckpoint: 'not-wal',
    });
    expect(opened.activeStatements()).toBe(0);
    expect(opened.db.all(sql`SELECT id FROM room`)).toEqual([]);
  });
});
