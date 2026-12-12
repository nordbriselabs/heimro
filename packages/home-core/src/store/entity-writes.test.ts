import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SQL, SQLWrapper } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { DatabaseError } from '../database/errors';
import type { MigratedDatabase, SyncDatabase } from '../database/types';
import { runMigrations } from '../migrations/runner';
import { changeLog } from '../schema/change-log';
import { floor, photo, property, room } from '../schema/tables';
import { TEXT_VALUE_MAX_BYTES } from '../schema/text-value-limit';
import type { Clock, EntityId, SyncedEntity } from '../sync';
import { openFileDatabase } from '../testing/file-database';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import { failChangeLogInserts } from '../testing/repository-test-kit';
import { toChangeLogEntry } from './change-log-entry';
import { encodeChangedFields } from './changed-fields';
import { ensureDeviceId } from './device-id';
import {
  EntityWriteRejectedError,
  insertEntity,
  readActiveRow,
  softDeleteEntity,
  updateEntity,
  type EntityPatch,
  type NewRow,
  type UpdateOutcome,
} from './entity-writes';
import type { SyncedRow } from './synced-tables';
import { writeTransaction, type SyncResult, type WriteContext, type Writer } from './transaction';

// The real encoder, wrapped so one test can make it throw inside the transaction.
vi.mock('./changed-fields', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./changed-fields')>();
  return { ...actual, encodeChangedFields: vi.fn(actual.encodeChangedFields) };
});

// Synthetic data only.
const CREATED_AT = 1_795_107_600_000;
/** How far the stepping clock moves per call: every transaction gets a time of its own. */
const CLOCK_STEP_MS = 1_000;
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const OTHER_PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000003';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000004';
const PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-000000000005';
const WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000006';
const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';
const DEVICE_ID = '019a8f3c-5e2b-7d41-9c3a-00000000d001';

/** A clock that returns a later time on every call, so equal timestamps cannot be a coincidence. */
function steppingClock(): Clock {
  let time = CREATED_AT;
  return { now: () => new Date((time += CLOCK_STEP_MS)) };
}

const propertyRow = (id = PROPERTY_ID, name = 'Synthetic house'): NewRow<'property'> => ({
  id,
  name,
  address: 'Synthetic street 1',
  coverPhotoId: null,
});

const floorRow = (propertyId = PROPERTY_ID): NewRow<'floor'> => ({
  id: FLOOR_ID,
  propertyId,
  name: 'Synthetic floor',
  sortOrder: 0,
});

const roomRow = (): NewRow<'room'> => ({
  id: ROOM_ID,
  floorId: FLOOR_ID,
  name: 'Synthetic room',
  notes: null,
  sortOrder: 0,
});

const wallRow = (): NewRow<'wall'> => ({
  id: WALL_ID,
  roomId: ROOM_ID,
  name: 'Synthetic wall',
  widthCm: null,
  heightCm: 250,
});

const photoRow = (): NewRow<'photo'> => ({
  id: PHOTO_ID,
  propertyId: PROPERTY_ID,
  roomId: null,
  wallId: null,
  filePath: 'photos/synthetic.jpg',
  widthPx: 640,
  heightPx: 480,
  stage: 'shell',
  takenAt: CREATED_AT,
  note: null,
});

/** `row` as `insertEntity` stores it in a transaction at `now`. */
const storedAt = <E extends SyncedEntity>(row: NewRow<E>, now: number) => ({
  ...row,
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
});

/**
 * `row` as the table holds it after `insertEntity` at `now`: the returned row plus the trash group
 * marker, NULL for a row never deleted (ADR-0026, point 1).
 */
const storedRowAt = <E extends SyncedEntity>(row: NewRow<E>, now: number) => ({
  ...storedAt(row, now),
  trashGroupId: null,
});

const contents = (db: SyncDatabase) => ({
  properties: db.select().from(property).all(),
  floors: db.select().from(floor).all(),
  rooms: db.select().from(room).all(),
  changeLog: db.select().from(changeLog).all(),
});

/** Sets the stored trash group marker of the property `id` by hand, as a restored backup may hold it. */
const setStoredMarker = (opened: MigratedTestDatabase, id: EntityId, marker: string): void => {
  opened.client.prepare('UPDATE property SET trash_group_id = ? WHERE id = ?').run(marker, id);
};

const storedProperty = (db: SyncDatabase, id = PROPERTY_ID) =>
  db
    .select()
    .from(property)
    .all()
    .find((row) => row.id === id);

/** A marker at the start of the oversized text, so a test can check that no error repeats it. */
const OVERSIZED_MARKER = 'Synthetic oversized note';

/** `TEXT_VALUE_MAX_BYTES` + 1 bytes of ASCII, starting with `OVERSIZED_MARKER`. */
const OVERSIZED_TEXT = OVERSIZED_MARKER.padEnd(TEXT_VALUE_MAX_BYTES + 1, 'a');

/** Exactly `TEXT_VALUE_MAX_BYTES` in UTF-8, made of `character`, which takes `bytes` bytes. */
const textOfMaxBytes = (character: string, bytes: number): string =>
  character.repeat(TEXT_VALUE_MAX_BYTES / bytes);

/** An object with an own `__proto__` key, as `JSON.parse` builds it from input. */
const PROTO_KEY_INPUT: object = JSON.parse('{"__proto__":{"x":1}}') as object;

/** `row` without `key`, for a row that leaves a column out. */
function omit<T extends object>(row: T, key: keyof T): Partial<T> {
  return Object.fromEntries(Object.entries(row).filter(([entry]) => entry !== key)) as Partial<T>;
}

/** What `run` throws; fails the test if it returns. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

/** The `DatabaseError` `run` throws; fails the test on anything else. */
function databaseErrorOf(run: () => unknown): DatabaseError {
  const error = thrownBy(run);
  if (error instanceof DatabaseError) return error;
  throw new Error(`expected a DatabaseError, got ${String(error)}`);
}

/** The `EntityWriteRejectedError` `run` throws; fails the test on anything else. */
function rejectionOf(run: () => unknown): EntityWriteRejectedError {
  const error = thrownBy(run);
  if (error instanceof EntityWriteRejectedError) return error;
  throw new Error(`expected an EntityWriteRejectedError, got ${String(error)}`);
}

const dialect = new SQLiteSyncDialect();
const sqlText = (query: SQLWrapper | string): string =>
  typeof query === 'string' ? query : dialect.sqlToQuery(query.getSQL()).sql;

/**
 * `db`, whose COMMIT goes through and then reports a failure: what the app sees when a commit
 * that failed while syncing is replayed from the WAL after all.
 */
