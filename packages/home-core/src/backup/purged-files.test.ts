import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import type { SyncDatabase } from '../database/types';
import { runMigrations } from '../migrations/runner';
import type { Clock } from '../sync';
import { openExpoLikeDatabase } from '../testing/expo-like-database';
import { openInMemoryDatabase } from '../testing/in-memory-database';
import { openNodeScratchDatabase } from '../testing/scratch-database';
import { insertRow, moveToTrash, photoRow, propertyRow, storedState } from '../testing/trash-seed';
import type { FilePathColumn } from './file-paths';
import { missingReferenceColumns, selectPurgedFilesToDelete } from './purged-files';

// The file step after a purge (ADR-0026 §4): which candidate paths may be deleted, under D1's
// conditions (§5). Synthetic data only.

const NOW = Date.parse('2026-12-19T10:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };

const PROPERTY = '019b3a10-0000-7000-8000-000000000001';
const SHARED_PHOTO = '019b3a10-0000-7000-8000-000000000002';
const TRASHED_PHOTO = '019b3a10-0000-7000-8000-000000000003';

const OWN_PATH = 'photo/019b3a10-0000-7000-8000-0000000000f1.jpg';
const OTHER_OWN_PATH = 'document/019b3a10-0000-7000-8000-0000000000f2.pdf';
const SHARED_PATH = 'photo/shared.jpg';
const TRASHED_PATH = 'photo/trashed.jpg';

const options = { openScratchDatabase: openNodeScratchDatabase };

interface Opened {
  readonly db: SyncDatabase;
  /** Statements left active; always 0 on better-sqlite3. */
  activeStatements(): number;
  close(): void;
}

const openers: readonly (readonly [string, () => Opened])[] = [
  [
    'openInMemoryDatabase',
    () => {
      const db = openInMemoryDatabase();
      return { db, activeStatements: () => 0, close: () => db.$client.close() };
    },
  ],
  [
    'openExpoLikeDatabase',
    () => {
      const opened = openExpoLikeDatabase(':memory:');
      setUpConnection(opened.db);
      return opened;
    },
  ],
];

function migrate(db: SyncDatabase, targetVersion?: number): void {
  const { database } = runMigrations(db, {
    clock,
    copyBeforeMigrating: { kind: 'none' },
    ...(targetVersion === undefined ? {} : { targetVersion }),
  });
  // Below the bundled version the runner returns no `MigratedDatabase`, by design.
  if (database === null && targetVersion === undefined) {
    throw new Error('the bundled migrations did not run to the end');
  }
}

function totalChanges(db: SyncDatabase): unknown {
  return db.all<{ readonly n: unknown }>(sql`SELECT total_changes() AS n`)[0]?.n;
}

describe.each(openers)('selectPurgedFilesToDelete on %s', (_name, open) => {
  let opened: Opened;
  let db: SyncDatabase;

  beforeEach(() => {
    opened = open();
    db = opened.db;
  });

  afterEach(() => {
    expect(opened.activeStatements()).toBe(0);
    opened.close();
  });

  /** The bundled schema, an active photo on `SHARED_PATH` and a trashed one on `TRASHED_PATH`. */
  function seed(): void {
    migrate(db);
    insertRow(db, 'property', propertyRow(PROPERTY));
    insertRow(db, 'photo', photoRow(SHARED_PHOTO, { propertyId: PROPERTY }, SHARED_PATH));
    insertRow(db, 'photo', photoRow(TRASHED_PHOTO, { propertyId: PROPERTY }, TRASHED_PATH));
    moveToTrash(db, 'photo', TRASHED_PHOTO, { marker: TRASHED_PHOTO });
  }

  it('frees the purged rows own paths, sorted, each once', () => {
    seed();
    const result = selectPurgedFilesToDelete(db, [OWN_PATH, OTHER_OWN_PATH, OWN_PATH], options);
    expect(result).toEqual({ deletable: [OTHER_OWN_PATH, OWN_PATH], kept: 0, heldBy: null });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.deletable)).toBe(true);
  });

  it('keeps a path an active or a trashed row still names', () => {
    seed();
    const result = selectPurgedFilesToDelete(db, [SHARED_PATH, OWN_PATH, TRASHED_PATH], options);
    expect(result).toEqual({ deletable: [OWN_PATH], kept: 2, heldBy: null });
  });

  it('never folds case: a case variant of a stored path breaks the rule and stays', () => {
    seed();
    const result = selectPurgedFilesToDelete(db, ['photo/Shared.jpg', OWN_PATH], options);
    expect(result).toEqual({ deletable: [OWN_PATH], kept: 1, heldBy: null });
  });

  it('keeps a candidate that breaks the path rule', () => {
    seed();
    const candidates = ['../home.db', 'photo/A.jpg', '', '/photo/a.jpg', 'photo/a b.jpg', OWN_PATH];
    const result = selectPurgedFilesToDelete(db, candidates, options);
    expect(result).toEqual({ deletable: [OWN_PATH], kept: 5, heldBy: null });
  });

  it('frees nothing for no candidates', () => {
    seed();
    expect(selectPurgedFilesToDelete(db, [], options)).toEqual({
      deletable: [],
      kept: 0,
      heldBy: null,
    });
  });

  it('frees nothing while a stored path breaks the path rule, and names no path', () => {
    seed();
    insertRow(
      db,
      'photo',
      photoRow('019b3a10-0000-7000-8000-000000000009', { propertyId: PROPERTY }, 'Photo/A.jpg'),
    );
    const result = selectPurgedFilesToDelete(db, [OWN_PATH, OTHER_OWN_PATH], options);
    expect(result).toEqual({ deletable: [], kept: 2, heldBy: 'invalid-path' });
    expect(JSON.stringify(result)).not.toContain('jpg');
  });

  it('frees nothing while a file path column of the reference is missing', () => {
    seed();
    db.run(sql`DROP TABLE document`);
    const result = selectPurgedFilesToDelete(db, [OWN_PATH], options);
    expect(result).toEqual({ deletable: [], kept: 1, heldBy: 'column-missing' });
  });

  it('frees nothing while the schema differs from the reference', () => {
    seed();
    db.run(sql`CREATE INDEX extra_photo_stage ON photo (stage)`);
    const result = selectPurgedFilesToDelete(db, [OWN_PATH, OWN_PATH], options);
    expect(result).toEqual({ deletable: [], kept: 1, heldBy: 'schema-check-failed' });
  });

  it('frees nothing on a database without migrations', () => {
    expect(selectPurgedFilesToDelete(db, [OWN_PATH], options)).toEqual({
      deletable: [],
      kept: 1,
      heldBy: 'schema-check-failed',
    });
  });

  it('frees nothing on a database at a version this app does not know', () => {
    seed();
    db.run(
      sql`INSERT INTO schema_migration (version, name, checksum, applied_at)
        VALUES (9999, 'future', 'ff', ${NOW})`,
    );
    expect(selectPurgedFilesToDelete(db, [OWN_PATH], options)).toEqual({
      deletable: [],
      kept: 1,
      heldBy: 'schema-check-failed',
    });
  });

  it('checks against the reference at the database own version', () => {
    migrate(db, 1);
    expect(selectPurgedFilesToDelete(db, [OWN_PATH], options)).toEqual({
      deletable: [OWN_PATH],
      kept: 0,
      heldBy: null,
    });
  });

  it('only reads: no row changes and no transaction stays open', () => {
    seed();
    const before = storedState(db);
    const changes = totalChanges(db);
    selectPurgedFilesToDelete(db, [OWN_PATH, SHARED_PATH], options);
    expect(totalChanges(db)).toBe(changes);
    expect(storedState(db)).toEqual(before);
    // `BEGIN` fails inside an open transaction.
    db.run(sql`BEGIN`);
    db.run(sql`ROLLBACK`);
  });
});

