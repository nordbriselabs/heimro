import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../../database/connection';
import type { SyncDatabase } from '../../database/types';
import { bundledMigrations } from '../../migrations/bundle.generated';
import { applyMigrations, runMigrations } from '../../migrations/runner';
import { SYNCED_ENTITIES, type Clock } from '../../sync';
import { openExpoLikeDatabase, type ExpoLikeDatabase } from '../../testing/expo-like-database';
import { openFileDatabase } from '../../testing/file-database';
import { fixtureMigration } from '../../testing/fixture-migrations';
import { openInMemoryDatabase } from '../../testing/in-memory-database';
import { openNodeScratchDatabase } from '../../testing/scratch-database';
import { fillVersionTwo, VERSION_1_TABLES } from '../../testing/upgrade-fixtures';
import { checkHeader, SQLITE_HEADER_BYTES } from './header';
import { buildReferenceSchema, type ReferenceSchema } from './reference-schema';
import { checkHistory, checkIntegrity, checkSchemaObjects } from './structure';

// ADR-0012 R4 (c)–(e) on prepared copies, each breaking exactly the rule under test. Synthetic
// data only.

const NOW = Date.parse('2026-11-26T10:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };
const noCopy = { clock, copyBeforeMigrating: { kind: 'none' } } as const;

/** The highest bundled version; the bundle test keeps the versions 0, 1, 2 … without gaps. */
const LATEST_VERSION = bundledMigrations.length - 1;

const BUNDLED_VERSIONS = bundledMigrations.map(({ version }) => version);

/** `EU` and 0xFF, which no UTF-8 text holds; stored with `CAST(… AS TEXT)`. */
const NOT_UTF8 = Buffer.from('4555ff', 'hex');

/** The size of a crafted value far beyond anything the checks compare: 1 MiB. */
const HUGE_BYTES = 1024 * 1024;

/** SQL for a text of `HUGE_BYTES` letters `x`. */
const HUGE_TEXT = sql`replace(hex(zeroblob(${HUGE_BYTES})), '00', 'x')`;

/** A checksum of the right shape that no bundled migration has. */
const SYNTHETIC_CHECKSUM = 'feed'.repeat(16);

let reference: ReferenceSchema;

beforeAll(() => {
  reference = buildReferenceSchema(openNodeScratchDatabase, LATEST_VERSION);
});

/** A copy a test opened, with how to close it. */
interface OpenedCopy {
  readonly db: SyncDatabase;
  close(): void;
}

/** A copy on better-sqlite3, with its client for the raw-SQL fixtures. */
interface BetterSqliteCopy extends OpenedCopy {
  readonly client: Database.Database;
}

/** A copy at the latest schema on better-sqlite3, which lets a test write `sqlite_schema`. */
function openBetterSqliteCopy(): BetterSqliteCopy {
  const db = openInMemoryDatabase();
  db.$client.unsafeMode(true);
  runMigrations(db, noCopy);
  return { db, client: db.$client, close: () => db.$client.close() };
}

/** A copy at the latest schema on the stand-in for expo-sqlite, which reads text as iOS does. */
function openExpoLikeCopy(): ExpoLikeDatabase {
  const expoLike = openExpoLikeDatabase(':memory:');
  setUpConnection(expoLike.db);
  runMigrations(expoLike.db, noCopy);
  return expoLike;
}

/** Runs `edit` with `writable_schema` on, then resets it, so the schema loads anew. */
function editSchema(db: SyncDatabase, edit: SQL): void {
  db.run(sql`PRAGMA writable_schema = ON`);
  db.run(edit);
  db.run(sql`PRAGMA writable_schema = RESET`);
}

/** A row as the driver returns it from `db.all`. */
type Row = Readonly<Record<string, unknown>>;

/** What `recordingReads` refuses, so that no read can go around the recording. */
const UNRECORDED = new Set<string | symbol>(['get', 'values', '$client']);

/**
 * `db`, with every row its `all` returns recorded: what a check read into JavaScript. `get`,
 * `values` and the driver's `$client` throw, so no read can go around the recording.
 */
function recordingReads(db: SyncDatabase): { readonly db: SyncDatabase; readonly rows: Row[] } {
  const rows: Row[] = [];
  const all = (query: SQLWrapper | string): unknown[] => {
    const result = db.all<Row>(query);
    rows.push(...result);
    return result;
  };
  const recording = new Proxy(db, {
    get: (target, property, receiver) => {
      if (property === 'all') return all;
      if (UNRECORDED.has(property)) {
        throw new Error(`read through ${String(property)}, which the recording does not see`);
      }
      return Reflect.get(target, property, receiver);
    },
  });
  return { db: recording, rows };
}

describe('recordingReads', () => {
  it.each(['get', 'values', '$client'])('refuses reads through %s', (property) => {
    const copy = openBetterSqliteCopy();
    try {
      const recording = recordingReads(copy.db);

      expect(() => Reflect.get(recording.db, property)).toThrow(`read through ${property}`);
      expect(recording.db.all(sql`SELECT 1 AS one`)).toEqual([{ one: 1 }]);
      expect(recording.rows).toEqual([{ one: 1 }]);
    } finally {
      copy.close();
    }
  });
});

/** The most bytes or characters any one value of `rows` has. */
const longestValueIn = (rows: readonly Row[]): number =>
  Math.max(
    0,
    ...rows.flatMap((row) =>
      Object.values(row).map((value) =>
        value instanceof Uint8Array || typeof value === 'string' ? value.length : 0,
      ),
    ),
  );

/**
 * `db`, except that in each result of `all`, the first row with the column `column` gets `patch`:
 * a driver that returns another shape than the query selects.
 */
function withFirstRowPatched(db: SyncDatabase, column: string, patch: Row): SyncDatabase {
  const all = (query: SQLWrapper | string): unknown[] => {
    const rows = db.all<Row>(query);
    const index = rows.findIndex((row) => column in row);
    return rows.map((row, at) => (at === index ? { ...row, ...patch } : row));
  };
  return new Proxy(db, {
    get: (target, property, receiver) =>
      property === 'all' ? all : Reflect.get(target, property, receiver),
  });
}

/** What `quick_check` says about `db`: R4 (d) must not rely on it. */
const quickCheck = (db: SyncDatabase): unknown => db.all(sql`PRAGMA quick_check`);

const DRIVERS = [
  ['better-sqlite3', openBetterSqliteCopy],
  ['the stand-in for expo-sqlite', openExpoLikeCopy],
] as const;

describe.each(DRIVERS)('checkSchemaObjects on %s', (_driver, open) => {
  let copy: OpenedCopy;

  beforeEach(() => {
    copy = open();
  });

  afterEach(() => {
    copy.close();
  });

  it('passes a copy the same migrations built', () => {
    expect(checkSchemaObjects(copy.db, reference)).toBeNull();
  });

  // Each copy loads in SQLite; only R4 (c) tells it from the reference. `count` is how many objects
  // one side has without an identical one on the other, so a changed object counts 2.
  it.each([
    [
      'an extra trigger',
      sql`CREATE TRIGGER synthetic_trigger AFTER INSERT ON property BEGIN SELECT 1; END`,
      1,
    ],
    ['an extra index', sql`CREATE INDEX synthetic_name_idx ON property (name)`, 1],
    ['a view', sql`CREATE VIEW synthetic_view AS SELECT id FROM property`, 1],
    [
      'a view with a recursive CTE',
      sql`CREATE VIEW synthetic_counter AS
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT i FROM n`,
      1,
    ],
    ['a missing index', sql`DROP INDEX property_updated_at_idx`, 1],
    ['an extra column', sql`ALTER TABLE property ADD COLUMN synthetic_note TEXT`, 2],
  ])('fails a copy with %s', (_case, change, count) => {
    copy.db.run(change);

    expect(checkSchemaObjects(copy.db, reference)).toStrictEqual({
      check: 'schema',
      table: null,
      column: null,
      count,
    });
  });

  // Rows only a write through `writable_schema` makes. SQLite still loads each of them.
  it.each([
    [
      'a changed DEFAULT',
      sql`UPDATE sqlite_schema SET sql = replace(sql, '\`done\` integer DEFAULT 0',
        '\`done\` integer DEFAULT 1') WHERE name = 'reminder'`,
    ],
    [
      'a CHECK',
      sql`UPDATE sqlite_schema SET sql = replace(sql, '\`done\` integer DEFAULT 0 NOT NULL',
        '\`done\` integer DEFAULT 0 NOT NULL CHECK (\`done\` IN (0, 1))') WHERE name = 'reminder'`,
    ],
    [
      'an added COLLATE NOCASE',
      sql`UPDATE sqlite_schema SET sql = replace(sql, '\`file_path\` text NOT NULL',
        '\`file_path\` text NOT NULL COLLATE NOCASE') WHERE name = 'photo'`,
    ],
    [
      'only other whitespace',
      sql`UPDATE sqlite_schema SET sql = replace(sql, 'CREATE TABLE ', 'CREATE TABLE  ')
        WHERE name = 'photo'`,
    ],
    ["a type of 'tAble'", sql`UPDATE sqlite_schema SET type = 'tAble' WHERE name = 'photo'`],
    [
      "a type of 'table' stored as a BLOB",
      sql`UPDATE sqlite_schema SET type = CAST('table' AS BLOB) WHERE name = 'photo'`,
    ],
    [
      'a name stored as a BLOB',
      sql`UPDATE sqlite_schema SET name = CAST(name AS BLOB) WHERE name = 'photo'`,
    ],
    [
      'a statement stored as a BLOB',
      sql`UPDATE sqlite_schema SET sql = CAST(sql AS BLOB) WHERE name = 'photo'`,
    ],
    // iOS reads text up to U+0000, so read as text this would equal the reference there.
    [
      'a statement that goes on after U+0000',
      sql`UPDATE sqlite_schema SET sql = sql || char(0) || 'x' WHERE name = 'photo'`,
    ],
    [
      'a statement that is not UTF-8',
      sql`UPDATE sqlite_schema
        SET sql = replace(sql, 'EUR', CAST(${NOT_UTF8} AS TEXT))
        WHERE name = 'event'`,
    ],
    [
      'a type that goes on after U+0000 with a byte that is not UTF-8',
      sql`UPDATE sqlite_schema SET type = 'table' || char(0) || CAST(${NOT_UTF8} AS TEXT)
        WHERE name = 'photo'`,
    ],
  ])('fails a copy with %s, counting the object twice', (_case, edit) => {
    editSchema(copy.db, edit);

    expect(checkSchemaObjects(copy.db, reference)).toStrictEqual({
      check: 'schema',
      table: null,
      column: null,
      count: 2,
    });
  });

  // SQLite requires the table name of each object to name its table, so only a table of its own
  // can have a table name that is not UTF-8.
  it('fails an extra table whose name is not UTF-8, and its index', () => {
    copy.db.run(sql`CREATE TABLE synthetic (id INTEGER PRIMARY KEY, note TEXT)`);
    copy.db.run(sql`CREATE INDEX synthetic_note_idx ON synthetic (note)`);
    const name = sql`CAST(${NOT_UTF8} AS TEXT)`;
    editSchema(
      copy.db,
      sql`UPDATE sqlite_schema SET name = ${name}, tbl_name = ${name},
        sql = 'CREATE TABLE "' || ${name} || '" (id INTEGER PRIMARY KEY, note TEXT)'
        WHERE name = 'synthetic'`,
    );
    editSchema(
      copy.db,
      sql`UPDATE sqlite_schema SET tbl_name = ${name},
        sql = 'CREATE INDEX synthetic_note_idx ON "' || ${name} || '" (note)'
        WHERE name = 'synthetic_note_idx'`,
    );

    expect(checkIntegrity(copy.db)).toBeNull();
    expect(checkSchemaObjects(copy.db, reference)).toMatchObject({ check: 'schema', count: 2 });
  });

  it('never names an object, since its name may come from the file', () => {
    copy.db.run(sql`CREATE TABLE synthetic_secret (id INTEGER PRIMARY KEY)`);

    const failure = checkSchemaObjects(copy.db, reference);

    expect(failure).toMatchObject({ check: 'schema', count: 1 });
    expect(JSON.stringify(failure)).not.toMatch(/synthetic/);
  });
});

// SQLite reads catalog text as a C string, so a crafted copy can hold values of any size after
// U+0000 and still load. R4 (c) counts them without reading them into JavaScript.
describe.each(DRIVERS)('checkSchemaObjects on %s reads no more than it compares', (_d, open) => {
  let copy: OpenedCopy;

  beforeEach(() => {
    copy = open();
  });

  afterEach(() => {
    copy.close();
  });

  it.each([
    [
      'a type',
      sql`UPDATE sqlite_schema SET type = 'table' || char(0) || ${HUGE_TEXT}
      WHERE name = 'photo'`,
    ],
    [
      'a name',
      sql`UPDATE sqlite_schema SET name = name || char(0) || ${HUGE_TEXT}
      WHERE name = 'photo'`,
    ],
    [
      'a table name',
      sql`UPDATE sqlite_schema SET tbl_name = tbl_name || char(0) || ${HUGE_TEXT}
      WHERE name = 'photo'`,
    ],
    [
      'a statement',
      sql`UPDATE sqlite_schema SET sql = sql || char(0) || ${HUGE_TEXT}
      WHERE name = 'photo'`,
    ],
  ])('fails %s that goes on for 1 MiB after U+0000, never reading it', (_case, edit) => {
    editSchema(copy.db, edit);
    const recording = recordingReads(copy.db);

    expect(checkSchemaObjects(recording.db, reference)).toMatchObject({
      check: 'schema',
      count: 2,
    });
    expect(longestValueIn(recording.rows)).toBeLessThanOrEqual(reference.longestValueBytes);
  });

  it('fails a copy with many more objects, reading one more than the reference has', () => {
    const extra = 300;
    for (let index = 0; index < extra; index += 1) {
      copy.db.run(sql`CREATE VIEW ${sql.identifier(`synthetic_view_${index}`)} AS SELECT 1`);
    }
    const recording = recordingReads(copy.db);

    expect(checkSchemaObjects(recording.db, reference)).toMatchObject({
      check: 'schema',
      count: extra,
    });
    const schemaRows = recording.rows.filter((row) => 'statement' in row);
    expect(schemaRows).toHaveLength(reference.objects.length + 1);
  });

  // The rows read are the first by rowid. Extras moved before the reference's push a matching row
  // past the limit, which then counts twice: the count exceeds the exact difference of 2.
  it('still fails extras that come first by rowid, counting a matching row left out twice', () => {
    copy.db.run(sql`CREATE VIEW synthetic_view_a AS SELECT 1`);
    copy.db.run(sql`CREATE VIEW synthetic_view_b AS SELECT 2`);
    editSchema(
      copy.db,
      sql`UPDATE sqlite_schema SET rowid = -rowid
        WHERE name IN ('synthetic_view_a', 'synthetic_view_b')`,
    );

    expect(checkSchemaObjects(copy.db, reference)).toMatchObject({ check: 'schema', count: 4 });
  });

  // Only while `writable_schema` stays on does SQLite load a schema with a NULL type, leaving that
  // row out. The row is still counted, as total minus rows read: `NOT (<fits>)` is NULL for it.
  it('counts a row with a NULL value, which it cannot read', () => {
    copy.db.run(sql`CREATE VIEW synthetic_view AS SELECT 1`);
    editSchema(copy.db, sql`UPDATE sqlite_schema SET type = NULL WHERE name = 'synthetic_view'`);
    copy.db.run(sql`PRAGMA writable_schema = ON`);

    expect(checkSchemaObjects(copy.db, reference)).toMatchObject({ check: 'schema', count: 1 });
  });
});

describe('checkSchemaObjects', () => {
  let copy: BetterSqliteCopy;

  beforeEach(() => {
    copy = openBetterSqliteCopy();
    fillVersionTwo(copy.client);
  });

  afterEach(() => {
    copy.close();
  });

  /** How many statistics tables the copy has. */
  const statisticsTables = (): number =>
    copy.db
      .all<{ readonly name: string }>(sql`SELECT name FROM sqlite_schema`)
      .filter(({ name }) => name.startsWith('sqlite_stat')).length;

  it('passes a copy with rows, trashed ones included', () => {
    expect(checkSchemaObjects(copy.db, reference)).toBeNull();
  });

  it('fails the statistics ANALYZE writes, with the statements SQLite itself writes', () => {
    copy.db.run(sql`ANALYZE`);

    expect(copy.db.all(sql`SELECT sql FROM sqlite_schema WHERE name = 'sqlite_stat1'`)).toEqual([
      { sql: 'CREATE TABLE sqlite_stat1(tbl,idx,stat)' },
    ]);
    expect(checkSchemaObjects(copy.db, reference)).toStrictEqual({
      check: 'schema',
      table: null,
      column: null,
      count: statisticsTables(),
    });
  });

  it('fails a crafted sqlite_stat1 with a CHECK', () => {
    copy.db.run(sql`ANALYZE`);
    editSchema(
      copy.db,
      sql`UPDATE sqlite_schema SET sql = 'CREATE TABLE sqlite_stat1(tbl,idx,stat CHECK (1))'
        WHERE name = 'sqlite_stat1'`,
    );

    expect(checkSchemaObjects(copy.db, reference)).toMatchObject({
      check: 'schema',
      count: statisticsTables(),
    });
  });

  it.each([
    ['a flag that is neither 0 nor 1', 'statement', { isText: 2 }, 'neither 0 nor 1'],
    ['a NULL flag', 'statement', { sqlIsNull: null }, 'neither 0 nor 1'],
    ['a string for a text read as a BLOB', 'statement', { type: 'table' }, 'no BLOB'],
    ['no row count', 'total', { total: '1' }, 'no row count'],
  ])('throws a TypeError for a driver that returns %s', (_case, column, patch, message) => {
    const patched = withFirstRowPatched(copy.db, column, patch);

    expect(() => checkSchemaObjects(patched, reference)).toThrow(TypeError);
    expect(() => checkSchemaObjects(patched, reference)).toThrow(message);
  });

  // A driver may return a zero-length BLOB as null; it reads as the empty text, which is no value
  // of the reference. A statement read so never passes as the NULL of an automatic index.
  it.each([
    ['type', { type: null }],
    ['statement', { statement: null }],
  ])('fails a row whose %s comes back as null, as the empty text', (_case, patch) => {
    const patched = withFirstRowPatched(copy.db, 'statement', patch);

    expect(checkSchemaObjects(patched, reference)).toMatchObject({ check: 'schema', count: 2 });
  });

  it('fails the latest schema against a reference at an older version', () => {
    const older = buildReferenceSchema(openNodeScratchDatabase, 1);

    // The migrations after version 1 add objects, and 0004 adds a column to every synced table
    // version 1 has: each such table is a changed object, which counts twice.
    const changedTables = VERSION_1_TABLES.filter((table) =>
      (SYNCED_ENTITIES as readonly string[]).includes(table),
    ).length;
    expect(checkSchemaObjects(copy.db, older)).toMatchObject({
      check: 'schema',
      count: reference.objects.length - older.objects.length + 2 * changedTables,
    });
  });
});

describe('checkIntegrity', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-integrity-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  /** Inserts an active `setting` row with `key`; the helpers write none before M4 or M5. */
  const insertSetting = (db: SyncDatabase, id: string, key: string): void => {
    db.run(sql`INSERT INTO setting (id, key, value, created_at, updated_at, deleted_at)
      VALUES (${id}, ${key}, '{}', ${NOW}, ${NOW}, NULL)`);
  };

  it('passes a copy with rows', () => {
    const copy = openBetterSqliteCopy();
    try {
      fillVersionTwo(copy.client);
      insertSetting(copy.db, 'setting-1', 'synthetic-key-a');

      expect(checkIntegrity(copy.db)).toBeNull();
    } finally {
      copy.close();
    }
  });

  // The byte patch turns one key into the other in the table and in the index alike, so the index
  // stays in order and only the uniqueness of the active keys is broken.
  it('fails two active rows with the same setting.key, which quick_check passes', () => {
    const path = join(directory, 'database.sqlite');
    const live = openFileDatabase(path);
    try {
      runMigrations(live, noCopy);
      insertSetting(live, 'setting-1', 'synthetic-key-a');
      insertSetting(live, 'setting-2', 'synthetic-key-b');
    } finally {
      live.$client.close();
    }
    const bytes = readFileSync(path);
    const patched = replaceAll(bytes, 'synthetic-key-b', 'synthetic-key-a');
    expect(patched).toBe(2);
    writeFileSync(path, bytes);

    const copy = openFileDatabase(path);
    try {
      expect(copy.all(sql`SELECT key FROM setting WHERE deleted_at IS NULL ORDER BY id`)).toEqual([
        { key: 'synthetic-key-a' },
        { key: 'synthetic-key-a' },
      ]);
      expect(checkSchemaObjects(copy, reference)).toBeNull();
      expect(quickCheck(copy)).toEqual([{ quick_check: 'ok' }]);

      expect(checkIntegrity(copy)).toStrictEqual({
        check: 'integrity',
        table: null,
        column: null,
        count: 1,
      });
    } finally {
      copy.$client.close();
    }
  });

  it('fails active rows missing from a partial unique index, which quick_check passes', () => {
    const copy = openBetterSqliteCopy();
    try {
      // The index briefly excludes every row, so the inserts leave it empty; then its own
      // statement is put back.
      const [index] = copy.db.all<{ readonly sql: string }>(
        sql`SELECT sql FROM sqlite_schema WHERE name = 'setting_key_active_unique_idx'`,
      );
      const statement = index?.sql ?? '';
      const excludingAll = statement.replace('"setting"."deleted_at" is null', '0');
      expect(excludingAll).not.toBe(statement);
      editSchema(
        copy.db,
        sql`UPDATE sqlite_schema SET sql = ${excludingAll}
          WHERE name = 'setting_key_active_unique_idx'`,
      );
      insertSetting(copy.db, 'setting-1', 'synthetic-key-a');
      insertSetting(copy.db, 'setting-2', 'synthetic-key-a');
      editSchema(
        copy.db,
        sql`UPDATE sqlite_schema SET sql = ${statement}
          WHERE name = 'setting_key_active_unique_idx'`,
      );

      expect(checkSchemaObjects(copy.db, reference)).toBeNull();
      expect(quickCheck(copy.db)).toEqual([{ quick_check: 'ok' }]);
      expect(checkIntegrity(copy.db)).toStrictEqual({
        check: 'integrity',
        table: null,
        column: null,
        count: 2,
      });
    } finally {
      copy.close();
    }
  });

  // R4 (c) compares no `rootpage`; (d) finds two tables on one root page.
  it('fails two tables that share a root page, which R4 (c) passes', () => {
    const copy = openBetterSqliteCopy();
    try {
      fillVersionTwo(copy.client);
      editSchema(
        copy.db,
        sql`UPDATE sqlite_schema
          SET rootpage = (SELECT rootpage FROM sqlite_schema WHERE name = 'floor')
          WHERE name = 'room'`,
      );

      expect(checkSchemaObjects(copy.db, reference)).toBeNull();
      expect(checkIntegrity(copy.db)).toMatchObject({ check: 'integrity' });
    } finally {
      copy.close();
    }
  });
});