function committingButFailing(db: MigratedDatabase): MigratedDatabase {
  const run = (query: SQL | string): unknown => {
    const result = db.run(query);
    if (sqlText(query) === 'COMMIT') throw new Error('synthetic I/O error after the commit');
    return result;
  };
  return new Proxy(db, {
    get: (target, key, receiver) => (key === 'run' ? run : Reflect.get(target, key, receiver)),
  });
}

/** The three helpers, each changing the seeded property, for the tests that cover all of them. */
const WRITES: readonly (readonly [string, (writer: Writer) => void])[] = [
  ['insertEntity', (writer) => insertEntity(writer, 'property', propertyRow(OTHER_PROPERTY_ID))],
  ['updateEntity', (writer) => updateEntity(writer, 'property', PROPERTY_ID, { name: 'Renamed' })],
  ['softDeleteEntity', (writer) => softDeleteEntity(writer, 'property', PROPERTY_ID)],
];

describe('entity writes', () => {
  let opened: MigratedTestDatabase;
  let context: WriteContext;

  /** Runs `write` in its own write transaction. */
  const write = <T>(run: (writer: Writer) => SyncResult<T>): SyncResult<T> =>
    writeTransaction(context, run);

  /** When `seedProperty` committed the property. */
  let seededAt: number;

  /** Commits the property every update and delete test starts from. */
  const seedProperty = (): void => {
    seededAt = write((writer) => {
      insertEntity(writer, 'property', propertyRow());
      return writer.now;
    });
  };

  beforeEach(() => {
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
  });

  afterEach(() => {
    vi.mocked(encodeChangedFields).mockClear();
    if (opened.client.open) opened.client.close();
  });

  describe('insertEntity', () => {
    it('writes the row and its insert entry at the transaction time and returns the row', () => {
      const { returned, now } = write((writer) => ({
        returned: insertEntity(writer, 'property', propertyRow()),
        now: writer.now,
      }));

      const { properties, changeLog: entries } = contents(opened.database);
      expect(properties).toEqual([storedRowAt(propertyRow(), now)]);
      expect(returned).toEqual(storedAt(propertyRow(), now));
      expect(returned).not.toHaveProperty('trashGroupId');
      expect(entries).toEqual([
        {
          id: 1,
          entity: 'property',
          entityId: PROPERTY_ID,
          op: 'insert',
          changedFields: null,
          changedAt: now,
          deviceId: opened.deviceId,
          syncedAt: null,
        },
      ]);
    });

    it('stamps created_at, updated_at and changed_at with writer.now on a moving clock', () => {
      // Two transactions before this one, so the clock has moved past its start.
      seedProperty();
      write((writer) => updateEntity(writer, 'property', PROPERTY_ID, { name: 'Renamed' }));

      const now = write((writer) => {
        insertEntity(writer, 'property', propertyRow(OTHER_PROPERTY_ID));
        insertEntity(writer, 'floor', floorRow(OTHER_PROPERTY_ID));
        return writer.now;
      });

      const { properties, floors, changeLog: entries } = contents(opened.database);
      expect(now).toBe(CREATED_AT + 3 * CLOCK_STEP_MS);
      for (const row of [storedProperty(opened.database, OTHER_PROPERTY_ID), floors[0]]) {
        expect(row).toMatchObject({ createdAt: now, updatedAt: now, deletedAt: null });
      }
      expect(entries.slice(-2).map((entry) => [entry.entity, entry.changedAt])).toEqual([
        ['property', now],
        ['floor', now],
      ]);
      expect(properties).toHaveLength(2);
    });

    it.each(['createdAt', 'updatedAt', 'deletedAt'])(
      'refuses a row carrying %s as unknownField, writing nothing',
      (key) => {
        const row = { ...propertyRow(), [key]: CREATED_AT } as NewRow<'property'>;

        const rejection = write((writer) => {
          const error = rejectionOf(() => insertEntity(writer, 'property', row));
          // The Writer is not failed: the call ran no statement.
          insertEntity(writer, 'property', propertyRow(OTHER_PROPERTY_ID));
          return error;
        });

        expect(rejection).toMatchObject({ code: 'unknownField', entity: 'property', column: null });
        expect(contents(opened.database).properties.map((stored) => stored.id)).toEqual([
          OTHER_PROPERTY_ID,
        ]);
        expect(contents(opened.database).changeLog).toHaveLength(1);
      },
    );

    // ADR-0026, point 1: only the helpers write the marker; a new row is never in a trash group.
    it('refuses a trash group marker in a new row before SQL and writes nothing', () => {
      const row = { ...propertyRow(), trashGroupId: PROPERTY_ID } as NewRow<'property'>;

      const rejection = rejectionOf(() => write((writer) => insertEntity(writer, 'property', row)));

      expect(rejection).toMatchObject({ code: 'unknownField', entity: 'property', column: null });
      expect(contents(opened.database)).toEqual({
        properties: [],
        floors: [],
        rooms: [],
        changeLog: [],
      });
    });

    it('refuses a key that is no column, without naming it', () => {
      const row = { ...propertyRow(), secret: 'Synthetic secret' };

      const rejection = rejectionOf(() => write((writer) => insertEntity(writer, 'property', row)));

      expect(rejection).toMatchObject({ code: 'unknownField', entity: 'property' });
      expect(rejection.message).not.toContain('secret');
      expect(contents(opened.database).changeLog).toEqual([]);
    });

    it('refuses an own __proto__ key as unknownField', () => {
      const row = { ...propertyRow(), ...PROTO_KEY_INPUT } as NewRow<'property'>;

      const rejection = rejectionOf(() => write((writer) => insertEntity(writer, 'property', row)));

      expect(rejection).toMatchObject({ code: 'unknownField', entity: 'property' });
      expect(contents(opened.database).properties).toEqual([]);
    });

    it.each([
      ['a left-out nullable column', () => omit(propertyRow(), 'address')],
      ['undefined for a nullable column', () => ({ ...propertyRow(), address: undefined })],
      ['a left-out NOT NULL column', () => omit(propertyRow(), 'name')],
      ['null for a NOT NULL column', () => ({ ...propertyRow(), name: null })],
      ['a null id', () => ({ ...propertyRow(), id: null })],
    ])('refuses %s as missingField, before SQL and without naming it', (_case, makeRow) => {
      const row = makeRow() as unknown as NewRow<'property'>;

      const rejection = write((writer) => {
        const error = rejectionOf(() => insertEntity(writer, 'property', row));
        insertEntity(writer, 'property', propertyRow(OTHER_PROPERTY_ID));
        return error;
      });

      expect(rejection).toMatchObject({ code: 'missingField', entity: 'property', column: null });
      expect(rejection.message).not.toMatch(/name|address|id/);
      expect(contents(opened.database).properties.map((stored) => stored.id)).toEqual([
        OTHER_PROPERTY_ID,
      ]);
    });

    it.each([
      ['an empty id', ''],
      ['an uppercase UUID v7', PROPERTY_ID.toUpperCase()],
      ['a UUID v4, as expo-crypto randomUUID returns', '0b7f2c1e-4d3a-4f6b-9c2d-8e1f0a3b5c7d'],
      ['a UUID v7 with a wrong variant', '019a8f3c-5e2b-7d41-0c3a-000000000001'],
      ['a UUID v7 with surrounding space', ` ${PROPERTY_ID}`],
    ])(
      'refuses %s as invalidId before SQL, without the value, and keeps the Writer usable',
      (_case, id) => {
        const rejection = write((writer) => {
          const error = rejectionOf(() => insertEntity(writer, 'property', propertyRow(id)));
          insertEntity(writer, 'property', propertyRow(OTHER_PROPERTY_ID));
          return error;
        });

        expect(rejection).toMatchObject({ code: 'invalidId', entity: 'property', column: 'id' });
        if (id !== '') expect(rejection.message).not.toContain(id.trim());
        const { properties, changeLog: entries } = contents(opened.database);
        expect(properties.map((stored) => stored.id)).toEqual([OTHER_PROPERTY_ID]);
        expect(entries.map((entry) => entry.entityId)).toEqual([OTHER_PROPERTY_ID]);
      },
    );

    it('stores a lowercase UUID v7 from the generator as it is', () => {
      const id = '019a8f3c-5e2b-7d41-bc3a-00000000abcd';

      write((writer) => insertEntity(writer, 'property', propertyRow(id)));

      expect(storedProperty(opened.database, id)?.id).toBe(id);
      expect(contents(opened.database).changeLog.at(-1)?.entityId).toBe(id);
    });

    it('refuses an enum value outside its list before SQL', () => {
      seedProperty();
      const row = { ...photoRow(), stage: 'roof' } as unknown as NewRow<'photo'>;

      const rejection = rejectionOf(() => write((writer) => insertEntity(writer, 'photo', row)));

      expect(rejection).toMatchObject({
        code: 'unknownEnumValue',
        entity: 'photo',
        column: 'stage',
      });
      expect(rejection.message).not.toContain('roof');
    });

    it('writes a known enum value', () => {
      seedProperty();
      const now = write((writer) => {
        insertEntity(writer, 'photo', photoRow());
        return writer.now;
      });

      expect(opened.database.select().from(photo).all()).toEqual([storedRowAt(photoRow(), now)]);
    });

    it.each(['__proto__', 'toString', 'change_log'])(
      'refuses the entity %s without naming it',
      (entity) => {
        const error = thrownBy(() =>
          write((writer) => insertEntity(writer, entity as SyncedEntity, propertyRow())),
        );

        expect(error).toBeInstanceOf(Error);
        expect(String(error)).not.toContain(entity);
        expect(contents(opened.database).changeLog).toEqual([]);
      },
    );

    it.each([
      ['active', () => undefined],
      ['in the trash', (writer: Writer) => softDeleteEntity(writer, 'property', PROPERTY_ID)],
    ])(
      'throws entity-exists for an ID that is stored %s, writes nothing and keeps the Writer usable',
      (_case, prepare) => {
        seedProperty();
        write((writer) => prepare(writer));
        const before = contents(opened.database);

        const error = write((writer) => {
          const exists = databaseErrorOf(() =>
            insertEntity(writer, 'property', propertyRow(PROPERTY_ID, 'Other name')),
          );
          insertEntity(writer, 'property', propertyRow(OTHER_PROPERTY_ID));
          return exists;
        });

        expect(error.detail).toEqual({
          code: 'entity-exists',
          entity: 'property',
          id: PROPERTY_ID,
        });
        const after = contents(opened.database);
        expect(storedProperty(opened.database)).toEqual(before.properties[0]);
        expect(after.changeLog).toHaveLength(before.changeLog.length + 1);
        expect(after.changeLog.at(-1)?.entityId).toBe(OTHER_PROPERTY_ID);
      },
    );

    it('throws write-failed at step statement for a foreign key violation and rolls back', () => {
      const error = databaseErrorOf(() =>
        write((writer) => {
          insertEntity(writer, 'property', propertyRow());
          insertEntity(writer, 'floor', floorRow(MISSING_ID));
        }),
      );

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'floor',
      });
      expect(contents(opened.database)).toEqual({
        properties: [],
        floors: [],
        rooms: [],
        changeLog: [],
      });
    });

    it('turns a retry after a COMMIT that failed but landed into entity-exists', () => {
      const row = propertyRow();
      let firstNow = Number.NaN;
      const failedCommit = databaseErrorOf(() =>
        writeTransaction({ ...context, db: committingButFailing(opened.database) }, (writer) => {
          firstNow = writer.now;
          insertEntity(writer, 'property', row);
        }),
      );
      expect(failedCommit.detail).toMatchObject({ code: 'write-failed', step: 'commit' });

      // The caller retries with the same row, so with the same ID.
      const retry = databaseErrorOf(() => write((writer) => insertEntity(writer, 'property', row)));

      expect(retry.detail).toEqual({ code: 'entity-exists', entity: 'property', id: row.id });
      const { properties, changeLog: entries } = contents(opened.database);
      expect(properties).toEqual([storedRowAt(row, firstNow)]);
      expect(entries).toHaveLength(1);
    });

    it('logs the id it checked and wrote, even if the row returns another one when read again', () => {
      const row = propertyRow();
      let reads = 0;
      Object.defineProperty(row, 'id', {
        enumerable: true,
        get: () => (reads++ === 0 ? PROPERTY_ID : MISSING_ID),
      });

      write((writer) => insertEntity(writer, 'property', row));

      const { properties, changeLog: entries } = contents(opened.database);
      expect(properties.map((stored) => stored.id)).toEqual([PROPERTY_ID]);
      expect(entries.map((entry) => entry.entityId)).toEqual([PROPERTY_ID]);
    });

    // `RETURNING` then yields no row; the helper must not log an insert for a row it did not write.
    it('fails the write and rolls back when the INSERT returns no row (#127)', () => {
      opened.client.exec(
        `CREATE TRIGGER skip_insert BEFORE INSERT ON property WHEN NEW.id = '${OTHER_PROPERTY_ID}' BEGIN SELECT RAISE(IGNORE); END`,
      );

      const error = databaseErrorOf(() =>
        write((writer) => {
          insertEntity(writer, 'property', propertyRow());
          insertEntity(writer, 'property', propertyRow(OTHER_PROPERTY_ID));
        }),
      );

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'property',
      });
      expect(error.cause).toBeInstanceOf(RangeError);
      expect(contents(opened.database)).toEqual({
        properties: [],
        floors: [],
        rooms: [],
        changeLog: [],
      });
    });
  });

  describe('updateEntity', () => {
    beforeEach(seedProperty);

    it('writes the changed columns as their canonical SQLite names and returns the row', () => {
      const { outcome, now } = write((writer) => ({
        outcome: updateEntity(writer, 'property', PROPERTY_ID, {
          name: 'Renamed',
          address: 'Other 2',
        }),
        now: writer.now,
      }));

      expect(outcome).toEqual({
        changed: true,
        row: {
          ...storedAt(propertyRow(), seededAt),
          name: 'Renamed',
          address: 'Other 2',
          updatedAt: now,
        },
      });
      expect(storedProperty(opened.database)).toEqual({ ...outcome.row, trashGroupId: null });
      const [, entry] = contents(opened.database).changeLog;
      expect(entry).toMatchObject({ op: 'update', entityId: PROPERTY_ID });
      expect(entry?.changedFields).toBe('["address","name"]');
      expect(storedProperty(opened.database)).toMatchObject({
        name: 'Renamed',
        address: 'Other 2',
        createdAt: seededAt,
      });
    });

    it('maps a field key to its snake_case column name', () => {
      write((writer) => {
        insertEntity(writer, 'floor', floorRow());
        updateEntity(writer, 'floor', FLOOR_ID, { sortOrder: 3 });
      });

      expect(contents(opened.database).changeLog.at(-1)?.changedFields).toBe('["sort_order"]');
    });

    it('lists only the values that really changed, including one set to null', () => {
      write((writer) =>
        updateEntity(writer, 'property', PROPERTY_ID, { name: 'Synthetic house', address: null }),
      );

      expect(contents(opened.database).changeLog.at(-1)?.changedFields).toBe('["address"]');
    });

    it.each([
      ['equal values', { name: 'Synthetic house', address: 'Synthetic street 1' }],
      ['an empty patch', {}],
      ['undefined values', { name: undefined }],
    ])('writes nothing for %s', (_case, patch: EntityPatch<'property'>) => {
      const before = contents(opened.database);

      const outcome = write((writer) => updateEntity(writer, 'property', PROPERTY_ID, patch));

      expect(outcome).toEqual({ changed: false, row: storedAt(propertyRow(), seededAt) });
      expect(contents(opened.database)).toEqual(before);
      expect(encodeChangedFields).not.toHaveBeenCalled();
    });

    it('checks enum values and logs a changed one', () => {
      write((writer) => insertEntity(writer, 'photo', photoRow()));
      const patch = { stage: 'roof' } as unknown as EntityPatch<'photo'>;

      const rejection = rejectionOf(() =>
        write((writer) => updateEntity(writer, 'photo', PHOTO_ID, patch)),
      );
      write((writer) => updateEntity(writer, 'photo', PHOTO_ID, { stage: 'finished' }));

      expect(rejection).toMatchObject({ code: 'unknownEnumValue', column: 'stage' });
      expect(contents(opened.database).changeLog.at(-1)?.changedFields).toBe('["stage"]');
    });

    it('refuses an own __proto__ key in a patch as unknownField', () => {
      const patch = { name: 'Renamed', ...PROTO_KEY_INPUT } as EntityPatch<'property'>;

      const rejection = rejectionOf(() =>
        write((writer) => updateEntity(writer, 'property', PROPERTY_ID, patch)),
      );

      expect(rejection).toMatchObject({ code: 'unknownField', entity: 'property' });
      expect(storedProperty(opened.database)?.name).toBe('Synthetic house');
    });

    it('refuses null for a NOT NULL column as missingField and keeps the Writer usable', () => {
      const patch = { name: null } as unknown as EntityPatch<'property'>;

      const rejection = write((writer) => {
        const error = rejectionOf(() => updateEntity(writer, 'property', PROPERTY_ID, patch));
        updateEntity(writer, 'property', PROPERTY_ID, { address: null });
        return error;
      });

      expect(rejection).toMatchObject({ code: 'missingField', entity: 'property', column: null });
      expect(rejection.message).not.toContain('name');
      expect(storedProperty(opened.database)).toMatchObject({
        name: 'Synthetic house',
        address: null,
      });
    });

    it.each(['id', 'createdAt', 'updatedAt', 'deletedAt', 'trashGroupId', 'toString', 'secret'])(
      'refuses the key %s in a patch',
      (key) => {
        const patch = { [key]: CREATED_AT } as EntityPatch<'property'>;

        const rejection = rejectionOf(() =>
          write((writer) => updateEntity(writer, 'property', PROPERTY_ID, patch)),
        );

        expect(rejection).toMatchObject({ code: 'unknownField', entity: 'property' });
      },
    );

    it('refuses a trash group marker in a patch before SQL and leaves the row as it was', () => {
      const before = contents(opened.database);
      const patch = { name: 'Renamed', trashGroupId: PROPERTY_ID } as EntityPatch<'property'>;

      const rejection = rejectionOf(() =>
        write((writer) => updateEntity(writer, 'property', PROPERTY_ID, patch)),
      );

      expect(rejection).toMatchObject({ code: 'unknownField', entity: 'property', column: null });
      expect(contents(opened.database)).toEqual(before);
    });

    // ADR-0026, point 1: an active row's marker is ignored, not cleared, and never handed out.
    it('keeps the stored marker of an active row and leaves it out of the returned row', () => {
      setStoredMarker(opened, PROPERTY_ID, 'synthetic-stale-group');

      const outcome = write((writer) =>
        updateEntity(writer, 'property', PROPERTY_ID, { name: 'Renamed' }),
      );

      expect(outcome.changed).toBe(true);
      expect(outcome.row).not.toHaveProperty('trashGroupId');
      expect(storedProperty(opened.database)).toMatchObject({
        name: 'Renamed',
        trashGroupId: 'synthetic-stale-group',
      });
      expect(contents(opened.database).changeLog.at(-1)?.changedFields).toBe('["name"]');
    });

    it('throws entity-not-found for a missing row and leaves the Writer usable', () => {
      const error = write((writer) => {
        const notFound = databaseErrorOf(() =>
          updateEntity(writer, 'property', MISSING_ID, { name: 'Renamed' }),
        );
        updateEntity(writer, 'property', PROPERTY_ID, { name: 'Renamed' });
        return notFound;
      });

      expect(error.detail).toEqual({
        code: 'entity-not-found',
        entity: 'property',
        id: MISSING_ID,
      });
      expect(storedProperty(opened.database)?.name).toBe('Renamed');
    });

    it('throws entity-deleted for a row in the trash and writes nothing', () => {
      write((writer) => softDeleteEntity(writer, 'property', PROPERTY_ID));
      const before = contents(opened.database);

      const error = databaseErrorOf(() =>
        write((writer) => updateEntity(writer, 'property', PROPERTY_ID, { name: 'Renamed' })),
      );

      expect(error.detail).toEqual({ code: 'entity-deleted', entity: 'property', id: PROPERTY_ID });
      expect(contents(opened.database)).toEqual(before);
    });

    it('rolls back cleanly when encodeChangedFields throws inside the transaction', () => {
      const before = contents(opened.database);
      const encoderError = new RangeError('synthetic encoder failure');
      vi.mocked(encodeChangedFields).mockImplementationOnce(() => {
        throw encoderError;
      });

      const error = thrownBy(() =>
        write((writer) => {
          insertEntity(writer, 'property', propertyRow(OTHER_PROPERTY_ID));
          updateEntity(writer, 'property', PROPERTY_ID, { name: 'Renamed' });
        }),
      );

      expect(error).toBe(encoderError);
      expect(contents(opened.database)).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('fails the write and rolls back when the UPDATE returns no row (#127)', () => {
      opened.client.exec(
        'CREATE TRIGGER skip_update BEFORE UPDATE ON property BEGIN SELECT RAISE(IGNORE); END',
      );
      const before = contents(opened.database);

      const error = databaseErrorOf(() =>
        write((writer) => {
          insertEntity(writer, 'property', propertyRow(OTHER_PROPERTY_ID));
          updateEntity(writer, 'property', PROPERTY_ID, { name: 'Renamed' });
        }),
      );

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'property',
      });
      expect(error.cause).toBeInstanceOf(RangeError);
      expect(contents(opened.database)).toEqual(before);
    });
  });

  describe('softDeleteEntity', () => {
    beforeEach(seedProperty);

    it('sets deleted_at and updated_at to the time of its delete entry', () => {
      const now = write((writer) => {
        softDeleteEntity(writer, 'property', PROPERTY_ID);
        return writer.now;
      });

      expect(storedProperty(opened.database)).toMatchObject({
        deletedAt: now,
        updatedAt: now,
        trashGroupId: PROPERTY_ID,
      });
      expect(contents(opened.database).changeLog.at(-1)).toMatchObject({
        entity: 'property',
        entityId: PROPERTY_ID,
        op: 'delete',
        changedFields: null,
        changedAt: now,
      });
    });

    // ADR-0026, point 1: a single-row delete is a group of one, its root the row itself.
    it('overwrites the stored marker of an active row with its own id', () => {
      setStoredMarker(opened, PROPERTY_ID, 'synthetic-stale-group');

      write((writer) => softDeleteEntity(writer, 'property', PROPERTY_ID));

      expect(storedProperty(opened.database)?.trashGroupId).toBe(PROPERTY_ID);
    });

    // The timestamps, the marker and the delete entry commit together or not at all.
    it('rolls back deleted_at and the marker together when the delete entry fails', () => {
      const before = contents(opened.database);
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() =>
        write((writer) => softDeleteEntity(writer, 'property', PROPERTY_ID)),
      );

      expect(error.detail).toMatchObject({ code: 'write-failed', entity: 'change_log' });
      expect(storedProperty(opened.database)).toMatchObject({
        deletedAt: null,
        trashGroupId: null,
      });
      expect(contents(opened.database)).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('lets a cascade of deletes in one transaction share one changed_at', () => {
      write((writer) => {
        insertEntity(writer, 'floor', floorRow());
        insertEntity(writer, 'room', roomRow());
      });

      const now = write((writer) => {
        softDeleteEntity(writer, 'room', ROOM_ID);
        softDeleteEntity(writer, 'floor', FLOOR_ID);
        softDeleteEntity(writer, 'property', PROPERTY_ID);
        return writer.now;
      });

      const { properties, floors, rooms, changeLog: entries } = contents(opened.database);
      const deletes = entries.filter((entry) => entry.op === 'delete');
      expect(deletes.map((entry) => [entry.entity, entry.changedAt])).toEqual([
        ['room', now],
        ['floor', now],
        ['property', now],
      ]);
      for (const row of [...properties, ...floors, ...rooms]) {
        expect(row).toMatchObject({ deletedAt: now, updatedAt: now });
      }
    });

    it.each([
      ['entity-not-found', MISSING_ID],
      ['entity-deleted', PROPERTY_ID],
    ])('throws %s and writes nothing', (code, id) => {
      write((writer) => softDeleteEntity(writer, 'property', PROPERTY_ID));
      const before = contents(opened.database);

      const error = databaseErrorOf(() =>
        write((writer) => softDeleteEntity(writer, 'property', id)),
      );

      expect(error.detail).toEqual({ code, entity: 'property', id });
      expect(contents(opened.database)).toEqual(before);
    });

    it('fails the write and rolls back when the UPDATE changes no row (#133)', () => {
      opened.client.exec(
        'CREATE TRIGGER skip_delete BEFORE UPDATE ON property WHEN NEW.deleted_at IS NOT NULL BEGIN SELECT RAISE(IGNORE); END',
      );
      const before = contents(opened.database);

      const error = databaseErrorOf(() =>
        write((writer) => {
          insertEntity(writer, 'property', propertyRow(OTHER_PROPERTY_ID));
          softDeleteEntity(writer, 'property', PROPERTY_ID);
        }),
      );

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'property',
      });
      expect(error.cause).toBeInstanceOf(RangeError);
      const after = contents(opened.database);
      expect(after).toEqual(before);
      expect(after.changeLog.filter((entry) => entry.op === 'delete')).toEqual([]);
      expect(storedProperty(opened.database)?.deletedAt).toBeNull();
      expect(opened.client.inTransaction).toBe(false);
    });
  });

  describe('readActiveRow', () => {
    beforeEach(seedProperty);

    it('returns the active row, typed as its table selects it, and writes nothing', () => {
      const before = contents(opened.database);

      const row = write((writer) => readActiveRow(writer, 'property', PROPERTY_ID));

      expectTypeOf(row).toEqualTypeOf<SyncedRow<'property'>>();
      expect(storedProperty(opened.database)).toEqual({ ...row, trashGroupId: null });
      expect(row).not.toHaveProperty('trashGroupId');
      expect(contents(opened.database)).toEqual(before);
    });

    it('throws entity-not-found and entity-deleted and leaves the Writer usable', () => {
      write((writer) => {
        insertEntity(writer, 'property', propertyRow(OTHER_PROPERTY_ID));
        softDeleteEntity(writer, 'property', OTHER_PROPERTY_ID);
      });

      const [notFound, deleted] = write((writer) => {
        const errors = [
          databaseErrorOf(() => readActiveRow(writer, 'property', MISSING_ID)),
          databaseErrorOf(() => readActiveRow(writer, 'property', OTHER_PROPERTY_ID)),
        ];
        updateEntity(writer, 'property', PROPERTY_ID, { name: 'Renamed' });
        return errors;
      });

      expect(notFound?.detail).toEqual({
        code: 'entity-not-found',
        entity: 'property',
        id: MISSING_ID,
      });
      expect(deleted?.detail).toEqual({
        code: 'entity-deleted',
        entity: 'property',
        id: OTHER_PROPERTY_ID,
      });
      expect(storedProperty(opened.database)?.name).toBe('Renamed');
    });
  });

  describe('the storage rules of ADR-0012 R6 (#93)', () => {
    beforeEach(seedProperty);

    /** The stored size in bytes of `column` of each property, by ID, as SQLite counts it. */
    const storedBytes = (column: 'name' | 'address'): unknown =>
      opened.client
        .prepare(`SELECT id, length(CAST(${column} AS BLOB)) AS bytes FROM property ORDER BY id`)
        .all();

    const insertRawProperty = (address: string): void => {
      opened.client
        .prepare(
          `INSERT INTO property (id, name, address, created_at, updated_at)
           VALUES (?, 'Synthetic house', ?, ?, ?)`,
        )
        .run(OTHER_PROPERTY_ID, address, CREATED_AT, CREATED_AT);
    };

    /** `op` and `changed_fields` of every entry for `entityId`, in order. */
    const entriesFor = (entityId: EntityId) =>
      contents(opened.database)
        .changeLog.filter((entry) => entry.entityId === entityId)
        .map(({ op, changedFields }) => ({ op, changedFields }));

    it('1: writes a string of exactly 1 MiB in UTF-8 on insert and on update', () => {
      const entriesBefore = contents(opened.database).changeLog.length;

      write((writer) => {
        insertEntity(writer, 'property', {
          ...propertyRow(OTHER_PROPERTY_ID),
          address: textOfMaxBytes('a', 1),
        });
        updateEntity(writer, 'property', PROPERTY_ID, { address: textOfMaxBytes('b', 1) });
      });

      expect(storedBytes('address')).toEqual([
        { id: PROPERTY_ID, bytes: TEXT_VALUE_MAX_BYTES },
        { id: OTHER_PROPERTY_ID, bytes: TEXT_VALUE_MAX_BYTES },
      ]);
      expect(contents(opened.database).changeLog).toHaveLength(entriesBefore + 2);
    });

    it('1: refuses 1 MiB + 1 byte on insert as valueTooLarge: no row, no entry, Writer usable', () => {
      const before = contents(opened.database);

      const rejection = write((writer) => {
        const error = rejectionOf(() =>
          insertEntity(writer, 'property', {
            ...propertyRow(OTHER_PROPERTY_ID),
            address: OVERSIZED_TEXT,
          }),
        );
        insertEntity(writer, 'floor', floorRow());
        return error;
      });

      expect(rejection).toMatchObject({
        code: 'valueTooLarge',
        entity: 'property',
        column: 'address',
      });
      const after = contents(opened.database);
      expect(after.properties).toEqual(before.properties);
      expect(after.floors.map((stored) => stored.id)).toEqual([FLOOR_ID]);
      expect(after.changeLog).toHaveLength(before.changeLog.length + 1);
      expect(after.changeLog.at(-1)).toMatchObject({ entity: 'floor', op: 'insert' });
    });

    it('1: refuses 1 MiB + 1 byte on update as valueTooLarge: row unchanged, no entry, Writer usable', () => {
      const before = contents(opened.database);

      const rejection = write((writer) => {
        const error = rejectionOf(() =>
          updateEntity(writer, 'property', PROPERTY_ID, { address: OVERSIZED_TEXT }),
        );
        updateEntity(writer, 'property', PROPERTY_ID, { name: 'Renamed' });
        return error;
      });

      expect(rejection).toMatchObject({
        code: 'valueTooLarge',
        entity: 'property',
        column: 'address',
      });
      expect(storedProperty(opened.database)).toMatchObject({
        name: 'Renamed',
        address: 'Synthetic street 1',
      });
      const entries = contents(opened.database).changeLog;
      expect(entries).toHaveLength(before.changeLog.length + 1);
      expect(entries.at(-1)?.changedFields).toBe('["name"]');
    });

    it.each([
      ['two-byte characters (\u00e4)', textOfMaxBytes('\u00e4', 2)],
      ['four-byte characters (emoji)', textOfMaxBytes('\u{1f3e0}', 4)],
    ])(
      '2: measures UTF-8 bytes as SQLite stores them, not UTF-16 code units, for %s',
      (_case, exact) => {
        const oneCodeUnitMore = `${exact}a`;
        expect(oneCodeUnitMore.length).toBeLessThan(TEXT_VALUE_MAX_BYTES);

        const rejection = rejectionOf(() =>
          write((writer) =>
            updateEntity(writer, 'property', PROPERTY_ID, { name: oneCodeUnitMore }),
          ),
        );
        write((writer) => updateEntity(writer, 'property', PROPERTY_ID, { name: exact }));

        expect(rejection).toMatchObject({ code: 'valueTooLarge', column: 'name' });
        expect(storedBytes('name')).toEqual([{ id: PROPERTY_ID, bytes: TEXT_VALUE_MAX_BYTES }]);
      },
    );

    it('2: counts a lone surrogate as three bytes, checking the size before refusing it (#98)', () => {
      // Exactly 1 MiB as counted; better-sqlite3 would store each surrogate as U+FFFD.
      const exact = `${'\ud800'.repeat(349_525)}a`;
      const oneCodeUnitMore = `${exact}a`;
      expect(oneCodeUnitMore.length).toBeLessThan(TEXT_VALUE_MAX_BYTES);

      const [tooLarge, lone] = [oneCodeUnitMore, exact].map((name) =>
        rejectionOf(() =>
          write((writer) => updateEntity(writer, 'property', PROPERTY_ID, { name })),
        ),
      );

      expect(tooLarge).toMatchObject({ code: 'valueTooLarge', column: 'name' });
      expect(lone).toMatchObject({ code: 'loneSurrogate', column: 'name' });
      expect(storedProperty(opened.database)?.name).toBe('Synthetic house');
    });

    it('4: names neither the value, nor a part of it, nor its size', () => {
      const rejection = rejectionOf(() =>
        write((writer) =>
          updateEntity(writer, 'property', PROPERTY_ID, { address: OVERSIZED_TEXT }),
        ),
      );

      const said = [rejection.message, JSON.stringify(rejection)];
      expect(Object.keys(rejection).sort()).toEqual(['code', 'column', 'entity', 'name']);
      for (const text of said) {
        expect(text).not.toContain(OVERSIZED_MARKER);
        expect(text).not.toContain('aaaa');
        expect(text).not.toMatch(/1048577|1048576|1 ?MiB/);
      }
    });

    it.each([
      ['a Uint8Array', () => Uint8Array.of(0x61, 0x62)],
      ['a Date', () => new Date(CREATED_AT)],
    ])(
      'refuses %s for a TEXT column as wrongValueType on insert and update, before SQL',
      (_case, makeValue) => {
        const before = contents(opened.database);
        const row = {
          ...propertyRow(OTHER_PROPERTY_ID),
          address: makeValue(),
        } as unknown as NewRow<'property'>;
        const patch = { address: makeValue() } as unknown as EntityPatch<'property'>;

        const rejections = write((writer) => {
          const refused = [
            rejectionOf(() => insertEntity(writer, 'property', row)),
            rejectionOf(() => updateEntity(writer, 'property', PROPERTY_ID, patch)),
          ];
          insertEntity(writer, 'floor', floorRow());
          return refused;
        });

        for (const rejection of rejections) {
          expect(rejection).toMatchObject({
            code: 'wrongValueType',
            entity: 'property',
            column: 'address',
          });
        }
        const after = contents(opened.database);
        expect(after.properties).toEqual(before.properties);
        expect(after.changeLog).toHaveLength(before.changeLog.length + 1);
        expect(after.changeLog.at(-1)).toMatchObject({ entity: 'floor', op: 'insert' });
      },
    );

    it('refuses an id that is no string as wrongValueType', () => {
      const row = { ...propertyRow(), id: 42 } as unknown as NewRow<'property'>;

      const rejection = rejectionOf(() => write((writer) => insertEntity(writer, 'property', row)));

      expect(rejection).toMatchObject({ code: 'wrongValueType', column: 'id' });
    });

    it('updates another column of a row stored over 1 MiB, refuses a patch repeating it, and soft-deletes it', () => {
      insertRawProperty(OVERSIZED_TEXT);

      const repeated = rejectionOf(() =>
        write((writer) =>
          updateEntity(writer, 'property', OTHER_PROPERTY_ID, {
            name: 'Renamed',
            address: OVERSIZED_TEXT,
          }),
        ),
      );
      const outcome = write((writer) =>
        updateEntity(writer, 'property', OTHER_PROPERTY_ID, { name: 'Renamed' }),
      );
      write((writer) => softDeleteEntity(writer, 'property', OTHER_PROPERTY_ID));

      expect(repeated).toMatchObject({ code: 'valueTooLarge', column: 'address' });
      expect(outcome.changed).toBe(true);
      expect(entriesFor(OTHER_PROPERTY_ID)).toEqual([
        { op: 'update', changedFields: '["name"]' },
        { op: 'delete', changedFields: null },
      ]);
      expect(storedProperty(opened.database, OTHER_PROPERTY_ID)).toMatchObject({
        name: 'Renamed',
        address: OVERSIZED_TEXT,
      });
      expect(storedProperty(opened.database, OTHER_PROPERTY_ID)?.deletedAt).not.toBeNull();
    });

    it.each([
      ['a fraction', 1.5],
      ['2^53', 2 ** 53],
      ['-(2^53)', -(2 ** 53)],
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ['a numeric string', '3'],
    ])(
      'refuses %s for an INTEGER column as unsafeInteger, before SQL, keeping the Writer usable',
      (_case, sortOrder) => {
        const row = { ...floorRow(), sortOrder } as NewRow<'floor'>;

        const rejection = write((writer) => {
          const error = rejectionOf(() => insertEntity(writer, 'floor', row));
          insertEntity(writer, 'floor', floorRow());
          return error;
        });

        expect(rejection).toMatchObject({
          code: 'unsafeInteger',
          entity: 'floor',
          column: 'sort_order',
        });
        expect(contents(opened.database).floors.map((stored) => stored.sortOrder)).toEqual([0]);
      },
    );

    it('refuses an unsafe integer on update and leaves the row as it was', () => {
      write((writer) => insertEntity(writer, 'floor', floorRow()));
      const before = contents(opened.database);

      const rejection = rejectionOf(() =>
        write((writer) => updateEntity(writer, 'floor', FLOOR_ID, { sortOrder: 0.5 })),
      );

      expect(rejection).toMatchObject({ code: 'unsafeInteger', column: 'sort_order' });
      expect(contents(opened.database)).toEqual(before);
    });

    it('writes ±(2^53−1) as INTEGER, and null for a nullable INTEGER column', () => {
      write((writer) => {
        insertEntity(writer, 'floor', { ...floorRow(), sortOrder: Number.MAX_SAFE_INTEGER });
        insertEntity(writer, 'room', { ...roomRow(), sortOrder: Number.MIN_SAFE_INTEGER });
        insertEntity(writer, 'wall', wallRow());
      });

      const stored = opened.client
        .prepare(
          `SELECT f.sort_order AS floorOrder, typeof(f.sort_order) AS floorType,
             r.sort_order AS roomOrder, typeof(r.sort_order) AS roomType,
             typeof(w.width_cm) AS widthType
           FROM floor f, room r, wall w`,
        )
        .get();
      expect(stored).toEqual({
        floorOrder: Number.MAX_SAFE_INTEGER,
        floorType: 'integer',
        roomOrder: Number.MIN_SAFE_INTEGER,
        roomType: 'integer',
        widthType: 'null',
      });
    });

    it.each([
      ['REAL 1.5', 1.5, 'real'],
      ['INTEGER 2^60', 2 ** 60, 'integer'],
    ])(
      'updates another column of a floor stored with sort_order %s and soft-deletes it',
      (_case, sortOrder, storedType) => {
        opened.client
          .prepare(
            `INSERT INTO floor (id, property_id, name, sort_order, created_at, updated_at)
             VALUES (?, ?, 'Synthetic floor', ?, ?, ?)`,
          )
          .run(FLOOR_ID, PROPERTY_ID, sortOrder, CREATED_AT, CREATED_AT);

        write((writer) => updateEntity(writer, 'floor', FLOOR_ID, { name: 'Renamed floor' }));
        write((writer) => softDeleteEntity(writer, 'floor', FLOOR_ID));

        expect(entriesFor(FLOOR_ID)).toEqual([
          { op: 'update', changedFields: '["name"]' },
          { op: 'delete', changedFields: null },
        ]);
        const stored = opened.client
          .prepare(
            `SELECT name, typeof(sort_order) AS type, sort_order = ? AS same,
               deleted_at IS NOT NULL AS deleted
             FROM floor`,
          )
          .get(sortOrder);
        expect(stored).toEqual({ name: 'Renamed floor', type: storedType, same: 1, deleted: 1 });
      },
    );
  });

  describe('acceptance criteria of #47', () => {
    beforeEach(seedProperty);

    it.each(WRITES)(
      '1a: %s leaves neither the change nor its entry when the callback throws after it',
      (_name, change) => {
        const before = contents(opened.database);
        const forced = new Error('synthetic failure after the entity write');

        const error = thrownBy(() =>
          write((writer) => {
            change(writer);
            throw forced;
          }),
        );

        expect(error).toBe(forced);
        expect(contents(opened.database)).toEqual(before);
      },
    );

    it.each(WRITES)(
      '1b: %s leaves neither the change nor its entry when writing the entry fails',
      (_name, change) => {
        const before = contents(opened.database);
        opened.client.exec(
          `CREATE TEMP TRIGGER fail_change_log BEFORE INSERT ON change_log
           BEGIN SELECT RAISE(ABORT, 'synthetic change_log failure'); END`,
        );

        const error = databaseErrorOf(() => write(change));

        expect(error.detail).toEqual({
          code: 'write-failed',
          step: 'statement',
          reason: 'error',
          entity: 'change_log',
        });
        expect(contents(opened.database)).toEqual(before);
        expect(opened.client.inTransaction).toBe(false);
      },
    );

    it('2: changed_at equals updated_at (and deleted_at) with a clock that moves on every call', () => {
      write((writer) => updateEntity(writer, 'property', PROPERTY_ID, { name: 'Renamed' }));
      const updated = storedProperty(opened.database);
      const updateEntry = contents(opened.database).changeLog.at(-1);
      write((writer) => softDeleteEntity(writer, 'property', PROPERTY_ID));
      const deleted = storedProperty(opened.database);
      const deleteEntry = contents(opened.database).changeLog.at(-1);

      expect(updateEntry?.changedAt).toBe(updated?.updatedAt);
      expect(deleteEntry?.changedAt).toBe(deleted?.updatedAt);
      expect(deleteEntry?.changedAt).toBe(deleted?.deletedAt);
      // Each transaction read its own time, so the equalities above are no coincidence.
      expect(deleteEntry?.changedAt).toBeGreaterThan(updateEntry?.changedAt ?? Infinity);
      expect(updated?.updatedAt).toBeGreaterThan(CREATED_AT);
    });

    it('3: synced_at is NULL in every entry', () => {
      for (const [, change] of WRITES) write(change);

      const storedSyncedAt = opened.client
        .prepare('SELECT synced_at AS syncedAt FROM change_log')
        .all();
      expect(storedSyncedAt).toEqual([
        { syncedAt: null },
        { syncedAt: null },
        { syncedAt: null },
        { syncedAt: null },
      ]);
    });

    it('maps every entry it wrote back through toChangeLogEntry', () => {
      const [, update, softDelete] = WRITES.map(([, change]) => change);
      if (update === undefined || softDelete === undefined) throw new Error('missing writes');
      write(update);
      write(softDelete);

      const entries = contents(opened.database).changeLog.map(toChangeLogEntry);

      expect(
        entries.map(({ entity, op, changedFields }) => ({ entity, op, changedFields })),
      ).toEqual([
        { entity: 'property', op: 'insert', changedFields: null },
        { entity: 'property', op: 'update', changedFields: ['name'] },
        { entity: 'property', op: 'delete', changedFields: null },
      ]);
      expect(entries.every((entry) => entry.deviceId === opened.deviceId)).toBe(true);
    });
  });

  it('types a new row without timestamps, and the rows the helpers return', () => {
    expectTypeOf<NewRow<'property'>>().toEqualTypeOf<{
      id: string;
      name: string;
      address: string | null;
      coverPhotoId: string | null;
    }>();
    expectTypeOf(insertEntity<'room'>).returns.toEqualTypeOf<SyncedRow<'room'>>();
    expectTypeOf(updateEntity<'room'>).returns.toEqualTypeOf<UpdateOutcome<'room'>>();
    expectTypeOf<UpdateOutcome<'room'>['row']>().toEqualTypeOf<SyncedRow<'room'>>();
  });

  it('types a patch without sync fields', () => {
    expectTypeOf<EntityPatch<'property'>>().toEqualTypeOf<{
      name?: string;
      address?: string | null;
      coverPhotoId?: string | null;
    }>();
  });
});

