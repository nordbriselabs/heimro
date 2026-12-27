/**
 * The path rule of file path columns in the write helpers (#102, ADR-0012 §1): a value of a column
 * named `file_path` or `*_file_path` keeps `isStoredFilePath`, or the write is refused as
 * `invalidFilePath` before any statement. Test names carry the number of the acceptance criterion
 * of #102.
 *
 * For criterion 3, `SYNCED_TABLES` gives `floor` a synthetic nullable column `plan_file_path` in
 * this file only, and each test's database adds it with `ALTER TABLE`, as a later migration
 * would. Nothing in `entity-writes.ts` names it. Every other table is the schema's.
 *
 * Control and surrogate characters are written as escapes only. Synthetic data only.
 */
import { getTableColumns } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { floor } from '../schema/tables';
import { TEXT_VALUE_MAX_BYTES } from '../schema/text-value-limit';
import type { EntityId, SyncedEntity } from '../sync';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  patchOf,
  refusedBeforeSql,
  refuseOnInsertAndUpdate,
  steppingClock,
  TEST_START,
  withValue,
  WITNESS_CONTACT_ID,
  type InsertAndUpdate,
} from '../testing/repository-test-kit';
import {
  insertEntity,
  softDeleteEntity,
  updateEntity,
  type EntityWriteRejection,
  type NewRow,
} from './entity-writes';
import { SYNCED_TABLES } from './synced-tables';
import { writeTransaction, type SyncResult, type WriteContext, type Writer } from './transaction';

vi.mock('./synced-tables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./synced-tables')>();
  const { integer, sqliteTable, text } = await import('drizzle-orm/sqlite-core');
  const { idColumn, syncTimestamps, trashGroupColumn } = await import('../schema/columns');
  // The columns of the schema's `floor`, plus a nullable file path column a migration could add.
  const floorWithPlan = sqliteTable('floor', {
    id: idColumn(),
    propertyId: text('property_id').notNull(),
    name: text('name').notNull(),
    sortOrder: integer('sort_order', { mode: 'number' }).notNull(),
    planFilePath: text('plan_file_path'),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  });
  return {
    ...actual,
    SYNCED_TABLES: Object.freeze({ ...actual.SYNCED_TABLES, floor: floorWithPlan }),
  };
});

const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-000000000004';
const DOCUMENT_ID = '019a8f3c-5e2b-7d41-9c3a-000000000006';
// The rows a test inserts; each ID sorts after the seeded row of its table.
const NEW_FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a2';
const NEW_PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a4';
const NEW_DOCUMENT_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a6';
/** The file a test replaces a seeded row's file with. */
const REPLACEMENT_FILE_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000f1';

const propertyRow = (id: string): NewRow<'property'> => ({
  id,
  name: 'Synthetic house',
  address: null,
  coverPhotoId: null,
});

/**
 * A new row of the synthetic `floor`. Its type is the schema's, which has no `planFilePath`; the
 * helpers take the key, since their table here has the column.
 */
const floorRow = (id: string, planFilePath: unknown): NewRow<'floor'> =>
  ({
    id,
    propertyId: PROPERTY_ID,
    name: 'Synthetic floor',
    sortOrder: 0,
    planFilePath,
  }) as NewRow<'floor'>;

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

/** A file path column the tests write: by inserting a new row and by updating a seeded one. */
interface FilePathTarget extends InsertAndUpdate {
  /** The entity, which is also the table's SQLite name. */
  readonly entity: SyncedEntity;
  /** The SQLite name of the column. */
  readonly column: string;
  readonly seededId: EntityId;
  readonly newId: EntityId;
  /** A valid path for the file `fileId`, as the M2 file service would name it. */
  readonly pathFor: (fileId: string) => string;
}

const PHOTO_FILE_PATH: FilePathTarget = {
  entity: 'photo',
  column: 'file_path',
  seededId: PHOTO_ID,
  newId: NEW_PHOTO_ID,
  pathFor: (fileId) => `photos/${fileId}.jpg`,
  insert: (writer, value) => {
    insertEntity(writer, 'photo', withValue(photoRow(NEW_PHOTO_ID), 'filePath', value));
  },
  update: (writer, value) => {
    updateEntity(writer, 'photo', PHOTO_ID, patchOf<'photo'>('filePath', value));
  },
};

const DOCUMENT_FILE_PATH: FilePathTarget = {
  entity: 'document',
  column: 'file_path',
  seededId: DOCUMENT_ID,
  newId: NEW_DOCUMENT_ID,
  pathFor: (fileId) => `documents/${fileId}.pdf`,
  insert: (writer, value) => {
    insertEntity(writer, 'document', withValue(documentRow(NEW_DOCUMENT_ID), 'filePath', value));
  },
  update: (writer, value) => {
    updateEntity(writer, 'document', DOCUMENT_ID, patchOf<'document'>('filePath', value));
  },
};

