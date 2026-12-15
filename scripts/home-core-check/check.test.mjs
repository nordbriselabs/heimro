// @ts-check
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { runHomeCoreCheck } from './check.mjs';
import { changedFiles, git } from './git.mjs';

const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/**
 * Temporary repository whose `main` holds `files`; work continues on a feature branch.
 * @param {Record<string, string>} files
 */
function repo(files) {
  const cwd = mkdtempSync(join(tmpdir(), 'home-core-check-test-'));
  roots.push(cwd);
  git(cwd, ['init', '-q', '-b', 'main']);
  git(cwd, ['config', 'user.name', 'Founder']);
  git(cwd, ['config', 'user.email', 'founder@example.com']);
  git(cwd, ['config', 'commit.gpgsign', 'false']);
  const r = {
    cwd,
    /** @param {Record<string, string | null>} changes @param {string} message */
    commit(changes, message) {
      for (const [path, content] of Object.entries(changes)) {
        if (content === null) {
          git(cwd, ['rm', '-q', path]);
        } else {
          mkdirSync(dirname(join(cwd, path)), { recursive: true });
          writeFileSync(join(cwd, path), content);
          git(cwd, ['add', path]);
        }
      }
      git(cwd, ['commit', '-q', '--allow-empty', '-m', message]);
      return r;
    },
  };
  r.commit(files, 'chore: initial');
  git(cwd, ['checkout', '-q', '-b', 'feature']);
  return r;
}

/** @param {{ findings: import('./rules.mjs').Finding[] }} result */
const errors = (result) =>
  result.findings.filter((f) => f.level === 'error').map((f) => `${f.rule} ${f.file}`);

describe('runHomeCoreCheck', () => {
  it('passes a clean change', () => {
    const r = repo({ 'packages/home-core/src/a.ts': 'export const a = 1;\n' }).commit(
      {
        'packages/home-core/src/b.ts': "import { a } from './a';\nexport const b = a;\n",
        'packages/home-core/drizzle/0001_floor.sql': 'ALTER TABLE `room` ADD `floor_id` text;\n',
      },
      'feat(home-core): add b',
    );
    assert.deepEqual(runHomeCoreCheck({ cwd: r.cwd, base: 'main' }).findings, []);
  });

  it('finds changed or destructive migrations and forbidden imports', () => {
    const r = repo({
      'packages/home-core/src/a.ts': 'export const a = 1;\n',
      'packages/home-core/drizzle/0000_init.sql': 'CREATE TABLE room (id TEXT);\n',
    }).commit(
      {
        'packages/home-core/drizzle/0000_init.sql': 'CREATE TABLE rooms (id TEXT);\n',
        'packages/home-core/drizzle/0001_drop.sql': 'DROP TABLE rooms;\n',
        'packages/home-core/src/clock.ts': "import * as C from 'expo-crypto';\n",
      },
      'feat: everything wrong',
    );
    assert.deepEqual(errors(runHomeCoreCheck({ cwd: r.cwd, base: 'main' })).sort(), [
      'home-core-import packages/home-core/src/clock.ts',
      'migration-changed packages/home-core/drizzle/0000_init.sql',
      'migration-destructive packages/home-core/drizzle/0001_drop.sql',
    ]);
  });

  it("forbids Drizzle's Expo entry in home-core, tests included", () => {
    const r = repo({ 'packages/home-core/src/a.ts': 'export const a = 1;\n' }).commit(
      {
        'packages/home-core/src/db.ts': "export { drizzle } from 'drizzle-orm/expo-sqlite';\n",
        'packages/home-core/src/db.test.ts': "import 'drizzle-orm/expo-sqlite/migrator';\n",
      },
      'feat(home-core): open the database',
    );
    assert.deepEqual(errors(runHomeCoreCheck({ cwd: r.cwd, base: 'main' })).sort(), [
      'home-core-import packages/home-core/src/db.test.ts',
      'home-core-import packages/home-core/src/db.ts',
    ]);
  });

  it('forbids test code in home-core source, but not in tests', () => {
    const helper = 'packages/home-core/src/testing/in-memory-database.ts';
    const r = repo({
      [helper]: "import Database from 'better-sqlite3';\nimport 'drizzle-orm/better-sqlite3';\n",
    }).commit(
      {
        'packages/home-core/src/room.ts': "import Database from 'better-sqlite3';\n",
        'packages/home-core/src/seed.ts': "import { rooms } from './room.test';\n",
        'packages/home-core/src/index.ts': "export * from './testing/in-memory-database';\n",
        'packages/home-core/src/room.test.ts':
          "import { open } from './testing/in-memory-database';\n",
        'packages/home-core/src/testing/README.md': "Tests: `import from 'better-sqlite3'`.\n",
        'packages/home-core/src/migrate.ts':
          "// Unlike migrate() from 'drizzle-orm/expo-sqlite/migrator'\n" +
          "import { readMigrationFiles } from 'drizzle-orm/migrator';\n",
        'packages/home-core/src/migrate.test.ts':
          "/** Compares with `import('drizzle-orm/migrator')`. */\n" +
          "import { readMigrationFiles } from 'drizzle-orm/migrator';\n",
        'packages/home-core/src/files.ts': "import { readFileSync } from 'node:fs';\n",
        'packages/home-core/src/testing/node-database.ts':
          "import { DatabaseSync } from 'node:sqlite';\n",
        'packages/home-core/src/files.test.ts': "import { readFileSync } from 'node:fs';\n",
      },
      'feat(home-core): add rooms',
    );
    const result = runHomeCoreCheck({ cwd: r.cwd, base: 'main' });
    assert.deepEqual(errors(result).sort(), [
      'home-core-test-import packages/home-core/src/files.ts',
      'home-core-test-import packages/home-core/src/index.ts',
      'home-core-test-import packages/home-core/src/migrate.ts',
      'home-core-test-import packages/home-core/src/room.ts',
      'home-core-test-import packages/home-core/src/seed.ts',
    ]);
    const fixes = Object.fromEntries(
      result.findings.map((f) => [
        f.file,
        /Remove the export|own runner|database injected|move that into src\/testing\/|let the app inject/.exec(
          f.message,
        )?.[0],
      ]),
    );
    assert.deepEqual(fixes, {
      'packages/home-core/src/files.ts': 'let the app inject',
      'packages/home-core/src/index.ts': 'Remove the export',
      'packages/home-core/src/migrate.ts': 'own runner',
      'packages/home-core/src/room.ts': 'database injected',
      'packages/home-core/src/seed.ts': 'move that into src/testing/',
    });
  });
});

