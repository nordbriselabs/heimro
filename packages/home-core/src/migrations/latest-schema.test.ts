import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import { openExpoLikeDatabase, type ExpoLikeDatabase } from '../testing/expo-like-database';
import { databaseErrorOf } from '../testing/repository-test-kit';
import { bundledMigrations } from './bundle.generated';
import { isAtLatestSchema, runMigrations } from './runner';

const clock = { now: () => new Date(1_795_107_600_000) };
const LATEST = bundledMigrations.length - 1;

describe('isAtLatestSchema', () => {
  let opened: ExpoLikeDatabase;

  const migrate = (targetVersion = LATEST): void =>
    void runMigrations(opened.db, { clock, copyBeforeMigrating: { kind: 'none' }, targetVersion });
  const schema = (): unknown[] => opened.db.all('SELECT name FROM sqlite_schema ORDER BY name');

  beforeEach(() => {
    opened = openExpoLikeDatabase(':memory:');
    setUpConnection(opened.db);
  });

  afterEach(() => opened.close());

  it('is true once every bundled migration ran, and leaves no statement active', () => {
    migrate();

    expect(isAtLatestSchema(opened.db)).toBe(true);
    expect(opened.activeStatements()).toBe(0);
  });

  it.each([
    ['at an older version', () => migrate(LATEST - 1)],
    ['that is empty', () => undefined],
  ])('is false for a database %s, and migrates nothing', (_label, arrange) => {
    arrange();
    const before = schema();

    expect(isAtLatestSchema(opened.db)).toBe(false);
    expect(schema()).toEqual(before);
  });

  it('refuses a database of a later app and another history, as runMigrations does', () => {
    migrate();
    opened.db.run(
      `INSERT INTO schema_migration VALUES (${LATEST + 1}, 'synthetic_later', 'synthetic', 1)`,
    );
    expect(databaseErrorOf(() => isAtLatestSchema(opened.db)).detail.code).toBe(
      'database-newer-than-app',
    );

    opened.db.run(`DELETE FROM schema_migration WHERE version = ${LATEST + 1}`);
    opened.db.run("UPDATE schema_migration SET checksum = 'synthetic' WHERE version = 0");
    expect(databaseErrorOf(() => isAtLatestSchema(opened.db)).detail.code).toBe(
      'migration-history-mismatch',
    );
  });
});