/** Overwrites every occurrence of `from` in `bytes` with `to` (same length); how many there were. */
function replaceAll(bytes: Buffer, from: string, to: string): number {
  let replaced = 0;
  for (let at = bytes.indexOf(from); at !== -1; at = bytes.indexOf(from, at + 1)) {
    bytes.write(to, at, 'latin1');
    replaced += 1;
  }
  return replaced;
}

describe('checkHistory', () => {
  it.each(BUNDLED_VERSIONS)('passes a copy migrated to version %i', (version) => {
    const db = openInMemoryDatabase();
    try {
      runMigrations(db, { ...noCopy, targetVersion: version });

      expect(checkHistory(db, version)).toBeNull();
    } finally {
      db.$client.close();
    }
  });

  it('fails rows beyond the version asked for', () => {
    const copy = openBetterSqliteCopy();
    try {
      expect(checkHistory(copy.db, LATEST_VERSION - 1)).toMatchObject({ count: 1 });
    } finally {
      copy.close();
    }
  });

  it('fails a history the bundled migrations did not write', () => {
    const fixtures = BUNDLED_VERSIONS.map((version) =>
      fixtureMigration(version, `fixture_${version}`, [`CREATE TABLE fixture_${version} (id)`]),
    );
    const db = openInMemoryDatabase();
    try {
      applyMigrations(db, fixtures, noCopy);

      expect(checkHistory(db, LATEST_VERSION)).toStrictEqual({
        check: 'history',
        table: 'schema_migration',
        column: null,
        count: 2 * BUNDLED_VERSIONS.length,
      });
      expect(checkHistory(db, LATEST_VERSION, fixtures)).toBeNull();
    } finally {
      db.$client.close();
    }
  });

  it.each([LATEST_VERSION + 1, -1, 0.5, Number.NaN])(
    'throws a RangeError for version %d, which is not bundled',
    (version) => {
      const copy = openBetterSqliteCopy();
      try {
        expect(() => checkHistory(copy.db, version)).toThrow(RangeError);
      } finally {
        copy.close();
      }
    },
  );

  it.each([
    ['a version that is no number', { version: '1' }, 'no integer for a version'],
    // `version` is an INTEGER PRIMARY KEY, so SQLite holds no other number there.
    ['a version that is a number but no integer', { version: 0.5 }, 'no integer for a version'],
    ['a flag that is neither 0 nor 1', { isText: 3 }, 'neither 0 nor 1'],
    ['a string for a checksum read as a BLOB', { checksum: SYNTHETIC_CHECKSUM }, 'no BLOB'],
  ])('throws a TypeError for a driver that returns %s', (_case, patch, message) => {
    const copy = openBetterSqliteCopy();
    try {
      const patched = withFirstRowPatched(copy.db, 'checksum', patch);

      expect(() => checkHistory(patched, LATEST_VERSION)).toThrow(TypeError);
      expect(() => checkHistory(patched, LATEST_VERSION)).toThrow(message);
    } finally {
      copy.close();
    }
  });

  it('throws a TypeError for a driver that returns no row count', () => {
    const copy = openBetterSqliteCopy();
    try {
      const patched = withFirstRowPatched(copy.db, 'total', { total: null });

      expect(() => checkHistory(patched, LATEST_VERSION)).toThrow(
        new TypeError('the driver returned no row count'),
      );
    } finally {
      copy.close();
    }
  });

  it('fails a checksum that comes back as null, as the empty text', () => {
    const copy = openBetterSqliteCopy();
    try {
      const patched = withFirstRowPatched(copy.db, 'checksum', { checksum: null });

      expect(checkHistory(patched, LATEST_VERSION)).toMatchObject({ check: 'history', count: 2 });
    } finally {
      copy.close();
    }
  });

  it('lets the driver error of a copy without a history through', () => {
    const db = openInMemoryDatabase();
    try {
      expect(() => checkHistory(db, 0)).toThrow(/no such table/);
    } finally {
      db.$client.close();
    }
  });
});

