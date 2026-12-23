import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { sql, type SQLWrapper } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseError } from '../database/errors';
import type { SyncDatabase } from '../database/types';
import { bundledMigrations } from '../migrations/bundle.generated';
import { runMigrations } from '../migrations/runner';
import type { Clock } from '../sync';
import { nodeCheckCopies, type NodeCheckCopyOptions } from '../testing/check-copy';
import { failingWhen, sqliteDriverError, sqlTextOf } from '../testing/failing-database';
import { openFileDatabase } from '../testing/file-database';
import { errorOf } from '../testing/repository-test-kit';
import { openNodeScratchDatabase } from '../testing/scratch-database';
import { fillVersionTwo, insertRawRow, VERSION_2_SEED_IDS } from '../testing/upgrade-fixtures';
import { UnhardenedCheckCopyError, type CheckCopy } from './check-copy';
import { checkFailure, type DatabaseCheck } from './checks/check-failure';
import type { OpenScratchDatabase } from './checks/reference-schema';
import { backupCorrupted, checkStagedCopy, type StagedCopySite } from './staged-copy';

// R4 of a restore (ADR-0012 §8) on staged copies written to files and opened as the app's adapter
// opens them. Each copy breaks exactly the rule under test. Synthetic data only.

const NOW = Date.parse('2026-11-27T09:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };
const noCopy = { clock, copyBeforeMigrating: { kind: 'none' } } as const;

/** The highest bundled version; the bundle test keeps the versions 0, 1, 2 … without gaps. */
const LATEST_VERSION = bundledMigrations.length - 1;

const BUNDLED_VERSIONS = bundledMigrations.map(({ version }) => version);

/** A version whose migration (0004, `trash_group_id`) changes the schema. */
const SCHEMA_CHANGING_VERSION = 4;

/** A version whose migration (0005, ADR-0041) holds only comments: the schema stays the same. */
const COMMENT_ONLY_VERSION = 5;

/** The size of a crafted name far beyond anything the checks read: 1 MiB. */
const HUGE_NAME_BYTES = 1024 * 1024;

let directory: string;
let stagedPath: string;
/** Every statement the copy's connection was handed, as SQL text, in order. */
let statements: string[];
let closeCopy: (() => Promise<void>) | null;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-staged-copy-'));
  stagedPath = join(directory, 'home.db');
  statements = [];
  closeCopy = null;
});

afterEach(async () => {
  await closeCopy?.();
  rmSync(directory, { recursive: true, force: true });
});

/**
 * Writes the staged copy: the migrations up to `version`, then `prepare` on the raw connection
 * with `writable_schema` allowed. Closed again, so the file is as R3 leaves it.
 */
function writeStagedCopy(
  version: number = LATEST_VERSION,
  prepare: (client: Database.Database) => void = () => undefined,
): void {
  const db = openFileDatabase(stagedPath);
  try {
    runMigrations(db, { ...noCopy, targetVersion: version });
    db.$client.unsafeMode(true);
    prepare(db.$client);
    db.$client.unsafeMode(false);
  } finally {
    db.$client.close();
  }
}

/** `db`, with the SQL text of every statement it is handed recorded in `statements`. */
function recordingStatements(db: SyncDatabase): SyncDatabase {
  const record =
    (method: 'run' | 'all' | 'get' | 'values') =>
    (query: SQLWrapper | string): unknown => {
      statements.push(sqlTextOf(query));
      return method === 'run'
        ? db.run(query)
        : method === 'all'
          ? db.all(query)
          : method === 'get'
            ? db.get(query)
            : db.values(query);
    };
  return new Proxy(db, {
    get: (target, property, receiver) =>
      property === 'run' || property === 'all' || property === 'get' || property === 'values'
        ? record(property)
        : Reflect.get(target, property, receiver),
  });
}

/** Opens the staged copy as the adapter does, recording its statements; closed after the test. */
async function openStagedCopy(
  options: NodeCheckCopyOptions = {},
): Promise<Pick<CheckCopy, 'header' | 'db'>> {
  const wrap = options.wrap ?? ((db: SyncDatabase) => db);
  const opener = nodeCheckCopies({ ...options, wrap: (db) => recordingStatements(wrap(db)) });
  const opened = await opener.open(stagedPath);
  if (opened.status !== 'opened') throw new Error('the test opener always opens');
  closeCopy = () => opened.copy.close();
  return opened.copy;
}

