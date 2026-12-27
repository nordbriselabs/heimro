import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CHANGE_OPERATIONS, type Clock } from '../sync';
import { runMigrations } from '../migrations/runner';
import { openInMemoryDatabase, type InMemoryDatabase } from './in-memory-database';
import {
  contentsOf,
  fillVersionOne,
  fillVersionSix,
  fillVersionThree,
  fillVersionTwo,
  fillVersionZero,
  insertRawRow,
  quoted,
  VERSION_0_TABLES,
  VERSION_1_TABLES,
  VERSION_2_SEED_IDS,
  VERSION_2_TABLES,
  VERSION_3_TABLES,
  VERSION_6_TABLES,
  withoutColumn,
} from './upgrade-fixtures';

// In the seed of the upgrade tests every value has its column's storage type (R6), and the
// snapshot must notice every change an upgrade could make. Synthetic data only.

const NOW = Date.parse('2026-11-25T10:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };

let db: InMemoryDatabase;

beforeEach(() => {
  db = openInMemoryDatabase();
  runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' }, targetVersion: 2 });
});

afterEach(() => {
  db.$client.close();
});

/** One column of a stored table, as `pragma_table_info` reports it. */
interface DeclaredColumn {
  readonly name: string;
  readonly type: string;
  readonly notnull: number;
}

function declaredColumns(table: string): DeclaredColumn[] {
  return db.$client
    .prepare('SELECT name, type, "notnull" FROM pragma_table_info(?) ORDER BY cid')
    .all(table) as DeclaredColumn[];
}

/** The storage type of `column` in every row of `table`; both names come from the schema. */
function storedTypes(table: string, column: string): string[] {
  return db.$client
    .prepare(`SELECT typeof(${quoted(column)}) FROM ${quoted(table)} ORDER BY rowid`)
    .pluck()
    .all() as string[];
}

function rowCount(table: string): number {
  return db.$client
    .prepare(`SELECT count(*) FROM ${quoted(table)}`)
    .pluck()
    .get() as number;
}

/** Replaces the version-2 database of the top-level `beforeEach` with an empty one at `version`. */
function reopenAt(version: number): void {
  db.$client.close();
  db = openInMemoryDatabase();
  runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' }, targetVersion: version });
}

/** Every stored table except SQLite's own and the history, sorted by name. */
function storedTables(): unknown[] {
  return db.$client
    .prepare(
      `SELECT name FROM sqlite_schema
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migration'
       ORDER BY name`,
    )
    .pluck()
    .all();
}

function changeOperations(): unknown[] {
  return db.$client.prepare('SELECT DISTINCT op FROM change_log ORDER BY op').pluck().all();
}

// The seeds of every version but 2, which has tests of its own below. Each fills exactly the
// tables of its version, so a test that starts from it sees every table hold rows.
describe.each([
  {
    seed: 'fillVersionZero',
    version: 0,
    tables: VERSION_0_TABLES,
    fill: fillVersionZero,
    operations: ['delete', 'insert', 'update'],
  },
  {
    seed: 'fillVersionOne',
    version: 1,
    tables: VERSION_1_TABLES,
    fill: fillVersionOne,
    operations: [...CHANGE_OPERATIONS].sort(),
  },
  {
    seed: 'fillVersionThree',
    version: 3,
    tables: VERSION_3_TABLES,
    fill: fillVersionThree,
    operations: [...CHANGE_OPERATIONS].sort(),
  },
  {
    seed: 'fillVersionSix',
    version: 6,
    tables: VERSION_6_TABLES,
    fill: fillVersionSix,
    operations: [...CHANGE_OPERATIONS].sort(),
  },
])('$seed', ({ version, tables, fill, operations }) => {
  beforeEach(() => {
    reopenAt(version);
  });

  it(`its table list holds every table of a database at version ${version}`, () => {
    expect([...tables].sort()).toEqual(storedTables());
    expect(Object.isFrozen(tables)).toBe(true);
  });

  it('fills every table of its version and leaves a consistent database', () => {
    fill(db.$client);

    for (const table of tables) {
      expect(rowCount(table), table).toBeGreaterThan(0);
    }
    expect(changeOperations()).toEqual(operations);
    expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
    expect(db.all(sql`PRAGMA integrity_check`)).toEqual([{ integrity_check: 'ok' }]);
  });

  it('stores every value with its declared type, or NULL where allowed', () => {
    fill(db.$client);

    for (const table of tables) {
      for (const column of declaredColumns(table)) {
        const declared = column.type.toLowerCase();
        const allowed = column.notnull === 1 ? [declared] : [declared, 'null'];
        for (const type of storedTypes(table, column.name)) {
          expect(allowed, `${table}.${column.name}`).toContain(type);
        }
      }
    }
  });
});

describe('fillVersionOne', () => {
  beforeEach(() => {
    reopenAt(1);
  });

  it('builds on fillVersionZero: it holds its rows, with its change log entries first', () => {
    fillVersionOne(db.$client);
    const versionOneRows = contentsOf(db.$client, VERSION_0_TABLES, 1).rows;
    reopenAt(0);
    fillVersionZero(db.$client);
    const versionZeroRows = contentsOf(db.$client, VERSION_0_TABLES, 0).rows;

    const { change_log: versionOneLog, ...versionOneOthers } = versionOneRows;
    const { change_log: versionZeroLog, ...versionZeroOthers } = versionZeroRows;
    expect(versionOneOthers).toEqual(versionZeroOthers);
    expect(versionZeroLog).toHaveLength(3);
    expect(versionOneLog?.slice(0, versionZeroLog?.length)).toEqual(versionZeroLog);
  });

  it('seeds the traps the upgrade tests rely on', () => {
    fillVersionOne(db.$client);

    expect(storedTypes('measurement', 'distance_cm')).toEqual(['real', 'real']);
    expect(
      db.$client.prepare('SELECT is_estimated FROM measurement ORDER BY rowid').pluck().all(),
    ).toEqual([1, 0]);
    expect(
      db.$client
        .prepare('SELECT cover_photo_id FROM property WHERE id = ?')
        .pluck()
        .get('property-1'),
    ).toBe('photo-1');
  });
});

describe('fillVersionThree', () => {
  beforeEach(() => {
    reopenAt(3);
  });

  it('builds on fillVersionTwo: it holds its rows, with its change log entries first', () => {
    fillVersionThree(db.$client);
    const versionThreeRows = contentsOf(db.$client, VERSION_2_TABLES, 3).rows;
    reopenAt(2);
    fillVersionTwo(db.$client);
    const versionTwoRows = contentsOf(db.$client, VERSION_2_TABLES, 2).rows;

    const { change_log: versionThreeLog, ...versionThreeOthers } = versionThreeRows;
    const { change_log: versionTwoLog, ...versionTwoOthers } = versionTwoRows;
    expect(versionThreeOthers).toEqual(versionTwoOthers);
    expect(versionTwoLog).toHaveLength(4);
    expect(versionThreeLog?.slice(0, versionTwoLog?.length)).toEqual(versionTwoLog);
  });

  // The upgrade test of migration 0004 needs active and trashed rows in the tables of 0003.
  it.each(['event', 'event_photo', 'event_material', 'event_document', 'setting'])(
    'seeds an active and a trashed row in %s',
    (table) => {
      fillVersionThree(db.$client);

      expect(
        db.$client
          .prepare(`SELECT DISTINCT deleted_at IS NOT NULL FROM ${quoted(table)} ORDER BY 1`)
          .pluck()
          .all(),
      ).toEqual([0, 1]);
    },
  );
});

describe('fillVersionSix', () => {
  beforeEach(() => {
    reopenAt(6);
  });

  it('builds on fillVersionThree: it holds its rows first in every table', () => {
    fillVersionSix(db.$client);
    const versionSixRows = contentsOf(db.$client, VERSION_3_TABLES, 6).rows;
    reopenAt(6);
    fillVersionThree(db.$client);
    const versionThreeRows = contentsOf(db.$client, VERSION_3_TABLES, 6).rows;

    for (const table of VERSION_3_TABLES) {
      const earlier = versionThreeRows[table] ?? [];
      expect(versionSixRows[table]?.slice(0, earlier.length), table).toEqual(earlier);
    }
  });

  // The upgrade test of migration 0007 needs documents, devices and contacts, active and trashed.
  it.each(['document', 'device', 'contact', 'reminder'])(
    'seeds an active and a trashed row in %s',
    (table) => {
      fillVersionSix(db.$client);

      expect(
        db.$client
          .prepare(`SELECT DISTINCT deleted_at IS NOT NULL FROM ${quoted(table)} ORDER BY 1`)
          .pluck()
          .all(),
      ).toEqual([0, 1]);
    },
  );

  it('seeds the traps the upgrade test of 0007 relies on', () => {
    fillVersionSix(db.$client);

    expect(
      db.$client
        .prepare(
          `SELECT id, file_type, deleted_at IS NOT NULL AS trashed, trash_group_id
           FROM document ORDER BY id`,
        )
        .all(),
    ).toEqual([
      { id: 'document-1', file_type: 'pdf', trashed: 0, trash_group_id: null },
      { id: 'document-2', file_type: 'image', trashed: 0, trash_group_id: null },
      { id: 'document-3', file_type: 'pdf', trashed: 0, trash_group_id: null },
      { id: 'document-trashed', file_type: 'image', trashed: 1, trash_group_id: 'device-trashed' },
    ]);
    // Titles and vendors that name a kind: a migration that guessed from text would show.
    expect(
      db.$client.prepare('SELECT title, vendor FROM document WHERE id = ?').get('document-3'),
    ).toEqual({ title: 'Wartungsvertrag\nGastherme', vendor: 'Anleitung Rechnung Angebot' });
  });
});

describe('VERSION_2_TABLES', () => {
  it('F1: lists every table of a database at version 2, except the history', () => {
    const tables = db.$client
      .prepare(
        `SELECT name FROM sqlite_schema
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migration'
         ORDER BY name`,
      )
      .pluck()
      .all();

    expect([...VERSION_2_TABLES].sort()).toEqual(tables);
  });

  it('is frozen, so no test can change the list it compares', () => {
    expect(Object.isFrozen(VERSION_2_TABLES)).toBe(true);
    expect(Object.isFrozen(VERSION_2_SEED_IDS)).toBe(true);
  });
});

describe('fillVersionTwo', () => {
  beforeEach(() => {
    fillVersionTwo(db.$client);
  });

  it('F2: fills every table, logs every operation and leaves a consistent database', () => {
    for (const table of VERSION_2_TABLES) {
      expect(rowCount(table), table).toBeGreaterThan(0);
    }
    const ops = db.$client.prepare('SELECT DISTINCT op FROM change_log ORDER BY op').pluck().all();
    expect(ops).toEqual([...CHANGE_OPERATIONS].sort());
    expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
    expect(db.all(sql`PRAGMA integrity_check`)).toEqual([{ integrity_check: 'ok' }]);
  });

  // The R6 rule of ADR-0012: every value has its column's declared type, or is NULL where the
  // column allows it. A seed that broke it would test a state no device can hold.
  it.each(VERSION_2_TABLES)(
    'F3: stores every value of %s with its declared type, or NULL where allowed',
    (table) => {
      for (const column of declaredColumns(table)) {
        // `pragma_table_info` reports the declared type in upper case, `typeof` in lower case.
        const declared = column.type.toLowerCase();
        const allowed = column.notnull === 1 ? [declared] : [declared, 'null'];
        for (const type of storedTypes(table, column.name)) {
          expect(allowed, `${table}.${column.name}`).toContain(type);
        }
      }
    },
  );

  it('seeds the traps the upgrade tests rely on', () => {
    expect(storedTypes('measurement', 'distance_cm')).toEqual(['real', 'real']);
    expect(
      db.$client.prepare('SELECT amount_cents, currency FROM document ORDER BY rowid').raw().all(),
    ).toEqual([
      [Number.MAX_SAFE_INTEGER, 'EUR'],
      [null, 'EUR'],
    ]);
    expect(
      db.$client
        .prepare('SELECT cover_photo_id FROM property WHERE id = ?')
        .pluck()
        .get('property-1'),
    ).toBe(VERSION_2_SEED_IDS.wallPhoto);
    expect(
      db.$client
        .prepare('SELECT deleted_at IS NOT NULL FROM photo WHERE id = ?')
        .pluck()
        .get(VERSION_2_SEED_IDS.trashedPhoto),
    ).toBe(1);
  });

  it('names a seeded row with every ID of VERSION_2_SEED_IDS', () => {
    const tableOf: Record<keyof typeof VERSION_2_SEED_IDS, string> = {
      property: 'property',
      room: 'room',
      wall: 'wall',
      wallPhoto: 'photo',
      trashedPhoto: 'photo',
      material: 'material',
      contact: 'contact',
      document: 'document',
    };

    for (const [key, id] of Object.entries(VERSION_2_SEED_IDS)) {
      const table = tableOf[key as keyof typeof VERSION_2_SEED_IDS];
      const found = db.$client
        .prepare(`SELECT count(*) FROM ${quoted(table)} WHERE id = ?`)
        .pluck();
      expect(found.get(id), `${table} ${id}`).toBe(1);
    }
  });
});

describe('contentsOf', () => {
  beforeEach(() => {
    fillVersionTwo(db.$client);
  });

  it('is equal for an unchanged database', () => {
    expect(contentsOf(db.$client, VERSION_2_TABLES, 2)).toEqual(
      contentsOf(db.$client, VERSION_2_TABLES, 2),
    );
  });

  it('F4: notices a changed value', () => {
    const before = contentsOf(db.$client, VERSION_2_TABLES, 2);

    db.$client.prepare('UPDATE wall SET name = ? WHERE id = ?').run('Südwand', 'wall-1');

    expect(contentsOf(db.$client, VERSION_2_TABLES, 2)).not.toEqual(before);
  });

  // The value reads back as bytes, but the point is the type: R6 would refuse a BLOB in a TEXT
  // column even if it compared equal.
  it('F4: notices a changed storage type', () => {
    const before = contentsOf(db.$client, VERSION_2_TABLES, 2);

    db.$client.prepare("UPDATE room SET notes = X'00' WHERE id = ?").run('room-1');
    const after = contentsOf(db.$client, VERSION_2_TABLES, 2);

    expect(before.types['room']).toEqual([expect.objectContaining({ notes: 'text' })]);
    expect(after.types['room']).toEqual([expect.objectContaining({ notes: 'blob' })]);
  });

  it('F4: notices an added row', () => {
    const before = contentsOf(db.$client, VERSION_2_TABLES, 2);

    insertRawRow(db.$client, 'floor', {
      id: 'floor-2',
      property_id: 'property-1',
      name: 'Obergeschoss',
      sort_order: 1,
      created_at: NOW,
      updated_at: NOW,
      deleted_at: null,
    });
    const after = contentsOf(db.$client, VERSION_2_TABLES, 2);

    expect(after.rows['floor']).toHaveLength(2);
    expect(after).not.toEqual(before);
  });

  // AUTOINCREMENT: a sync cursor relies on `change_log` ids never going back, so an upgrade must
  // keep the counter as it was.
  it('notices a changed AUTOINCREMENT counter', () => {
    const before = contentsOf(db.$client, VERSION_2_TABLES, 2);

    db.$client.exec("UPDATE sqlite_sequence SET seq = seq + 1 WHERE name = 'change_log'");
    const after = contentsOf(db.$client, VERSION_2_TABLES, 2);

    expect(before.sequence).toEqual([{ name: 'change_log', seq: 4 }]);
    expect(after.sequence).toEqual([{ name: 'change_log', seq: 5 }]);
    expect(after.rows).toEqual(before.rows);
  });

  it('notices an added schema object on one of the tables', () => {
    const before = contentsOf(db.$client, VERSION_2_TABLES, 2);

    db.$client.exec('CREATE INDEX extra_idx ON wall (name)');

    expect(contentsOf(db.$client, VERSION_2_TABLES, 2).schema).not.toEqual(before.schema);
  });

  it('holds the history up to maxVersion only', () => {
    const versions = (maxVersion: number) =>
      contentsOf(db.$client, VERSION_2_TABLES, maxVersion).history.map(
        (row) => (row as { version: number }).version,
      );

    expect(versions(2)).toEqual([0, 1, 2]);
    expect(versions(1)).toEqual([0, 1]);
  });
});

describe('withoutColumn', () => {
  beforeEach(() => {
    fillVersionTwo(db.$client);
  });

  it('drops the column from every row and storage type, and the schema objects', () => {
    const contents = contentsOf(db.$client, VERSION_2_TABLES, 2);

    const stripped = withoutColumn(contents, 'deleted_at');

    expect(stripped).not.toHaveProperty('schema');
    expect(stripped.history).toEqual(contents.history);
    expect(stripped.sequence).toEqual(contents.sequence);
    expect(stripped.rows['wall']).toEqual([
      {
        id: 'wall-1',
        room_id: 'room-1',
        name: 'Nordwand',
        width_cm: 420,
        height_cm: null,
        created_at: expect.any(Number),
        updated_at: expect.any(Number),
      },
    ]);
    for (const table of VERSION_2_TABLES) {
      for (const row of [...(stripped.rows[table] ?? []), ...(stripped.types[table] ?? [])]) {
        expect(row, table).not.toHaveProperty('deleted_at');
      }
    }
  });

  it('with a table, drops the column from that table only', () => {
    const contents = contentsOf(db.$client, VERSION_2_TABLES, 2);

    const stripped = withoutColumn(contents, 'name', 'wall');

    expect(stripped.rows['wall']?.[0]).not.toHaveProperty('name');
    expect(stripped.types['wall']?.[0]).not.toHaveProperty('name');
    expect(stripped.rows['room']).toEqual(contents.rows['room']);
    expect(stripped.types['room']).toEqual(contents.types['room']);
    expect(stripped.rows['room']?.[0]).toHaveProperty('name', 'Küche');
  });

  it('notices a changed value in another column', () => {
    const before = withoutColumn(contentsOf(db.$client, VERSION_2_TABLES, 2), 'deleted_at');

    db.$client.prepare('UPDATE wall SET name = ? WHERE id = ?').run('Südwand', 'wall-1');

    expect(withoutColumn(contentsOf(db.$client, VERSION_2_TABLES, 2), 'deleted_at')).not.toEqual(
      before,
    );
  });
});
