import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { STATEMENT_BREAKPOINT } from '../migrations/statements';
import { openInMemoryDatabase, type InMemoryDatabase } from './in-memory-database';
import {
  applyOneStatementPerChunk,
  forbiddenStatements,
  readConnectionPragmas,
  UNREADABLE_START,
} from './migration-rules';

/** A trigger as FTS5 external-content tables need them (M5): its body holds `BEGIN … END`. */
const FTS_TRIGGER =
  'CREATE TRIGGER `room_ad` AFTER DELETE ON `room` BEGIN\n' +
  "  INSERT INTO room_fts(room_fts, rowid, name) VALUES ('delete', old.rowid, old.name);\n" +
  'END;';

/** U+FEFF, built from its code so no editor or tool turns it into something else. */
const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

describe('forbiddenStatements', () => {
  it.each([
    ['BEGIN;', 'begin'],
    ['BEGIN IMMEDIATE TRANSACTION;', 'begin'],
    ['COMMIT;', 'commit'],
    ['END TRANSACTION;', 'end'],
    ['ROLLBACK;', 'rollback'],
    ['SAVEPOINT before_fill;', 'savepoint'],
    ['RELEASE SAVEPOINT before_fill;', 'release'],
    ['VACUUM;', 'vacuum'],
    ['vacuum main;', 'vacuum'],
    ['  -- leading comment\n/* and another */ Begin;', 'begin'],
  ])(
    'forbids a chunk that starts with BEGIN, COMMIT, END, ROLLBACK, SAVEPOINT, RELEASE or VACUUM (%s)',
    (sql, statement) => {
      expect(forbiddenStatements(sql)).toEqual([{ index: 0, statement }]);
    },
  );

  it.each([
    [';COMMIT;', 'commit'],
    ['; END', 'end'],
    ['\n;BEGIN', 'begin'],
    [' ; -- empty\n ; /* still empty */ ;ROLLBACK', 'rollback'],
  ])('sees the keyword behind empty statements, which SQLite skips (%j)', (sql, statement) => {
    expect(forbiddenStatements(sql)).toEqual([{ index: 0, statement }]);
  });

  it.each([
    ["ATTACH DATABASE 'other.db' AS other;", 'attach'],
    ['DETACH other;', 'detach'],
  ])('forbids ATTACH and DETACH (%s)', (sql, statement) => {
    expect(forbiddenStatements(sql)).toEqual([{ index: 0, statement }]);
  });

  it.each([
    'EXPLAIN PRAGMA ignore_check_constraints = ON;',
    'EXPLAIN QUERY PLAN PRAGMA trusted_schema = OFF;',
  ])('forbids EXPLAIN, which would let a pragma through (%s)', (sql) => {
    expect(forbiddenStatements(sql)).toEqual([{ index: 0, statement: 'explain' }]);
  });

  it.each([
    ['PRAGMA foreign_keys = OFF;', 'pragma foreign_keys'],
    ['pragma FOREIGN_KEYS=0;', 'pragma foreign_keys'],
    ['PRAGMA main.foreign_keys = OFF;', 'pragma foreign_keys'],
    ['PRAGMA "main" . "foreign_keys" = OFF;', 'pragma foreign_keys'],
    ['PRAGMA [foreign_keys] = OFF;', 'pragma foreign_keys'],
    ["PRAGMA 'foreign_keys' = OFF;", 'pragma foreign_keys'],
    ['PRAGMA `journal_mode` = DELETE;', 'pragma journal_mode'],
    ['PRAGMA/* gap */journal_mode = WAL;', 'pragma journal_mode'],
    ['PRAGMA temp.journal_mode;', 'pragma journal_mode'],
    ['PRAGMA journal_mode', 'pragma journal_mode'],
  ])(
    'forbids PRAGMA foreign_keys and PRAGMA journal_mode, with schema prefix or quotes (%s)',
    (sql, statement) => {
      expect(forbiddenStatements(sql)).toEqual([{ index: 0, statement }]);
    },
  );

  it.each([
    ['PRAGMA user_version = 7;', 'pragma user_version'],
    ['PRAGMA application_id = 1;', 'pragma application_id'],
    ['PRAGMA writable_schema = ON;', 'pragma writable_schema'],
    ['PRAGMA trusted_schema = ON;', 'pragma trusted_schema'],
    ['PRAGMA cell_size_check = OFF;', 'pragma cell_size_check'],
    ['PRAGMA synchronous = OFF;', 'pragma synchronous'],
    ['PRAGMA secure_delete = OFF;', 'pragma secure_delete'],
    ['PRAGMA "foreign_keys_x" = 1;', 'pragma foreign_keys_x'],
    ['PRAGMA;', 'pragma'],
    ['PRAGMA main.;', 'pragma'],
    ['PRAGMA -- nothing follows', 'pragma'],
    ['PRAGMA main.', 'pragma'],
    ['PRAGMA "foreign_keys = OFF;', 'pragma'],
  ])('forbids every other PRAGMA, and one whose name cannot be read (%s)', (sql, statement) => {
    expect(forbiddenStatements(sql)).toEqual([{ index: 0, statement }]);
  });

  it.each([
    'PRAGMA defer_foreign_keys = ON;',
    'PRAGMA main.defer_foreign_keys = ON;',
    'pragma "DEFER_FOREIGN_KEYS" = 1;',
  ])('allows PRAGMA defer_foreign_keys (%s)', (sql) => {
    expect(forbiddenStatements(sql)).toEqual([]);
  });

  it('allows BEGIN … END inside CREATE TRIGGER', () => {
    const sql = [
      FTS_TRIGGER,
      'CREATE TRIGGER t AFTER UPDATE ON a BEGIN UPDATE b SET x = 1 WHERE id = new.id; END;',
    ].join(`\n${STATEMENT_BREAKPOINT}\n`);

    expect(forbiddenStatements(sql)).toEqual([]);
  });

  it('ignores keywords in comments', () => {
    const sql = [
      '-- BEGIN; COMMIT;\nCREATE TABLE a (id INTEGER);',
      '/* VACUUM */ CREATE INDEX a_id ON a (id);',
      '-- Custom SQL migration file, put your code below! --\n-- ROLLBACK',
    ].join(STATEMENT_BREAKPOINT);

    expect(forbiddenStatements(sql)).toEqual([]);
  });

  it('allows keywords that only start with a forbidden one', () => {
    expect(forbiddenStatements('ENDLESS;')).toEqual([]);
    expect(forbiddenStatements('PRAGMATIC;')).toEqual([]);
  });

  it('leaves a chunk of only semicolons to the one-statement check', () => {
    expect(forbiddenStatements(' ; -- nothing else ;')).toEqual([]);
  });

  it('names each forbidden statement with its chunk index, in file order', () => {
    const sql = [
      'CREATE TABLE a (id INTEGER);',
      '-- only a comment',
      'PRAGMA foreign_keys = OFF;',
      'UPDATE a SET id = id;',
      'COMMIT;',
    ].join(STATEMENT_BREAKPOINT);

    expect(forbiddenStatements(sql)).toEqual([
      { index: 2, statement: 'pragma foreign_keys' },
      { index: 4, statement: 'commit' },
    ]);
  });

  it('reads a doubled quote inside a quoted pragma name as the quote itself', () => {
    expect(forbiddenStatements('PRAGMA "foreign""keys";')).toEqual([
      { index: 0, statement: 'pragma foreign"keys' },
    ]);
    expect(forbiddenStatements('PRAGMA "main"."journal_mode";')).toEqual([
      { index: 0, statement: 'pragma journal_mode' },
    ]);
  });

  // SQLite skips some characters before a keyword (it runs a COMMIT behind a byte order mark), so
  // a statement that does not start with a plain word fails closed.
  it.each([`${BYTE_ORDER_MARK}COMMIT;`, '"unterminated', '"quoted" start;', '(SELECT 1);'])(
    'forbids a statement that does not start with a plain word (%j)',
    (sql) => {
      expect(forbiddenStatements(sql)).toEqual([{ index: 0, statement: UNREADABLE_START }]);
    },
  );
});