/** R4 on the staged copy at `schemaVersion`, with the Node scratch database. */
const checkAt = (
  copy: Pick<CheckCopy, 'header' | 'db'>,
  schemaVersion: number = LATEST_VERSION,
  openScratchDatabase: OpenScratchDatabase = openNodeScratchDatabase,
) => checkStagedCopy(copy, { schemaVersion, openScratchDatabase });

/** True once a statement handed to the copy ran `PRAGMA integrity_check`. */
const ranIntegrityCheck = (): boolean =>
  statements.some((statement) => statement.includes('integrity_check'));

/** Inserts an event of the seeded property, for the link tests. */
function insertEvent(client: Database.Database): void {
  insertRawRow(client, 'event', {
    id: 'event-1',
    created_at: NOW,
    updated_at: NOW,
    deleted_at: null,
    property_id: VERSION_2_SEED_IDS.property,
    title: 'Bad saniert',
    kind: 'renovation',
    started_on: '2027-03-01',
  });
}

describe('checkStagedCopy on a copy at the manifest version', () => {
  it.each(BUNDLED_VERSIONS)('passes a copy migrated to version %i', async (version) => {
    writeStagedCopy(version);

    expect(checkAt(await openStagedCopy(), version)).toBeNull();
  });

  it.each(['better-sqlite3', 'expo-like'] as const)(
    'passes a filled copy on %s, with no statement left active',
    async (driver) => {
      writeStagedCopy(LATEST_VERSION, (client) => {
        fillVersionTwo(client);
        insertEvent(client);
      });
      const opener = nodeCheckCopies({ driver });
      const opened = await opener.open(stagedPath);
      if (opened.status !== 'opened') throw new Error('the test opener always opens');

      expect(checkAt(opened.copy)).toBeNull();
      await opened.copy.close();
      expect(opener.closes).toEqual([{ activeStatements: 0 }]);
    },
  );

  it('runs the header check, the pragmas and the setup in this order before any check', async () => {
    writeStagedCopy();

    checkAt(await openStagedCopy());

    const firstCheck = statements.findIndex((statement) => statement.includes('sqlite_schema'));
    expect(statements.slice(0, 3)).toEqual([
      'PRAGMA trusted_schema',
      'PRAGMA cell_size_check',
      'SELECT sqlite_version() AS version',
    ]);
    expect(statements.slice(0, firstCheck)).toContain('PRAGMA journal_mode = WAL');
  });

  it('leaves every row of the copy as it was', async () => {
    writeStagedCopy(LATEST_VERSION, fillVersionTwo);
    const copy = await openStagedCopy();
    const rowsBefore = copy.db.all(sql`SELECT * FROM room ORDER BY id`);

    expect(checkAt(copy)).toBeNull();
    expect(copy.db.all(sql`SELECT * FROM room ORDER BY id`)).toEqual(rowsBefore);
    expect(statements.filter((statement) => /^(insert|update|delete)/i.test(statement))).toEqual(
      [],
    );
  });
});

