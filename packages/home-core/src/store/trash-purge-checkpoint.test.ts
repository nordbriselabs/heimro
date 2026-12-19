/**
 * The WAL checkpoint after a purge run (ADR-0028 §2 "After a purge", #113): `runAutomaticPurge`,
 * `emptyTrash` and `purgeTrashGroup` (#165) call `checkpointWal` once after the run's last
 * `COMMIT` when at least one group was purged, catch its throw, and report the outcome in
 * `walCheckpoint`. On a real database file through better-sqlite3, since an in-memory database
 * has no write-ahead log. Synthetic data only.
 */
import { randomFillSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MigratedDatabase } from '../database/types';
import { checkpointWal } from '../database/wal-checkpoint';
import { runMigrations } from '../migrations/runner';
import type { Clock } from '../sync';
import { failingWhen, sqliteDriverError } from '../testing/failing-database';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import {
  contactRow,
  floorRow,
  insertRow,
  loggedChanges,
  moveToTrash,
  photoRow,
  propertyRow,
  roomRow,
  setColumn,
  storedRow,
  storedState,
  TRASHED_AT,
  wallRow,
} from '../testing/trash-seed';
import { createUuidV7Generator } from '../uuid';
import { ensureDeviceId } from './device-id';
import { createInMemoryPurgeSkipCounter } from './purge-clock-guard';
import { describeTrashGroup } from './trash-group-summary';
import { TRASH_RETENTION_MS } from './trash-groups';
import { databaseErrorOf } from '../testing/repository-test-kit';
import {
  emptyTrash,
  purgeTrashGroup,
  runAutomaticPurge,
  type TrashPurgeResult,
} from './trash-purge';
import type { WriteContext } from './transaction';

const id = (suffix: string): string => `019a8f3c-5e2b-7d41-9c3a-${suffix.padStart(12, '0')}`;
const PROPERTY_A = id('a1');
const FLOOR_A = id('a2');
const ROOM_A = id('a3');
const WALL_A = id('a4');
const PHOTO_A = id('a5');
const PHOTO_B = id('b5');
const RECENT_CONTACT = id('c1');
const TRASHED_CONTACT = id('c2');

const DAY_MS = 86_400_000;
const RUN_AT = TRASHED_AT + TRASH_RETENTION_MS;

/** Synthetic markers, unlikely to occur in SQLite's own bytes. */
const SHORT_MARKER = 'synthetic-purge-marker-short-4b2d';
const LARGE_MARKER = 'synthetic-purge-marker-large-8e6f';
/** Larger than a page (4096 bytes), so the value spills into overflow pages. */
const LARGE_VALUE = LARGE_MARKER + 'x'.repeat(12 * 1024) + LARGE_MARKER;

const clockFrom = (start: number): Clock => {
  let calls = 0;
  return { now: () => new Date(start + 1_000 * calls++) };
};

/** How often `marker` occurs in the bytes of the file at `filePath`. */
function occurrences(filePath: string, marker: string): number {
  const bytes = readFileSync(filePath);
  const needle = Buffer.from(marker, 'utf8');
  let count = 0;
  for (let at = bytes.indexOf(needle); at !== -1; at = bytes.indexOf(needle, at + 1)) count += 1;
  return count;
}

