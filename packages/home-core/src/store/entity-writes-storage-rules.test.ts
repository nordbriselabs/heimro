/**
 * The storage rules #98 adds to the write helpers: the bound of the ms timestamps a caller sets,
 * the storage type of REAL and boolean columns, Drizzle `SQL` objects in every column class, and
 * no U+0000 or lone surrogate in a TEXT value. The rules of #93 are tested in
 * `entity-writes.test.ts`. Test names carry the number of the acceptance criterion of #98.
 *
 * Control and surrogate characters are written as escapes only, never as literal characters.
 * Synthetic data only.
 */
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SyncDatabase } from '../database/types';
import { DOCUMENT_KINDS } from '../entities/document';
import { changeLog } from '../schema/change-log';
import { contact, material, reminder } from '../schema/records';
import { floor, photo, property } from '../schema/tables';
import { TEXT_VALUE_MAX_BYTES } from '../schema/text-value-limit';
import { TIMESTAMP_LIMIT } from '../schema/timestamp-columns';
import type { EntityId, SyncedEntity } from '../sync';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  databaseErrorOf,
  patchOf,
  refusedBeforeSql,
  refuseOnInsertAndUpdate,
  rejectionOf,
  steppingClock,
  TEST_START,
  withValue,
  WITNESS_CONTACT,
  WITNESS_CONTACT_ID,
  type InsertAndUpdate,
} from '../testing/repository-test-kit';
import {
  insertEntity,
  readActiveRow,
  softDeleteEntity,
  updateEntity,
  type EntityWriteRejectedError,
  type EntityWriteRejection,
  type NewRow,
} from './entity-writes';
import { writeTransaction, type SyncResult, type WriteContext, type Writer } from './transaction';

const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000003';
const PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-000000000004';
const MATERIAL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000005';
const DOCUMENT_ID = '019a8f3c-5e2b-7d41-9c3a-000000000006';
const OTHER_DOCUMENT_ID = '019a8f3c-5e2b-7d41-9c3a-000000000007';
const REMINDER_ID = '019a8f3c-5e2b-7d41-9c3a-000000000008';
// The rows a test inserts; each ID sorts after the seeded row of its table.
const NEW_PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';
const NEW_FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a2';
const NEW_PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a3';
const NEW_MATERIAL_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a4';
const NEW_REMINDER_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a5';
const NEW_DOCUMENT_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a6';

const propertyRow = (id: string): NewRow<'property'> => ({
  id,
  name: 'Synthetic house',
  address: 'Synthetic street 1',
  coverPhotoId: null,
});

const floorRow = (id: string): NewRow<'floor'> => ({
  id,
  propertyId: PROPERTY_ID,
  name: 'Synthetic floor',
  sortOrder: 0,
});

const ROOM_ROW: NewRow<'room'> = {
  id: ROOM_ID,
  floorId: FLOOR_ID,
  name: 'Synthetic room',
  notes: null,
  sortOrder: 0,
};

const photoRow = (id: string): NewRow<'photo'> => ({
  id,
  propertyId: PROPERTY_ID,
  roomId: null,
  wallId: null,
  filePath: `photos/${id}.jpg`,
  widthPx: 640,
  heightPx: 480,
  stage: 'shell',
  takenAt: TEST_START,
  note: null,
});

const materialRow = (id: string): NewRow<'material'> => ({
  id,
  roomId: ROOM_ID,
  wallId: null,
  category: 'paint',
  manufacturer: null,
  product: null,
  colorCode: null,
  batch: null,
  quantity: 2.5,
  unit: 'l',
  shop: null,
  purchasedAt: null,
  labelPhotoId: null,
});

const documentRow = (id: string): NewRow<'document'> => ({
  id,
  propertyId: PROPERTY_ID,
  roomId: null,
  deviceId: null,
  contactId: null,
  title: 'Synthetic invoice',
  vendor: null,
  date: null,
  amountCents: null,
  currency: 'EUR',
  warrantyUntil: null,
  filePath: `documents/${id}.pdf`,
  fileType: 'pdf',
  kind: 'other',
});