describe('checkStagedCopy: the copy has exactly the manifest version', () => {
  // Migration 0004 changes the schema, so a copy at 4 and a manifest at 3 (or the reverse) differ
  // in R4 (c).
  it('fails a copy at a version whose manifest names an older schema', async () => {
    writeStagedCopy(SCHEMA_CHANGING_VERSION);

    expect(checkAt(await openStagedCopy(), SCHEMA_CHANGING_VERSION - 1)).toMatchObject({
      code: 'backup-corrupted',
      reason: 'schema',
    });
  });

  it('fails a copy at an older version whose manifest names a newer schema', async () => {
    writeStagedCopy(SCHEMA_CHANGING_VERSION - 1);

    expect(checkAt(await openStagedCopy(), SCHEMA_CHANGING_VERSION)).toMatchObject({
      code: 'backup-corrupted',
      reason: 'schema',
    });
  });

  // Migration 0005 is comment-only (ADR-0041 §7): the schemas of 4 and 5 are the same, so only the
  // history tells the versions apart, and it must.
  it.each([
    ['at 5 whose manifest names 4', COMMENT_ONLY_VERSION, COMMENT_ONLY_VERSION - 1],
    ['at 4 whose manifest names 5', COMMENT_ONLY_VERSION - 1, COMMENT_ONLY_VERSION],
  ])(
    'fails a copy %s, across a comment-only migration, by its history',
    async (_case, copyVersion, manifestVersion) => {
      writeStagedCopy(copyVersion);

      expect(checkAt(await openStagedCopy(), manifestVersion)).toMatchObject({
        code: 'backup-corrupted',
        reason: 'history',
      });
    },
  );

  it('fails a history with a row beyond the manifest version, which R4 (c) passes', async () => {
    const latest = bundledMigrations[LATEST_VERSION];
    if (latest === undefined) throw new Error('the bundle has a latest migration');
    writeStagedCopy(LATEST_VERSION - 1, (client) => {
      insertRawRow(client, 'schema_migration', {
        version: latest.version,
        name: latest.name,
        checksum: latest.checksum,
        applied_at: NOW,
      });
    });

    expect(checkAt(await openStagedCopy(), LATEST_VERSION - 1)).toStrictEqual({
      code: 'backup-corrupted',
      reason: 'history',
      table: 'schema_migration',
      count: 1,
    });
  });

  it.each([LATEST_VERSION + 1, -1, 0.5, Number.NaN])(
    'maps version %d, which is not bundled, to manifest before any statement on the copy',
    async (version) => {
      writeStagedCopy();

      expect(checkAt(await openStagedCopy(), version)).toStrictEqual({
        code: 'backup-corrupted',
        reason: 'manifest',
      });
      expect(statements).toEqual([]);
    },
  );
});

describe('checkStagedCopy: R4 (b) on the header, before the setup', () => {
  it('fails a 0-byte copy, which loads and passes integrity_check, and leaves it 0 bytes', async () => {
    writeFileSync(stagedPath, new Uint8Array());
    const copy = await openStagedCopy();
    expect(copy.db.all(sql`PRAGMA integrity_check`)).toEqual([{ integrity_check: 'ok' }]);
    statements = [];

    expect(checkAt(copy)).toStrictEqual({ code: 'backup-corrupted', reason: 'header' });
    expect(statements).toEqual([]);
    expect(readFileSync(stagedPath)).toHaveLength(0);
    expect(existsSync(`${stagedPath}-wal`)).toBe(false);
  });

  it('fails a wrong magic before any statement on the copy', async () => {
    writeStagedCopy();
    const copy = await openStagedCopy({
      editHeader: (header) => {
        const edited = header.slice();
        edited[0] = 's'.charCodeAt(0);
        return edited;
      },
    });

    expect(checkAt(copy)).toStrictEqual({ code: 'backup-corrupted', reason: 'header' });
    expect(statements).toEqual([]);
  });

  it.each([
    ['user_version', 'user_version = 1'],
    ['application_id', 'application_id = 1'],
  ])('fails a copy with %s other than 0', async (_field, pragma) => {
    writeStagedCopy(LATEST_VERSION, (client) => client.pragma(pragma));

    expect(checkAt(await openStagedCopy())).toStrictEqual({
      code: 'backup-corrupted',
      reason: 'header',
    });
    expect(statements).toEqual([]);
  });

  it('fails a default cache size other than 0, which the header carries', async () => {
    writeStagedCopy();
    const copy = await openStagedCopy({
      editHeader: (header) => {
        const edited = header.slice();
        new DataView(edited.buffer).setUint32(48, 1_000_000);
        return edited;
      },
    });

    expect(checkAt(copy)).toStrictEqual({ code: 'backup-corrupted', reason: 'header' });
  });
});

describe('checkStagedCopy: R4 (a), the connection', () => {
  it('throws UnhardenedCheckCopyError for a copy opened without the pragmas, before the setup', async () => {
    writeStagedCopy();
    const copy = await openStagedCopy({ unhardened: true });

    expect(() => checkAt(copy)).toThrow(UnhardenedCheckCopyError);
    expect(statements).toEqual(['PRAGMA trusted_schema']);
  });
});

