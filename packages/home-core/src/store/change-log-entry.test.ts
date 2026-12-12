import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseError, type DatabaseErrorDetail } from '../database/errors';
import { runMigrations } from '../migrations/runner';
import { changeLog } from '../schema';
import { SYNCED_ENTITIES, type Clock } from '../sync';
import { openInMemoryDatabase, type InMemoryDatabase } from '../testing/in-memory-database';
import { toChangeLogEntry } from './change-log-entry';

// Synthetic data only.
const NOW = Date.parse('2026-11-23T10:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };
const DEVICE_ID = '0190a8f2-0000-7000-8000-00000000d001';
const ENTITY_ID = '0190a8f2-0000-7000-8000-000000000001';

let db: InMemoryDatabase;

beforeEach(() => {
  db = openInMemoryDatabase();
  runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' } });
});

afterEach(() => {
  db.$client.close();
});

/** Inserts a row through the driver, so values Drizzle's types refuse can be stored too. */
function insertRaw(values: { entity: string; op: string; changedFields: string | null }): number {
  const result = db.$client
    .prepare(
      `INSERT INTO change_log (entity, entity_id, op, changed_fields, changed_at, device_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(values.entity, ENTITY_ID, values.op, values.changedFields, NOW, DEVICE_ID);
  return Number(result.lastInsertRowid);
}

function readEntry(id: number) {
  const [row] = db.select().from(changeLog).where(eq(changeLog.id, id)).all();
  if (row === undefined) throw new Error(`no change_log row ${id}`);
  return toChangeLogEntry(row);
}

function readError(id: number): DatabaseErrorDetail {
  try {
    readEntry(id);
  } catch (error) {
    if (error instanceof DatabaseError) return error.detail;
    throw error;
  }
  throw new Error('expected a DatabaseError');
}

describe('toChangeLogEntry', () => {
  it('maps every column of an update, field for field', () => {
    db.insert(changeLog)
      .values({
        entity: 'property',
        entityId: ENTITY_ID,
        op: 'update',
        changedFields: '["address","name"]',
        changedAt: NOW,
        deviceId: DEVICE_ID,
      })
      .run();

    const entry = readEntry(1);

    expect(entry).toStrictEqual({
      id: 1,
      entity: 'property',
      entityId: ENTITY_ID,
      op: 'update',
      changedFields: ['address', 'name'],
      changedAt: NOW,
      deviceId: DEVICE_ID,
      syncedAt: null,
    });
    expect(Object.isFrozen(entry)).toBe(true);
    expect(Object.isFrozen(entry.changedFields)).toBe(true);
  });

  it.each(['insert', 'delete', 'purge'])('reads %s with changedFields null', (op) => {
    const id = insertRaw({ entity: 'photo', op, changedFields: null });

    expect(readEntry(id)).toMatchObject({ op, changedFields: null });
  });

  it.each(SYNCED_ENTITIES)('reads the entity %s', (entity) => {
    const id = insertRaw({ entity, op: 'insert', changedFields: null });

    expect(readEntry(id).entity).toBe(entity);
  });

  it('keeps a stored synced_at', () => {
    const id = insertRaw({ entity: 'room', op: 'insert', changedFields: null });
    db.run(sql`UPDATE change_log SET synced_at = ${NOW + 1} WHERE id = ${id}`);

    expect(readEntry(id).syncedAt).toBe(NOW + 1);
  });

  it.each(['house', 'Property', 'change_log', 'device_local', ''])(
    'rejects the unknown entity %j with table, id and column',
    (entity) => {
      const id = insertRaw({ entity, op: 'insert', changedFields: null });

      expect(readError(id)).toStrictEqual({
        code: 'unknown-enum-value',
        table: 'change_log',
        id,
        column: 'entity',
      });
    },
  );

  it.each(['restore', 'INSERT', ''])('rejects the unknown op %j', (op) => {
    const id = insertRaw({ entity: 'wall', op, changedFields: null });

    expect(readError(id)).toStrictEqual({
      code: 'unknown-enum-value',
      table: 'change_log',
      id,
      column: 'op',
    });
  });

  it.each([
    { op: 'update', changedFields: null, reason: 'missing' },
    { op: 'update', changedFields: '[]', reason: 'empty' },
    { op: 'update', changedFields: 'name', reason: 'not-json' },
    { op: 'update', changedFields: `["name"${' '.repeat(4096)}]`, reason: 'too-long' },
    { op: 'insert', changedFields: '["name"]', reason: 'unexpected' },
    { op: 'delete', changedFields: '["deleted_at"]', reason: 'unexpected' },
  ])(
    'rejects $op with a changed_fields that breaks the format as invalid-stored-value, reason $reason',
    ({ op, changedFields, reason }) => {
      const id = insertRaw({ entity: 'floor', op, changedFields });

      expect(readError(id)).toStrictEqual({
        code: 'invalid-stored-value',
        table: 'change_log',
        id,
        column: 'changed_fields',
        reason,
      });
    },
  );

  it('keeps the stored value out of the error', () => {
    const id = insertRaw({ entity: 'floor', op: 'update', changedFields: '["Synthetic Secret"]' });

    let caught: unknown;
    try {
      readEntry(id);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DatabaseError);
    expect(caught instanceof DatabaseError && caught.message).toBe('invalid-stored-value');
    expect(JSON.stringify(caught)).not.toContain('Synthetic Secret');
    expect(JSON.stringify(caught instanceof DatabaseError && caught.detail)).not.toContain(
      'Synthetic Secret',
    );
  });
});