const reminderRow = (id: string, documentId: string): NewRow<'reminder'> => ({
  id,
  documentId,
  remindAt: '2027-11-24',
  done: false,
});

/** A column the tests write: by inserting a new row and by updating a seeded one. */
interface ColumnTarget extends InsertAndUpdate {
  readonly entity: SyncedEntity;
  /** The SQLite name of the column. */
  readonly column: string;
}

const TEXT_TARGET: ColumnTarget = {
  entity: 'property',
  column: 'address',
  insert: (writer, value) => {
    insertEntity(writer, 'property', withValue(propertyRow(NEW_PROPERTY_ID), 'address', value));
  },
  update: (writer, value) => {
    updateEntity(writer, 'property', PROPERTY_ID, patchOf<'property'>('address', value));
  },
};

const INTEGER_TARGET: ColumnTarget = {
  entity: 'floor',
  column: 'sort_order',
  insert: (writer, value) => {
    insertEntity(writer, 'floor', withValue(floorRow(NEW_FLOOR_ID), 'sortOrder', value));
  },
  update: (writer, value) => {
    updateEntity(writer, 'floor', FLOOR_ID, patchOf<'floor'>('sortOrder', value));
  },
};

const TIMESTAMP_TARGET: ColumnTarget = {
  entity: 'photo',
  column: 'taken_at',
  insert: (writer, value) => {
    insertEntity(writer, 'photo', withValue(photoRow(NEW_PHOTO_ID), 'takenAt', value));
  },
  update: (writer, value) => {
    updateEntity(writer, 'photo', PHOTO_ID, patchOf<'photo'>('takenAt', value));
  },
};

const BOOLEAN_TARGET: ColumnTarget = {
  entity: 'reminder',
  column: 'done',
  insert: (writer, value) => {
    const row = reminderRow(NEW_REMINDER_ID, OTHER_DOCUMENT_ID);
    insertEntity(writer, 'reminder', withValue(row, 'done', value));
  },
  update: (writer, value) => {
    updateEntity(writer, 'reminder', REMINDER_ID, patchOf<'reminder'>('done', value));
  },
};

const REAL_TARGET: ColumnTarget = {
  entity: 'material',
  column: 'quantity',
  insert: (writer, value) => {
    insertEntity(writer, 'material', withValue(materialRow(NEW_MATERIAL_ID), 'quantity', value));
  },
  update: (writer, value) => {
    updateEntity(writer, 'material', MATERIAL_ID, patchOf<'material'>('quantity', value));
  },
};

const KIND_TARGET: ColumnTarget = {
  entity: 'document',
  column: 'kind',
  insert: (writer, value) => {
    insertEntity(writer, 'document', withValue(documentRow(NEW_DOCUMENT_ID), 'kind', value));
  },
  update: (writer, value) => {
    updateEntity(writer, 'document', DOCUMENT_ID, patchOf<'document'>('kind', value));
  },
};

/** Every row of the tables the targets write, and the change log. */
const snapshotOf = (db: SyncDatabase) => ({
  rows: {
    property: db.select().from(property).all(),
    floor: db.select().from(floor).all(),
    photo: db.select().from(photo).all(),
    material: db.select().from(material).all(),
    reminder: db.select().from(reminder).all(),
    contact: db.select().from(contact).all(),
  },
  entries: db.select().from(changeLog).all(),
});

type Snapshot = ReturnType<typeof snapshotOf>;

/** Expects both rejections of `refuseOnInsertAndUpdate` to be `expected`. */
function expectRejections(
  rejections: readonly EntityWriteRejectedError[],
  expected: { code: EntityWriteRejection; entity: SyncedEntity; column: string },
): void {
  expect(rejections).toHaveLength(2);
  for (const rejection of rejections) expect(rejection).toMatchObject(expected);
}