describe('checkStagedCopy: R4 (c) before (d)', () => {
  it('fails a copy with sqlite_stat1, which a restore never drops', async () => {
    writeStagedCopy(LATEST_VERSION, (client) => {
      fillVersionTwo(client);
      client.exec('ANALYZE');
    });

    expect(checkAt(await openStagedCopy())).toMatchObject({
      code: 'backup-corrupted',
      reason: 'schema',
    });
    expect(ranIntegrityCheck()).toBe(false);
  });

  it('fails a view with a recursive CTE before integrity_check runs', async () => {
    writeStagedCopy(LATEST_VERSION, (client) => {
      client.exec(`CREATE VIEW synthetic_counter AS
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT i FROM n`);
    });

    expect(checkAt(await openStagedCopy())).toStrictEqual({
      code: 'backup-corrupted',
      reason: 'schema',
      count: 1,
    });
    expect(ranIntegrityCheck()).toBe(false);
  });

  it('fails a CHECK(randomblob(1000000000)) before integrity_check would evaluate it', async () => {
    writeStagedCopy(LATEST_VERSION, (client) => {
      client.exec('PRAGMA writable_schema = ON');
      client.exec(`UPDATE sqlite_schema
        SET sql = replace(sql, '\`done\` integer DEFAULT 0 NOT NULL',
          '\`done\` integer DEFAULT 0 NOT NULL CHECK (length(randomblob(1000000000)) > 0)')
        WHERE name = 'reminder'`);
      client.exec('PRAGMA writable_schema = RESET');
    });

    expect(checkAt(await openStagedCopy())).toStrictEqual({
      code: 'backup-corrupted',
      reason: 'schema',
      count: 2,
    });
    expect(ranIntegrityCheck()).toBe(false);
  });

  it('fails an index with a very long name without the name in the finding', async () => {
    const hugeName = `synthetic_${'x'.repeat(HUGE_NAME_BYTES)}`;
    writeStagedCopy(LATEST_VERSION, (client) => {
      client.exec(`CREATE INDEX "${hugeName}" ON property (name)`);
    });

    const finding = checkAt(await openStagedCopy());

    expect(finding).toStrictEqual({ code: 'backup-corrupted', reason: 'schema', count: 1 });
    expect(JSON.stringify(finding).length).toBeLessThan(100);
  });
});

describe('checkStagedCopy: R4 (d)', () => {
  // The unique index is briefly a plain one, so both active links get their index entries; then
  // its own statement is put back. The index is in order and complete; only uniqueness is broken.
  it('fails two active links of one event and photo, which only integrity_check finds', async () => {
    const indexName = 'event_photo_event_id_photo_id_active_unique_idx';
    writeStagedCopy(LATEST_VERSION, (client) => {
      fillVersionTwo(client);
      insertEvent(client);
      const statement = client
        .prepare<[string], { sql: string }>('SELECT sql FROM sqlite_schema WHERE name = ?')
        .get(indexName)?.sql;
      if (statement === undefined) throw new Error('the bundled schema has the unique index');
      const plain = statement.replace('CREATE UNIQUE INDEX', 'CREATE INDEX');
      const editIndex = (text: string): void => {
        client.exec('PRAGMA writable_schema = ON');
        client.prepare('UPDATE sqlite_schema SET sql = ? WHERE name = ?').run(text, indexName);
        client.exec('PRAGMA writable_schema = RESET');
      };
      editIndex(plain);
      for (const id of ['event-photo-1', 'event-photo-2']) {
        insertRawRow(client, 'event_photo', {
          id,
          created_at: NOW,
          updated_at: NOW,
          deleted_at: null,
          event_id: 'event-1',
          photo_id: VERSION_2_SEED_IDS.wallPhoto,
        });
      }
      editIndex(statement);
      expect(client.pragma('quick_check')).toEqual([{ quick_check: 'ok' }]);
    });

    expect(checkAt(await openStagedCopy())).toStrictEqual({
      code: 'backup-corrupted',
      reason: 'integrity',
      count: 1,
    });
  });
});

