/**
 * The automatic purge and "Papierkorb leeren" (#338; ADR-0026, point 3, "Tests that prove it"):
 * due groups oldest first behind the clock guard, the `change_log` truncation under the same
 * guard, and passes over blocked groups. Groups are built by hand (`src/testing/trash-seed.ts`);
 * synthetic data only.
 */
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Clock } from '../sync';
import { failingWhen, sqliteDriverError } from '../testing/failing-database';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import { errorOf } from '../testing/repository-test-kit';
import {
  contactRow,
  floorRow,
  insertRow,
  loggedChanges,
  moveToTrash,
  photoRow,
  propertyRow,
  roomRow,
  storedRow,
  storedState,
  TRASHED_AT,
  wallRow,
} from '../testing/trash-seed';
import { CHANGE_LOG_RETENTION_MS } from './change-log-truncation';
import {
  CLOCK_GUARD_THRESHOLD_MS,
  createInMemoryPurgeSkipCounter,
  readNewestStoredTime,
  type PurgeSkipCounter,
} from './purge-clock-guard';
import { describeTrashGroup } from './trash-group-summary';
import { TRASH_RETENTION_MS } from './trash-groups';
import { emptyTrash, runAutomaticPurge, type EmptyTrashProgress } from './trash-purge';
import { InvalidWriteDeviceIdError, type WriteContext } from './transaction';

// Synthetic IDs, lowercase UUID v7 in form. ROOM_A sorts before WALL_A.
const id = (suffix: string): string => `019a8f3c-5e2b-7d41-9c3a-${suffix.padStart(12, '0')}`;
const PROPERTY_A = id('a1');
const FLOOR_A = id('a2');
const ROOM_A = id('a3');
const WALL_A = id('a4');
const PHOTO_A = id('a5');
const PHOTO_B = id('b5');
const RECENT_CONTACT = id('c1');

const DAY_MS = 86_400_000;
/** The run's `now`: the default groups (`TRASHED_AT`) are exactly 30 days old then. */
const RUN_AT = TRASHED_AT + TRASH_RETENTION_MS;

/** A clock that starts at `start` and moves one second per call; remembers every reading. */
function clockFrom(start: number): Clock & { readonly readings: readonly number[] } {
  const readings: number[] = [];
  return {
    readings,
    now: () => {
      const time = start + 1_000 * readings.length;
      readings.push(time);
      return new Date(time);
    },
  };
}