describe.each(DRIVERS)('checkHistory on %s', (_driver, open) => {
  let copy: OpenedCopy;

  beforeEach(() => {
    copy = open();
  });

  afterEach(() => {
    copy.close();
  });

  it.each([
    [
      'a changed checksum',
      sql`UPDATE schema_migration SET checksum = ${SYNTHETIC_CHECKSUM} WHERE version = 1`,
      2,
    ],
    ['a missing version', sql`DELETE FROM schema_migration WHERE version = 1`, 1],
    [
      'an extra version',
      sql`INSERT INTO schema_migration (version, name, checksum, applied_at)
        VALUES (${LATEST_VERSION + 1}, 'synthetic', ${SYNTHETIC_CHECKSUM}, ${NOW})`,
      1,
    ],
    [
      'a checksum stored as a BLOB',
      sql`UPDATE schema_migration SET checksum = CAST(checksum AS BLOB) WHERE version = 1`,
      2,
    ],
    // iOS reads text up to U+0000, so read as text this would equal the bundled checksum there.
    [
      'a checksum that goes on after U+0000',
      sql`UPDATE schema_migration SET checksum = checksum || char(0) || 'x' WHERE version = 1`,
      2,
    ],
    [
      'a checksum that is not UTF-8',
      sql`UPDATE schema_migration SET checksum = CAST(${NOT_UTF8} AS TEXT) WHERE version = 1`,
      2,
    ],
    [
      'a checksum in upper case',
      sql`UPDATE schema_migration SET checksum = upper(checksum) WHERE version = 0`,
      2,
    ],
  ])('fails a copy with %s', (_case, change, count) => {
    copy.db.run(change);

    const failure = checkHistory(copy.db, LATEST_VERSION);

    expect(failure).toStrictEqual({
      check: 'history',
      table: 'schema_migration',
      column: null,
      count,
    });
    expect(JSON.stringify(failure)).not.toContain(SYNTHETIC_CHECKSUM);
  });
});

