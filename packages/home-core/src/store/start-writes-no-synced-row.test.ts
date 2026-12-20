import { randomFillSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import type { MigratedDatabase } from '../database/types';
import { runMigrations } from '../migrations/runner';
import type { Clock } from '../sync';
import { openInMemoryDatabase, type InMemoryDatabase } from '../testing/in-memory-database';
import { loggedChanges, storedState } from '../testing/trash-seed';
import { fillVersionThree } from '../testing/upgrade-fixtures';
import { createUuidV7Generator } from '../uuid';
import { ensureDeviceId } from './device-id';
import { readNewestStoredTime } from './purge-clock-guard';

// The clock guard of the automatic purge (ADR-0026 §3) reads the newest stored time on the device.
// "The housekeeping round and the start-up write no synced row and no `change_log` entry before the
// purge has read the newest stored time": a start under a clock jumped far forward that wrote one
// would lift the guard, and the round after it (#192) would purge the whole trash at once. The app's
// database start (`apps/heimro/services/database/start-database.ts`) runs exactly these steps on
// `home.db`: `setUpConnection`, `runMigrations`, `ensureDeviceId`. Synthetic data only.

const SEEDED_AT = Date.parse('2026-12-06T10:00:00.000Z');
/** A clock jumped far forward: three years after every stored time. */
const JUMPED_AHEAD = SEEDED_AT + 3 * 365 * 86_400_000;
const seedClock: Clock = { now: () => new Date(SEEDED_AT) };
const jumpedClock: Clock = { now: () => new Date(JUMPED_AHEAD) };

const newId = createUuidV7Generator({
  clock: jumpedClock,
  randomValues: (bytes) => randomFillSync(bytes),
});

/** The app's database start on `db`, under `clock`. */
function startDatabase(db: InMemoryDatabase, clock: Clock): MigratedDatabase {
  setUpConnection(db);
  const { database } = runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' } });
  if (database === null) throw new Error('the bundled migrations did not run to the end');
  ensureDeviceId(database, newId);
  return database;
}

let db: InMemoryDatabase;

beforeEach(() => {
  db = openInMemoryDatabase();
  runMigrations(db, { clock: seedClock, copyBeforeMigrating: { kind: 'none' }, targetVersion: 3 });
  fillVersionThree(db.$client);
});

afterEach(() => {
  db.$client.close();
});

describe('the database start before the housekeeping round (ADR-0026 §3)', () => {
  it('migrates a filled database under a clock jumped ahead without moving the newest stored time', () => {
    const before = readNewestStoredTime(db as unknown as MigratedDatabase);
    const changesBefore = loggedChanges(db);
    expect(before.readable).toBe(true);

    const database = startDatabase(db, jumpedClock);

    expect(readNewestStoredTime(database)).toEqual(before);
    expect(loggedChanges(db)).toEqual(changesBefore);
  });

  it('writes no synced row and no change_log entry on a start with nothing to migrate', () => {
    startDatabase(db, seedClock);
    const before = storedState(db);

    const database = startDatabase(db, jumpedClock);

    expect(storedState(db)).toEqual(before);
    expect(readNewestStoredTime(database)).toMatchObject({ readable: true });
  });
});
