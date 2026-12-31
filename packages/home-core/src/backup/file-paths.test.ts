import type Database from 'better-sqlite3';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import type { SyncDatabase } from '../database/types';
import { runMigrations } from '../migrations/runner';
import type { Clock } from '../sync';
import { openExpoLikeDatabase } from '../testing/expo-like-database';
import { openInMemoryDatabase, type InMemoryDatabase } from '../testing/in-memory-database';
import { fillVersionTwo, VERSION_2_SEED_IDS } from '../testing/upgrade-fixtures';
import {
  filePathColumnsIn,
  findFilePathColumns,
  readColumns,
  readReferencedFilePaths,
  readReferencedStoredFiles,
  readTables,
  UnresolvedTableNameError,
  type FilePathColumn,
} from './file-paths';

// The referenced stored files of ADR-0012 §1, found by the naming rule in whatever schema the
// database has. Synthetic data only.

const NOW = Date.parse('2026-11-26T10:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };
const noCopy = { clock, copyBeforeMigrating: { kind: 'none' } } as const;

/** The file path columns of the bundled schema, by table name. */
const CURRENT_FILE_PATH_COLUMNS: readonly FilePathColumn[] = [
  { table: 'document', column: 'file_path' },
  { table: 'photo', column: 'file_path' },
];

const PHOTO_FILE_PATH: FilePathColumn = { table: 'photo', column: 'file_path' };
const PLAN_FILE_PATH: FilePathColumn = { table: 'plan', column: 'file_path' };

/** The longest valid stored path: 200 bytes. */
const LONGEST_PATH = `${'a'.repeat(100)}/${'b'.repeat(99)}`;

/** `'photo/a.jpg' || char(0) || 'zz'`, which iOS expo-sqlite would read as `photo/a.jpg`. */
const PATH_BEFORE_NUL = 'photo/a.jpg\u0000zz';

/**
 * Values of `plan.file_path` that break the path rule and are never read into JavaScript: not
 * text, longer than 200 bytes, not ASCII, or with U+0000.
 */
const UNREADABLE_VALUES: readonly unknown[] = [
  Buffer.from('plan/blob.pdf'),
  424_242n,
  4.25,
  'a'.repeat(201),
  // 150 characters, but 300 bytes in UTF-8.
  'ä'.repeat(150),
  // `length` of this text is 1; as a BLOB it has 302 bytes.
  `a\u0000${'b'.repeat(300)}`,
  PATH_BEFORE_NUL,
  'photo/ä.jpg',
];

/**
 * Bytes of `plan.file_path` values stored as text with `CAST(x'…' AS TEXT)`, which `length` counts
 * as one character per invalid byte: each breaks the path rule and is never read either.
 */
const UNREADABLE_TEXT_BYTES: readonly string[] = [
  // A lone continuation byte: photo/ 0x81 a.jpg
  '70686f746f2f81612e6a7067',
  // A lead byte followed by ASCII: photo/ 0xC3 a.jpg
  '70686f746f2fc3612e6a7067',
  // 0xFF, never part of UTF-8: photo/ 0xFF a.jpg
  '70686f746f2fff612e6a7067',
  // An overlong `/`: photo 0xC0 0xAF a.jpg
  '70686f746fc0af612e6a7067',
  // A TAB: photo/ 0x09 a.jpg
  '70686f746f2f09612e6a7067',
  // A DEL: photo/ 0x7F a.jpg
  '70686f746f2f7f612e6a7067',
  // A trailing U+0000: photo/a.jpg 0x00
  '70686f746f2f612e6a706700',
];

/** Short ASCII values of `plan.file_path` that break the path rule; `../home.db` is in two rows. */
const SHORT_INVALID_VALUES: readonly string[] = ['../home.db', '../home.db', 'Photo/X.jpg', ''];

/** Valid values of `plan.file_path` next to the invalid ones, `photo/a.jpg` among look-alikes. */
const VALID_PLAN_PATHS: readonly string[] = ['photo/a.jpg', 'plan/ok.pdf', LONGEST_PATH];

let db: InMemoryDatabase;

beforeEach(() => {
  db = openInMemoryDatabase();
});

afterEach(() => {
  db.$client.close();
});

/** A database a test opened, with how to close it. */
interface OpenedDatabase {
  readonly db: SyncDatabase;
  close(): void;
}

/** A new better-sqlite3 database in memory, as an `OpenedDatabase`. */
function openedInMemory(): OpenedDatabase {
  const inMemory = openInMemoryDatabase();
  return { db: inMemory, close: () => inMemory.$client.close() };
}

/** Inserts one row per value into `table.column`; the names are the test's own literals. */
function insertValues(
  client: Database.Database,
  table: string,
  column: string,
  values: readonly unknown[],
): void {
  const insert = client.prepare(`INSERT INTO "${table}" ("${column}") VALUES (?)`);
  for (const value of values) insert.run(value);
}

/** `plan` with an untyped `file_path`, which keeps every value with its own storage type. */
function fillPlanWithBrokenValues(target: SyncDatabase): void {
  target.run(sql`CREATE TABLE plan (id INTEGER PRIMARY KEY, file_path)`);
  const values = [...UNREADABLE_VALUES, ...SHORT_INVALID_VALUES, ...VALID_PLAN_PATHS, null];
  for (const value of values) target.run(sql`INSERT INTO plan (file_path) VALUES (${value})`);
  for (const hex of UNREADABLE_TEXT_BYTES) {
    const bytes = Buffer.from(hex, 'hex');
    target.run(sql`INSERT INTO plan (file_path) VALUES (CAST(${bytes} AS TEXT))`);
  }
}

/**
 * `database`, recording every row its `all` returns: what home-core read into JavaScript. `get`,
 * `values` and `run` throw, so no read can go around the recording.
 */
function recordingReads(database: SyncDatabase): {
  readonly db: SyncDatabase;
  readonly rows: readonly Readonly<Record<string, unknown>>[];
} {
  const rows: Readonly<Record<string, unknown>>[] = [];
  const all = (query: SQLWrapper | string): unknown[] => {
    const result = database.all<Readonly<Record<string, unknown>>>(query);
    rows.push(...result);
    return result;
  };
  const refused = (method: string) => (): never => {
    throw new Error(`read with ${method}, which the recording does not see`);
  };
  const recording = new Proxy(database, {
    get: (target, property, receiver) => {
      if (property === 'all') return all;
      if (property === 'get' || property === 'values' || property === 'run') {
        return refused(property);
      }
      return Reflect.get(target, property, receiver);
    },
  });
  return { db: recording, rows };
}

describe('findFilePathColumns', () => {
  it('finds photo.file_path and document.file_path in the bundled schema', () => {
    runMigrations(db, noCopy);

    expect(findFilePathColumns(db)).toEqual(CURRENT_FILE_PATH_COLUMNS);
  });

  it('finds a new thumbnail_file_path with no code change, in any case, and no other name', () => {
    runMigrations(db, noCopy);
    db.$client.exec(`
      ALTER TABLE photo ADD COLUMN thumbnail_file_path TEXT;
      CREATE TABLE floor_plan (
        id TEXT PRIMARY KEY, path TEXT, file_type TEXT, filepath TEXT, file_path_note TEXT,
        preview_file_path TEXT, file_path TEXT
      );
      CREATE TABLE legacy (id TEXT PRIMARY KEY, FILE_PATH TEXT);
    `);

    // By table name, then column position. SQLite compares names ASCII case-insensitively, so
    // `FILE_PATH` follows the naming rule; it keeps its own spelling.
    expect(findFilePathColumns(db)).toEqual([
      { table: 'document', column: 'file_path' },
      { table: 'floor_plan', column: 'preview_file_path' },
      { table: 'floor_plan', column: 'file_path' },
      { table: 'legacy', column: 'FILE_PATH' },
      { table: 'photo', column: 'file_path' },
      { table: 'photo', column: 'thumbnail_file_path' },
    ]);
  });

  it('finds a generated column', () => {
    db.$client.exec(`CREATE TABLE plan (
      id INTEGER PRIMARY KEY, name TEXT,
      preview_file_path TEXT GENERATED ALWAYS AS ('preview/' || name) VIRTUAL
    )`);

    expect(findFilePathColumns(db)).toEqual([{ table: 'plan', column: 'preview_file_path' }]);
  });

  it('leaves out views and virtual tables', () => {
    runMigrations(db, noCopy);
    // In lower case: SQLite stores the leading keywords of the statement in upper case.
    db.$client.exec(`
      create   virtual table photo_search using fts5(file_path, note);
      CREATE VIEW trashed_photo AS SELECT file_path FROM photo WHERE deleted_at IS NOT NULL;
      ANALYZE;
    `);

    expect(findFilePathColumns(db)).toEqual(CURRENT_FILE_PATH_COLUMNS);
  });

  it('finds the tables of the database, not a temporary table of the same name', () => {
    db.$client.exec(`
      CREATE TABLE plan (id INTEGER PRIMARY KEY, file_path TEXT);
      CREATE TEMP TABLE plan (id INTEGER PRIMARY KEY, preview_file_path TEXT, file_path TEXT);
    `);
    db.$client.prepare('INSERT INTO main.plan (file_path) VALUES (?)').run('plan/main.pdf');
    db.$client.prepare('INSERT INTO temp.plan (file_path) VALUES (?)').run('plan/temp.pdf');

    const columns = findFilePathColumns(db);

    expect(columns).toEqual([PLAN_FILE_PATH]);
    expect(readReferencedFilePaths(db, columns).paths).toEqual(['plan/main.pdf']);
  });

  it('quotes table and column names, whatever they hold', () => {
    db.$client.exec(`
      CREATE TABLE photo (id INTEGER PRIMARY KEY, file_path TEXT);
      INSERT INTO photo (file_path) VALUES ('photo/a.jpg');
      CREATE TABLE "x""; DROP TABLE photo; --" (id INTEGER PRIMARY KEY, "a""b_file_path" TEXT);
      INSERT INTO "x""; DROP TABLE photo; --" ("a""b_file_path") VALUES ('x/a.pdf');
    `);

    const columns = findFilePathColumns(db);

    expect(columns).toEqual([
      PHOTO_FILE_PATH,
      { table: 'x"; DROP TABLE photo; --', column: 'a"b_file_path' },
    ]);
    expect(readReferencedFilePaths(db, columns)).toEqual({
      paths: ['photo/a.jpg', 'x/a.pdf'],
      invalid: null,
    });
    expect(db.$client.prepare('SELECT count(*) AS count FROM photo').get()).toEqual({ count: 1 });
  });
});

/** A better-sqlite3 database that lets a test write `sqlite_schema` (its unsafe mode). */
function openedWritableSchema(): OpenedDatabase {
  const inMemory = openInMemoryDatabase();
  inMemory.$client.unsafeMode(true);
  return { db: inMemory, close: () => inMemory.$client.close() };
}

// SQLite builds a table from the `sql` of its `sqlite_schema` row and checks `type` and `name`
// only ASCII case-insensitively, as C strings. These rows can only come from a write with
// `writable_schema`. Both drivers: the stand-in reads text as a C string, as iOS expo-sqlite
// does; better-sqlite3 reads it with every byte, as Android expo-sqlite does.
describe.each([
  ['the stand-in for expo-sqlite', (): OpenedDatabase => openExpoLikeDatabase(':memory:')],
  ['better-sqlite3', (): OpenedDatabase => openedWritableSchema()],
])('findFilePathColumns sees a table wherever SQLite does, on %s', (_driver, open) => {
  let opened: OpenedDatabase;

  beforeEach(() => {
    opened = open();
    opened.db.run(sql`CREATE TABLE photo (id INTEGER PRIMARY KEY, file_path TEXT)`);
    opened.db.run(sql`INSERT INTO photo (file_path) VALUES ('photo/a.jpg')`);
  });

  afterEach(() => {
    opened.close();
  });

  /** Runs `edit` with `writable_schema` on, then turns it off, so the schema loads anew. */
  const editSchema = (edit: SQL): void => {
    opened.db.run(sql`PRAGMA writable_schema = ON`);
    opened.db.run(edit);
    opened.db.run(sql`PRAGMA writable_schema = RESET`);
  };

  /** A virtual table whose module no build has, as after a downgrade that lost one. */
  const addVirtualTable = (statement: string): void => {
    editSchema(sql`INSERT INTO sqlite_schema (type, name, tbl_name, rootpage, sql)
      VALUES ('table', 'photo_search', 'photo_search', 0, ${statement})`);
  };

  /** Asserts that the one file path column is `column` and that `photo/a.jpg` is read from it. */
  const expectPhotoFound = (column: FilePathColumn): void => {
    const columns = findFilePathColumns(opened.db);
    expect(columns).toEqual([column]);
    expect(readReferencedFilePaths(opened.db, columns)).toEqual({
      paths: ['photo/a.jpg'],
      invalid: null,
    });
  };

  it.each([
    ["a type of 'tAble'", sql`UPDATE sqlite_schema SET type = 'tAble' WHERE name = 'photo'`],
    [
      'a type stored as a BLOB',
      sql`UPDATE sqlite_schema SET type = CAST('table' AS BLOB) WHERE name = 'photo'`,
    ],
    [
      'a name stored as a BLOB',
      sql`UPDATE sqlite_schema SET name = CAST('photo' AS BLOB) WHERE name = 'photo'`,
    ],
    [
      'its statement stored as a BLOB',
      sql`UPDATE sqlite_schema SET sql = CAST(sql AS BLOB) WHERE name = 'photo'`,
    ],
    [
      'a type and a name that go on after U+0000',
      sql`UPDATE sqlite_schema
        SET type = 'table' || char(0) || 'x', name = 'photo' || char(0) || 'x'
        WHERE name = 'photo'`,
    ],
  ])('finds the files of a table with %s', (_case, edit) => {
    editSchema(edit);

    expectPhotoFound(PHOTO_FILE_PATH);
  });

  it('finds a column spelled File_path, and a table name in upper case, as spelled', () => {
    editSchema(sql`UPDATE sqlite_schema
      SET name = 'PHOTO', sql = 'CREATE TABLE photo (id INTEGER PRIMARY KEY, File_path TEXT)'
      WHERE name = 'photo'`);

    expectPhotoFound({ table: 'PHOTO', column: 'File_path' });
  });

  it('finds the files of a table whose name starts with sqlite_', () => {
    editSchema(sql`UPDATE sqlite_schema
      SET name = 'sqlite_photo', tbl_name = 'sqlite_photo',
        sql = 'CREATE TABLE sqlite_photo (id INTEGER PRIMARY KEY, file_path TEXT)'
      WHERE name = 'photo'`);

    expectPhotoFound({ table: 'sqlite_photo', column: 'file_path' });
  });

  it.each(['CREATE VIRTUAL TABLE', 'CREATE vIRTUAL TABLE', 'create virtual table'])(
    'skips a virtual table written %s whose module the build lacks',
    (keywords) => {
      addVirtualTable(`${keywords} photo_search USING missing_module(file_path)`);

      expect(() =>
        opened.db.all(sql`SELECT name FROM pragma_table_xinfo('photo_search', 'main')`),
      ).toThrow(/no such module/);
      expectPhotoFound(PHOTO_FILE_PATH);
    },
  );

  // SQLite itself always writes one space; other spacing can only be written by hand. Such a
  // table counts as ordinary, so a missing module fails loudly instead of hiding a table.
  it('reads a virtual table spaced otherwise as ordinary, so a missing module fails loudly', () => {
    addVirtualTable('CREATE  VIRTUAL TABLE photo_search USING missing_module(file_path)');

    expect(() => findFilePathColumns(opened.db)).toThrow(/no such module/);
  });

  // A table SQLite has, but that the name read from `sqlite_schema` does not name: its files
  // would drop out silently, so discovery throws (`integrity_check` still says ok).
  it('throws for a table whose name is not valid UTF-8', () => {
    const name = sql`CAST(${Buffer.from('70688070686f746f', 'hex')} AS TEXT)`;
    editSchema(sql`UPDATE sqlite_schema SET name = ${name}, tbl_name = ${name},
      sql = 'CREATE TABLE "' || ${name} || '" (id INTEGER PRIMARY KEY, file_path TEXT)'
      WHERE name = 'photo'`);

    expect(opened.db.all(sql`PRAGMA integrity_check`)).toEqual([{ integrity_check: 'ok' }]);
    expect(() => findFilePathColumns(opened.db)).toThrow(UnresolvedTableNameError);
    // A fixed message with a code and no name: the name is what could not be read.
    expect(() => findFilePathColumns(opened.db)).toThrow(
      expect.objectContaining({
        code: 'unresolvedTableName',
        message: 'a table of sqlite_schema has no columns under the name read for it',
      }),
    );
  });

  it("throws for an automatic index's row whose type says table", () => {
    opened.db.run(sql`CREATE TABLE tag (id TEXT PRIMARY KEY)`);
    editSchema(sql`UPDATE sqlite_schema SET type = 'table' WHERE name = 'sqlite_autoindex_tag_1'`);

    expect(() => findFilePathColumns(opened.db)).toThrow(UnresolvedTableNameError);
  });

  it('throws for a table row without its statement while writable_schema is on', () => {
    editSchema(sql`UPDATE sqlite_schema SET sql = NULL WHERE name = 'photo'`);
    // With writable_schema on, SQLite loads the rest of the schema and leaves out the broken row.
    opened.db.run(sql`PRAGMA writable_schema = ON`);

    expect(() => findFilePathColumns(opened.db)).toThrow(UnresolvedTableNameError);
  });

  // The premises of discovery: if a SQLite upgrade loaded any of these, it would have to follow.
  it.each([
    [
      "a type other than 'table'",
      sql`UPDATE sqlite_schema SET type = 'tacle' WHERE name = 'photo'`,
    ],
    [
      'a statement that starts with a space',
      sql`UPDATE sqlite_schema SET sql = ' ' || sql WHERE name = 'photo'`,
    ],
    [
      'a statement that starts with a comment',
      sql`UPDATE sqlite_schema SET sql = '/* x */' || sql WHERE name = 'photo'`,
    ],
    [
      'a table row without its statement',
      sql`UPDATE sqlite_schema SET sql = NULL WHERE name = 'photo'`,
    ],
    [
      'CREATE!VIRTUAL TABLE',
      sql`INSERT INTO sqlite_schema (type, name, tbl_name, rootpage, sql)
        VALUES ('table', 'photo_search', 'photo_search', 0,
          'CREATE!VIRTUAL TABLE photo_search USING missing_module(file_path)')`,
    ],
  ])('cannot read a schema with %s at all', (_case, edit) => {
    editSchema(edit);

    expect(() => findFilePathColumns(opened.db)).toThrow(/malformed database schema/);
  });
});

describe('readTables and readColumns', () => {
  it('read every table, virtual ones marked, and its columns with their declarations', () => {
    db.$client.exec(`
      CREATE TABLE plan (
        Id INTEGER PRIMARY KEY, Name Text NOT NULL, note,
        preview_file_path TEXT GENERATED ALWAYS AS ('preview/' || name) VIRTUAL
      );
      CREATE TABLE plan_tag (plan_id INTEGER NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (plan_id, tag));
      CREATE VIRTUAL TABLE plan_search USING fts5(note);
      CREATE VIEW plan_view AS SELECT note FROM plan;
    `);

    expect(readTables(db).filter(({ name }) => name.startsWith('plan'))).toEqual([
      { name: 'plan', isVirtual: false },
      { name: 'plan_search', isVirtual: true },
      { name: 'plan_search_config', isVirtual: false },
      { name: 'plan_search_content', isVirtual: false },
      { name: 'plan_search_data', isVirtual: false },
      { name: 'plan_search_docsize', isVirtual: false },
      { name: 'plan_search_idx', isVirtual: false },
      { name: 'plan_tag', isVirtual: false },
    ]);
    // Names as declared; types with A-Z folded, as SQLite compares them.
    expect(readColumns(db, 'plan')).toEqual([
      { name: 'Id', type: 'integer', notNull: false, primaryKey: true, hidden: 0 },
      { name: 'Name', type: 'text', notNull: true, primaryKey: false, hidden: 0 },
      { name: 'note', type: '', notNull: false, primaryKey: false, hidden: 0 },
      { name: 'preview_file_path', type: 'text', notNull: false, primaryKey: false, hidden: 2 },
    ]);
    expect(readColumns(db, 'plan_tag').map(({ name, primaryKey }) => [name, primaryKey])).toEqual([
      ['plan_id', true],
      ['tag', true],
    ]);
  });

  it('throws for a name that names no table', () => {
    expect(() => readColumns(db, 'missing')).toThrow(UnresolvedTableNameError);
  });
});

describe('filePathColumnsIn', () => {
  it("leaves out only virtual tables, in the list's order", () => {
    const columns = filePathColumnsIn([
      {
        name: 'plan',
        isVirtual: false,
        columns: [{ name: 'id' }, { name: 'thumbnail_file_path' }, { name: 'path' }],
      },
      { name: 'plan_search', isVirtual: true, columns: [{ name: 'file_path' }] },
      { name: 'sqlite_plan', isVirtual: false, columns: [{ name: 'Preview_File_Path' }] },
      { name: 'archive', isVirtual: false, columns: [{ name: 'file_path' }] },
    ]);

    expect(columns).toEqual([
      { table: 'plan', column: 'thumbnail_file_path' },
      { table: 'sqlite_plan', column: 'Preview_File_Path' },
      { table: 'archive', column: 'file_path' },
    ]);
    expect(Object.isFrozen(columns)).toBe(true);
    expect(columns.every((column) => Object.isFrozen(column))).toBe(true);
  });
});

describe('readReferencedFilePaths', () => {
  it('lists the files of trashed rows', () => {
    runMigrations(db, noCopy);
    fillVersionTwo(db.$client);

    const referenced = readReferencedFilePaths(db, findFilePathColumns(db));

    expect(referenced).toEqual({
      paths: [
        'document/document-1.pdf',
        'document/document-2.jpg',
        'photo/photo-property.jpg',
        'photo/photo-room.jpg',
        'photo/photo-trashed.jpg',
        'photo/photo-wall-1.jpg',
        'photo/photo-wall-2.jpg',
      ],
      invalid: null,
    });
    const trashed = db.$client
      .prepare('SELECT file_path AS filePath, deleted_at AS deletedAt FROM photo WHERE id = ?')
      .get(VERSION_2_SEED_IDS.trashedPhoto);
    expect(trashed).toEqual({ filePath: 'photo/photo-trashed.jpg', deletedAt: expect.any(Number) });
  });

  it('skips NULL and lists a path held by several rows or tables once, sorted', () => {
    db.$client.exec(`
      CREATE TABLE plan (id INTEGER PRIMARY KEY, file_path TEXT, thumbnail_file_path TEXT);
      CREATE TABLE scan (id INTEGER PRIMARY KEY, file_path TEXT);
    `);
    db.$client
      .prepare('INSERT INTO plan (file_path, thumbnail_file_path) VALUES (?, ?), (?, ?), (?, ?)')
      .run('plan/b.pdf', null, 'plan/b.pdf', 'thumb/a.jpg', null, null);
    insertValues(db.$client, 'scan', 'file_path', ['scan/0.jpg', 'plan/b.pdf', null]);

    const referenced = readReferencedFilePaths(db, findFilePathColumns(db));

    expect(referenced).toEqual({
      paths: ['plan/b.pdf', 'scan/0.jpg', 'thumb/a.jpg'],
      invalid: null,
    });
    expect(Object.isFrozen(referenced)).toBe(true);
    expect(Object.isFrozen(referenced.paths)).toBe(true);
  });

  describe.each([
    ['better-sqlite3', (): OpenedDatabase => openedInMemory()],
    ['the stand-in for expo-sqlite', (): OpenedDatabase => openExpoLikeDatabase(':memory:')],
  ])('on %s', (_driver, open) => {
    let opened: OpenedDatabase;
    let target: SyncDatabase;

    beforeEach(() => {
      opened = open();
      target = opened.db;
      fillPlanWithBrokenValues(target);
    });

    afterEach(() => {
      opened.close();
    });

    it('counts the rows that break the path rule and still lists the valid paths', () => {
      const referenced = readReferencedFilePaths(target, [PLAN_FILE_PATH]);

      expect(referenced).toEqual({
        paths: [LONGEST_PATH, 'photo/a.jpg', 'plan/ok.pdf'],
        invalid: {
          ...PLAN_FILE_PATH,
          count:
            UNREADABLE_VALUES.length + UNREADABLE_TEXT_BYTES.length + SHORT_INVALID_VALUES.length,
        },
      });
      expect(Object.isFrozen(referenced.invalid)).toBe(true);
      // The seed stored the value U+0000 and all, as SQL writes it, and the raw bytes as text.
      expect(
        target.all(sql`SELECT count(*) AS count FROM plan
          WHERE file_path = 'photo/a.jpg' || char(0) || 'zz'`),
      ).toEqual([{ count: 1 }]);
      const rawBytes = UNREADABLE_TEXT_BYTES.map((hex) => hex.toUpperCase());
      expect(
        target.all(sql`SELECT count(*) AS count FROM plan WHERE typeof(file_path) = 'text'
          AND hex(CAST(file_path AS BLOB)) IN (${sql.join(rawBytes, sql`, `)})`),
      ).toEqual([{ count: UNREADABLE_TEXT_BYTES.length }]);
    });

    it('reads only printable ASCII (U+0020–U+007E) of at most 200 bytes, without U+0000', () => {
      const recording = recordingReads(target);

      readReferencedFilePaths(recording.db, [PLAN_FILE_PATH]);

      const read = recording.rows.flatMap((row) => Object.values(row));
      const texts = read.filter((value) => typeof value === 'string');
      const others = read.filter((value) => typeof value !== 'string');
      // Each distinct short printable ASCII text once – never `photo/a.jpg` cut at U+0000 (it
      // would show up twice), never `photo/ä.jpg`, U+FFFD for an invalid byte, TAB or DEL – and
      // everything else read is a count.
      expect(texts.sort()).toEqual(
        [...new Set([...SHORT_INVALID_VALUES, ...VALID_PLAN_PATHS])].sort(),
      );
      expect(others.every((value) => Number.isSafeInteger(value))).toBe(true);
      expect(others).not.toContain(424_242);
    });
  });

  it('refuses every read but all through the recording', () => {
    const recording = recordingReads(db);

    expect(() => recording.db.get(sql`SELECT 1`)).toThrow(/read with get/);
    expect(() => recording.db.values(sql`SELECT 1`)).toThrow(/read with values/);
    expect(() => recording.db.run(sql`SELECT 1`)).toThrow(/read with run/);
    expect(recording.db.all(sql`SELECT 1 AS one`)).toEqual([{ one: 1 }]);
    expect(recording.rows).toEqual([{ one: 1 }]);
  });

  it('reports the first column with invalid values in the order given', () => {
    db.$client.exec(`
      CREATE TABLE plan (id INTEGER PRIMARY KEY, file_path TEXT);
      CREATE TABLE scan (id INTEGER PRIMARY KEY, file_path TEXT);
    `);
    insertValues(db.$client, 'plan', 'file_path', ['plan/a.pdf', '/plan/b.pdf']);
    insertValues(db.$client, 'scan', 'file_path', ['Scan/A.jpg', 'Scan/B.jpg', 'scan/c.jpg']);
    const scan = { table: 'scan', column: 'file_path' };

    expect(readReferencedFilePaths(db, [PLAN_FILE_PATH, scan])).toEqual({
      paths: ['plan/a.pdf', 'scan/c.jpg'],
      invalid: { ...PLAN_FILE_PATH, count: 1 },
    });
    expect(readReferencedFilePaths(db, [scan, PLAN_FILE_PATH]).invalid).toEqual({
      ...scan,
      count: 2,
    });
  });

  it('reports invalid values with the column alone, never with more of the object given', () => {
    db.$client.exec('CREATE TABLE plan (id INTEGER PRIMARY KEY, file_path TEXT)');
    insertValues(db.$client, 'plan', 'file_path', ['Plan/A.pdf']);
    const column = { table: 'plan', column: 'file_path', note: 'not part of a column' };

    expect(readReferencedFilePaths(db, [column]).invalid).toStrictEqual({
      table: 'plan',
      column: 'file_path',
      count: 1,
    });
  });

  it('tells values apart byte by byte, also in a column with another collation', () => {
    db.$client.exec('CREATE TABLE plan (id INTEGER PRIMARY KEY, file_path TEXT COLLATE NOCASE)');
    insertValues(db.$client, 'plan', 'file_path', ['photo/a.jpg', 'Photo/a.jpg', 'PHOTO/A.JPG']);

    expect(readReferencedFilePaths(db, [PLAN_FILE_PATH])).toEqual({
      paths: ['photo/a.jpg'],
      invalid: { ...PLAN_FILE_PATH, count: 2 },
    });
  });

  it('throws for a column the database does not have, rather than reading its name', () => {
    db.$client.exec('CREATE TABLE plan (id INTEGER PRIMARY KEY, file_path TEXT)');

    expect(() =>
      readReferencedFilePaths(db, [{ table: 'plan', column: 'thumbnail_file_path' }]),
    ).toThrow(/no such column/);
  });

  // The app's SQLite reads an unknown double-quoted name as a string (SQLITE_DQS=3). Unqualified,
  // the missing column would read as the valid path `thumbnail_file_path`.
  it('throws for a missing column also where SQLite reads unknown names as strings', () => {
    const lenient = openExpoLikeDatabase(':memory:', { doubleQuotedStrings: true });
    try {
      expect(lenient.db.all(sql`SELECT "nope" AS value`)).toEqual([{ value: 'nope' }]);
      lenient.db.run(sql`CREATE TABLE plan (id INTEGER PRIMARY KEY, file_path TEXT)`);
      lenient.db.run(sql`INSERT INTO plan (file_path) VALUES ('plan/a.pdf')`);

      expect(() =>
        readReferencedFilePaths(lenient.db, [{ table: 'plan', column: 'thumbnail_file_path' }]),
      ).toThrow(/no such column/);
    } finally {
      lenient.close();
    }
  });

  it('finds nothing without columns', () => {
    expect(readReferencedFilePaths(db, [])).toEqual({ paths: [], invalid: null });
  });
});

describe('on expo-sqlite (#127)', () => {
  it('finds the columns and reads the paths with no statement left active', () => {
    const expoLike = openExpoLikeDatabase(':memory:');
    try {
      setUpConnection(expoLike.db);
      runMigrations(expoLike.db, noCopy);
      expoLike.db.run(sql`CREATE TABLE plan (id INTEGER PRIMARY KEY, deleted_at INTEGER,
        file_path TEXT)`);
      expoLike.db.run(sql`INSERT INTO plan (deleted_at, file_path)
        VALUES (${null}, ${'plan/b.pdf'}), (${NOW}, ${'plan/a.pdf'}), (${null}, ${'Plan/C.pdf'})`);

      const columns = findFilePathColumns(expoLike.db);
      const referenced = readReferencedFilePaths(expoLike.db, columns);

      expect(columns).toEqual([...CURRENT_FILE_PATH_COLUMNS, PLAN_FILE_PATH]);
      expect(referenced).toEqual({
        paths: ['plan/a.pdf', 'plan/b.pdf'],
        invalid: { ...PLAN_FILE_PATH, count: 1 },
      });
      expect(expoLike.activeStatements()).toBe(0);
    } finally {
      expoLike.close();
    }
  });

  it('gives every referenced file, or null as soon as one path breaks the rule', () => {
    const expoLike = openExpoLikeDatabase(':memory:');
    try {
      setUpConnection(expoLike.db);
      runMigrations(expoLike.db, noCopy);
      expect(readReferencedStoredFiles(expoLike.db)).toEqual([]);
      expoLike.db.run(sql`CREATE TABLE plan (id INTEGER PRIMARY KEY, deleted_at INTEGER,
        file_path TEXT)`);
      expoLike.db.run(sql`INSERT INTO plan (deleted_at, file_path)
        VALUES (${null}, ${'plan/b.pdf'}), (${NOW}, ${'plan/a.pdf'})`);
      expect(readReferencedStoredFiles(expoLike.db)).toEqual(['plan/a.pdf', 'plan/b.pdf']);

      expoLike.db.run(sql`INSERT INTO plan (file_path) VALUES (${'Plan/C.pdf'})`);
      expect(readReferencedStoredFiles(expoLike.db)).toBeNull();
      expect(expoLike.activeStatements()).toBe(0);
    } finally {
      expoLike.close();
    }
  });
});