describe.each(DRIVERS)('checkHistory on %s reads no more than it compares', (_d, open) => {
  let copy: OpenedCopy;

  beforeEach(() => {
    copy = open();
  });

  afterEach(() => {
    copy.close();
  });

  it('fails many extra rows and an oversized checksum, reading neither', () => {
    const extra = 500;
    for (let index = 0; index < extra; index += 1) {
      copy.db.run(sql`INSERT INTO schema_migration (version, name, checksum, applied_at)
        VALUES (${LATEST_VERSION + 1 + index}, 'synthetic', ${SYNTHETIC_CHECKSUM}, ${NOW})`);
    }
    copy.db.run(sql`INSERT INTO schema_migration (version, name, checksum, applied_at)
      VALUES (-1, 'synthetic', ${SYNTHETIC_CHECKSUM}, ${NOW})`);
    copy.db.run(sql`UPDATE schema_migration SET checksum = checksum || ${HUGE_TEXT}
      WHERE version = 1`);
    const recording = recordingReads(copy.db);

    // Each extra row once; the oversized checksum twice (version 1 is missing, its row extra).
    expect(checkHistory(recording.db, LATEST_VERSION)).toMatchObject({
      check: 'history',
      count: extra + 1 + 2,
    });
    const historyRows = recording.rows.filter((row) => 'checksum' in row);
    expect(historyRows).toHaveLength(LATEST_VERSION);
    expect(longestValueIn(recording.rows)).toBe(SYNTHETIC_CHECKSUM.length);
  });
});