describe('missingReferenceColumns', () => {
  const photo: FilePathColumn = { table: 'photo', column: 'file_path' };
  const documentColumn: FilePathColumn = { table: 'document', column: 'file_path' };

  it('finds none when every reference column is found, ASCII case-insensitively', () => {
    const found = [
      { table: 'Photo', column: 'FILE_PATH' },
      { table: 'document', column: 'File_Path' },
    ];
    expect(missingReferenceColumns(found, [photo, documentColumn])).toBe(0);
  });

  it('counts the reference columns not found', () => {
    expect(missingReferenceColumns([photo], [photo, documentColumn])).toBe(1);
    expect(missingReferenceColumns([], [photo, documentColumn])).toBe(2);
  });

  it('does not match a column of another table', () => {
    expect(missingReferenceColumns([{ table: 'plan', column: 'file_path' }], [photo])).toBe(1);
  });

  it('folds only A-Z, as SQLite does', () => {
    // U+212A KELVIN SIGN lower-cases to `k` in JavaScript, never in SQLite.
    const kelvin = { table: 'photo', column: 'thumbnail_\u212Aey_file_path' };
    const key = { table: 'photo', column: 'thumbnail_key_file_path' };
    expect(missingReferenceColumns([kelvin], [key])).toBe(1);
  });
});
