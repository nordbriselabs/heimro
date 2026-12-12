import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readMigrationSources, renderBundle } from '../../scripts/bundle-migrations.mjs';
import { openInMemoryDatabase } from '../testing/in-memory-database';
import {
  applyOneStatementPerChunk,
  forbiddenStatements,
  readConnectionPragmas,
} from '../testing/migration-rules';
import { bundledMigrations } from './bundle.generated';

// The bundle on main, checked against the real drizzle/ folder (ADR-0011, point 4). The rules
// themselves are tested on synthetic SQL in src/testing/migration-rules.test.ts; the schema the
// migrations build is pinned in src/schema/schema.test.ts.

const drizzleDir = fileURLToPath(new URL('../../drizzle', import.meta.url));
const bundlePath = fileURLToPath(new URL('./bundle.generated.ts', import.meta.url));

describe('bundledMigrations', () => {
  it('equals the .sql files in drizzle/ (run pnpm --filter @nordbrise/home-core db:bundle)', () => {
    const sources = readMigrationSources(drizzleDir);

    expect(readFileSync(bundlePath, 'utf8')).toBe(renderBundle(sources));
    expect(bundledMigrations).toEqual(sources);
  });

  it('numbers versions 0, 1, 2 … without gaps or duplicates', () => {
    expect(bundledMigrations.map(({ version }) => version)).toEqual(
      bundledMigrations.map((_migration, index) => index),
    );
  });

  it('names each migration in lowercase letters, digits and underscores', () => {
    for (const { name } of bundledMigrations) expect(name).toMatch(/^[a-z0-9_]+$/);
  });

  it("stores the SHA-256 of each migration's SQL", () => {
    for (const { sql, checksum } of bundledMigrations) {
      expect(sql).not.toContain('\r');
      expect(checksum).toBe(createHash('sha256').update(sql, 'utf8').digest('hex'));
    }
  });

  it('contains no transaction control, VACUUM, ATTACH, DETACH, EXPLAIN or PRAGMA other than defer_foreign_keys', () => {
    for (const { version, name, sql } of bundledMigrations) {
      expect(
        forbiddenStatements(sql),
        `Migration ${version} (${name}) starts a statement the runner's transaction cannot ` +
          'hold (ADR-0011, point 4). Remove it; for a moment of foreign key violation use ' +
          'PRAGMA defer_foreign_keys = ON.',
      ).toEqual([]);
    }
  });

  it('runs one statement per chunk, in order, inside BEGIN IMMEDIATE like the runner, leaving the connection settings alone', () => {
    const db = openInMemoryDatabase();
    try {
      const settingsBefore = readConnectionPragmas(db.$client);
      db.$client.exec('BEGIN IMMEDIATE');
      for (const { sql } of bundledMigrations) applyOneStatementPerChunk(db.$client, sql);
      // No chunk ended the transaction, so the runner can still roll everything back.
      expect(db.$client.inTransaction).toBe(true);
      db.$client.exec('ROLLBACK');
      // A changed setting outlives the ROLLBACK; this catches what the static rule might miss.
      expect(
        readConnectionPragmas(db.$client),
        'A migration changed a connection setting (ADR-0011, point 4). Remove the statement.',
      ).toEqual(settingsBefore);
    } finally {
      db.$client.close();
    }
  });

  it('has no chunk that returns rows, which would stay active under the runner on expo-sqlite', () => {
    const db = openInMemoryDatabase();
    try {
      const rowReturningChunks = bundledMigrations.flatMap(({ version, name, sql }) =>
        applyOneStatementPerChunk(db.$client, sql).map(
          (index) => `migration ${version} (${name}), chunk ${index}`,
        ),
      );

      expect(
        rowReturningChunks,
        'A chunk returns rows (a SELECT, a reading PRAGMA or … RETURNING). The runner runs it ' +
          'with db.run, which leaves it active on expo-sqlite and then fails the COMMIT or the ' +
          'next VACUUM INTO (#127). Remove it or drop its RETURNING.',
      ).toEqual([]);
    } finally {
      db.$client.close();
    }
  });
});
