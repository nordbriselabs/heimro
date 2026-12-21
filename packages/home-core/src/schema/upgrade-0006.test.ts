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

// Migration 0006 (`photo_alignment_json_format`) is permanent once merged (ADR-0011). It holds only
// comments: it raises the schema version for the alignment JSON format of ADR-0043 (§8, rule (b)
// of `packages/home-core/CLAUDE.md`) and changes no table and no row. Upgrading a filled version-5
// database must keep every row, value, storage type and schema object – the `photo_alignment`
// rows of the seed included, whose text it never reads or rewrites. The seed goes through raw SQL
// (`fillVersionThree` needs no column of 0004 or later), and every run pins its `targetVersion`.
// Synthetic data only.

const NOW = Date.parse('2026-12-21T16:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };

let directory: string;
let db: TestDatabase;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-upgrade-0006-'));
  db = openFileDatabase(join(directory, 'home.db'));
  runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' }, targetVersion: 5 });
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

const toVersionSix = () =>
  ({ clock, copyBeforeMigrating: vacuumInto(), targetVersion: 6 }) as const;

function versionFiveContents(client: Database.Database = db.$client) {
  return contentsOf(client, VERSION_3_TABLES, 5);
}

describe('migration 0006 on a filled version-5 database', () => {
  it('holds no statement, only comments', () => {
    const migration = bundledMigrations.find(({ version }) => version === 6);

    expect(migration?.name).toBe('photo_alignment_json_format');
    expect(splitStatements(migration?.sql ?? 'missing')).toEqual([]);
  });

  it('raises the schema version to 6 and keeps every row, storage type and schema object', () => {
    const before = versionFiveContents();
    expect(before.rows['photo_alignment']).toHaveLength(2);

    const run = runMigrations(db, toVersionSix());

    expect(run).toMatchObject({ fromVersion: 5, toVersion: 6, appliedVersions: [6] });
    expect(versionFiveContents()).toEqual(before);
    expect(db.$client.prepare('SELECT * FROM schema_migration WHERE version = 6').all()).toEqual([
      {
        version: 6,
        name: 'photo_alignment_json_format',
        checksum: bundledMigrations[6]?.checksum,
        applied_at: NOW,
      },
    ]);
    expect(db.all(sql`PRAGMA integrity_check`)).toEqual([{ integrity_check: 'ok' }]);
  });
});