// The path of a device that updated the app release by release: one migration per start, the
// connection closed in between.
describe('a database migrated version by version', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-stepwise-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('passes R4 (c), (d) and (e) at every bundled version', () => {
    const path = join(directory, 'home.db');
    for (const version of BUNDLED_VERSIONS) {
      const db = openFileDatabase(path);
      try {
        runMigrations(db, { ...noCopy, targetVersion: version });
        const atVersion = buildReferenceSchema(openNodeScratchDatabase, version);

        expect(checkSchemaObjects(db, atVersion)).toBeNull();
        expect(checkIntegrity(db)).toBeNull();
        expect(checkHistory(db, version)).toBeNull();
      } finally {
        db.$client.close();
      }
    }
  });
});

describe('a VACUUM INTO copy of a live database', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-structure-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('passes R4 (b), (c), (d) and (e)', () => {
    const copyPath = join(directory, 'database.sqlite');
    const live = openFileDatabase(join(directory, 'home.db'));
    try {
      runMigrations(live, noCopy);
      fillVersionTwo(live.$client);
      live.run(sql`VACUUM INTO ${copyPath}`);
    } finally {
      live.$client.close();
    }

    const header = readFileSync(copyPath).subarray(0, SQLITE_HEADER_BYTES);
    const copy = openFileDatabase(copyPath);
    try {
      expect(checkHeader(header)).toBeNull();
      expect(checkSchemaObjects(copy, reference)).toBeNull();
      expect(checkIntegrity(copy)).toBeNull();
      expect(checkHistory(copy, LATEST_VERSION)).toBeNull();
    } finally {
      copy.$client.close();
    }
  });
});

