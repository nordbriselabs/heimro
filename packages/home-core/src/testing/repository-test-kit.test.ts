import { describe, expect, it } from 'vitest';
import { DatabaseError } from '../database/errors';
import { property } from '../schema/tables';
import { EntityWriteRejectedError } from '../store/entity-writes';
import { writeTransaction, type WriteContext } from '../store/transaction';
import { openMigratedDatabase, type MigratedTestDatabase } from './migrated-database';
import {
  CHANGE_LOG_FAILURE_MESSAGE,
  CLOCK_STEP_MS,
  databaseErrorOf,
  failChangeLogInserts,
  patchOf,
  refusedBeforeSql,
  refuseOnInsertAndUpdate,
  rejectionOf,
  steppingClock,
  TEST_START,
  trashRow,
  valueOf,
  withValue,
  WITNESS_CONTACT_ID,
} from './repository-test-kit';

// Synthetic IDs, in the order SQLite sorts them.
const ACTIVE_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const TRASHED_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';

describe('steppingClock', () => {
  it('moves on by one step per call and remembers every time', () => {
    const clock = steppingClock();

    const first = clock.now().getTime();
    const second = clock.now().getTime();

    expect([first, second]).toEqual([TEST_START + CLOCK_STEP_MS, TEST_START + 2 * CLOCK_STEP_MS]);
    expect(clock.readings).toEqual([first, second]);
  });
});

describe('valueOf', () => {
  it('returns the value of a success', () => {
    expect(valueOf({ ok: true, value: 'synthetic' })).toBe('synthetic');
  });

  it('fails with the error of a failure', () => {
    expect(() => valueOf({ ok: false, error: { code: 'required' } })).toThrow(
      'expected success, got {"code":"required"}',
    );
  });
});

describe('databaseErrorOf', () => {
  it('returns the DatabaseError thrown', () => {
    const thrown = new DatabaseError({ code: 'read-failed', entity: 'floor' });

    expect(
      databaseErrorOf(() => {
        throw thrown;
      }),
    ).toBe(thrown);
  });

  it('fails for another error and when nothing is thrown', () => {
    expect(() =>
      databaseErrorOf(() => {
        throw new TypeError('synthetic');
      }),
    ).toThrow('expected a thrown DatabaseError, got TypeError: synthetic');
    expect(() => databaseErrorOf(() => 'returned')).toThrow('expected a throw');
  });
});

describe('rejectionOf', () => {
  it('returns the EntityWriteRejectedError thrown and fails for a DatabaseError', () => {
    const thrown = new EntityWriteRejectedError('invalidId', 'floor', 'id');

    expect(
      rejectionOf(() => {
        throw thrown;
      }),
    ).toBe(thrown);
    expect(() =>
      rejectionOf(() => {
        throw new DatabaseError({ code: 'read-failed', entity: 'floor' });
      }),
    ).toThrow('expected a thrown EntityWriteRejectedError, got DatabaseError: read-failed');
  });
});

describe('withValue and patchOf', () => {
  it('withValue copies the row with the one key set to any value, leaving the row as it was', () => {
    const row = { id: ACTIVE_ID, name: 'Synthetic' };

    expect(withValue(row, 'name', 7)).toEqual({ id: ACTIVE_ID, name: 7 });
    expect(row).toEqual({ id: ACTIVE_ID, name: 'Synthetic' });
  });

  it('patchOf sets exactly the one key', () => {
    expect(patchOf<'floor'>('sortOrder', 'synthetic')).toEqual({ sortOrder: 'synthetic' });
  });
});

describe('refusedBeforeSql and refuseOnInsertAndUpdate', () => {
  const refusal = new EntityWriteRejectedError('invalidId', 'floor', 'id');
  const refuse = (): never => {
    throw refusal;
  };

  /** Runs `test` on a migrated database and its write context, then closes it. */
  const withDatabase = (test: (opened: MigratedTestDatabase, context: WriteContext) => void) => {
    const opened = openMigratedDatabase();
    try {
      test(opened, { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId });
    } finally {
      opened.client.close();
    }
  };

  it('refusedBeforeSql returns the rejection of a change that ran no statement', () => {
    withDatabase((_opened, context) => {
      const rejection = writeTransaction(context, (writer) => refusedBeforeSql(writer, refuse));

      expect(rejection).toBe(refusal);
    });
  });

  it('refusedBeforeSql fails for a change that ran a statement before its rejection', () => {
    withDatabase((_opened, context) => {
      const refusedLate = () =>
        writeTransaction(context, (writer) =>
          refusedBeforeSql(writer, (counted) => {
            counted.run('property', (db) => db.select().from(property).all());
            refuse();
          }),
        );

      expect(refusedLate).toThrow('expected 1 to be +0');
    });
  });

  it('refuseOnInsertAndUpdate returns both rejections and inserts the witness contact after them', () => {
    withDatabase((opened, context) => {
      const rejections = refuseOnInsertAndUpdate(context, { insert: refuse, update: refuse }, 7);

      expect(rejections).toEqual([refusal, refusal]);
      expect(opened.client.prepare('SELECT id FROM contact').all()).toEqual([
        { id: WITNESS_CONTACT_ID },
      ]);
      expect(opened.client.prepare('SELECT entity, entity_id, op FROM change_log').all()).toEqual([
        { entity: 'contact', entity_id: WITNESS_CONTACT_ID, op: 'insert' },
      ]);
    });
  });
});

describe('trashRow', () => {
  it('moves only the named row to the trash, with its delete entry', () => {
    const opened = openMigratedDatabase();
    try {
      const context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
      const insertProperty = opened.client.prepare(
        `INSERT INTO property (id, name, created_at, updated_at) VALUES (?, 'Synthetic', ?, ?)`,
      );
      insertProperty.run(TRASHED_ID, TEST_START, TEST_START);
      insertProperty.run(ACTIVE_ID, TEST_START, TEST_START);

      trashRow(context, 'property', TRASHED_ID);

      const deletedAt = context.clock.readings.at(-1);
      expect(
        opened.client.prepare('SELECT id, deleted_at FROM property ORDER BY id').all(),
      ).toEqual([
        { id: ACTIVE_ID, deleted_at: null },
        { id: TRASHED_ID, deleted_at: deletedAt },
      ]);
      expect(opened.client.prepare('SELECT entity_id, op FROM change_log').all()).toEqual([
        { entity_id: TRASHED_ID, op: 'delete' },
      ]);
    } finally {
      opened.client.close();
    }
  });
});

describe('failChangeLogInserts', () => {
  it('makes every insert into change_log fail and leaves other tables writable', () => {
    const opened = openMigratedDatabase();
    try {
      failChangeLogInserts(opened.client);

      const insertEntry = () =>
        opened.client
          .prepare(
            `INSERT INTO change_log (entity, entity_id, op, changed_fields, changed_at, device_id)
             VALUES ('property', 'synthetic-id', 'insert', NULL, ?, ?)`,
          )
          .run(TEST_START, opened.deviceId);
      expect(insertEntry).toThrow(CHANGE_LOG_FAILURE_MESSAGE);
      opened.client
        .prepare(
          `INSERT INTO property (id, name, created_at, updated_at) VALUES ('synthetic-id', ?, ?, ?)`,
        )
        .run('Synthetic house', TEST_START, TEST_START);
      expect(opened.client.prepare('SELECT count(*) AS n FROM change_log').get()).toEqual({ n: 0 });
      expect(opened.client.prepare('SELECT count(*) AS n FROM property').get()).toEqual({ n: 1 });
    } finally {
      opened.client.close();
    }
  });
});
