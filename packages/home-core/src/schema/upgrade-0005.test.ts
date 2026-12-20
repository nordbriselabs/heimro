import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bundledMigrations } from '../migrations/bundle.generated';
import { runMigrations } from '../migrations/runner';
import type { CopyBeforeMigrating } from '../migrations/snapshot';
import { splitStatements } from '../migrations/statements';
import type { Clock } from '../sync';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { nodeSnapshotFiles } from '../testing/node-snapshot-files';
import { contentsOf, fillVersionThree, VERSION_3_TABLES } from '../testing/upgrade-fixtures';

// Migration 0005 (`drawing_json_format`) is permanent once merged (ADR-0011). It holds only
// comments: it raises the schema version for the drawing JSON format of ADR-0041 (§7, rule (b) of
// `packages/home-core/CLAUDE.md`) and changes no table and no row. Upgrading a filled version-4
// database must keep every row, value, storage type and schema object. The seed goes through raw
// SQL (`fillVersionThree` needs no column of 0004), and every run pins its `targetVersion`.
// Synthetic data only.

const NOW = Date.parse('2026-12-20T10:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };

let directory: string;
let db: TestDatabase;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-upgrade-0005-'));
  db = openFileDatabase(join(directory, 'home.db'));
  runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' }, targetVersion: 4 });
  fillVersionThree(db.$client);
});

afterEach(() => {
  db.$client.close();
  rmSync(directory, { recursive: true, force: true });
});

/** The copy before migrating, as the app takes it of the live database. */
function vacuumInto(): CopyBeforeMigrating {
  return {
    kind: 'vacuum-into',
    files: nodeSnapshotFiles,
    pathFor: ({ fromVersion, toVersion }) =>
      join(directory, `pre-migration-${fromVersion}-${toVersion}.db`),
  };
}

const toVersionFive = () =>
  ({ clock, copyBeforeMigrating: vacuumInto(), targetVersion: 5 }) as const;

function versionFourContents(client: Database.Database = db.$client) {
  return contentsOf(client, VERSION_3_TABLES, 4);
}

describe('migration 0005 on a filled version-4 database', () => {
  it('holds no statement, only comments', () => {
    const migration = bundledMigrations.find(({ version }) => version === 5);

    expect(migration?.name).toBe('drawing_json_format');
    expect(splitStatements(migration?.sql ?? 'missing')).toEqual([]);
  });

  it('raises the schema version to 5 and keeps every row, storage type and schema object', () => {
    const before = versionFourContents();

    const run = runMigrations(db, toVersionFive());

    expect(run).toMatchObject({ fromVersion: 4, toVersion: 5, appliedVersions: [5] });
    expect(versionFourContents()).toEqual(before);
    expect(db.$client.prepare('SELECT * FROM schema_migration WHERE version = 5').all()).toEqual([
      {
        version: 5,
        name: 'drawing_json_format',
        checksum: bundledMigrations[5]?.checksum,
        applied_at: NOW,
      },
    ]);
    expect(db.all(sql`PRAGMA integrity_check`)).toEqual([{ integrity_check: 'ok' }]);
  });
});