describe('checkStagedCopy: failures that are not findings propagate as they are', () => {
  it('rethrows a driver error of a check unmapped', async () => {
    writeStagedCopy();
    const corrupt = sqliteDriverError('SQLITE_CORRUPT');
    const copy = await openStagedCopy({
      wrap: (db) =>
        failingWhen(db, { matches: (text) => text.includes('integrity_check'), error: corrupt }),
    });

    expect(() => checkAt(copy)).toThrow(corrupt);
  });

  it('rethrows the DatabaseError of the setup unmapped', async () => {
    writeStagedCopy();
    const copy = await openStagedCopy({
      wrap: (db) =>
        failingWhen(db, {
          matches: (text) => text.includes('journal_mode'),
          error: sqliteDriverError('SQLITE_FULL'),
        }),
    });

    expect(() => checkAt(copy)).toThrow(DatabaseError);
  });

  it('rethrows an error of the scratch database unmapped', async () => {
    writeStagedCopy();
    const scratchError = new Error('synthetic scratch failure');
    const copy = await openStagedCopy();

    expect(() =>
      checkAt(copy, LATEST_VERSION, () => {
        throw scratchError;
      }),
    ).toThrow(scratchError);
  });

  it('rethrows the error of a crafted schema that names its object in the message', async () => {
    const hugeName = `synthetic_${'y'.repeat(HUGE_NAME_BYTES)}`;
    writeStagedCopy(LATEST_VERSION, (client) => {
      client.exec('PRAGMA writable_schema = ON');
      client
        .prepare(
          `INSERT INTO sqlite_schema (type, name, tbl_name, rootpage, sql)
            VALUES ('index', ?, 'property', 0, ?)`,
        )
        .run(hugeName, `CREATE INDEX "${hugeName}" ON property (synthetic_missing_column)`);
    });
    // The adapter's schema load at R4 (a) fails on it, with the name in the message.
    const atLoad = await openStagedCopy().catch((error: unknown) => error);
    expect(atLoad).toBeInstanceOf(Error);
    // A connection opened without that load: the setup is the first statement to load the schema.
    const client = new Database(stagedPath);
    client.pragma('trusted_schema = OFF');
    client.pragma('cell_size_check = ON');
    const copy = { header: readFileSync(stagedPath).subarray(0, 100), db: drizzle({ client }) };
    try {
      const error = errorOf(() => checkAt(copy), DatabaseError);

      expect(error.detail).toStrictEqual({
        code: 'connection-setup-failed',
        reason: 'error',
        resultCode: 'SQLITE_CORRUPT',
      });
      expect(JSON.stringify(error.detail)).not.toContain(hugeName);
      expect(error.cause).toBeInstanceOf(Error);
      expect((error.cause as Error).message).toContain('malformed database schema');
    } finally {
      client.close();
    }
  });
});