describe('runHomeCoreCheck on Drizzle metadata', () => {
  const meta = 'packages/home-core/drizzle/meta';
  /** @param {string[]} tags */
  const journal = (...tags) =>
    `${JSON.stringify(
      {
        version: '7',
        dialect: 'sqlite',
        entries: tags.map((tag, idx) => ({ idx, version: '6', when: idx, tag, breakpoints: true })),
      },
      null,
      2,
    )}\n`;
  /** @param {string} id */
  const snapshot = (id) =>
    `${JSON.stringify({ version: '6', dialect: 'sqlite', id, tables: {} })}\n`;
  const merged = {
    'packages/home-core/drizzle/0000_init.sql': 'CREATE TABLE `room` (`id` text);\n',
    [`${meta}/0000_snapshot.json`]: snapshot('a'),
    [`${meta}/_journal.json`]: journal('0000_init'),
  };

  it('accepts the first migration while drizzle/meta does not exist yet', () => {
    const r = repo({ 'README.md': '# x\n' }).commit(merged, 'feat(home-core): first table');
    assert.deepEqual(runHomeCoreCheck({ cwd: r.cwd, base: 'main' }).findings, []);
  });

  it('accepts a new migration with its snapshot and an appended journal entry', () => {
    const r = repo(merged).commit(
      {
        'packages/home-core/drizzle/0001_floor.sql': 'CREATE TABLE `floor` (`id` text);\n',
        [`${meta}/0001_snapshot.json`]: snapshot('b'),
        [`${meta}/_journal.json`]: journal('0000_init', '0001_floor'),
      },
      'feat(home-core): add floors',
    );
    assert.deepEqual(runHomeCoreCheck({ cwd: r.cwd, base: 'main' }).findings, []);
  });

  it('fails when a merged snapshot or journal entry changes', () => {
    const r = repo(merged).commit(
      {
        [`${meta}/0000_snapshot.json`]: snapshot('changed'),
        [`${meta}/_journal.json`]: journal('0000_rooms'),
      },
      'chore(home-core): regenerate',
    );
    assert.deepEqual(errors(runHomeCoreCheck({ cwd: r.cwd, base: 'main' })).sort(), [
      `drizzle-journal-changed ${meta}/_journal.json`,
      `drizzle-snapshot-changed ${meta}/0000_snapshot.json`,
    ]);
  });

  it('fails when a merged snapshot or the journal is deleted', () => {
    const r = repo(merged).commit(
      { [`${meta}/0000_snapshot.json`]: null, [`${meta}/_journal.json`]: null },
      'chore(home-core): drop meta',
    );
    assert.deepEqual(errors(runHomeCoreCheck({ cwd: r.cwd, base: 'main' })).sort(), [
      `drizzle-journal-changed ${meta}/_journal.json`,
      `drizzle-snapshot-changed ${meta}/0000_snapshot.json`,
    ]);
  });

  it('fails when a merged snapshot is renamed, naming its old path', () => {
    const r = repo(merged).commit(
      {
        [`${meta}/0000_snapshot.json`]: null,
        [`${meta}/0000_init_snapshot.json`]: merged[`${meta}/0000_snapshot.json`],
      },
      'chore(home-core): rename snapshot',
    );
    const renamed = changedFiles(r.cwd, 'main').find((c) => c.status === 'R');
    assert.equal(renamed?.oldPath, `${meta}/0000_snapshot.json`, 'git sees a rename');
    assert.deepEqual(errors(runHomeCoreCheck({ cwd: r.cwd, base: 'main' })), [
      `drizzle-snapshot-changed ${meta}/0000_snapshot.json`,
    ]);
  });
});

describe('runHomeCoreCheck without a base', () => {
  it('runs only the import checks on the whole tree', () => {
    const r = repo({ 'packages/home-core/src/clock.ts': "import * as C from 'expo-crypto';\n" });
    const result = runHomeCoreCheck({ cwd: r.cwd });
    assert.equal(result.base, null);
    assert.deepEqual(errors(result), ['home-core-import packages/home-core/src/clock.ts']);
  });
});
