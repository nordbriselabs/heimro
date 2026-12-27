import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import * as z from 'zod/mini';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../../database/connection';
import type { SyncDatabase } from '../../database/types';
import { CONTACT_TRADES } from '../../entities/contact';
import { DOCUMENT_KINDS } from '../../entities/document';
import { bundledMigrations } from '../../migrations/bundle.generated';
import { runMigrations } from '../../migrations/runner';
import { BOOLEAN_COLUMNS, ENUM_COLUMNS } from '../../schema/column-kinds';
import type { JsonColumnSchemas } from '../../schema/json-column-schemas';
import { JSON_COLUMNS, type SchemaColumnRef } from '../../schema/json-columns';
import { TEXT_VALUE_MAX_BYTES } from '../../schema/text-value-limit';
import { TIMESTAMP_COLUMNS } from '../../schema/timestamp-columns';
import type { Clock } from '../../sync';
import { openExpoLikeDatabase } from '../../testing/expo-like-database';
import { openInMemoryDatabase } from '../../testing/in-memory-database';
import { openNodeScratchDatabase } from '../../testing/scratch-database';
import type { CheckFailure } from './check-failure';
import { buildReferenceSchema, type ReferenceSchema } from './reference-schema';
import { storageRuleOf, UnclassifiedColumnError } from './storage-types';
import {
  checkEnumValues,
  checkFilePaths,
  checkForeignKeys,
  checkJsonColumns,
  checkStoredValues,
  JSON_PAGE_MAX_BYTES,
  JSON_PAGE_ROWS,
} from './stored-values';
import { checkIntegrity } from './structure';

// ADR-0012 R6 on prepared copies (plan for #56, "R6 (PR 3)", tests P3-1 to P3-8): each copy breaks
// exactly the rule under test. Synthetic data only.