describe('on expo-sqlite (#127)', () => {
  it('builds the reference and checks a copy with no statement left active', () => {
    const activeAtClose: number[] = [];
    const openExpoLikeScratch = () => {
      const scratch = openExpoLikeDatabase(':memory:');
      return {
        db: scratch.db,
        close: () => {
          activeAtClose.push(scratch.activeStatements());
          scratch.close();
        },
      };
    };
    const copy = openExpoLikeCopy();
    try {
      const expoReference = buildReferenceSchema(openExpoLikeScratch, LATEST_VERSION);

      expect(expoReference).toEqual(reference);
      expect(checkSchemaObjects(copy.db, expoReference)).toBeNull();
      expect(checkIntegrity(copy.db)).toBeNull();
      expect(checkHistory(copy.db, LATEST_VERSION)).toBeNull();
      expect(activeAtClose).toEqual([0]);
      expect(copy.activeStatements()).toBe(0);

      // Failing checks read to the end as well.
      copy.db.run(sql`CREATE INDEX synthetic_name_idx ON property (name)`);
      copy.db.run(sql`DELETE FROM schema_migration WHERE version = 0`);
      expect(checkSchemaObjects(copy.db, expoReference)).toMatchObject({ check: 'schema' });
      expect(checkHistory(copy.db, LATEST_VERSION)).toMatchObject({ check: 'history' });
      expect(copy.activeStatements()).toBe(0);
    } finally {
      copy.close();
    }
  });

  it('fails a statement that goes on after U+0000, although it reads as the text of the reference', () => {
    const copy = openExpoLikeCopy();
    try {
      editSchema(
        copy.db,
        sql`UPDATE sqlite_schema SET sql = sql || char(0) || 'x' WHERE name = 'photo'`,
      );
      const photo = reference.objects.find(({ name }) => name === 'photo');

      // Read as text, as iOS reads it, the statement ends at U+0000.
      expect(copy.db.all(sql`SELECT sql FROM sqlite_schema WHERE name = 'photo'`)).toEqual([
        { sql: photo?.sql },
      ]);
      expect(checkSchemaObjects(copy.db, reference)).toMatchObject({ check: 'schema', count: 2 });
    } finally {
      copy.close();
    }
  });
});