describe('checkStagedCopy: options.runStep', () => {
  /** R4 at the latest version with a runner that records each site it is handed. */
  function checkRecordingSites(copy: Pick<CheckCopy, 'header' | 'db'>): {
    readonly result: () => ReturnType<typeof checkStagedCopy>;
    readonly sites: StagedCopySite[];
  } {
    const sites: StagedCopySite[] = [];
    return {
      sites,
      result: () =>
        checkStagedCopy(copy, {
          schemaVersion: LATEST_VERSION,
          openScratchDatabase: openNodeScratchDatabase,
          runStep: (site, run) => {
            sites.push(site);
            return run();
          },
        }),
    };
  }

  it('hands the runner each site in order and returns what the steps return', async () => {
    writeStagedCopy();
    const { result, sites } = checkRecordingSites(await openStagedCopy());

    expect(result()).toBeNull();
    expect(sites).toEqual(['setup', 'reference', 'schema', 'integrity', 'history']);
  });

  it('hands the runner a finding of a check unchanged and stops there', async () => {
    writeStagedCopy(LATEST_VERSION, (client) => {
      client.exec('CREATE TABLE synthetic_extra (id TEXT)');
    });
    const { result, sites } = checkRecordingSites(await openStagedCopy());

    expect(result()).toMatchObject({ code: 'backup-corrupted', reason: 'schema' });
    expect(sites).toEqual(['setup', 'reference', 'schema']);
  });

  it('runs no step for an unbundled version or a header finding', async () => {
    writeFileSync(stagedPath, new Uint8Array(0));
    const sites: StagedCopySite[] = [];
    const runStep = <T>(site: StagedCopySite, run: () => T): T => {
      sites.push(site);
      return run();
    };
    const copy = await openStagedCopy();

    expect(
      checkStagedCopy(copy, {
        schemaVersion: LATEST_VERSION + 1,
        openScratchDatabase: openNodeScratchDatabase,
        runStep,
      }),
    ).toStrictEqual({ code: 'backup-corrupted', reason: 'manifest' });
    expect(
      checkStagedCopy(copy, {
        schemaVersion: LATEST_VERSION,
        openScratchDatabase: openNodeScratchDatabase,
        runStep,
      }),
    ).toStrictEqual({ code: 'backup-corrupted', reason: 'header' });
    expect(sites).toEqual([]);
  });

  it.each([
    {
      site: 'setup',
      wrap: (db: SyncDatabase) =>
        failingWhen(db, {
          matches: (text) => text.includes('journal_mode'),
          error: sqliteDriverError('SQLITE_FULL'),
        }),
      scratchFails: false,
    },
    { site: 'reference', wrap: (db: SyncDatabase) => db, scratchFails: true },
    {
      site: 'integrity',
      wrap: (db: SyncDatabase) =>
        failingWhen(db, {
          matches: (text) => text.includes('integrity_check'),
          error: sqliteDriverError('SQLITE_CORRUPT'),
        }),
      scratchFails: false,
    },
  ] as const)(
    'hands an error thrown in $site to the runner, which sees it there unchanged',
    async ({ site, wrap, scratchFails }) => {
      writeStagedCopy();
      const scratchError = new Error('synthetic scratch failure');
      const copy = await openStagedCopy({ wrap });
      const seen: { site: StagedCopySite; error: unknown }[] = [];
      let thrown: unknown = null;

      try {
        checkStagedCopy(copy, {
          schemaVersion: LATEST_VERSION,
          openScratchDatabase: scratchFails
            ? () => {
                throw scratchError;
              }
            : openNodeScratchDatabase,
          runStep: (stepSite, run) => {
            try {
              return run();
            } catch (error) {
              seen.push({ site: stepSite, error });
              throw error;
            }
          },
        });
      } catch (error) {
        thrown = error;
      }

      expect(seen).toHaveLength(1);
      expect(seen[0]?.site).toBe(site);
      expect(thrown).toBe(seen[0]?.error);
      if (scratchFails) expect(thrown).toBe(scratchError);
      if (site === 'setup') expect(thrown).toBeInstanceOf(DatabaseError);
    },
  );
});

describe('backupCorrupted', () => {
  const CHECKS: readonly DatabaseCheck[] = [
    'header',
    'schema',
    'integrity',
    'history',
    'storage-type',
    'foreign-key',
    'enum',
    'json',
    'path',
  ];

  it.each(CHECKS)('maps a %s finding to the reason of the same name', (check) => {
    expect(backupCorrupted(checkFailure(check))).toStrictEqual({
      code: 'backup-corrupted',
      reason: check,
    });
  });

  it('keeps table, column and count when the finding has them', () => {
    const finding = checkFailure('storage-type', { table: 'room', column: 'name', count: 3 });

    expect(backupCorrupted(finding)).toStrictEqual({
      code: 'backup-corrupted',
      reason: 'storage-type',
      table: 'room',
      column: 'name',
      count: 3,
    });
  });

  it('leaves out each part that is null, and a count of 0 stays', () => {
    const finding = checkFailure('enum', { table: 'event', count: 0 });

    const detail = backupCorrupted(finding);

    expect(detail).toStrictEqual({
      code: 'backup-corrupted',
      reason: 'enum',
      table: 'event',
      count: 0,
    });
    expect('column' in detail).toBe(false);
    expect(Object.isFrozen(detail)).toBe(true);
  });
});