describe('WAL checkpoint after a purge run', () => {
  let dir: string;
  let path: string;
  let file: TestDatabase;
  let database: MigratedDatabase;
  let context: WriteContext;
  /** Every statement text the connection prepared, in order. */
  let statements: string[];
  const extraConnections: Database.Database[] = [];

  const walBytes = (): number => statSync(`${path}-wal`).size;
  const checkpoints = (): number =>
    statements.filter((text) => text.includes('wal_checkpoint')).length;
  const isCommit = (text: string): boolean => /^COMMIT/i.test(text);
  /** The index of the last `COMMIT` prepared, or -1. */
  const lastCommit = (): number => statements.map(isCommit).lastIndexOf(true);
  const exists = (table: 'room' | 'wall' | 'photo' | 'contact', rowId: string): boolean =>
    storedRow(database, table, rowId) !== undefined;

  /** Makes every `DELETE` of the photo `photoId` fail inside SQLite, so its group rolls back. */
  function failDeleteOf(photoId: string): void {
    file.$client.exec(
      `CREATE TEMP TRIGGER fail_photo_delete BEFORE DELETE ON main.photo
       WHEN OLD.id = '${photoId}' BEGIN SELECT RAISE(ABORT, 'synthetic delete failure'); END`,
    );
  }

  /** `context` whose checkpoint pragma throws `error` before it reaches SQLite. */
  const failingCheckpoint = (error: unknown): WriteContext => ({
    ...context,
    db: failingWhen(database, { matches: (text) => text.includes('wal_checkpoint'), error }),
  });

  /** A second connection that holds a read, so the checkpoint is `blocked`. */
  function holdRead(): Database.Database {
    const reader = new Database(path);
    extraConnections.push(reader);
    reader.exec('BEGIN');
    reader.prepare('SELECT count(*) FROM photo').get();
    return reader;
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'purge-checkpoint-'));
    path = join(dir, 'home.db');
    file = openFileDatabase(path, (client) => {
      client.pragma('busy_timeout = 0');
    });
    const clock = clockFrom(RUN_AT);
    const migrated = runMigrations(file, { clock, copyBeforeMigrating: { kind: 'none' } }).database;
    if (migrated === null) throw new Error('the bundled migrations did not run to the end');
    database = migrated;
    const deviceId = ensureDeviceId(
      database,
      createUuidV7Generator({ clock, randomValues: (bytes) => randomFillSync(bytes) }),
    );
    context = { db: database, clock: clockFrom(RUN_AT), deviceId };

    insertRow(database, 'property', propertyRow(PROPERTY_A));
    insertRow(database, 'floor', floorRow(FLOOR_A, PROPERTY_A));
    insertRow(database, 'room', roomRow(ROOM_A, FLOOR_A));
    insertRow(database, 'wall', wallRow(WALL_A, ROOM_A));
    insertRow(database, 'photo', photoRow(PHOTO_A, { propertyId: PROPERTY_A }));
    insertRow(database, 'photo', photoRow(PHOTO_B, { propertyId: PROPERTY_A }));
    // The newest stored time, a day before the run: the clock guard lets the purge run.
    insertRow(database, 'contact', { ...contactRow(RECENT_CONTACT), updated_at: RUN_AT - DAY_MS });

    statements = [];
    const prepare = file.$client.prepare.bind(file.$client);
    file.$client.prepare = ((source: string) => {
      statements.push(source);
      return prepare(source);
    }) as typeof file.$client.prepare;
  });

  afterEach(() => {
    for (const connection of extraConnections.splice(0)) connection.close();
    if (file.$client.open) file.$client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('runAutomaticPurge', () => {
    /** The run's purge result; fails the test if the clock guard skipped it. */
    function purgeOf(purgeContext: WriteContext = context): TrashPurgeResult {
      const outcome = runAutomaticPurge(purgeContext, {
        skipCounter: createInMemoryPurgeSkipCounter(),
      });
      if (outcome.kind !== 'ran') throw new Error('the clock guard skipped the run');
      return outcome.purge;
    }

    it('checkpoints once after the last COMMIT, truncation included, and empties the log', () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });
      moveToTrash(database, 'photo', PHOTO_B, { marker: PHOTO_B });

      const purge = purgeOf();

      expect(purge).toEqual({
        purgedGroups: 2,
        purgedRows: 2,
        filePaths: [`photo/${PHOTO_A}.jpg`, `photo/${PHOTO_B}.jpg`],
        blocked: [],
        failed: [],
        stopped: false,
        walCheckpoint: 'truncated',
      });
      expect(walBytes()).toBe(0);
      expect(checkpoints()).toBe(1);
      const checkpoint = statements.findIndex((text) => text.includes('wal_checkpoint'));
      // The truncation commits after the purges; the checkpoint follows every COMMIT.
      expect(statements.filter(isCommit).length).toBeGreaterThanOrEqual(3);
      expect(checkpoint).toBeGreaterThan(lastCommit());
    });

    it('leaves no byte of a purged short or overflowing value in home.db or -wal', () => {
      insertRow(database, 'contact', {
        ...contactRow(TRASHED_CONTACT),
        name: SHORT_MARKER,
        note: LARGE_VALUE,
      });
      // Into home.db first, as on a device where the row was written long before its purge.
      expect(checkpointWal(database)).toBe('truncated');
      expect(occurrences(path, SHORT_MARKER)).toBeGreaterThan(0);
      expect(occurrences(path, LARGE_MARKER)).toBeGreaterThan(0);
      moveToTrash(database, 'contact', TRASHED_CONTACT, { marker: TRASHED_CONTACT });

      expect(purgeOf()).toMatchObject({ purgedGroups: 1, walCheckpoint: 'truncated' });

      expect(exists('contact', TRASHED_CONTACT)).toBe(false);
      for (const marker of [SHORT_MARKER, LARGE_MARKER]) {
        expect(occurrences(path, marker)).toBe(0);
        expect(occurrences(`${path}-wal`, marker)).toBe(0);
      }
    });

    it('reports blocked while a second connection reads; the purge stays committed', () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });
      holdRead();

      const purge = purgeOf();

      expect(purge).toMatchObject({ purgedGroups: 1, walCheckpoint: 'blocked' });
      expect(purge.filePaths).toEqual([`photo/${PHOTO_A}.jpg`]);
      expect(walBytes()).toBeGreaterThan(0);
      expect(exists('photo', PHOTO_A)).toBe(false);
    });

    it('reports failed when the checkpoint throws, without a rollback or a throw', () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });

      const outcome = runAutomaticPurge(failingCheckpoint(sqliteDriverError('SQLITE_IOERR')), {
        skipCounter: createInMemoryPurgeSkipCounter(),
      });

      expect(outcome).toEqual({
        kind: 'ran',
        purge: {
          purgedGroups: 1,
          purgedRows: 1,
          filePaths: [`photo/${PHOTO_A}.jpg`],
          blocked: [],
          failed: [],
          stopped: false,
          walCheckpoint: 'failed',
        },
        changeLogTruncated: true,
        truncationError: null,
      });
      expect(exists('photo', PHOTO_A)).toBe(false);
      expect(loggedChanges(database).map((change) => change.entity_id)).toEqual([PHOTO_A]);
    });

    it('reports failed for a throw that is no DatabaseError too', () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });

      const purge = purgeOf(failingCheckpoint(new TypeError('synthetic')));

      expect(purge).toMatchObject({ purgedGroups: 1, walCheckpoint: 'failed' });
    });

    it('reports skipped and runs no checkpoint when no group was due', () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A, deletedAt: RUN_AT - DAY_MS });

      expect(purgeOf()).toMatchObject({ purgedGroups: 0, walCheckpoint: 'skipped' });
      expect(checkpoints()).toBe(0);
      expect(exists('photo', PHOTO_A)).toBe(true);
    });

    it('reports skipped when every due group was blocked or failed', () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });
      failDeleteOf(PHOTO_A);

      const purge = purgeOf();

      expect(purge).toMatchObject({ purgedGroups: 0, walCheckpoint: 'skipped' });
      expect(purge.failed).toHaveLength(1);
      expect(checkpoints()).toBe(0);
    });

    it('checkpoints when one group failed and another committed', () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });
      moveToTrash(database, 'photo', PHOTO_B, { marker: PHOTO_B });
      failDeleteOf(PHOTO_A);

      expect(purgeOf()).toMatchObject({ purgedGroups: 1, walCheckpoint: 'truncated' });
      expect(walBytes()).toBe(0);
    });

    it('still tries the checkpoint after a rollback-failed, and reports its throw as failed', () => {
      // PHOTO_A sorts first and commits; PHOTO_B fails and its ROLLBACK fails too.
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });
      moveToTrash(database, 'photo', PHOTO_B, { marker: PHOTO_B });
      failDeleteOf(PHOTO_B);
      const failingRollback = {
        ...context,
        db: failingWhen(database, {
          matches: (text) => text === 'ROLLBACK',
          error: sqliteDriverError('SQLITE_IOERR'),
        }),
      };

      const purge = purgeOf(failingRollback);

      expect(purge).toMatchObject({ purgedGroups: 1, stopped: true, walCheckpoint: 'failed' });
      expect(checkpoints()).toBe(1);
    });
  });

  describe('emptyTrash', () => {
    it('checkpoints exactly once over several groups and passes, after the last COMMIT', async () => {
      // The Room's group sorts first and is blocked by the Wall's until that one is purged.
      moveToTrash(database, 'room', ROOM_A, { marker: ROOM_A });
      moveToTrash(database, 'wall', WALL_A, { marker: WALL_A });
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });
      let checkpointsDuringRun = -1;

      const result = await emptyTrash(context, {
        onProgress: () => {
          checkpointsDuringRun = Math.max(checkpointsDuringRun, checkpoints());
        },
      });

      expect(result).toEqual({
        purgedGroups: 3,
        purgedRows: 3,
        filePaths: [`photo/${PHOTO_A}.jpg`],
        blocked: [],
        failed: [],
        stopped: false,
        walCheckpoint: 'truncated',
      });
      expect(checkpointsDuringRun).toBe(0);
      expect(checkpoints()).toBe(1);
      const checkpoint = statements.findIndex((text) => text.includes('wal_checkpoint'));
      expect(statements.filter(isCommit).length).toBeGreaterThanOrEqual(3);
      expect(checkpoint).toBeGreaterThan(lastCommit());
      expect(walBytes()).toBe(0);
    });

    it('reports skipped for an empty trash', async () => {
      await expect(emptyTrash(context)).resolves.toMatchObject({
        purgedGroups: 0,
        walCheckpoint: 'skipped',
      });
      expect(checkpoints()).toBe(0);
    });

    it('reports skipped when only a blocked group is left, and blocked stays reported', async () => {
      // A cascade bug: the Room is trashed, its Wall is still active.
      moveToTrash(database, 'room', ROOM_A, { marker: ROOM_A });

      const result = await emptyTrash(context);

      expect(result).toMatchObject({ purgedGroups: 0, walCheckpoint: 'skipped' });
      expect(result.blocked).toHaveLength(1);
      expect(checkpoints()).toBe(0);
    });

    it('reports blocked while a second connection reads', async () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });
      holdRead();

      await expect(emptyTrash(context)).resolves.toMatchObject({
        purgedGroups: 1,
        walCheckpoint: 'blocked',
      });
      expect(exists('photo', PHOTO_A)).toBe(false);
    });

    it('reports failed when the checkpoint throws; the result is otherwise unchanged', async () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });

      const result = await emptyTrash(failingCheckpoint(sqliteDriverError('SQLITE_IOERR')));

      expect(result).toEqual({
        purgedGroups: 1,
        purgedRows: 1,
        filePaths: [`photo/${PHOTO_A}.jpg`],
        blocked: [],
        failed: [],
        stopped: false,
        walCheckpoint: 'failed',
      });
      expect(exists('photo', PHOTO_A)).toBe(false);
    });

    it('checkpoints before it rethrows what the progress callback throws', async () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });
      moveToTrash(database, 'photo', PHOTO_B, { marker: PHOTO_B });
      const stop = new Error('synthetic progress failure');

      await expect(
        emptyTrash(context, {
          onProgress: () => {
            throw stop;
          },
        }),
      ).rejects.toBe(stop);

      expect(exists('photo', PHOTO_A)).toBe(false);
      expect(checkpoints()).toBe(1);
      expect(walBytes()).toBe(0);
    });

    it('rethrows the progress error, not a throw of the checkpoint after it', async () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });
      const stop = new Error('synthetic progress failure');

      await expect(
        emptyTrash(failingCheckpoint(sqliteDriverError('SQLITE_IOERR')), {
          onProgress: () => {
            throw stop;
          },
        }),
      ).rejects.toBe(stop);
    });

    it('runs no checkpoint when the progress callback throws before any group was purged', async () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });
      failDeleteOf(PHOTO_A);
      const stop = new Error('synthetic progress failure');

      await expect(
        emptyTrash(context, {
          onProgress: () => {
            throw stop;
          },
        }),
      ).rejects.toBe(stop);
      expect(checkpoints()).toBe(0);
    });
  });

  // "Endgültig löschen" of one group (#165): the purge, then one checkpoint after its COMMIT.
  describe('purgeTrashGroup', () => {
    it('purges exactly the group and checkpoints once after its COMMIT', () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });
      moveToTrash(database, 'photo', PHOTO_B, { marker: PHOTO_B });

      const result = purgeTrashGroup(context, { entity: 'photo', id: PHOTO_A });

      expect(result).toEqual({
        purgedRows: 1,
        clearedRows: 0,
        filePaths: [`photo/${PHOTO_A}.jpg`],
        walCheckpoint: 'truncated',
      });
      expect(exists('photo', PHOTO_A)).toBe(false);
      expect(exists('photo', PHOTO_B)).toBe(true);
      expect(checkpoints()).toBe(1);
      const checkpoint = statements.findIndex((text) => text.includes('wal_checkpoint'));
      expect(checkpoint).toBeGreaterThan(lastCommit());
      expect(walBytes()).toBe(0);
    });

    it('purges a group that is not due yet: no due check and no clock guard', () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A, deletedAt: RUN_AT - DAY_MS });

      expect(purgeTrashGroup(context, { entity: 'photo', id: PHOTO_A })).toMatchObject({
        purgedRows: 1,
      });
      expect(exists('photo', PHOTO_A)).toBe(false);
    });

    it('throws purge-blocked, writes nothing and runs no checkpoint', () => {
      // The Wall's own group still needs the Room.
      moveToTrash(database, 'room', ROOM_A, { marker: ROOM_A });
      moveToTrash(database, 'wall', WALL_A, { marker: WALL_A });
      const before = loggedChanges(database);

      const error = databaseErrorOf(() => purgeTrashGroup(context, { entity: 'room', id: ROOM_A }));

      expect(error.detail).toEqual({
        code: 'purge-blocked',
        entity: 'room',
        id: ROOM_A,
        reference: { entity: 'wall', column: 'room_id' },
        blockedBy: { state: 'trashed', entity: 'wall', id: WALL_A },
      });
      expect(exists('room', ROOM_A)).toBe(true);
      expect(loggedChanges(database)).toEqual(before);
      expect(checkpoints()).toBe(0);
    });

    it('rolls a failed group back whole, throws write-failed and runs no checkpoint', () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });
      failDeleteOf(PHOTO_A);

      const error = databaseErrorOf(() =>
        purgeTrashGroup(context, { entity: 'photo', id: PHOTO_A }),
      );

      expect(error.detail.code).toBe('write-failed');
      expect(storedRow(database, 'photo', PHOTO_A)).toMatchObject({ trash_group_id: PHOTO_A });
      expect(checkpoints()).toBe(0);
    });

    // Finding of the security review on #177: the confirmation's numbers are read outside the
    // lock, so the purge checks inside its transaction that the group is still the one shown.
    it('purges the group when it is still as confirmed', () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });
      const confirmed = describeTrashGroup(database, { entity: 'photo', id: PHOTO_A });

      expect(purgeTrashGroup(context, { entity: 'photo', id: PHOTO_A }, confirmed)).toMatchObject({
        purgedRows: 1,
        walCheckpoint: 'truncated',
      });
      expect(exists('photo', PHOTO_A)).toBe(false);
    });

    it('deletes nothing and runs no checkpoint when the group was trashed again since', () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });
      const confirmed = describeTrashGroup(database, { entity: 'photo', id: PHOTO_A });
      // Restored and trashed again after the dialog was shown: same root, a later deleted_at.
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A, deletedAt: TRASHED_AT + DAY_MS });
      const before = storedState(database);

      const error = databaseErrorOf(() =>
        purgeTrashGroup(context, { entity: 'photo', id: PHOTO_A }, confirmed),
      );

      expect(error.detail).toEqual({ code: 'entity-not-found', entity: 'photo', id: PHOTO_A });
      expect(storedState(database)).toEqual(before);
      expect(checkpoints()).toBe(0);
    });

    it('deletes nothing and runs no checkpoint when the group grew since', () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });
      const confirmed = describeTrashGroup(database, { entity: 'photo', id: PHOTO_A });
      // A larger cascade under the same root and the same deleted_at.
      moveToTrash(database, 'photo', PHOTO_B, { marker: PHOTO_A });
      const before = storedState(database);

      const error = databaseErrorOf(() =>
        purgeTrashGroup(context, { entity: 'photo', id: PHOTO_A }, confirmed),
      );

      expect(error.detail).toEqual({ code: 'entity-not-found', entity: 'photo', id: PHOTO_A });
      expect(storedState(database)).toEqual(before);
      expect(exists('photo', PHOTO_B)).toBe(true);
      expect(checkpoints()).toBe(0);
    });

    it('deletes nothing when the group shrank since', () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });
      moveToTrash(database, 'photo', PHOTO_B, { marker: PHOTO_A });
      const confirmed = describeTrashGroup(database, { entity: 'photo', id: PHOTO_A });
      setColumn(database, 'photo', PHOTO_B, 'trash_group_id', PHOTO_B);
      const before = storedState(database);

      const error = databaseErrorOf(() =>
        purgeTrashGroup(context, { entity: 'photo', id: PHOTO_A }, confirmed),
      );

      expect(error.detail.code).toBe('entity-not-found');
      expect(storedState(database)).toEqual(before);
    });

    it('reports failed when the checkpoint throws; the group stays purged', () => {
      moveToTrash(database, 'photo', PHOTO_A, { marker: PHOTO_A });

      const result = purgeTrashGroup(failingCheckpoint(sqliteDriverError('SQLITE_IOERR')), {
        entity: 'photo',
        id: PHOTO_A,
      });

      expect(result).toMatchObject({ purgedRows: 1, walCheckpoint: 'failed' });
      expect(exists('photo', PHOTO_A)).toBe(false);
    });
  });
});