describe('trash purge', () => {
  let opened: MigratedTestDatabase;
  let context: WriteContext;
  let skipCounter: PurgeSkipCounter;

  /** Sets the newest stored time: an active Contact last written at `at`. */
  function writtenAt(at: number): void {
    insertRow(opened.database, 'contact', {
      ...contactRow(RECENT_CONTACT),
      created_at: at,
      updated_at: at,
    });
  }

  /** Adds a `change_log` entry at `changedAt`, by hand. */
  function logEntry(changedAt: number): void {
    opened.database.run(
      sql`INSERT INTO change_log (entity, entity_id, op, changed_fields, changed_at, device_id)
          VALUES ('contact', ${RECENT_CONTACT}, 'update', NULL, ${changedAt}, ${opened.deviceId})`,
    );
  }

  /** The IDs of the `purge` entries, in order. */
  const purgedIds = (): string[] =>
    loggedChanges(opened.database)
      .filter((change) => change.op === 'purge')
      .map((change) => change.entity_id);

  const exists = (table: 'room' | 'wall' | 'photo', rowId: string): boolean =>
    storedRow(opened.database, table, rowId) !== undefined;

  /** Makes every `DELETE` of the photo `photoId` fail inside SQLite, so its group rolls back. */
  function failDeleteOf(photoId: string): void {
    opened.client.exec(
      `CREATE TEMP TRIGGER fail_photo_delete BEFORE DELETE ON main.photo
       WHEN OLD.id = '${photoId}' BEGIN SELECT RAISE(ABORT, 'synthetic delete failure'); END`,
    );
  }

  beforeEach(() => {
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: clockFrom(RUN_AT), deviceId: opened.deviceId };
    skipCounter = createInMemoryPurgeSkipCounter();
    const { database: db } = opened;
    insertRow(db, 'property', propertyRow(PROPERTY_A));
    insertRow(db, 'floor', floorRow(FLOOR_A, PROPERTY_A));
    insertRow(db, 'room', roomRow(ROOM_A, FLOOR_A));
    insertRow(db, 'wall', wallRow(WALL_A, ROOM_A));
    insertRow(db, 'photo', photoRow(PHOTO_A, { propertyId: PROPERTY_A }));
    insertRow(db, 'photo', photoRow(PHOTO_B, { propertyId: PROPERTY_A }));
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('runAutomaticPurge', () => {
    it('purges the due groups oldest first, then id, and truncates the change_log', () => {
      writtenAt(RUN_AT - DAY_MS);
      logEntry(RUN_AT - CHANGE_LOG_RETENTION_MS - 1);
      moveToTrash(opened.database, 'photo', PHOTO_B, { marker: PHOTO_B });
      moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
      moveToTrash(opened.database, 'wall', WALL_A, { marker: WALL_A, deletedAt: TRASHED_AT + 1 });

      const outcome = runAutomaticPurge(context, { skipCounter });

      expect(outcome).toEqual({
        kind: 'ran',
        purge: {
          purgedGroups: 2,
          purgedRows: 2,
          filePaths: [`photo/${PHOTO_A}.jpg`, `photo/${PHOTO_B}.jpg`],
          blocked: [],
          failed: [],
          stopped: false,
          // In memory there is no write-ahead log; the file cases are in trash-purge-checkpoint.
          walCheckpoint: 'not-wal',
        },
        changeLogTruncated: true,
        truncationError: null,
      });
      expect(purgedIds()).toEqual([PHOTO_A, PHOTO_B]);
      expect(exists('wall', WALL_A)).toBe(true);
      // The old `update` entry is truncated; only the purge's entries remain.
      expect(loggedChanges(opened.database).map((change) => change.op)).toEqual(['purge', 'purge']);
      expect(skipCounter.read().count).toBe(0);
    });

    it('purges at exactly 14 days after the newest stored time', () => {
      writtenAt(RUN_AT - CLOCK_GUARD_THRESHOLD_MS);
      moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });

      const outcome = runAutomaticPurge(context, { skipCounter });

      expect(outcome.kind).toBe('ran');
      expect(exists('photo', PHOTO_A)).toBe(false);
    });

    it('skips one millisecond later: nothing purged or truncated, the skip counted as clock', () => {
      writtenAt(RUN_AT - CLOCK_GUARD_THRESHOLD_MS - 1);
      logEntry(RUN_AT - CHANGE_LOG_RETENTION_MS - 1);
      moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
      const before = storedState(opened.database);

      const outcome = runAutomaticPurge(context, { skipCounter });

      expect(outcome).toEqual({ kind: 'skipped', reason: 'clock', cause: undefined });
      expect(storedState(opened.database)).toEqual(before);
      expect(skipCounter.read()).toEqual({ count: 1, lastSkippedAt: RUN_AT, lastReason: 'clock' });
    });

    it('skips a clock far ahead of every stored time, the whole trash being due', () => {
      moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
      const farAhead = { ...context, clock: clockFrom(RUN_AT + 365 * DAY_MS) };
      const before = storedState(opened.database);

      expect(runAutomaticPurge(farAhead, { skipCounter }).kind).toBe('skipped');
      expect(storedState(opened.database)).toEqual(before);
      expect(skipCounter.read().lastReason).toBe('clock');
    });

    it('skips without any stored time, counted as unreadable', () => {
      const fresh = openMigratedDatabase();
      try {
        const freshContext = { ...context, db: fresh.database, deviceId: fresh.deviceId };

        const outcome = runAutomaticPurge(freshContext, { skipCounter });

        expect(outcome).toEqual({ kind: 'skipped', reason: 'unreadable', cause: undefined });
        expect(skipCounter.read()).toEqual({
          count: 1,
          lastSkippedAt: RUN_AT,
          lastReason: 'unreadable',
        });
      } finally {
        fresh.client.close();
      }
    });

    it('skips when the stored time cannot be read, with the driver error as cause', () => {
      opened.client.close();

      const outcome = runAutomaticPurge(context, { skipCounter });

      expect(outcome.kind).toBe('skipped');
      expect(outcome.kind === 'skipped' ? outcome.cause : undefined).toBeInstanceOf(Error);
      expect(skipCounter.read().lastReason).toBe('unreadable');
    });

    it('reads the newest stored time before its first write, so it cannot lift its guard', () => {
      writtenAt(RUN_AT - DAY_MS);
      moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
      const statements: string[] = [];
      const prepare = opened.client.prepare.bind(opened.client);
      opened.client.prepare = ((source: string) => {
        statements.push(source);
        return prepare(source);
      }) as typeof opened.client.prepare;

      runAutomaticPurge(context, { skipCounter });

      const guardReads = statements.flatMap((text, index) =>
        text.includes('max(') ? [index] : [],
      );
      const lastGuardRead = guardReads.at(-1) ?? -1;
      const firstWrite = statements.findIndex((text) =>
        /^(BEGIN|INSERT|UPDATE|DELETE)/i.test(text),
      );
      expect(lastGuardRead).toBeGreaterThanOrEqual(0);
      expect(firstWrite).toBeGreaterThan(lastGuardRead);
    });

    describe('with the newest stored time read at start', () => {
      const FAR_AHEAD = RUN_AT + 365 * DAY_MS;

      it('still skips after an edit under a far-forward clock since that read', () => {
        writtenAt(RUN_AT - DAY_MS);
        moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
        const atStart = readNewestStoredTime(opened.database);
        // A user edit between the request and the purge stamps a synced row with the jumped clock.
        insertRow(opened.database, 'contact', {
          ...contactRow(id('c2')),
          created_at: FAR_AHEAD,
          updated_at: FAR_AHEAD,
        });
        const farAhead = { ...context, clock: clockFrom(FAR_AHEAD) };
        const before = storedState(opened.database);

        const outcome = runAutomaticPurge(farAhead, {
          skipCounter,
          newestStoredTimeAtStart: atStart,
        });

        expect(outcome).toEqual({ kind: 'skipped', reason: 'clock', cause: undefined });
        expect(storedState(opened.database)).toEqual(before);
        expect(skipCounter.read()).toEqual({
          count: 1,
          lastSkippedAt: FAR_AHEAD,
          lastReason: 'clock',
        });
        // Without the value read at start, that edit would lift the guard.
        expect(runAutomaticPurge(farAhead, { skipCounter }).kind).toBe('ran');
        expect(exists('photo', PHOTO_A)).toBe(false);
      });

      it('purges when the value read at start is recent, as without it', () => {
        writtenAt(RUN_AT - DAY_MS);
        moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });

        const outcome = runAutomaticPurge(context, {
          skipCounter,
          newestStoredTimeAtStart: readNewestStoredTime(opened.database),
        });

        expect(outcome.kind).toBe('ran');
        expect(exists('photo', PHOTO_A)).toBe(false);
      });

      it('uses the value read under the lock when it is older', () => {
        writtenAt(RUN_AT - CLOCK_GUARD_THRESHOLD_MS - 1);
        moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });

        const outcome = runAutomaticPurge(context, {
          skipCounter,
          newestStoredTimeAtStart: { readable: true, newest: RUN_AT },
        });

        expect(outcome).toEqual({ kind: 'skipped', reason: 'clock', cause: undefined });
        expect(exists('photo', PHOTO_A)).toBe(true);
      });

      it('skips as unreadable when the read at start failed, with its cause', () => {
        writtenAt(RUN_AT - DAY_MS);
        moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
        const cause = new Error('synthetic read failure');

        const outcome = runAutomaticPurge(context, {
          skipCounter,
          newestStoredTimeAtStart: { readable: false, cause },
        });

        expect(outcome).toEqual({ kind: 'skipped', reason: 'unreadable', cause });
        expect(exists('photo', PHOTO_A)).toBe(true);
        expect(skipCounter.read().lastReason).toBe('unreadable');
      });
    });

    it('skips a blocked group and purges it on the next run, once its blocker is gone', () => {
      writtenAt(RUN_AT - DAY_MS);
      // Two delete actions in the same millisecond: the Room's group sorts first by id, and the
      // Wall, trashed in its own group, still references the Room (a parent).
      moveToTrash(opened.database, 'room', ROOM_A, { marker: ROOM_A });
      moveToTrash(opened.database, 'wall', WALL_A, { marker: WALL_A });

      const first = runAutomaticPurge(context, { skipCounter });

      expect(first.kind === 'ran' ? first.purge.purgedGroups : undefined).toBe(1);
      expect(first.kind === 'ran' ? first.purge.blocked : undefined).toEqual([
        {
          group: { entity: 'room', id: ROOM_A, deletedAt: TRASHED_AT },
          error: expect.objectContaining({
            detail: expect.objectContaining({
              code: 'purge-blocked',
              blockedBy: { state: 'trashed', entity: 'wall', id: WALL_A },
            }),
          }),
        },
      ]);
      expect(exists('room', ROOM_A)).toBe(true);

      const second = runAutomaticPurge(context, { skipCounter });

      expect(second.kind === 'ran' ? second.purge.blocked : undefined).toEqual([]);
      expect(exists('room', ROOM_A)).toBe(false);
    });

    it('rolls a failing group back and purges the next one', () => {
      writtenAt(RUN_AT - DAY_MS);
      moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
      moveToTrash(opened.database, 'photo', PHOTO_B, { marker: PHOTO_B });
      failDeleteOf(PHOTO_A);

      const outcome = runAutomaticPurge(context, { skipCounter });

      expect(outcome.kind === 'ran' ? outcome.purge.failed : undefined).toEqual([
        {
          group: { entity: 'photo', id: PHOTO_A, deletedAt: TRASHED_AT },
          error: expect.objectContaining({
            detail: expect.objectContaining({ code: 'write-failed', step: 'statement' }),
          }),
        },
      ]);
      expect(exists('photo', PHOTO_A)).toBe(true);
      expect(exists('photo', PHOTO_B)).toBe(false);
      expect(outcome.kind === 'ran' ? outcome.changeLogTruncated : undefined).toBe(true);
    });

    it('stops after rollback-failed and does not truncate', () => {
      writtenAt(RUN_AT - DAY_MS);
      moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
      moveToTrash(opened.database, 'photo', PHOTO_B, { marker: PHOTO_B });
      failDeleteOf(PHOTO_A);
      const failingRollback = {
        ...context,
        db: failingWhen(opened.database, {
          matches: (text) => text === 'ROLLBACK',
          error: sqliteDriverError('SQLITE_IOERR'),
        }),
      };

      const outcome = runAutomaticPurge(failingRollback, { skipCounter });

      expect(outcome).toMatchObject({
        kind: 'ran',
        purge: { purgedGroups: 0, stopped: true },
        changeLogTruncated: false,
        truncationError: null,
      });
      expect(outcome.kind === 'ran' ? outcome.purge.failed[0]?.error.detail.code : undefined).toBe(
        'rollback-failed',
      );
    });

    it('returns a failed truncation next to the purged groups', () => {
      writtenAt(RUN_AT - DAY_MS);
      logEntry(RUN_AT - CHANGE_LOG_RETENTION_MS - 1);
      moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
      opened.client.exec(
        `CREATE TEMP TRIGGER fail_truncation BEFORE DELETE ON main.change_log
         BEGIN SELECT RAISE(ABORT, 'synthetic truncation failure'); END`,
      );

      const outcome = runAutomaticPurge(context, { skipCounter });

      expect(outcome).toMatchObject({
        kind: 'ran',
        purge: { purgedGroups: 1 },
        changeLogTruncated: false,
        truncationError: { detail: { code: 'write-failed', entity: 'change_log' } },
      });
    });

    it('rethrows a programmer error of a purge, with nothing written', () => {
      writtenAt(RUN_AT - DAY_MS);
      moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
      const before = storedState(opened.database);
      const wrongDevice = { ...context, deviceId: 'not-a-device-id' as WriteContext['deviceId'] };

      errorOf(() => runAutomaticPurge(wrongDevice, { skipCounter }), InvalidWriteDeviceIdError);

      expect(storedState(opened.database)).toEqual(before);
    });

    it('rethrows a programmer error of the truncation', () => {
      writtenAt(RUN_AT - DAY_MS);
      const wrongDevice = { ...context, deviceId: 'not-a-device-id' as WriteContext['deviceId'] };

      errorOf(() => runAutomaticPurge(wrongDevice, { skipCounter }), InvalidWriteDeviceIdError);
    });
  });

  describe('emptyTrash', () => {
    /** Runs `emptyTrash` and collects its progress reports. */
    async function emptyWithProgress(
      purgeContext: WriteContext = context,
    ): Promise<{ result: Awaited<ReturnType<typeof emptyTrash>>; progress: EmptyTrashProgress[] }> {
      const progress: EmptyTrashProgress[] = [];
      const result = await emptyTrash(purgeContext, {
        onProgress: async (report) => {
          progress.push(report);
          await Promise.resolve();
        },
      });
      return { result, progress };
    }

    it('does nothing for an empty trash', async () => {
      const { result, progress } = await emptyWithProgress();

      expect(result).toEqual({
        purgedGroups: 0,
        purgedRows: 0,
        filePaths: [],
        blocked: [],
        failed: [],
        stopped: false,
        walCheckpoint: 'skipped',
      });
      expect(progress).toEqual([]);
    });

    it('purges groups that are not due, without the clock guard', async () => {
      // No recent write, a clock far ahead, and a group trashed a minute ago.
      moveToTrash(opened.database, 'photo', PHOTO_A, {
        marker: PHOTO_A,
        deletedAt: RUN_AT - 60_000,
      });

      const { result } = await emptyWithProgress({
        ...context,
        clock: clockFrom(RUN_AT + 365 * DAY_MS),
      });

      expect(result.purgedGroups).toBe(1);
      expect(exists('photo', PHOTO_A)).toBe(false);
    });

    it('purges A in the first pass and B, blocked by A, in the second; reports nothing', async () => {
      moveToTrash(opened.database, 'room', ROOM_A, { marker: ROOM_A });
      moveToTrash(opened.database, 'wall', WALL_A, { marker: WALL_A });

      const { result, progress } = await emptyWithProgress();

      expect(result).toMatchObject({ purgedGroups: 2, purgedRows: 2, blocked: [], failed: [] });
      expect(purgedIds()).toEqual([WALL_A, ROOM_A]);
      expect(progress).toEqual([
        { pass: 1, triedInPass: 1, groupsInPass: 2, purgedGroups: 0 },
        { pass: 1, triedInPass: 2, groupsInPass: 2, purgedGroups: 1 },
        { pass: 2, triedInPass: 1, groupsInPass: 1, purgedGroups: 2 },
      ]);
    });

    it('reports a group blocked by an active row and writes nothing for it', async () => {
      // A cascade bug: the Room is trashed, its Wall is still active.
      moveToTrash(opened.database, 'room', ROOM_A, { marker: ROOM_A });
      moveToTrash(opened.database, 'photo', PHOTO_B, { marker: PHOTO_B });

      const { result, progress } = await emptyWithProgress();

      expect(result.purgedGroups).toBe(1);
      expect(result.blocked).toEqual([
        {
          group: { entity: 'room', id: ROOM_A, deletedAt: TRASHED_AT },
          error: expect.objectContaining({
            detail: expect.objectContaining({
              code: 'purge-blocked',
              blockedBy: { state: 'active', entity: 'wall', id: WALL_A },
            }),
          }),
        },
      ]);
      expect(storedRow(opened.database, 'room', ROOM_A)).toMatchObject({
        deleted_at: TRASHED_AT,
        updated_at: TRASHED_AT,
      });
      expect(loggedChanges(opened.database).map((change) => change.entity_id)).toEqual([PHOTO_B]);
      expect(progress.at(-1)).toEqual({
        pass: 2,
        triedInPass: 1,
        groupsInPass: 1,
        purgedGroups: 1,
      });
    });

    it('reports a failed group without trying it again', async () => {
      moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
      failDeleteOf(PHOTO_A);

      const { result, progress } = await emptyWithProgress();

      expect(result.failed.map((failed) => failed.group.id)).toEqual([PHOTO_A]);
      expect(progress).toHaveLength(1);
    });

    it('stops after rollback-failed', async () => {
      moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
      moveToTrash(opened.database, 'photo', PHOTO_B, { marker: PHOTO_B });
      failDeleteOf(PHOTO_A);
      const failingRollback = {
        ...context,
        db: failingWhen(opened.database, {
          matches: (text) => text === 'ROLLBACK',
          error: sqliteDriverError('SQLITE_IOERR'),
        }),
      };

      const { result, progress } = await emptyWithProgress(failingRollback);

      expect(result).toMatchObject({ purgedGroups: 0, stopped: true });
      expect(progress).toEqual([]);
    });

    it('rolls back a group that fails mid-run as a whole; the groups around it are purged', async () => {
      // Oldest first: photo B, then the Room with its Wall and a photo on it, then photo A. The
      // Room's DELETE comes last in its group (leaves first), so the Wall and the photo on it are
      // deleted inside the transaction before it fails: the rollback must bring them back.
      const photoOnWall = id('c5');
      insertRow(
        opened.database,
        'photo',
        photoRow(photoOnWall, { propertyId: PROPERTY_A, roomId: ROOM_A, wallId: WALL_A }),
      );
      moveToTrash(opened.database, 'photo', PHOTO_B, {
        marker: PHOTO_B,
        deletedAt: TRASHED_AT - 2,
      });
      for (const [table, rowId] of [
        ['room', ROOM_A],
        ['wall', WALL_A],
        ['photo', photoOnWall],
      ] as const) {
        moveToTrash(opened.database, table, rowId, { marker: ROOM_A, deletedAt: TRASHED_AT - 1 });
      }
      moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
      opened.client.exec(
        `CREATE TEMP TRIGGER fail_room_delete BEFORE DELETE ON main.room
         WHEN OLD.id = '${ROOM_A}' BEGIN SELECT RAISE(ABORT, 'synthetic delete failure'); END`,
      );
      const groupBefore = [
        storedRow(opened.database, 'room', ROOM_A),
        storedRow(opened.database, 'wall', WALL_A),
        storedRow(opened.database, 'photo', photoOnWall),
      ];

      const { result, progress } = await emptyWithProgress();

      expect(result).toMatchObject({ purgedGroups: 2, blocked: [], stopped: false });
      expect(result.failed.map((failed) => failed.group.id)).toEqual([ROOM_A]);
      expect(purgedIds()).toEqual([PHOTO_B, PHOTO_A]);
      expect([
        storedRow(opened.database, 'room', ROOM_A),
        storedRow(opened.database, 'wall', WALL_A),
        storedRow(opened.database, 'photo', photoOnWall),
      ]).toEqual(groupBefore);
      expect(result.filePaths).toEqual([`photo/${PHOTO_A}.jpg`, `photo/${PHOTO_B}.jpg`].sort());
      expect(progress.map((report) => report.purgedGroups)).toEqual([1, 1, 2]);
    });

    it('works without a progress callback', async () => {
      moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });

      await expect(emptyTrash(context)).resolves.toMatchObject({ purgedGroups: 1 });
    });

    it('rethrows what the progress callback throws; purged groups stay purged', async () => {
      moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
      moveToTrash(opened.database, 'photo', PHOTO_B, { marker: PHOTO_B });
      const stop = new Error('synthetic progress failure');

      await expect(
        emptyTrash(context, {
          onProgress: () => {
            throw stop;
          },
        }),
      ).rejects.toBe(stop);
      expect(purgedIds()).toEqual([PHOTO_A]);
    });

    describe('with the confirmed groups', () => {
      /** What the confirmation showed for the group whose root is `table` `rowId`. */
      const confirmedOf = (table: 'room' | 'wall' | 'photo', rowId: string) =>
        describeTrashGroup(opened.database, { entity: table, id: rowId });

      const errorCodes = (result: Awaited<ReturnType<typeof emptyTrash>>): unknown[] =>
        result.failed.map((failed) => [failed.group.id, failed.error.detail.code]);

      it('leaves a group trashed after the confirmation in the trash', async () => {
        moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
        const confirmed = [confirmedOf('photo', PHOTO_A)];
        // Trashed while the run waited for the data lock: the user never confirmed it.
        moveToTrash(opened.database, 'photo', PHOTO_B, {
          marker: PHOTO_B,
          deletedAt: TRASHED_AT - 1,
        });
        const before = storedRow(opened.database, 'photo', PHOTO_B);

        const result = await emptyTrash(context, { confirmed });

        expect(result).toMatchObject({ purgedGroups: 1, blocked: [], failed: [] });
        expect(purgedIds()).toEqual([PHOTO_A]);
        expect(storedRow(opened.database, 'photo', PHOTO_B)).toEqual(before);
      });

      it('purges nothing for an empty confirmation', async () => {
        moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
        const before = storedState(opened.database);

        const result = await emptyTrash(context, { confirmed: [] });

        expect(result).toMatchObject({ purgedGroups: 0, walCheckpoint: 'skipped' });
        expect(storedState(opened.database)).toEqual(before);
      });

      it('skips a confirmed group that left the trash since', async () => {
        moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
        const confirmed = [confirmedOf('photo', PHOTO_A)];
        opened.database.run(
          sql`UPDATE photo SET deleted_at = NULL, trash_group_id = NULL WHERE id = ${PHOTO_A}`,
        );

        const result = await emptyTrash(context, { confirmed });

        expect(result).toMatchObject({ purgedGroups: 0, blocked: [], failed: [] });
        expect(exists('photo', PHOTO_A)).toBe(true);
      });

      it('refuses a confirmed group whose cascade grew since; it stays whole', async () => {
        moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
        moveToTrash(opened.database, 'room', ROOM_A, { marker: ROOM_A });
        const confirmed = [confirmedOf('photo', PHOTO_A), confirmedOf('room', ROOM_A)];
        // Restored and trashed again, now with its Wall.
        moveToTrash(opened.database, 'wall', WALL_A, { marker: ROOM_A });

        const result = await emptyTrash(context, { confirmed });

        expect(errorCodes(result)).toEqual([[ROOM_A, 'entity-not-found']]);
        expect(purgedIds()).toEqual([PHOTO_A]);
        expect(exists('room', ROOM_A)).toBe(true);
        expect(exists('wall', WALL_A)).toBe(true);
      });

      it('refuses a confirmed group trashed again at another time', async () => {
        moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PHOTO_A });
        const confirmed = [confirmedOf('photo', PHOTO_A)];
        moveToTrash(opened.database, 'photo', PHOTO_A, {
          marker: PHOTO_A,
          deletedAt: TRASHED_AT + 1,
        });

        const result = await emptyTrash(context, { confirmed });

        expect(errorCodes(result)).toEqual([[PHOTO_A, 'entity-not-found']]);
        expect(exists('photo', PHOTO_A)).toBe(true);
      });

      it('checks the confirmed state again in a later pass', async () => {
        // Pass 1: the Room is blocked by its trashed Wall, the Wall is purged. Before pass 2 the
        // Room's group grows by a photo, so pass 2 must refuse it.
        moveToTrash(opened.database, 'room', ROOM_A, { marker: ROOM_A });
        moveToTrash(opened.database, 'wall', WALL_A, { marker: WALL_A });
        const confirmed = [confirmedOf('room', ROOM_A), confirmedOf('wall', WALL_A)];

        const result = await emptyTrash(context, {
          confirmed,
          onProgress: ({ pass, triedInPass }) => {
            if (pass === 1 && triedInPass === 2) {
              moveToTrash(opened.database, 'photo', PHOTO_A, { marker: ROOM_A });
            }
          },
        });

        expect(errorCodes(result)).toEqual([[ROOM_A, 'entity-not-found']]);
        expect(purgedIds()).toEqual([WALL_A]);
        expect(exists('room', ROOM_A)).toBe(true);
        expect(exists('photo', PHOTO_A)).toBe(true);
      });
    });
  });
});