describe('acceptance criterion 4 of #47: device_id after reopening', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-entity-writes-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  /** One app start that writes `change`, and the device IDs stored in `change_log` after it. */
  function startAndWrite(path: string, change: (writer: Writer) => void): string[] {
    const db = openFileDatabase(path);
    try {
      const { database } = runMigrations(db, {
        clock: steppingClock(),
        copyBeforeMigrating: { kind: 'none' },
      });
      if (database === null) throw new Error('expected the bundled migrations to run to the end');
      const deviceId = ensureDeviceId(database, newDeviceId);
      writeTransaction({ db: database, clock: steppingClock(), deviceId }, change);
      return database
        .select()
        .from(changeLog)
        .all()
        .map((entry) => entry.deviceId);
    } finally {
      db.$client.close();
    }
  }

  const newDeviceId = vi.fn((): EntityId => DEVICE_ID);

  it('writes the same device_id into entries before and after a reopen', () => {
    const path = join(directory, 'home.db');
    startAndWrite(path, (writer) => insertEntity(writer, 'property', propertyRow()));

    const deviceIds = startAndWrite(path, (writer) =>
      updateEntity(writer, 'property', PROPERTY_ID, { name: 'Renamed' }),
    );

    expect(deviceIds).toEqual([DEVICE_ID, DEVICE_ID]);
    expect(newDeviceId).toHaveBeenCalledTimes(1);
  });
});

describe('the entity of write-failed', () => {
  it('is a synced table, change_log or null', () => {
    type Entity = Extract<DatabaseError['detail'], { code: 'write-failed' }>['entity'];
    expectTypeOf<Entity>().toEqualTypeOf<SyncedEntity | 'change_log' | null>();
  });
});