describe('the storage rules of the write helpers (#98)', () => {
  let opened: MigratedTestDatabase;
  let context: WriteContext;

  const write = <T>(run: (writer: Writer) => SyncResult<T>): SyncResult<T> =>
    writeTransaction(context, run);

  /** Expects that since `before`, only the witness contact and its entry were written. */
  const expectOnlyTheWitness = (before: Snapshot): void => {
    const after = snapshotOf(opened.database);
    expect(after.rows).toEqual({
      ...before.rows,
      contact: [expect.objectContaining({ id: WITNESS_CONTACT_ID })],
    });
    expect(after.entries).toEqual([
      ...before.entries,
      expect.objectContaining({ entity: 'contact', entityId: WITNESS_CONTACT_ID, op: 'insert' }),
    ]);
  };

  /** `op` and `changed_fields` of every entry for `entityId`, in order. */
  const entriesFor = (entityId: EntityId) =>
    snapshotOf(opened.database)
      .entries.filter((entry) => entry.entityId === entityId)
      .map(({ op, changedFields }) => ({ op, changedFields }));

  /** The refusals of `value` for `target`, and that nothing but the witness was written. */
  const expectRefusedWithoutTrace = (
    target: ColumnTarget,
    value: unknown,
    code: EntityWriteRejection,
  ): void => {
    const before = snapshotOf(opened.database);

    const rejections = refuseOnInsertAndUpdate(context, target, value);

    expectRejections(rejections, { code, entity: target.entity, column: target.column });
    expectOnlyTheWitness(before);
  };

  beforeEach(() => {
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
    write((writer) => {
      insertEntity(writer, 'property', propertyRow(PROPERTY_ID));
      insertEntity(writer, 'floor', floorRow(FLOOR_ID));
      insertEntity(writer, 'room', ROOM_ROW);
      insertEntity(writer, 'photo', photoRow(PHOTO_ID));
      insertEntity(writer, 'material', materialRow(MATERIAL_ID));
      insertEntity(writer, 'document', documentRow(DOCUMENT_ID));
      insertEntity(writer, 'document', documentRow(OTHER_DOCUMENT_ID));
      insertEntity(writer, 'reminder', reminderRow(REMINDER_ID, DOCUMENT_ID));
    });
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('1: a ms timestamp the caller sets lies within ±TIMESTAMP_LIMIT', () => {
    const storedTakenAt = (): unknown =>
      opened.client
        .prepare('SELECT id, taken_at AS takenAt, typeof(taken_at) AS type FROM photo ORDER BY id')
        .all();

    it.each([
      ['TIMESTAMP_LIMIT', TIMESTAMP_LIMIT],
      ['-TIMESTAMP_LIMIT', -TIMESTAMP_LIMIT],
    ])('writes taken_at = %s on insert and on update', (_case, takenAt) => {
      write((writer) => {
        TIMESTAMP_TARGET.insert(writer, takenAt);
        TIMESTAMP_TARGET.update(writer, takenAt);
      });

      expect(storedTakenAt()).toEqual([
        { id: PHOTO_ID, takenAt, type: 'integer' },
        { id: NEW_PHOTO_ID, takenAt, type: 'integer' },
      ]);
    });

    it.each([
      ['TIMESTAMP_LIMIT + 1', TIMESTAMP_LIMIT + 1],
      ['-(TIMESTAMP_LIMIT + 1)', -(TIMESTAMP_LIMIT + 1)],
      ['the largest safe integer', Number.MAX_SAFE_INTEGER],
      ['the smallest safe integer', Number.MIN_SAFE_INTEGER],
    ])(
      'refuses taken_at = %s as timestampOutOfRange on insert and update: no row, no entry, Writer usable',
      (_case, takenAt) => {
        expectRefusedWithoutTrace(TIMESTAMP_TARGET, takenAt, 'timestampOutOfRange');
      },
    );

    it('refuses a taken_at that is no safe integer as unsafeInteger, before the bound', () => {
      expectRefusedWithoutTrace(TIMESTAMP_TARGET, TEST_START + 0.5, 'unsafeInteger');
    });

    it('bounds only timestamp columns: a plain INTEGER column takes a safe integer beyond it', () => {
      write((writer) => INTEGER_TARGET.update(writer, TIMESTAMP_LIMIT + 1));

      expect(opened.database.select().from(floor).all()[0]?.sortOrder).toBe(TIMESTAMP_LIMIT + 1);
    });
  });

  describe('2: a REAL column takes only null or a finite number', () => {
    const storedQuantities = (): unknown =>
      opened.client
        .prepare('SELECT id, quantity, typeof(quantity) AS type FROM material ORDER BY id')
        .all();

    it.each([
      ['a string', 'abc'],
      ['a numeric string', '2.5'],
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ['-Infinity', Number.NEGATIVE_INFINITY],
      ['a boolean', true],
      ['a bigint', 3n],
      ['a Date', new Date(TEST_START)],
    ])(
      'refuses %s as wrongValueType on insert and update: no row, no entry, Writer usable',
      (_case, quantity) => {
        expectRefusedWithoutTrace(REAL_TARGET, quantity, 'wrongValueType');
      },
    );

    it('writes a whole number as REAL on insert, and null on update', () => {
      write((writer) => {
        REAL_TARGET.insert(writer, 3);
        REAL_TARGET.update(writer, null);
      });

      expect(storedQuantities()).toEqual([
        { id: MATERIAL_ID, quantity: null, type: 'null' },
        { id: NEW_MATERIAL_ID, quantity: 3, type: 'real' },
      ]);
    });

    it.each([
      ['a fraction', 0.125],
      ['the largest finite number', Number.MAX_VALUE],
      ['the most negative finite number', -Number.MAX_VALUE],
      ['the smallest positive number', Number.MIN_VALUE],
    ])('writes %s as REAL on update', (_case, quantity) => {
      write((writer) => REAL_TARGET.update(writer, quantity));

      expect(storedQuantities()).toEqual([{ id: MATERIAL_ID, quantity, type: 'real' }]);
    });
  });

  describe('2: a boolean column takes only null, true or false', () => {
    const storedDone = (): unknown =>
      opened.client
        .prepare('SELECT id, done, typeof(done) AS type FROM reminder ORDER BY id')
        .all();

    it.each([
      ['the number 1', 1],
      ['the number 0', 0],
      ["the string 'false', which Drizzle would store as 1", 'false'],
      ["the string 'true'", 'true'],
      ['an object', {}],
    ])(
      'refuses %s as wrongValueType on insert and update: no row, no entry, Writer usable',
      (_case, done) => {
        expectRefusedWithoutTrace(BOOLEAN_TARGET, done, 'wrongValueType');
      },
    );

    it('writes false as 0 on insert and true as 1 on update', () => {
      write((writer) => {
        BOOLEAN_TARGET.insert(writer, false);
        BOOLEAN_TARGET.update(writer, true);
      });

      expect(storedDone()).toEqual([
        { id: REMINDER_ID, done: 1, type: 'integer' },
        { id: NEW_REMINDER_ID, done: 0, type: 'integer' },
      ]);
    });
  });

  describe('3: a Drizzle SQL object or column in every column class', () => {
    it.each([
      ['TEXT', TEXT_TARGET, sql`'Synthetic street 2'`, 'wrongValueType'],
      ['INTEGER', INTEGER_TARGET, sql`7`, 'unsafeInteger'],
      ['INTEGER timestamp', TIMESTAMP_TARGET, sql`0`, 'unsafeInteger'],
      ['boolean', BOOLEAN_TARGET, sql`7`, 'wrongValueType'],
      ['REAL', REAL_TARGET, sql`'abc'`, 'wrongValueType'],
    ] as const)(
      'refuses a SQL object in a %s column on insert and update: no row, no entry, Writer usable',
      (_class, target, value, code) => {
        expectRefusedWithoutTrace(target, value, code);
      },
    );

    it.each([
      ['TEXT', TEXT_TARGET, property.name, 'wrongValueType'],
      ['INTEGER', INTEGER_TARGET, floor.sortOrder, 'unsafeInteger'],
      ['boolean', BOOLEAN_TARGET, reminder.done, 'wrongValueType'],
      ['REAL', REAL_TARGET, material.quantity, 'wrongValueType'],
    ] as const)(
      'refuses a Drizzle column as the value of a %s column on insert and update',
      (_class, target, value, code) => {
        expectRefusedWithoutTrace(target, value, code);
      },
    );
  });

  describe('4: no U+0000 in a TEXT value', () => {
    it.each([
      ['at the start', '\u0000Synthetic street 2'],
      ['in the middle', 'Synthetic\u0000street 2'],
      ['at the end', 'Synthetic street 2\u0000'],
    ])(
      'refuses U+0000 %s as nulCharacter on insert and update: no row, no entry, Writer usable',
      (_case, address) => {
        expectRefusedWithoutTrace(TEXT_TARGET, address, 'nulCharacter');
      },
    );
  });

  describe('5: no lone surrogate in a TEXT value', () => {
    it.each([
      ['a high surrogate at the start', '\uD83CSynthetic street 2'],
      ['a high surrogate in the middle', 'Synthetic\uD83C street 2'],
      ['a high surrogate at the end', 'Synthetic street 2\uD83C'],
      ['a low surrogate at the start', '\uDFE0Synthetic street 2'],
      ['a low surrogate in the middle', 'Synthetic\uDFE0 street 2'],
      ['a low surrogate at the end', 'Synthetic street 2\uDFE0'],
      ['an emoji cut in half, as slice or maxLength would', 'Synthetic \u{1F3E0}'.slice(0, -1)],
    ])(
      'refuses %s as loneSurrogate on insert and update: no row, no entry, Writer usable',
      (_case, address) => {
        expectRefusedWithoutTrace(TEXT_TARGET, address, 'loneSurrogate');
      },
    );

    it.each([
      ['at the start', '\u{1F3E0} Synthetic street 2'],
      ['in the middle', 'Synthetic \u{1F3E0} street 2'],
      ['at the end', 'Synthetic street 2 \u{1F3E0}'],
      ['next to each other', '\u{1F3E0}\u{1F3E1}\u{1F3E0}'],
    ])(
      'writes valid surrogate pairs %s on insert and update, four UTF-8 bytes each',
      (_case, address) => {
        write((writer) => {
          TEXT_TARGET.insert(writer, address);
          TEXT_TARGET.update(writer, address);
        });

        const bytes = new TextEncoder().encode(address).length;
        const stored = opened.client
          .prepare(
            'SELECT id, address, length(CAST(address AS BLOB)) AS bytes FROM property ORDER BY id',
          )
          .all();
        expect(stored).toEqual([
          { id: PROPERTY_ID, address, bytes },
          { id: NEW_PROPERTY_ID, address, bytes },
        ]);
      },
    );
  });

  // ADR-0059 §3: a kind outside `DOCUMENT_KINDS` is refused before any SQL, also a known one in
  // another case; nothing is written.
  describe('document.kind (ADR-0059)', () => {
    const storedKinds = (): unknown[] =>
      opened.client.prepare('SELECT id, kind FROM document ORDER BY id').all();

    it.each(['receipt', 'Invoice', ''])(
      'refuses the kind %j as unknownEnumValue on insert and update, with no row changed',
      (kind) => {
        const before = storedKinds();

        const rejections = refuseOnInsertAndUpdate(context, KIND_TARGET, kind);

        expectRejections(rejections, {
          code: 'unknownEnumValue',
          entity: 'document',
          column: 'kind',
        });
        expect(storedKinds()).toEqual(before);
      },
    );

    it.each(DOCUMENT_KINDS)('stores the kind %s on insert and update', (kind) => {
      write((writer) => {
        KIND_TARGET.insert(writer, kind);
        KIND_TARGET.update(writer, kind);
      });

      expect(storedKinds()).toEqual([
        { id: DOCUMENT_ID, kind },
        { id: OTHER_DOCUMENT_ID, kind: 'other' },
        { id: NEW_DOCUMENT_ID, kind },
      ]);
    });
  });

  describe('the order of the checks: cheapest first', () => {
    it('checks the size before the characters: an oversized string with U+0000 is valueTooLarge', () => {
      const oversized = '\u0000'.padEnd(TEXT_VALUE_MAX_BYTES + 1, 'a');

      expectRefusedWithoutTrace(TEXT_TARGET, oversized, 'valueTooLarge');
    });

    it('checks for U+0000 before lone surrogates', () => {
      expectRefusedWithoutTrace(TEXT_TARGET, 'Synthetic\uD83C\u0000', 'nulCharacter');
    });

    it('checks the enum list before the characters', () => {
      const row = withValue(photoRow(NEW_PHOTO_ID), 'stage', 'shell\u0000');

      const rejection = rejectionOf(() => write((writer) => insertEntity(writer, 'photo', row)));

      expect(rejection).toMatchObject({ code: 'unknownEnumValue', column: 'stage' });
    });
  });

  describe('7: no value in the error', () => {
    const SECRET = 'Synthetic secret';

    it.each([
      ['nulCharacter', TEXT_TARGET, `${SECRET}\u0000${SECRET}`],
      ['loneSurrogate', TEXT_TARGET, `${SECRET}\uD83C${SECRET}`],
      ['timestampOutOfRange', TIMESTAMP_TARGET, TIMESTAMP_LIMIT + 1],
      ['wrongValueType', REAL_TARGET, SECRET],
      ['wrongValueType', BOOLEAN_TARGET, SECRET],
    ] as const)(
      '%s names neither the value, nor a part of it, nor a position',
      (code, target, value) => {
        const rejections = refuseOnInsertAndUpdate(context, target, value);

        for (const rejection of rejections) {
          expect(rejection.code).toBe(code);
          expect(Object.keys(rejection).sort()).toEqual(['code', 'column', 'entity', 'name']);
          for (const said of [rejection.message, JSON.stringify(rejection)]) {
            expect(said).not.toContain('Synthetic');
            expect(said).not.toContain('secret');
            expect(said).not.toMatch(/\d/);
          }
        }
      },
    );
  });

  describe('a non-string id for updateEntity, softDeleteEntity and readActiveRow', () => {
    /** An ID in an older format, as a stored row may have it: not a UUID v7. */
    const OLD_FORMAT_FLOOR_ID = 'synthetic-floor-before-uuid-v7';

    /** Values Drizzle's `eq` would put into the WHERE clause as they are. */
    const NON_STRING_IDS: readonly (readonly [string, unknown])[] = [
      ['a SQL object that matches every row', sql`'x' OR 1`],
      ['a Drizzle column', floor.id],
      ['an object with getSQL()', { getSQL: () => sql`1` }],
    ];

    const CALLS: readonly (readonly [string, (writer: Writer, id: EntityId) => void])[] = [
      [
        'updateEntity',
        (writer, id) => {
          updateEntity(writer, 'floor', id, { name: 'Renamed floor' });
        },
      ],
      ['softDeleteEntity', (writer, id) => softDeleteEntity(writer, 'floor', id)],
      [
        'readActiveRow',
        (writer, id) => {
          readActiveRow(writer, 'floor', id);
        },
      ],
    ];

    const CASES = CALLS.flatMap(([name, call]) =>
      NON_STRING_IDS.map(([idCase, id]) => [name, idCase, call, id] as const),
    );

    it.each(CASES)(
      '%s refuses %s as invalidId before SQL: no row changes, Writer usable',
      (_name, _idCase, call, id) => {
        const before = snapshotOf(opened.database);

        const rejection = write((writer) => {
          const refused = refusedBeforeSql(writer, (counted) => call(counted, id as EntityId));
          insertEntity(writer, 'contact', WITNESS_CONTACT);
          return refused;
        });

        expect(rejection).toMatchObject({ code: 'invalidId', entity: 'floor', column: 'id' });
        expectOnlyTheWitness(before);
      },
    );

    it('keeps a row with an ID in an older format reachable; a string matching none is entity-not-found', () => {
      opened.client
        .prepare(
          `INSERT INTO floor (id, property_id, name, sort_order, created_at, updated_at)
           VALUES (?, ?, 'Synthetic old floor', 1, ?, ?)`,
        )
        .run(OLD_FORMAT_FLOOR_ID, PROPERTY_ID, TEST_START, TEST_START);
      // A string is bound as a parameter, never read as SQL.
      const injected = "' OR 1 --";

      const read = write((writer) => readActiveRow(writer, 'floor', OLD_FORMAT_FLOOR_ID));
      write((writer) => updateEntity(writer, 'floor', OLD_FORMAT_FLOOR_ID, { name: 'Renamed' }));
      write((writer) => softDeleteEntity(writer, 'floor', OLD_FORMAT_FLOOR_ID));
      const missing = databaseErrorOf(() =>
        write((writer) => readActiveRow(writer, 'floor', injected)),
      );

      expect(read.name).toBe('Synthetic old floor');
      expect(entriesFor(OLD_FORMAT_FLOOR_ID)).toEqual([
        { op: 'update', changedFields: '["name"]' },
        { op: 'delete', changedFields: null },
      ]);
      expect(missing.detail).toEqual({ code: 'entity-not-found', entity: 'floor', id: injected });
      expect(
        opened.database
          .select()
          .from(floor)
          .all()
          .map((row) => row.name),
      ).toEqual(['Synthetic floor', 'Renamed']);
    });
  });

  describe('rows stored before these rules: the helpers check the patch, not the stored row', () => {
    const NUL_PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000b1';
    const SURROGATE_BYTES_PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000b2';
    const TEXT_QUANTITY_MATERIAL_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000b3';
    const SEVEN_DONE_REMINDER_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000b4';

    const insertRaw = (statement: string, ...values: unknown[]): void => {
      opened.client.prepare(statement).run(...values);
    };

    /** How SQLite holds `column` of row `id` in `table`: its storage type and its bytes as hex. */
    const storedValue = (table: string, column: string, id: string): unknown =>
      opened.client
        .prepare(
          `SELECT typeof(${column}) AS type, hex(${column}) AS bytes FROM ${table} WHERE id = ?`,
        )
        .get(id);

    beforeEach(() => {
      insertRaw(
        `INSERT INTO property (id, name, address, created_at, updated_at)
         VALUES (?, 'Synthetic house', 'a' || char(0) || 'b', ?, ?)`,
        NUL_PROPERTY_ID,
        TEST_START,
        TEST_START,
      );
      // The bytes Android stores for a lone high surrogate (U+D800); no valid UTF-8.
      insertRaw(
        `INSERT INTO property (id, name, created_at, updated_at)
         VALUES (?, CAST(X'EDA080' AS TEXT), ?, ?)`,
        SURROGATE_BYTES_PROPERTY_ID,
        TEST_START,
        TEST_START,
      );
      insertRaw(
        `INSERT INTO material (id, room_id, category, quantity, created_at, updated_at)
         VALUES (?, ?, 'paint', 'abc', ?, ?)`,
        TEXT_QUANTITY_MATERIAL_ID,
        ROOM_ID,
        TEST_START,
        TEST_START,
      );
      insertRaw(
        `INSERT INTO reminder (id, document_id, remind_at, done, created_at, updated_at)
         VALUES (?, ?, '2027-11-24', 7, ?, ?)`,
        SEVEN_DONE_REMINDER_ID,
        OTHER_DOCUMENT_ID,
        TEST_START,
        TEST_START,
      );
    });

    it.each([
      {
        stored: 'U+0000 in property.address',
        entity: 'property',
        table: 'property',
        column: 'address',
        id: NUL_PROPERTY_ID,
        bytes: { type: 'text', bytes: '610062' },
        changeOther: (writer: Writer) =>
          updateEntity(writer, 'property', NUL_PROPERTY_ID, { name: 'Renamed house' }),
        changedFields: '["name"]',
      },
      {
        stored: 'the bytes ED A0 80 in property.name',
        entity: 'property',
        table: 'property',
        column: 'name',
        id: SURROGATE_BYTES_PROPERTY_ID,
        bytes: { type: 'text', bytes: 'EDA080' },
        changeOther: (writer: Writer) =>
          updateEntity(writer, 'property', SURROGATE_BYTES_PROPERTY_ID, {
            address: 'Synthetic street 3',
          }),
        changedFields: '["address"]',
      },
      {
        stored: 'TEXT in material.quantity',
        entity: 'material',
        table: 'material',
        column: 'quantity',
        id: TEXT_QUANTITY_MATERIAL_ID,
        bytes: { type: 'text', bytes: '616263' },
        changeOther: (writer: Writer) =>
          updateEntity(writer, 'material', TEXT_QUANTITY_MATERIAL_ID, { unit: 'kg' }),
        changedFields: '["unit"]',
      },
      {
        stored: '7 in reminder.done',
        entity: 'reminder',
        table: 'reminder',
        column: 'done',
        id: SEVEN_DONE_REMINDER_ID,
        // hex() of an INTEGER is the hex of its text form, '7'.
        bytes: { type: 'integer', bytes: '37' },
        changeOther: (writer: Writer) =>
          updateEntity(writer, 'reminder', SEVEN_DONE_REMINDER_ID, { remindAt: '2027-12-24' }),
        changedFields: '["remind_at"]',
      },
    ] as const)(
      'updates another column of a row with $stored and soft-deletes it, leaving that value as stored',
      ({ entity, table, column, id, bytes, changeOther, changedFields }) => {
        expect(storedValue(table, column, id)).toEqual(bytes);

        write((writer) => {
          changeOther(writer);
        });
        write((writer) => softDeleteEntity(writer, entity, id));

        expect(entriesFor(id)).toEqual([
          { op: 'update', changedFields },
          { op: 'delete', changedFields: null },
        ]);
        expect(storedValue(table, column, id)).toEqual(bytes);
      },
    );

    it.each([
      [
        'U+0000 in property.address',
        'property',
        'address',
        'nulCharacter',
        (writer: Writer) =>
          updateEntity(writer, 'property', NUL_PROPERTY_ID, { address: 'a\u0000b' }),
      ],
      [
        'a lone surrogate, which Android stored as ED A0 80, in property.name',
        'property',
        'name',
        'loneSurrogate',
        (writer: Writer) =>
          updateEntity(writer, 'property', SURROGATE_BYTES_PROPERTY_ID, { name: '\uD800' }),
      ],
      [
        'TEXT in material.quantity',
        'material',
        'quantity',
        'wrongValueType',
        (writer: Writer) =>
          updateEntity(
            writer,
            'material',
            TEXT_QUANTITY_MATERIAL_ID,
            patchOf<'material'>('quantity', 'abc'),
          ),
      ],
      [
        '7 in reminder.done',
        'reminder',
        'done',
        'wrongValueType',
        (writer: Writer) =>
          updateEntity(writer, 'reminder', SEVEN_DONE_REMINDER_ID, patchOf<'reminder'>('done', 7)),
      ],
    ] as const)(
      'refuses a patch that repeats %s, before SQL: no row changes, Writer usable',
      (_stored, entity, column, code, change) => {
        const before = snapshotOf(opened.database);

        const rejection = write((writer) => {
          const refused = refusedBeforeSql(writer, (counted) => {
            change(counted);
          });
          insertEntity(writer, 'contact', WITNESS_CONTACT);
          return refused;
        });

        expect(rejection).toMatchObject({ code, entity, column });
        expectOnlyTheWitness(before);
      },
    );
  });
});