describe('applyOneStatementPerChunk', () => {
  let db: InMemoryDatabase;

  beforeEach(() => {
    db = openInMemoryDatabase();
  });

  afterEach(() => {
    db.$client.close();
  });

  const tableNames = (): unknown[] =>
    db.$client
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
      .pluck()
      .all();

  it('runs each chunk in order, so later chunks see what earlier ones created', () => {
    const sql = [
      'CREATE TABLE parent (id TEXT PRIMARY KEY);',
      '-- a comment-only chunk is skipped',
      "INSERT INTO parent (id) VALUES ('p1'); -- trailing comment",
      'SELECT count(*) FROM parent;',
    ].join(STATEMENT_BREAKPOINT);

    applyOneStatementPerChunk(db.$client, sql);

    expect(tableNames()).toEqual(['parent']);
    expect(db.$client.prepare('SELECT id FROM parent').pluck().all()).toEqual(['p1']);
  });

  // On expo-sqlite, the runner's `db.run` would leave each of them active (#127).
  it('returns every chunk that returns rows: a SELECT, a reading pragma, a RETURNING', () => {
    const sql = [
      'CREATE TABLE parent (id TEXT PRIMARY KEY);',
      'SELECT count(*) FROM parent;',
      "INSERT INTO parent (id) VALUES ('p1') RETURNING id;",
      "UPDATE parent SET id = 'p2';",
      'PRAGMA defer_foreign_keys = ON;',
      'PRAGMA defer_foreign_keys;',
      "DELETE FROM parent WHERE id = 'none' RETURNING id;",
    ].join(STATEMENT_BREAKPOINT);

    expect(applyOneStatementPerChunk(db.$client, sql)).toEqual([1, 2, 5, 6]);
    expect(db.$client.prepare('SELECT id FROM parent').pluck().all()).toEqual(['p2']);
  });

  it('rejects a chunk with more than one statement, naming its index', () => {
    const sql = ['CREATE TABLE a (x);', 'CREATE TABLE b (x);\nCOMMIT;'].join(STATEMENT_BREAKPOINT);

    expect(() => applyOneStatementPerChunk(db.$client, sql)).toThrow(
      'Chunk 1 holds more than one statement. End every statement with --> statement-breakpoint',
    );
    expect(tableNames()).toEqual(['a']);
  });

  it('rejects a chunk that holds only semicolons', () => {
    expect(() => applyOneStatementPerChunk(db.$client, ` ; -- c\n;`)).toThrow(
      'Chunk 0 holds no statement, only semicolons.',
    );
  });

  it('shows through readConnectionPragmas when a chunk flips a setting the static rule missed', () => {
    // Without forbiddenStatements: the comparison alone must catch `EXPLAIN PRAGMA`, which
    // SQLite applies while it prepares the statement, and which a ROLLBACK does not undo.
    const before = readConnectionPragmas(db.$client);
    db.$client.exec('BEGIN IMMEDIATE');

    applyOneStatementPerChunk(db.$client, 'EXPLAIN PRAGMA ignore_check_constraints = ON;');
    db.$client.exec('ROLLBACK');

    expect(before).toMatchObject({ ignore_check_constraints: 0 });
    expect(readConnectionPragmas(db.$client)).toEqual({ ...before, ignore_check_constraints: 1 });
  });

  // ADR-0028 §1: a migration must not turn off the zeroing of deleted content.
  it('shows through readConnectionPragmas when a chunk turns secure_delete off', () => {
    const before = readConnectionPragmas(db.$client);
    db.$client.exec('BEGIN IMMEDIATE');

    applyOneStatementPerChunk(db.$client, 'EXPLAIN PRAGMA secure_delete = OFF;');
    db.$client.exec('ROLLBACK');

    expect(before).toMatchObject({ secure_delete: 1 });
    expect(readConnectionPragmas(db.$client)).toEqual({ ...before, secure_delete: 0 });
  });

  it('reads every connection setting a migration must leave alone', () => {
    expect(Object.keys(readConnectionPragmas(db.$client))).toEqual([
      'foreign_keys',
      'journal_mode',
      'synchronous',
      'secure_delete',
      'ignore_check_constraints',
      'query_only',
      'trusted_schema',
      'cell_size_check',
      'recursive_triggers',
      'legacy_alter_table',
    ]);
    expect(readConnectionPragmas(db.$client)).toMatchObject({
      foreign_keys: 1,
      synchronous: 2,
      secure_delete: 1,
    });
  });

  it('passes errors of the SQL itself on unchanged', () => {
    expect(() => applyOneStatementPerChunk(db.$client, 'INSERT INTO missing VALUES (1);')).toThrow(
      'no such table: missing',
    );
  });
});