const NOW = Date.parse('2026-11-26T10:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };
const noCopy = { clock, copyBeforeMigrating: { kind: 'none' } } as const;

/** The highest bundled version; the bundle test keeps the versions 0, 1, 2 … without gaps. */
const LATEST_VERSION = bundledMigrations.length - 1;

/** A synthetic value no failure may carry (P3-7). */
const MARKER = 'synthetic-marker-7f3a';

/** 2^53, the first integer JavaScript cannot tell from its neighbour. */
const UNSAFE_INTEGER = 9007199254740992n;

let reference: ReferenceSchema;

beforeAll(() => {
  reference = buildReferenceSchema(openNodeScratchDatabase, LATEST_VERSION);
});

/** A copy a test opened, with how to close it. */
interface OpenedCopy {
  readonly db: SyncDatabase;
  /** How many statements stay active (expo-sqlite); always 0 on better-sqlite3. */
  activeStatements(): number;
  close(): void;
}

function openBetterSqliteCopy(): OpenedCopy & { readonly unsafe: () => void } {
  const db = openInMemoryDatabase();
  runMigrations(db, noCopy);
  return {
    db,
    activeStatements: () => 0,
    close: () => db.$client.close(),
    unsafe: () => db.$client.unsafeMode(true),
  };
}

/**
 * A copy on the stand-in for expo-sqlite, with double-quoted strings on as in the app's SQLite,
 * which also reads text as iOS does (cut at U+0000).
 */
function openExpoLikeCopy(): OpenedCopy {
  const expoLike = openExpoLikeDatabase(':memory:', { doubleQuotedStrings: true });
  setUpConnection(expoLike.db);
  runMigrations(expoLike.db, noCopy);
  return expoLike;
}

const DRIVERS = [
  ['better-sqlite3', openBetterSqliteCopy],
  ['the stand-in for expo-sqlite', openExpoLikeCopy],
] as const;

/** Runs every statement of `statements` on `db`. */
function runAll(db: SyncDatabase, statements: readonly SQL[]): void {
  for (const statement of statements) db.run(statement);
}

/**
 * Valid rows in most tables, a trashed photo, a `change_log` entry (and so a `sqlite_sequence`
 * row) and a `device_local` row: a copy that passes every check. No row in a table with a JSON
 * column; the drawing and alignment columns get their own tests below.
 */
const VALID_ROWS: readonly SQL[] = [
  sql`INSERT INTO property (id, name, created_at, updated_at) VALUES ('p1', 'Haus', 1, 1)`,
  sql`INSERT INTO floor (id, property_id, name, sort_order, created_at, updated_at)
    VALUES ('f1', 'p1', 'EG', 0, 1, 1)`,
  sql`INSERT INTO room (id, floor_id, name, sort_order, created_at, updated_at)
    VALUES ('r1', 'f1', 'Küche', 0, 1, 1)`,
  sql`INSERT INTO wall (id, room_id, name, width_cm, height_cm, created_at, updated_at)
    VALUES ('w1', 'r1', 'Nord', NULL, 250, 1, 1)`,
  sql`INSERT INTO photo (id, property_id, room_id, wall_id, file_path, width_px, height_px, stage,
      taken_at, created_at, updated_at, deleted_at)
    VALUES ('ph1', 'p1', 'r1', 'w1', 'photo/a.jpg', 4000, 3000, 'shell', 1, 1, 1, NULL),
      ('ph2', 'p1', 'r1', 'w1', 'photo/b.jpg', 4000, 3000, 'finished', 1, 1, 1, 2)`,
  sql`INSERT INTO material (id, room_id, category, quantity, created_at, updated_at)
    VALUES ('m1', 'r1', 'paint', 2.5, 1, 1)`,
  sql`INSERT INTO document (id, property_id, title, amount_cents, file_path, file_type,
      created_at, updated_at)
    VALUES ('d1', 'p1', 'Rechnung', 12999, 'document/r.pdf', 'pdf', 1, 1)`,
  sql`INSERT INTO reminder (id, document_id, remind_at, done, created_at, updated_at)
    VALUES ('rm1', 'd1', '2027-01-01', 1, 1, 1)`,
  sql`INSERT INTO change_log (entity, entity_id, op, changed_at, device_id)
    VALUES ('property', 'p1', 'insert', 1, 'device-1')`,
  sql`INSERT INTO device_local (key, value) VALUES ('device_id', 'device-1')`,
];

/** A `setting` row with `value`; every value fails while `setting.value` has no schema. */
const settingRow = (id: string, value: SQL): SQL =>
  sql`INSERT INTO setting (id, key, value, created_at, updated_at)
    VALUES (${id}, ${`key-${id}`}, ${value}, 1, 1)`;

const failure = (
  check: CheckFailure['check'],
  table: string | null,
  column: string | null,
  count: number | null,
): CheckFailure => ({ check, table, column, count });

describe.each(DRIVERS)('checkStoredValues on %s', (_driver, open) => {
  let copy: OpenedCopy;

  beforeEach(() => {
    copy = open();
    runAll(copy.db, VALID_ROWS);
  });

  afterEach(() => {
    copy.close();
  });

  it('passes a copy whose stored values keep every rule, and leaves no statement active', () => {
    expect(checkStoredValues(copy.db, reference)).toBeNull();
    expect(copy.activeStatements()).toBe(0);
  });

  it('passes an empty copy', () => {
    const empty = open();
    try {
      expect(checkStoredValues(empty.db, reference)).toBeNull();
    } finally {
      empty.close();
    }
  });

  it('P3-1: reports a BLOB in TEXT NOT NULL that integrity_check passes', () => {
    copy.db.run(sql`UPDATE room SET name = x'00ff' WHERE id = 'r1'`);

    expect(checkIntegrity(copy.db)).toBeNull();
    expect(checkStoredValues(copy.db, reference)).toEqual(
      failure('storage-type', 'room', 'name', 1),
    );
  });

  it('P3-1: reports text in INTEGER NOT NULL that integrity_check passes', () => {
    copy.db.run(sql`UPDATE floor SET sort_order = 'erste' WHERE id = 'f1'`);

    expect(checkIntegrity(copy.db)).toBeNull();
    expect(checkStoredValues(copy.db, reference)).toEqual(
      failure('storage-type', 'floor', 'sort_order', 1),
    );
  });

  // P3-2: one broken rule per case, with the table, column and count R6 names.
  it.each<[string, SQL, CheckFailure]>([
    [
      'created_at as text',
      sql`UPDATE property SET created_at = 'x'`,
      failure('storage-type', 'property', 'created_at', 1),
    ],
    [
      'an integer of 2^53',
      sql`UPDATE wall SET width_cm = ${UNSAFE_INTEGER}`,
      failure('storage-type', 'wall', 'width_cm', 1),
    ],
    [
      'an integer of -2^53',
      sql`UPDATE document SET amount_cents = ${-UNSAFE_INTEGER}`,
      failure('storage-type', 'document', 'amount_cents', 1),
    ],
    [
      'a REAL in an INTEGER column',
      sql`UPDATE wall SET height_cm = 250.5`,
      failure('storage-type', 'wall', 'height_cm', 1),
    ],
    [
      'taken_at beyond 8.64e15',
      sql`UPDATE photo SET taken_at = 8640000000000001`,
      failure('storage-type', 'photo', 'taken_at', 2),
    ],
    [
      'deleted_at below -8.64e15',
      sql`UPDATE photo SET deleted_at = -8640000000000001 WHERE id = 'ph2'`,
      failure('storage-type', 'photo', 'deleted_at', 1),
    ],
    [
      'schema_migration.applied_at beyond 8.64e15',
      sql`UPDATE schema_migration SET applied_at = 8640000000000001 WHERE version = 0`,
      failure('storage-type', 'schema_migration', 'applied_at', 1),
    ],
    [
      'schema_migration.name as a BLOB',
      sql`UPDATE schema_migration SET name = CAST(name AS BLOB) WHERE version = 0`,
      failure('storage-type', 'schema_migration', 'name', 1),
    ],
    [
      'a text of 1 MiB + 1 byte',
      sql`UPDATE property SET name = replace(hex(zeroblob(${1024 * 1024 + 1})), '00', 'x')`,
      failure('storage-type', 'property', 'name', 1),
    ],
    [
      'a text of 1 MiB + 1 byte in two-byte characters',
      sql`UPDATE property SET name = 'x' || replace(hex(zeroblob(${512 * 1024})), '00', 'ä')`,
      failure('storage-type', 'property', 'name', 1),
    ],
    [
      'a text in a REAL column',
      sql`UPDATE material SET quantity = 'viel'`,
      failure('storage-type', 'material', 'quantity', 1),
    ],
    [
      'sqlite_sequence.seq beyond 2^53',
      sql`UPDATE sqlite_sequence SET seq = ${UNSAFE_INTEGER}`,
      failure('storage-type', 'sqlite_sequence', 'seq', 1),
    ],
    [
      'NULL in sqlite_sequence.seq',
      sql`UPDATE sqlite_sequence SET seq = NULL`,
      failure('storage-type', 'sqlite_sequence', 'seq', 1),
    ],
    [
      'an integer in sqlite_sequence.name',
      sql`UPDATE sqlite_sequence SET name = 7`,
      failure('storage-type', 'sqlite_sequence', 'name', 1),
    ],
    [
      'change_log.id of 2^53',
      sql`UPDATE change_log SET id = ${UNSAFE_INTEGER}`,
      failure('storage-type', 'change_log', 'id', 1),
    ],
  ])('P3-2: reports %s', (_case, change, expected) => {
    copy.db.run(change);

    expect(checkStoredValues(copy.db, reference)).toEqual(expected);
  });

  it.each<[string, SQL]>([
    [
      'a text of exactly 1 MiB',
      sql`UPDATE property SET name = replace(hex(zeroblob(${1024 * 1024})), '00', 'x')`,
    ],
    [
      'exactly 1 MiB in two-byte characters',
      sql`UPDATE property SET name = replace(hex(zeroblob(${512 * 1024})), '00', 'ä')`,
    ],
    [
      'timestamps of ±8.64e15',
      sql`UPDATE photo SET taken_at = 8640000000000000, created_at = -8640000000000000`,
    ],
    [
      'integers of ±(2^53−1)',
      sql`UPDATE wall SET width_cm = 9007199254740991, height_cm = -9007199254740991`,
    ],
    ['sqlite_sequence.seq of 2^53−1', sql`UPDATE sqlite_sequence SET seq = 9007199254740991`],
    ['NULL in a nullable column', sql`UPDATE material SET quantity = NULL`],
    ['an integral REAL', sql`UPDATE material SET quantity = 3`],
    ['boolean 0', sql`UPDATE reminder SET done = 0`],
  ])('passes %s', (_case, change) => {
    copy.db.run(change);

    expect(checkStoredValues(copy.db, reference)).toBeNull();
  });

  it.each<[string, SQL]>([
    ['7', sql`7`],
    ['-1', sql`-1`],
    ['2', sql`2`],
    ['0.5', sql`0.5`],
    ['a text', sql`'ja'`],
  ])('P3-3: rejects the boolean value %s', (_case, value) => {
    copy.db.run(sql`UPDATE reminder SET done = ${value}`);

    expect(checkStoredValues(copy.db, reference)).toEqual(
      failure('storage-type', 'reminder', 'done', 1),
    );
  });

  it('P3-4: reports a broken foreign key with its table and count', () => {
    copy.db.run(sql`PRAGMA foreign_keys = OFF`);
    copy.db.run(sql`UPDATE room SET floor_id = 'missing'`);
    copy.db.run(sql`UPDATE wall SET room_id = 'missing'`);
    copy.db.run(sql`PRAGMA foreign_keys = ON`);

    expect(checkStoredValues(copy.db, reference)).toEqual(failure('foreign-key', 'room', null, 1));
    expect(copy.activeStatements()).toBe(0);
  });

  it.each<[string, SQL, CheckFailure]>([
    [
      'photo.stage',
      sql`UPDATE photo SET stage = 'plastered'`,
      failure('enum', 'photo', 'stage', 2),
    ],
    [
      'change_log.op',
      sql`UPDATE change_log SET op = 'upsert'`,
      failure('enum', 'change_log', 'op', 1),
    ],
    [
      'change_log.entity',
      sql`UPDATE change_log SET entity = 'house'`,
      failure('enum', 'change_log', 'entity', 1),
    ],
    [
      'document.currency in lower case',
      sql`UPDATE document SET currency = 'eur'`,
      failure('enum', 'document', 'currency', 1),
    ],
    [
      'photo.stage with text after U+0000',
      sql`UPDATE photo SET stage = 'shell' || char(0) || 'x' WHERE id = 'ph1'`,
      failure('enum', 'photo', 'stage', 1),
    ],
    // ADR-0059 §6: a kind outside `DOCUMENT_KINDS` fails R6, also a known one in another case.
    [
      'document.kind',
      sql`UPDATE document SET kind = 'receipt'`,
      failure('enum', 'document', 'kind', 1),
    ],
    [
      'document.kind in another case',
      sql`UPDATE document SET kind = 'Invoice'`,
      failure('enum', 'document', 'kind', 1),
    ],
    [
      'document.kind as empty text',
      sql`UPDATE document SET kind = ''`,
      failure('enum', 'document', 'kind', 1),
    ],
  ])('P3-4: reports an unknown value in %s', (_case, change, expected) => {
    copy.db.run(change);

    expect(checkStoredValues(copy.db, reference)).toEqual(expected);
  });

  /** A document of property `p1` with `kind`, in the trash if `deletedAt` is set. */
  const documentOfKind = (kind: string, deletedAt: number | null = null): SQL =>
    sql`INSERT INTO document (id, property_id, title, file_path, file_type, kind, created_at,
        updated_at, deleted_at)
      VALUES (${`d-${kind}`}, 'p1', 'Beleg', ${`document/${kind}.pdf`}, 'pdf', ${kind}, 1, 1,
        ${deletedAt})`;

  // ADR-0059 §7: a copy at the new schema version with a document of every kind passes R6. `d1`
  // of the valid rows names no kind and holds the SQL default.
  it('P3-4: passes a document of every kind, one of them in the trash', () => {
    runAll(
      copy.db,
      DOCUMENT_KINDS.map((kind) => documentOfKind(kind, kind === 'manual' ? 2 : null)),
    );

    expect(
      copy.db.all(sql`SELECT kind, count(*) AS "count" FROM document GROUP BY kind ORDER BY kind`),
    ).toEqual([
      { kind: 'contract', count: 1 },
      { kind: 'invoice', count: 1 },
      { kind: 'manual', count: 1 },
      { kind: 'other', count: 2 },
      { kind: 'quote', count: 1 },
    ]);
    expect(checkStoredValues(copy.db, reference)).toBeNull();
    expect(copy.activeStatements()).toBe(0);
  });

  it('P3-4: counts every document with an unknown kind, those in the trash included', () => {
    runAll(copy.db, [
      documentOfKind('invoice'),
      documentOfKind('receipt'),
      documentOfKind('bill', 2),
    ]);

    expect(checkStoredValues(copy.db, reference)).toEqual(failure('enum', 'document', 'kind', 2));
  });

  // #468: the trades that came with migration 0007 are known values; any other text is not.
  it('P3-4: passes a contact of every trade and reports an unknown one', () => {
    runAll(
      copy.db,
      CONTACT_TRADES.map(
        (trade) =>
          sql`INSERT INTO contact (id, name, trade, created_at, updated_at)
            VALUES (${`c-${trade}`}, 'Beispiel GmbH', ${trade}, 1, 1)`,
      ),
    );
    expect(CONTACT_TRADES).toEqual(
      expect.arrayContaining(['chimney_sweep', 'drywall_masonry', 'windows']),
    );
    expect(checkStoredValues(copy.db, reference)).toBeNull();

    copy.db.run(sql`UPDATE contact SET trade = 'chimney-sweep' WHERE id = 'c-chimney_sweep'`);

    expect(checkStoredValues(copy.db, reference)).toEqual(failure('enum', 'contact', 'trade', 1));
  });

  it('P3-5: reports every setting row as json while setting.value has no schema', () => {
    runAll(copy.db, [settingRow('s1', sql`'{"theme":"dark"}'`), settingRow('s2', sql`'1'`)]);

    expect(checkStoredValues(copy.db, reference)).toEqual(failure('json', 'setting', 'value', 2));
    expect(copy.activeStatements()).toBe(0);
  });

  describe('the drawing columns with their ADR-0041 schemas', () => {
    const annotationRow = (id: string, points: string, deletedAt: number | null = null): SQL =>
      sql`INSERT INTO annotation (id, photo_id, kind, utility_type, points, created_at,
          updated_at, deleted_at)
        VALUES (${id}, 'ph1', 'line', 'power', ${points}, 1, 1, ${deletedAt})`;
    const calibrationRow = (pointA: string, pointB: string): SQL =>
      sql`INSERT INTO calibration (id, photo_id, point_a, point_b, real_length_cm, created_at,
          updated_at)
        VALUES ('c1', 'ph1', ${pointA}, ${pointB}, 100, 1, 1)`;
    const POINT = '{"v":1,"x":0.1,"y":0.9}';

    it('passes format version 1, extra keys and a wrong count per kind (not part of R6)', () => {
      runAll(copy.db, [
        annotationRow('a1', '{"v":1,"points":[{"x":0,"y":1},{"x":1,"y":0}]}'),
        annotationRow('a2', '{"v":1,"points":[{"x":0.5,"y":0.5,"z":1}],"tool":"pen"}'),
        calibrationRow(POINT, '{"v":1,"x":0.9,"y":0.9,"extra":[1,2]}'),
      ]);

      expect(checkStoredValues(copy.db, reference)).toBeNull();
    });

    it.each([
      ['an unknown v', '{"v":2,"points":[{"x":0.5,"y":0.5}]}'],
      ['no v', '[{"x":0.5,"y":0.5}]'],
      ['a coordinate above 1', '{"v":1,"points":[{"x":1.5,"y":0.5}]}'],
      ['201 points', `{"v":1,"points":[${Array(201).fill('{"x":0,"y":0}').join(',')}]}`],
      ['no JSON', '{"v":1,'],
    ])('reports annotation.points with %s, also in the trash', (_case, points) => {
      runAll(copy.db, [
        annotationRow('a1', '{"v":1,"points":[{"x":0.5,"y":0.5}]}'),
        annotationRow('a2', points),
        annotationRow('a3', points, 2),
      ]);

      expect(checkStoredValues(copy.db, reference)).toEqual(
        failure('json', 'annotation', 'points', 2),
      );
    });

    it('reports a calibration.point_b with an unknown v', () => {
      runAll(copy.db, [calibrationRow(POINT, '{"v":2,"x":0.9,"y":0.9}')]);

      expect(checkStoredValues(copy.db, reference)).toEqual(
        failure('json', 'calibration', 'point_b', 1),
      );
    });
  });

  describe('the photo_alignment columns with their ADR-0043 schemas', () => {
    const TRANSFORM = '{"v":1,"tx":0.031,"ty":-0.0125,"scale":1.042,"rotation":-2.35}';
    const PAIR = '{"base":{"x":0.12,"y":0.4},"overlay":{"x":0.1,"y":0.42}}';
    const CONTROL_POINTS = `{"v":1,"pairs":[${PAIR},${PAIR}]}`;

    /** An alignment of ph1 over ph2; trashed rows may repeat the pair (partial unique index). */
    const alignmentRow = (
      id: string,
      values: { transform?: string; controlPoints?: string; errorPx?: SQL } = {},
      deletedAt: number | null = null,
    ): SQL =>
      sql`INSERT INTO photo_alignment (id, base_photo_id, overlay_photo_id, transform,
          control_points, error_px, created_at, updated_at, deleted_at)
        VALUES (${id}, 'ph1', 'ph2', ${values.transform ?? TRANSFORM},
          ${values.controlPoints ?? CONTROL_POINTS}, ${values.errorPx ?? sql`0.25`}, 1, 1,
          ${deletedAt})`;

    it('passes format version 1 at the bounds, with extra keys and in the trash', () => {
      runAll(copy.db, [
        alignmentRow('al1'),
        alignmentRow(
          'al2',
          {
            transform: '{"v":1,"tx":-100,"ty":100,"scale":0.01,"rotation":-180,"shear":0}',
            controlPoints: `{"v":1,"pairs":[{"base":{"x":0,"y":1},"overlay":{"x":1,"y":0},"n":1},${PAIR}],"tool":"pinch"}`,
          },
          2,
        ),
        alignmentRow('al3', { transform: '{"v":1,"tx":0,"ty":-0,"scale":100,"rotation":180}' }, 2),
      ]);

      expect(checkStoredValues(copy.db, reference)).toBeNull();
      expect(copy.activeStatements()).toBe(0);
    });

    // ADR-0043 §4: R6 checks error_px only for its storage type; the repository reads catch the
    // rest. Pinned so a range rule in R6 comes only as its own change.
    it('passes an error_px of -1, which only the repository reads refuse', () => {
      runAll(copy.db, [alignmentRow('al1', { errorPx: sql`-1.0` })]);

      expect(checkStoredValues(copy.db, reference)).toBeNull();
    });

    it.each([
      ['an unknown v', '{"v":2,"tx":0,"ty":0,"scale":1,"rotation":0}'],
      ['no v', '{"tx":0,"ty":0,"scale":1,"rotation":0}'],
      ['a scale below 0.01', '{"v":1,"tx":0,"ty":0,"scale":0.009999,"rotation":0}'],
      ['a rotation above 180', '{"v":1,"tx":0,"ty":0,"scale":1,"rotation":180.0001}'],
      ['a tx of 1e400', '{"v":1,"tx":1e400,"ty":0,"scale":1,"rotation":0}'],
      ['no JSON', '{"v":1,'],
      ['deeply nested JSON', `${'['.repeat(200_000)}${']'.repeat(200_000)}`],
    ])('reports photo_alignment.transform with %s, also in the trash', (_case, transform) => {
      runAll(copy.db, [
        alignmentRow('al1'),
        alignmentRow('al2', { transform }, 2),
        alignmentRow('al3', { transform }, 3),
      ]);

      expect(checkStoredValues(copy.db, reference)).toEqual(
        failure('json', 'photo_alignment', 'transform', 2),
      );
      expect(copy.activeStatements()).toBe(0);
    });

    it.each([
      ['an unknown v', `{"v":2,"pairs":[${PAIR},${PAIR}]}`],
      ['1 pair', `{"v":1,"pairs":[${PAIR}]}`],
      ['3 pairs', `{"v":1,"pairs":[${PAIR},${PAIR},${PAIR}]}`],
      [
        'a coordinate above 1',
        `{"v":1,"pairs":[${PAIR},{"base":{"x":1.000001,"y":0},"overlay":{"x":0,"y":0}}]}`,
      ],
      ['no JSON', '[{"base":'],
    ])('reports photo_alignment.control_points with %s', (_case, controlPoints) => {
      runAll(copy.db, [alignmentRow('al1', { controlPoints })]);

      expect(checkStoredValues(copy.db, reference)).toEqual(
        failure('json', 'photo_alignment', 'control_points', 1),
      );
    });

    it('reports transform first when both columns of a row break the format', () => {
      runAll(copy.db, [alignmentRow('al1', { transform: '{}', controlPoints: '[]' })]);

      expect(checkStoredValues(copy.db, reference)).toEqual(
        failure('json', 'photo_alignment', 'transform', 1),
      );
    });

    it('carries no stored value in the failure', () => {
      const transform = `{"v":2,"tx":0,"ty":0,"scale":1,"rotation":0,"note":"${MARKER}"}`;
      runAll(copy.db, [alignmentRow('al1', { transform })]);

      expect(JSON.stringify(checkStoredValues(copy.db, reference))).not.toContain(MARKER);
    });
  });

  /** A registry with a synthetic schema for `setting.value`, as M4 or M5 will fill it. */
  const SETTING_SCHEMAS: JsonColumnSchemas = Object.freeze({
    'setting.value': z.object({ theme: z.string() }),
  });

  it('P3-5: with a schema, passes valid JSON, non-ASCII text included', () => {
    runAll(copy.db, [
      settingRow('s1', sql`'{"theme":"dark"}'`),
      settingRow('s2', sql`'{"theme":"dünkel 🌙"}'`),
    ]);

    expect(checkStoredValues(copy.db, reference, { jsonSchemas: SETTING_SCHEMAS })).toBeNull();
  });

  it.each<[string, SQL]>([
    ['text that is no JSON', sql`'{"theme":'`],
    ['JSON that breaks the schema', sql`'{"theme":1}'`],
    ['valid JSON followed by U+0000 and more text', sql`'{"theme":"dark"}' || char(0) || 'x'`],
    ['text that is no UTF-8', sql`CAST(x'7b2274223a22ff227d' AS TEXT)`],
  ])('P3-5: with a schema, counts %s', (_case, value) => {
    runAll(copy.db, [settingRow('s1', sql`'{"theme":"dark"}'`), settingRow('s2', value)]);

    expect(checkStoredValues(copy.db, reference, { jsonSchemas: SETTING_SCHEMAS })).toEqual(
      failure('json', 'setting', 'value', 1),
    );
  });

  it('P3-5: with a schema, counts a value it cannot read without reading it', () => {
    runAll(copy.db, [settingRow('s1', sql`x'7b7d'`)]);

    // The storage types come first; on its own, the JSON check counts the BLOB as rejected.
    expect(checkStoredValues(copy.db, reference, { jsonSchemas: SETTING_SCHEMAS })).toEqual(
      failure('storage-type', 'setting', 'value', 1),
    );
    expect(checkJsonColumns(copy.db, reference, { jsonSchemas: SETTING_SCHEMAS })).toEqual(
      failure('json', 'setting', 'value', 1),
    );
  });

  it('P3-5: with a schema, reads every page of values', () => {
    // Three full pages, so the last read returns no row; rejected values on both sides of the
    // first page boundary and in the last row.
    const rejectedAt = new Set([JSON_PAGE_ROWS - 1, JSON_PAGE_ROWS, 3 * JSON_PAGE_ROWS - 1]);
    const rows = Array.from({ length: 3 * JSON_PAGE_ROWS }, (_, index) =>
      settingRow(`s${index}`, rejectedAt.has(index) ? sql`'[]'` : sql`'{"theme":"dark"}'`),
    );
    runAll(copy.db, rows);

    expect(checkJsonColumns(copy.db, reference, { jsonSchemas: SETTING_SCHEMAS })).toEqual(
      failure('json', 'setting', 'value', rejectedAt.size),
    );
    expect(copy.activeStatements()).toBe(0);
  });

  it('P3-5: with a schema, bounds each page by bytes and counts every row once (#145)', () => {
    const half = JSON_PAGE_MAX_BYTES / 2;
    // Two halves fill a page exactly; one byte more leaves a row alone; a value of the largest
    // size is a page of its own; small values share one. Rejected values on both sides of the
    // first page boundary and in the last row.
    const sizes = [half, half, half + 1, TEXT_VALUE_MAX_BYTES, 64, 64];
    const rejectedAt = new Set([1, 2, sizes.length - 1]);
    runAll(
      copy.db,
      sizes.map((size, index) =>
        settingRow(
          `s${index}`,
          sql`${rejectedAt.has(index) ? rejectedJson(size) : validJson(size)}`,
        ),
      ),
    );
    const recorded = recordJsonPages(copy.db);

    expect(checkJsonColumns(recorded.db, reference, { jsonSchemas: SETTING_SCHEMAS })).toEqual(
      failure('json', 'setting', 'value', rejectedAt.size),
    );
    expect(recorded.pages).toEqual([[half, half], [half + 1], [TEXT_VALUE_MAX_BYTES], [64, 64]]);
    expect(copy.activeStatements()).toBe(0);
  });

  it('P3-5: with a schema, counts a value nested too deeply for its schema as rejected', () => {
    // A recursive schema overflows the stack on deep nesting; JSON.parse does not.
    const nested: z.ZodMiniType = z.lazy(() => z.array(nested));
    const depth = 100_000;
    runAll(copy.db, [
      settingRow('s1', sql`'[[]]'`),
      settingRow('s2', sql`${'['.repeat(depth) + ']'.repeat(depth)}`),
    ]);

    expect(
      checkJsonColumns(copy.db, reference, { jsonSchemas: { 'setting.value': nested } }),
    ).toEqual(failure('json', 'setting', 'value', 1));
    expect(copy.activeStatements()).toBe(0);
  });

  it('P3-5: with a schema, rethrows any other error of the schema check', () => {
    const broken = z.custom(() => {
      throw new TypeError('a broken schema');
    });
    runAll(copy.db, [settingRow('s1', sql`'1'`)]);

    expect(() =>
      checkJsonColumns(copy.db, reference, { jsonSchemas: { 'setting.value': broken } }),
    ).toThrow(TypeError);
    expect(copy.activeStatements()).toBe(0);
  });

  it('P3-5: with a schema, counts a row whose rowid JavaScript cannot read exactly', () => {
    // Moved by an UPDATE: an INSERT would report the rowid back, which node:sqlite refuses to read.
    runAll(copy.db, [
      settingRow('s1', sql`'{"theme":"dark"}'`),
      settingRow('s2', sql`'{"theme":"dark"}'`),
      sql`UPDATE setting SET rowid = ${UNSAFE_INTEGER} WHERE id = 's2'`,
    ]);

    expect(checkJsonColumns(copy.db, reference, { jsonSchemas: SETTING_SCHEMAS })).toEqual(
      failure('json', 'setting', 'value', 1),
    );
  });

  it('P3-6: reports ../home.db in a photo in the trash as path', () => {
    copy.db.run(sql`UPDATE photo SET file_path = '../home.db' WHERE id = 'ph2'`);

    expect(checkStoredValues(copy.db, reference)).toEqual(failure('path', 'photo', 'file_path', 1));
    expect(copy.activeStatements()).toBe(0);
  });

  it('P3-7: never carries a stored value in a failure', () => {
    const cases: readonly [SQL, (db: SyncDatabase) => CheckFailure | null][] = [
      [sql`UPDATE photo SET stage = ${MARKER}`, (db) => checkEnumValues(db, reference)],
      [sql`UPDATE photo SET file_path = ${`../${MARKER}`}`, (db) => checkFilePaths(db, reference)],
      [settingRow('s1', sql`${`{"theme":"${MARKER}"`}`), (db) => checkJsonColumns(db, reference)],
      [
        sql`UPDATE property SET name = ${MARKER}, created_at = ${MARKER}`,
        (db) => checkStoredValues(db, reference),
      ],
    ];
    for (const [change, check] of cases) {
      const marked = open();
      try {
        runAll(marked.db, [...VALID_ROWS, change]);
        const found = check(marked.db);
        expect(found).not.toBeNull();
        expect(JSON.stringify(found)).not.toContain(MARKER);
      } finally {
        marked.close();
      }
    }
  });

  it('runs the storage types before the other checks', () => {
    copy.db.run(sql`UPDATE photo SET stage = 'plastered', file_path = '../x', width_px = 'x'`);

    expect(checkStoredValues(copy.db, reference)?.check).toBe('storage-type');
  });
});

describe('checkStoredValues, rows only a writable schema makes', () => {
  it('P3-2: reports NULL in a NOT NULL column', () => {
    const copy = openBetterSqliteCopy();
    try {
      copy.unsafe();
      runAll(copy.db, VALID_ROWS);
      // Drop NOT NULL from `property.name` in the stored statement, write NULL, then restore it.
      const editName = (from: string, to: string): void => {
        copy.db.run(sql`PRAGMA writable_schema = ON`);
        copy.db.run(
          sql`UPDATE sqlite_schema SET sql = replace(sql, ${from}, ${to}) WHERE name = 'property'`,
        );
        copy.db.run(sql`PRAGMA writable_schema = RESET`);
      };
      editName('`name` text NOT NULL', '`name` text');
      copy.db.run(sql`UPDATE property SET name = NULL`);
      editName('`name` text,', '`name` text NOT NULL,');

      expect(checkStoredValues(copy.db, reference)).toEqual(
        failure('storage-type', 'property', 'name', 1),
      );
    } finally {
      copy.close();
    }
  });
});

describe('storageRuleOf', () => {
  const column = (name: string, type: string, hidden = 0) => ({
    name,
    type,
    notNull: false,
    primaryKey: false,
    hidden,
  });

  it.each([
    ['photo', column('taken_at', 'integer'), 'timestamp'],
    ['schema_migration', column('applied_at', 'integer'), 'timestamp'],
    ['reminder', column('done', 'integer'), 'boolean'],
    ['wall', column('width_cm', 'integer'), 'integer'],
    ['material', column('quantity', 'real'), 'real'],
    ['room', column('name', 'text'), 'text'],
    ['sqlite_sequence', column('name', ''), 'text'],
    ['sqlite_sequence', column('seq', ''), 'integer'],
  ])('classifies %s.%o', (table, schemaColumn, kind) => {
    expect(storageRuleOf(table, schemaColumn).kind).toBe(kind);
  });

  it('allows NULL only where the column is nullable, never in sqlite_sequence', () => {
    expect(storageRuleOf('wall', column('width_cm', 'integer')).nullable).toBe(true);
    expect(storageRuleOf('wall', { ...column('name', 'text'), notNull: true }).nullable).toBe(
      false,
    );
    expect(storageRuleOf('sqlite_sequence', column('seq', '')).nullable).toBe(false);
  });

  it.each([
    ['a BLOB column', 'photo', column('thumbnail', 'blob')],
    ['a column without a declared type', 'photo', column('extra', '')],
    ['a generated VIRTUAL column', 'photo', column('area', 'integer', 2)],
    ['a generated STORED column', 'photo', column('area', 'integer', 3)],
    ['an unknown column of sqlite_sequence', 'sqlite_sequence', column('other', '')],
    ['a prototype key of sqlite_sequence', 'sqlite_sequence', column('toString', '')],
  ])('throws for %s, which needs a rule first', (_case, table, schemaColumn) => {
    expect(() => storageRuleOf(table, schemaColumn)).toThrow(UnclassifiedColumnError);
  });
});

describe('the column lists R6 relies on (P3-8)', () => {
  const columnKey = ({ table, column }: SchemaColumnRef): string => `${table}.${column}`;
  const referenceKeys = (): Set<string> =>
    new Set(
      reference.tables
        .filter((table) => !table.isVirtual)
        .flatMap((table) => table.columns.map((column) => `${table.name}.${column.name}`)),
    );

  it.each([
    ['ENUM_COLUMNS', ENUM_COLUMNS],
    ['BOOLEAN_COLUMNS', BOOLEAN_COLUMNS],
    ['JSON_COLUMNS', JSON_COLUMNS],
    ['TIMESTAMP_COLUMNS', TIMESTAMP_COLUMNS],
  ])('lists only columns of the reference schema in %s', (_list, columns) => {
    const known = referenceKeys();
    expect(columns.map(columnKey).filter((key) => !known.has(key))).toEqual([]);
  });

  it('finds the boolean columns of the schema', () => {
    expect(BOOLEAN_COLUMNS.map(columnKey)).toEqual([
      'annotation.is_transferred',
      'measurement.is_estimated',
      'reminder.done',
    ]);
  });

  it('finds the enum columns of the schema, change_log.entity and change_log.op included', () => {
    const keys = ENUM_COLUMNS.map(columnKey);
    expect(keys).toEqual(expect.arrayContaining(['change_log.entity', 'change_log.op']));
    expect(keys).toEqual(expect.arrayContaining(['photo.stage', 'document.currency']));
    expect(ENUM_COLUMNS.find((entry) => entry.column === 'op')?.values).toEqual([
      'insert',
      'update',
      'delete',
      'purge',
    ]);
  });

  it('freezes both lists, values included', () => {
    expect(Object.isFrozen(ENUM_COLUMNS)).toBe(true);
    expect(Object.isFrozen(BOOLEAN_COLUMNS)).toBe(true);
    for (const entry of ENUM_COLUMNS) expect(Object.isFrozen(entry.values)).toBe(true);
  });

  it('has a storage rule for every column of the reference schema, and no generated column', () => {
    const tables = reference.tables.filter((table) => !table.isVirtual);
    const withoutRule = tables.flatMap((table) =>
      table.columns
        .filter((column) => !hasStorageRule(table.name, column))
        .map((column) => `${table.name}.${column.name}`),
    );
    expect(tables.length).toBeGreaterThan(0);
    expect(withoutRule).toEqual([]);
  });

  /**
   * Every INTEGER column of the reference that is neither a ms timestamp nor a boolean: orders,
   * sizes, cents, the `change_log` sequence and the migration version. A new INTEGER column goes
   * here, into `TIMESTAMP_COLUMNS` or is a boolean; its name alone never decides.
   */
  const PLAIN_INTEGER_COLUMNS: readonly string[] = [
    'change_log.id',
    'document.amount_cents',
    'event.cost_cents',
    'floor.sort_order',
    'photo.height_px',
    'photo.width_px',
    'room.sort_order',
    'schema_migration.version',
    'wall.height_cm',
    'wall.width_cm',
  ];

  it('classifies every INTEGER column as timestamp, boolean or plain integer', () => {
    const plain = new Set(PLAIN_INTEGER_COLUMNS);
    const unclassified = reference.tables
      .filter((table) => !table.isVirtual)
      .flatMap((table) =>
        table.columns
          .filter((column) => column.type === 'integer')
          .map((column) => ({
            key: `${table.name}.${column.name}`,
            rule: storageRuleOf(table.name, column),
          })),
      )
      .filter(({ key, rule }) => rule.kind === 'integer' && !plain.has(key))
      .map(({ key }) => key);
    expect(unclassified).toEqual([]);
  });

  it('lists only plain integers that the reference has as plain integers', () => {
    const plainInReference = reference.tables.flatMap((table) =>
      table.columns
        .filter((column) => column.type === 'integer')
        .filter((column) => storageRuleOf(table.name, column).kind === 'integer')
        .map((column) => `${table.name}.${column.name}`),
    );
    expect([...plainInReference].sort()).toEqual([...PLAIN_INTEGER_COLUMNS].sort());
  });
});

describe('the enum check on a column with another collation', () => {
  it('compares byte for byte, so a value in other case is unknown', () => {
    const copy = openBetterSqliteCopy();
    try {
      copy.db.run(sql`CREATE TABLE synthetic_enum (stage TEXT COLLATE NOCASE)`);
      copy.db.run(sql`INSERT INTO synthetic_enum (stage) VALUES ('shell'), ('SHELL')`);
      const stage = { name: 'stage', type: 'text', notNull: false, primaryKey: false, hidden: 0 };
      const withTable: ReferenceSchema = {
        ...reference,
        tables: [
          ...reference.tables,
          { name: 'synthetic_enum', isVirtual: false, columns: [stage] },
        ],
      };
      const listed = [{ table: 'synthetic_enum', column: 'stage', values: ['shell'] }];

      expect(checkEnumValues(copy.db, withTable, listed)).toEqual(
        failure('enum', 'synthetic_enum', 'stage', 1),
      );
    } finally {
      copy.close();
    }
  });
});

describe('a list that names a column the reference does not have', () => {
  it('fails the enum check before any statement runs', () => {
    const copy = openBetterSqliteCopy();
    try {
      const listed = [Object.freeze({ table: 'photo', column: 'mood', values: ['calm'] })];
      expect(() => checkEnumValues(copy.db, reference, listed)).toThrow(TypeError);
    } finally {
      copy.close();
    }
  });

  it.each([
    [
      'without the table',
      (tables: ReferenceSchema['tables']) => tables.filter((t) => t.name !== 'setting'),
    ],
    [
      'with the table as a virtual one',
      (tables: ReferenceSchema['tables']) =>
        tables.map((t) => (t.name === 'setting' ? { ...t, isVirtual: true } : t)),
    ],
  ])('fails the JSON check for a reference %s', (_case, change) => {
    const copy = openBetterSqliteCopy();
    try {
      const changed: ReferenceSchema = { ...reference, tables: change(reference.tables) };
      expect(() => checkJsonColumns(copy.db, changed)).toThrow(TypeError);
    } finally {
      copy.close();
    }
  });
});

/** True if `storageRuleOf` classifies the column, false if it throws `UnclassifiedColumnError`. */
function hasStorageRule(table: string, column: Parameters<typeof storageRuleOf>[1]): boolean {
  try {
    storageRuleOf(table, column);
    return true;
  } catch (error) {
    if (error instanceof UnclassifiedColumnError) return false;
    throw error;
  }
}

/** JSON text of exactly `size` bytes that `SETTING_SCHEMAS` passes: `{"theme":"aa…"}`. */
function validJson(size: number): string {
  return `{"theme":"${'a'.repeat(size - '{"theme":""}'.length)}"}`;
}

/** JSON text of exactly `size` bytes that `SETTING_SCHEMAS` rejects: `["aa…"]`. */
function rejectedJson(size: number): string {
  return `["${'a'.repeat(size - '[""]'.length)}"]`;
}

/**
 * `db`, recording the byte length of each value of each JSON page its `all` returns (the rows with
 * `bytes`), one array per page.
 */
function recordJsonPages(db: SyncDatabase): {
  readonly db: SyncDatabase;
  readonly pages: number[][];
} {
  const pages: number[][] = [];
  const all = (query: SQLWrapper | string): unknown[] => {
    const rows = db.all<Readonly<Record<string, unknown>>>(query);
    const sizes = rows.flatMap((row) =>
      row.bytes instanceof Uint8Array ? [row.bytes.byteLength] : [],
    );
    if (sizes.length > 0) pages.push(sizes);
    return rows;
  };
  const recorded = new Proxy(db, {
    get: (target, property, receiver) =>
      property === 'all' ? all : Reflect.get(target, property, receiver),
  });
  return { db: recorded, pages };
}

/** `db`, with `patch` applied to every row its `all` returns: a driver of another shape. */
function withRowsPatched(
  db: SyncDatabase,
  patch: (row: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>,
): SyncDatabase {
  const all = (query: SQLWrapper | string): unknown[] =>
    db.all<Readonly<Record<string, unknown>>>(query).map(patch);
  return new Proxy(db, {
    get: (target, property, receiver) =>
      property === 'all' ? all : Reflect.get(target, property, receiver),
  });
}

describe('a driver that returns another shape than the query selects', () => {
  let copy: OpenedCopy;

  beforeEach(() => {
    copy = openBetterSqliteCopy();
    runAll(copy.db, VALID_ROWS);
  });

  afterEach(() => {
    copy.close();
  });

  it('throws a TypeError for a storage count that is no number', () => {
    const patched = withRowsPatched(copy.db, (row) =>
      Object.fromEntries(Object.keys(row).map((key) => [key, '0'])),
    );
    expect(() => checkStoredValues(patched, reference)).toThrow(TypeError);
  });

  it('throws a TypeError for a foreign key count that is no number', () => {
    copy.db.run(sql`PRAGMA foreign_keys = OFF`);
    copy.db.run(sql`UPDATE room SET floor_id = 'missing'`);
    const patched = withRowsPatched(copy.db, (row) => ({ ...row, count: -1 }));
    expect(() => checkForeignKeys(patched)).toThrow(TypeError);
  });

  it('reports a foreign key failure without a table it cannot read', () => {
    copy.db.run(sql`PRAGMA foreign_keys = OFF`);
    copy.db.run(sql`UPDATE room SET floor_id = 'missing'`);
    const patched = withRowsPatched(copy.db, (row) => ({ ...row, tableName: null }));
    expect(checkForeignKeys(patched)).toEqual(failure('foreign-key', null, null, 1));
  });

  it('throws a TypeError for a rowid that is no safe integer', () => {
    const schemas: JsonColumnSchemas = { 'setting.value': z.object({ theme: z.string() }) };
    runAll(
      copy.db,
      Array.from({ length: JSON_PAGE_ROWS }, (_, index) =>
        settingRow(`s${index}`, sql`'{"theme":"dark"}'`),
      ),
    );
    const patched = withRowsPatched(copy.db, (row) =>
      'rowId' in row ? { ...row, rowId: 1.5 } : row,
    );
    expect(() => checkJsonColumns(patched, reference, { jsonSchemas: schemas })).toThrow(TypeError);
  });
});