/** The synthetic column of criterion 3. */
const FLOOR_PLAN_FILE_PATH: FilePathTarget = {
  entity: 'floor',
  column: 'plan_file_path',
  seededId: FLOOR_ID,
  newId: NEW_FLOOR_ID,
  pathFor: (fileId) => `plans/${fileId}.png`,
  insert: (writer, value) => {
    insertEntity(writer, 'floor', floorRow(NEW_FLOOR_ID, value));
  },
  update: (writer, value) => {
    updateEntity(writer, 'floor', FLOOR_ID, patchOf<'floor'>('planFilePath', value));
  },
};

/** The entity tables the tests write, read with `SELECT *`, so `floor.plan_file_path` counts. */
const WRITTEN_TABLES = ['property', 'floor', 'photo', 'document', 'contact'] as const;

describe('the path rule of file path columns in the write helpers (#102)', () => {
  let opened: MigratedTestDatabase;
  let context: WriteContext;

  const write = <T>(run: (writer: Writer) => SyncResult<T>): SyncResult<T> =>
    writeTransaction(context, run);

  /** Every row of `table`, all columns, in the order they were inserted. */
  const allRows = (table: string): unknown[] =>
    opened.client.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();

  /** Every row of `WRITTEN_TABLES` and every `change_log` entry. */
  const snapshot = () => ({
    rows: Object.fromEntries(WRITTEN_TABLES.map((table) => [table, allRows(table)])),
    entries: allRows('change_log'),
  });

  /** `id` and the value of `target`'s column of every row of its table, by `id`. */
  const storedPaths = (target: FilePathTarget): unknown =>
    opened.client
      .prepare(`SELECT id, ${target.column} AS path FROM ${target.entity} ORDER BY id`)
      .all();

  /** `op` and `changed_fields` of every entry for `entityId`, in order. */
  const entriesFor = (entityId: EntityId): unknown =>
    opened.client
      .prepare('SELECT op, changed_fields FROM change_log WHERE entity_id = ? ORDER BY id')
      .all(entityId);

  /**
   * The refusals of `value` for `target` as `code` (naming `column`, by default the target's),
   * and that nothing but the witness contact and its entry was written.
   */
  const expectRefusedWithoutTrace = (
    target: FilePathTarget,
    value: unknown,
    code: EntityWriteRejection,
    column: string | null = target.column,
  ): void => {
    const before = snapshot();

    const rejections = refuseOnInsertAndUpdate(context, target, value);

    expect(rejections).toHaveLength(2);
    for (const rejection of rejections) {
      expect(rejection).toMatchObject({ code, entity: target.entity, column });
    }
    expect(snapshot()).toEqual({
      rows: { ...before.rows, contact: [expect.objectContaining({ id: WITNESS_CONTACT_ID })] },
      entries: [
        ...before.entries,
        expect.objectContaining({ entity: 'contact', entity_id: WITNESS_CONTACT_ID, op: 'insert' }),
      ],
    });
  };

  /**
   * Inserts a new row with a valid path in `target`'s column and replaces the seeded row's path
   * with another one, and checks both are stored as given, with their `change_log` entries.
   */
  const expectWrittenOnInsertAndUpdate = (target: FilePathTarget): void => {
    const inserted = target.pathFor(target.newId);
    const replaced = target.pathFor(REPLACEMENT_FILE_ID);

    write((writer) => {
      target.insert(writer, inserted);
      target.update(writer, replaced);
    });

    expect(storedPaths(target)).toEqual([
      { id: target.seededId, path: replaced },
      { id: target.newId, path: inserted },
    ]);
    expect(entriesFor(target.seededId)).toEqual([
      { op: 'insert', changed_fields: null },
      { op: 'update', changed_fields: `["${target.column}"]` },
    ]);
    expect(entriesFor(target.newId)).toEqual([{ op: 'insert', changed_fields: null }]);
  };

  beforeEach(() => {
    opened = openMigratedDatabase();
    // The column the synthetic `floor` of this file has, as a later migration would add it.
    opened.client.exec('ALTER TABLE floor ADD COLUMN plan_file_path TEXT');
    context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
    write((writer) => {
      insertEntity(writer, 'property', propertyRow(PROPERTY_ID));
      insertEntity(writer, 'floor', floorRow(FLOOR_ID, null));
      insertEntity(writer, 'photo', photoRow(PHOTO_ID));
      insertEntity(writer, 'document', documentRow(DOCUMENT_ID));
    });
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('1: a valid path is written', () => {
    it.each([
      ['photos/<uuidv7>.jpg to photo.file_path', PHOTO_FILE_PATH],
      ['documents/<uuidv7>.pdf to document.file_path', DOCUMENT_FILE_PATH],
    ])('writes %s on insert and on update', (_case, target) => {
      expectWrittenOnInsertAndUpdate(target);
    });

    it.each([
      ['exactly 8 segments', 'a/b/c/d/e/f/g/h.jpg'],
      ['a segment of exactly 100 bytes', `photos/${'a'.repeat(96)}.jpg`],
      ['exactly 200 bytes in total', `${'a'.repeat(99)}/${'b'.repeat(96)}.jpg`],
      ['digits, dots, underscores and hyphens', 'photos/2026_11-25.v2.jpg'],
    ])('writes %s to photo.file_path on update', (_case, path) => {
      write((writer) => PHOTO_FILE_PATH.update(writer, path));

      expect(storedPaths(PHOTO_FILE_PATH)).toEqual([{ id: PHOTO_ID, path }]);
    });
  });

  describe('2: a path that breaks the rule is refused', () => {
    const INVALID_PATHS: readonly (readonly [string, string])[] = [
      ['`../home.db`', '../home.db'],
      ['a `..` segment behind a folder', 'photos/../home.db'],
      ['a `.` segment', 'photos/./a.jpg'],
      ['an absolute path', '/photos/a.jpg'],
      ['an absolute path outside the data folder', '/etc/passwd'],
      ['a space', 'documents/invoice 1.pdf'],
      ['upper case', 'Photos/a.jpg'],
      ['the file name of #102, with a space, upper case and an umlaut', 'Rechnung Müller.pdf'],
      ['an empty string', ''],
      ['a backslash', 'photos\\a.jpg'],
      ['a trailing `/`', 'photos/'],
      ['9 segments', 'a/b/c/d/e/f/g/h/i.jpg'],
      ['201 bytes in total', `${'a'.repeat(100)}/${'b'.repeat(100)}`],
    ];

    const CASES = [PHOTO_FILE_PATH, DOCUMENT_FILE_PATH].flatMap((target) =>
      INVALID_PATHS.map(
        ([pathCase, path]) =>
          [`${target.entity}.${target.column}`, pathCase, target, path] as const,
      ),
    );

    it.each(CASES)(
      '%s refuses %s as invalidFilePath on insert and update: no row, no entry, Writer usable',
      (_column, _pathCase, target, path) => {
        expectRefusedWithoutTrace(target, path, 'invalidFilePath');
      },
    );
  });

  describe('2: the order of the checks: the path rule after the type, size and character checks', () => {
    it('refuses null in the NOT NULL photo.file_path as missingField, which names no column', () => {
      expectRefusedWithoutTrace(PHOTO_FILE_PATH, null, 'missingField', null);
    });

    it.each([
      ['a number as wrongValueType', 7, 'wrongValueType'],
      [
        'a string over 1 MiB as valueTooLarge',
        'a'.repeat(TEXT_VALUE_MAX_BYTES + 1),
        'valueTooLarge',
      ],
      ['a path with U+0000 as nulCharacter', 'photos/a\u0000.jpg', 'nulCharacter'],
      ['a path with a lone surrogate as loneSurrogate', 'photos/a\uD800.jpg', 'loneSurrogate'],
    ] as const)('refuses %s in photo.file_path, not as invalidFilePath', (_case, value, code) => {
      expectRefusedWithoutTrace(PHOTO_FILE_PATH, value, code);
    });
  });

  describe('3: a new *_file_path column is checked with no further code change', () => {
    const columnNames = (table: SQLiteTable): string[] =>
      Object.values(getTableColumns(table))
        .map((column) => column.name)
        .sort();

    it('runs on a synthetic floor: the columns of the schema, plus plan_file_path', () => {
      expect(columnNames(SYNCED_TABLES.floor)).toEqual(
        [...columnNames(floor), 'plan_file_path'].sort(),
      );
    });

    it('writes a valid path to floor.plan_file_path on insert and on update', () => {
      expectWrittenOnInsertAndUpdate(FLOOR_PLAN_FILE_PATH);
    });

    it('takes null in the nullable floor.plan_file_path on insert and on update', () => {
      // The seeded floor was inserted with null (`beforeEach`).
      const insertedWithNull = storedPaths(FLOOR_PLAN_FILE_PATH);

      write((writer) =>
        FLOOR_PLAN_FILE_PATH.update(writer, FLOOR_PLAN_FILE_PATH.pathFor(FLOOR_ID)),
      );
      write((writer) => FLOOR_PLAN_FILE_PATH.update(writer, null));

      expect(insertedWithNull).toEqual([{ id: FLOOR_ID, path: null }]);
      expect(storedPaths(FLOOR_PLAN_FILE_PATH)).toEqual([{ id: FLOOR_ID, path: null }]);
      expect(entriesFor(FLOOR_ID)).toEqual([
        { op: 'insert', changed_fields: null },
        { op: 'update', changed_fields: '["plan_file_path"]' },
        { op: 'update', changed_fields: '["plan_file_path"]' },
      ]);
    });

    it.each([
      ['`../home.db`', '../home.db'],
      ['an absolute path', '/plans/a.png'],
      ['upper case', 'Plans/a.png'],
      ['a space', 'plans/ground floor.png'],
      ['an empty string', ''],
    ])(
      'refuses %s in floor.plan_file_path as invalidFilePath on insert and update: no row, no entry, Writer usable',
      (_case, path) => {
        expectRefusedWithoutTrace(FLOOR_PLAN_FILE_PATH, path, 'invalidFilePath');
      },
    );

    it('checks file path columns only: floor.name takes `../home.db`', () => {
      write((writer) => updateEntity(writer, 'floor', FLOOR_ID, { name: '../home.db' }));

      expect(opened.client.prepare('SELECT id, name FROM floor ORDER BY id').all()).toEqual([
        { id: FLOOR_ID, name: '../home.db' },
      ]);
    });
  });

  describe('4: no value in the error', () => {
    const SECRET = 'Synthetic secret';

    it.each([
      [
        'photo.file_path',
        PHOTO_FILE_PATH,
        `../${SECRET} 42.jpg`,
        'a write of photo was refused: invalidFilePath',
      ],
      [
        'document.file_path',
        DOCUMENT_FILE_PATH,
        `/documents/${SECRET}-42.pdf`,
        'a write of document was refused: invalidFilePath',
      ],
      [
        'floor.plan_file_path',
        FLOOR_PLAN_FILE_PATH,
        `Plans/${SECRET}/42.png`,
        'a write of floor was refused: invalidFilePath',
      ],
    ] as const)(
      'invalidFilePath for %s holds exactly its message, code, entity and column',
      (_column, target, value, message) => {
        const fields = {
          name: 'EntityWriteRejectedError',
          code: 'invalidFilePath',
          entity: target.entity,
          column: target.column,
        };

        const rejections = refuseOnInsertAndUpdate(context, target, value);

        expect(rejections).toHaveLength(2);
        for (const rejection of rejections) {
          expect(rejection.message).toBe(message);
          // The own enumerable fields: what a spread, a log or `JSON.stringify` sees.
          expect({ ...rejection }).toEqual(fields);
          expect(JSON.parse(JSON.stringify(rejection))).toEqual(fields);
        }
      },
    );
  });

  describe('a path stored before the rule: the helpers check the patch, not the stored row', () => {
    const OLD_PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000b1';
    /** A path an older build could have stored; it breaks the rule twice (upper case, space). */
    const OLD_PATH = 'Photos/Old photo.jpg';

    beforeEach(() => {
      opened.client
        .prepare(
          `INSERT INTO photo
             (id, property_id, file_path, width_px, height_px, stage, taken_at, created_at, updated_at)
           VALUES (?, ?, ?, 640, 480, 'shell', ?, ?, ?)`,
        )
        .run(OLD_PHOTO_ID, PROPERTY_ID, OLD_PATH, TEST_START, TEST_START, TEST_START);
    });

    it('updates another column of the row and soft-deletes it, leaving its path as stored', () => {
      write((writer) => updateEntity(writer, 'photo', OLD_PHOTO_ID, { note: 'Synthetic note' }));
      write((writer) => softDeleteEntity(writer, 'photo', OLD_PHOTO_ID));

      expect(storedPaths(PHOTO_FILE_PATH)).toEqual([
        { id: PHOTO_ID, path: `photos/${PHOTO_ID}.jpg` },
        { id: OLD_PHOTO_ID, path: OLD_PATH },
      ]);
      expect(entriesFor(OLD_PHOTO_ID)).toEqual([
        { op: 'update', changed_fields: '["note"]' },
        { op: 'delete', changed_fields: null },
      ]);
    });

    it('refuses a patch that repeats the stored path, before SQL', () => {
      const rejection = write((writer) =>
        refusedBeforeSql(writer, (counted) => {
          updateEntity(counted, 'photo', OLD_PHOTO_ID, { filePath: OLD_PATH });
        }),
      );

      expect(rejection).toMatchObject({
        code: 'invalidFilePath',
        entity: 'photo',
        column: 'file_path',
      });
      expect(entriesFor(OLD_PHOTO_ID)).toEqual([]);
    });
  });
});
