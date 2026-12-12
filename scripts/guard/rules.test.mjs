// @ts-check
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addedLinesByFile,
  checkAddedLines,
  checkChanges,
  checkCoreImports,
  checkDrizzleJournal,
  checkMigrationStatements,
  checkSymlinks,
  coveredStems,
  destructiveStatements,
  DRIZZLE_JOURNAL,
  error,
  forbiddenCoreImports,
  isForbiddenFile,
  maskComments,
  testOnlyCoreImports,
} from './rules.mjs';

/** @param {Record<string, string[]>} files */
const added = (files) =>
  new Map(
    Object.entries(files).map(([file, lines]) => [
      file,
      lines.map((text, i) => ({ line: i + 1, text })),
    ]),
  );

/** @param {import('./rules.mjs').Finding[]} findings */
const rules = (findings) => findings.map((f) => f.rule);

describe('addedLinesByFile', () => {
  it('collects added lines with their line numbers per file', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 111..222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -3,0 +4,2 @@ export const x = 1;',
      '+const y = 2;',
      '+const z = 3;',
      'diff --git a/old.ts b/old.ts',
      'deleted file mode 100644',
      '--- a/old.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-gone',
      'diff --git a/new.md b/new.md',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/new.md',
      '@@ -0,0 +1 @@',
      '+++ starts like a header',
    ].join('\n');
    const result = addedLinesByFile(diff);
    assert.deepEqual(result.get('src/a.ts'), [
      { line: 4, text: 'const y = 2;' },
      { line: 5, text: 'const z = 3;' },
    ]);
    assert.equal(result.has('old.ts'), false);
    assert.deepEqual(result.get('new.md'), [{ line: 1, text: '++ starts like a header' }]);
  });
});

describe('checkAddedLines', () => {
  it('flags skipped and focused tests in test files', () => {
    const findings = checkAddedLines(
      added({
        'packages/home-core/src/a.test.ts': ["it.skip('x', () => {});", "describe.only('y', f);"],
        'apps/heimro/__tests__/b.tsx': ["xit('z', f);"],
      }),
    );
    assert.deepEqual(rules(findings), ['test-weakening', 'test-weakening', 'test-weakening']);
  });

  it('ignores skip-like calls outside test files', () => {
    assert.deepEqual(checkAddedLines(added({ 'src/parser.ts': ['reader.skip(3);'] })), []);
  });

  it('flags suppressed type and lint checks in code', () => {
    const findings = checkAddedLines(
      added({
        'src/a.ts': ['// @ts-ignore', '// @ts-expect-error', '/* eslint-disable */'],
        'src/b.js': ['// @ts-nocheck'],
      }),
    );
    assert.equal(findings.length, 4);
    assert.ok(findings.every((f) => f.rule === 'suppression'));
  });

  it('ignores suppression text in docs and in the guard itself', () => {
    const findings = checkAddedLines(
      added({ 'CLAUDE.md': ['no `@ts-ignore`'], 'scripts/guard/rules.mjs': ['/@ts-ignore/'] }),
    );
    assert.deepEqual(findings, []);
  });

  it('flags secrets in any file, with the line number', () => {
    const awsKey = 'AKIA' + 'ABCDEFGHIJKLMNOP';
    const privateKey = '-----BEGIN ' + 'RSA PRIVATE KEY-----';
    const findings = checkAddedLines(
      added({ 'app.json': ['{', `"key": "${awsKey}"`], 'notes.md': [privateKey] }),
    );
    assert.deepEqual(
      findings.map((f) => [f.rule, f.file, f.line]),
      [
        ['secret', 'app.json', 2],
        ['secret', 'notes.md', 1],
      ],
    );
  });
});

describe('checkChanges', () => {
  it('allows new migrations and forbids changing existing ones', () => {
    const findings = checkChanges([
      { status: 'A', path: 'packages/home-core/drizzle/0002_new.sql' },
      { status: 'M', path: 'packages/home-core/drizzle/0000_init.sql' },
      { status: 'D', path: 'packages/home-core/drizzle/0001_rooms.sql' },
      {
        status: 'R',
        oldPath: 'packages/home-core/drizzle/0001_walls.sql',
        path: 'packages/home-core/drizzle/0001_walls2.sql',
      },
    ]);
    assert.deepEqual(
      findings.map((f) => f.file),
      [
        'packages/home-core/drizzle/0000_init.sql',
        'packages/home-core/drizzle/0001_rooms.sql',
        'packages/home-core/drizzle/0001_walls.sql',
      ],
    );
  });

  it('forbids deleting a test while its code stays', () => {
    const findings = checkChanges([{ status: 'D', path: 'packages/home-core/src/sync.test.ts' }]);
    assert.deepEqual(rules(findings), ['test-deleted']);
  });

  it('allows deleting a test together with its code', () => {
    const findings = checkChanges([
      { status: 'D', path: 'packages/home-core/src/sync.test.ts' },
      { status: 'D', path: 'packages/home-core/src/sync.ts' },
      { status: 'D', path: 'apps/heimro/features/__tests__/List.test.tsx' },
      { status: 'D', path: 'apps/heimro/features/List.tsx' },
    ]);
    assert.deepEqual(findings, []);
  });

  it('allows renaming a test', () => {
    const findings = checkChanges([
      { status: 'R', oldPath: 'src/a.test.ts', path: 'src/b.test.ts' },
    ]);
    assert.deepEqual(findings, []);
  });

  it('allows new Drizzle snapshots and forbids changing merged ones', () => {
    const meta = 'packages/home-core/drizzle/meta';
    const findings = checkChanges([
      { status: 'A', path: `${meta}/0003_snapshot.json` },
      { status: 'M', path: `${meta}/0000_snapshot.json` },
      { status: 'D', path: `${meta}/0001_snapshot.json` },
      { status: 'R', oldPath: `${meta}/0002_snapshot.json`, path: `${meta}/0002_floor.json` },
      { status: 'M', path: DRIZZLE_JOURNAL },
      { status: 'M', path: 'apps/heimro/drizzle/meta/0000_snapshot.json' },
    ]);
    assert.deepEqual(
      findings.map((f) => [f.rule, f.file]),
      [
        ['drizzle-snapshot-changed', `${meta}/0000_snapshot.json`],
        ['drizzle-snapshot-changed', `${meta}/0001_snapshot.json`],
        ['drizzle-snapshot-changed', `${meta}/0002_snapshot.json`],
      ],
    );
    assert.match(findings[0].message, /drizzle-kit diffs the next migration against them/);
    assert.match(findings[0].message, /take main's drizzle\/meta\/, delete your unmerged \.sql/);
    assert.match(
      findings[0].message,
      /run pnpm --filter @nordbrise\/home-core db:generate --name <name> again\.$/,
    );
  });
});

/**
 * A drizzle-kit journal with one entry per tag, in the format drizzle-kit writes.
 * @param {(string | object)[]} entries tags, or entries as they are
 */
const journal = (...entries) =>
  JSON.stringify({
    version: '7',
    dialect: 'sqlite',
    entries: entries.map((entry, idx) =>
      typeof entry === 'string'
        ? { idx, version: '6', when: 1763856000000 + idx, tag: entry, breakpoints: true }
        : entry,
    ),
  });

describe('checkSymlinks', () => {
  /**
   * @param {string} status
   * @param {string} path
   * @param {string} oldMode
   * @param {string} newMode
   */
  const entry = (status, path, oldMode, newMode) => ({ status, path, oldMode, newMode });

  it('rejects a new symbolic link and a file that becomes one, anywhere', () => {
    const findings = checkSymlinks([
      entry('A', '.claude', '000000', '120000'),
      entry('A', 'apps/heimro/notes.md', '000000', '120000'),
      entry('T', 'docs/specs/x.md', '100644', '120000'),
    ]);
    assert.deepEqual(
      findings.map((f) => `${f.level} ${f.rule} ${f.file}`),
      [
        'error symlink-added .claude',
        'error symlink-added apps/heimro/notes.md',
        'error symlink-added docs/specs/x.md',
      ],
    );
    assert.match(findings[0].message, /\.claude is a new symbolic link\. .*Commit the file/);
  });

  it('lets ordinary files and links that already exist through', () => {
    assert.deepEqual(
      checkSymlinks([
        entry('A', 'a.ts', '000000', '100644'),
        entry('M', 'run.sh', '100644', '100755'),
        entry('M', 'old-link', '120000', '120000'),
        entry('D', 'gone-link', '120000', '000000'),
        entry('T', 'was-link', '120000', '100644'),
      ]),
      [],
    );
  });
});

describe('checkDrizzleJournal', () => {
  const merged = journal('0000_init', '0001_floor');

  it('allows appended entries and an unchanged journal', () => {
    assert.deepEqual(checkDrizzleJournal(merged, journal('0000_init', '0001_floor', '0002_x')), []);
    assert.deepEqual(checkDrizzleJournal(merged, merged), []);
  });

  it('has nothing to protect while the base has no journal', () => {
    assert.deepEqual(checkDrizzleJournal(null, journal('0000_init')), []);
    assert.deepEqual(checkDrizzleJournal(null, null), []);
  });

  it('forbids changing, replacing or dropping a merged entry', () => {
    const changed = checkDrizzleJournal(merged, journal('0000_init', '0001_rooms', '0002_floor'));
    assert.deepEqual(
      changed.map((f) => [f.level, f.rule, f.file]),
      [['error', 'drizzle-journal-changed', DRIZZLE_JOURNAL]],
    );
    assert.match(changed[0].message, /^Merged journal entry 1 \("0001_floor"\) was changed\./);
    assert.match(
      changed[0].message,
      /run pnpm --filter @nordbrise\/home-core db:generate --name <name> again\.$/,
    );

    const dropped = checkDrizzleJournal(merged, journal('0000_init'));
    assert.equal(dropped.length, 1);
    assert.match(dropped[0].message, /^Merged journal entry 1 \("0001_floor"\) is missing\./);
  });

  it('forbids reordering merged entries, even if every entry is still there', () => {
    const findings = checkDrizzleJournal(merged, journal('0001_floor', '0000_init'));
    assert.equal(findings.length, 2);
    assert.match(findings[0].message, /^Merged journal entry 0 \("0000_init"\) was changed\./);
    assert.match(findings[1].message, /^Merged journal entry 1 \("0001_floor"\) was changed\./);
  });

  it('compares every field of an entry and names entries without a tag by position', () => {
    const entry = { idx: 0, when: 1763856000000 };
    const findings = checkDrizzleJournal(journal(entry), journal({ ...entry, when: 1 }));
    assert.equal(findings.length, 1);
    assert.match(findings[0].message, /^Merged journal entry 0 was changed\./);
  });

  it('forbids deleting the journal or breaking its format', () => {
    for (const after of [null, '{ "entries": [', '{ "version": "7" }', 'null']) {
      const findings = checkDrizzleJournal(merged, after);
      assert.deepEqual(
        findings.map((f) => [f.level, f.rule]),
        [['error', 'drizzle-journal-changed']],
        String(after),
      );
    }
    assert.match(checkDrizzleJournal(merged, null)[0].message, /deleted or moved/);
  });

  it('only warns when the journal at the base is already broken', () => {
    const findings = checkDrizzleJournal('not json', journal('0000_init'));
    assert.deepEqual(
      findings.map((f) => [f.level, f.rule]),
      [['warning', 'drizzle-journal-changed']],
    );
  });
});

describe('destructiveStatements', () => {
  it('finds each destructive statement with the line it starts on', () => {
    const sql = [
      'CREATE TABLE `device` (`id` text PRIMARY KEY NOT NULL, `name` text NOT NULL);',
      '--> statement-breakpoint',
      'DROP TABLE `wall`;',
      '--> statement-breakpoint',
      'ALTER TABLE `room`',
      '  DROP COLUMN `area`;',
      'ALTER TABLE `room` RENAME COLUMN `name` TO `title`;',
      'ALTER TABLE room RENAME TO rooms;',
      'DELETE FROM `change_log`;',
      'ALTER TABLE `room` ADD `floor_id` text NOT NULL;',
    ].join('\n');
    assert.deepEqual(destructiveStatements(sql), [
      { line: 3, kind: 'DROP TABLE' },
      { line: 5, kind: 'DROP COLUMN' },
      { line: 7, kind: 'RENAME' },
      { line: 8, kind: 'RENAME' },
      { line: 9, kind: 'DELETE without WHERE' },
      { line: 10, kind: 'NOT NULL without DEFAULT' },
    ]);
  });

  it('covers the SQLite spellings without COLUMN, in any letter case', () => {
    const sql = [
      'alter table room drop area;',
      'drop table if exists wall;',
      'Alter Table "room" Rename "a" To "b";',
      'alter table [room] add column x integer not null;',
      'delete from room',
    ].join('\n');
    assert.deepEqual(
      destructiveStatements(sql).map((s) => s.kind),
      ['DROP COLUMN', 'DROP TABLE', 'RENAME', 'NOT NULL without DEFAULT', 'DELETE without WHERE'],
    );
  });

  it('allows additive statements and bounded deletes', () => {
    const sql = [
      'CREATE TABLE `floor` (`id` text PRIMARY KEY NOT NULL,',
      '  `property_id` text NOT NULL REFERENCES `property`(`id`) ON DELETE CASCADE);',
      'CREATE INDEX `floor_property_idx` ON `floor` (`property_id`);',
      'DROP INDEX `room_name_idx`;',
      'ALTER TABLE `room` ADD `floor_id` text REFERENCES `floor`(`id`);',
      "ALTER TABLE `room` ADD COLUMN `kind` text DEFAULT 'room' NOT NULL;",
      "UPDATE `room` SET `kind` = 'room' WHERE `kind` IS NULL;",
      'DELETE FROM `change_log`',
      '  WHERE `synced_at` IS NOT NULL;',
    ].join('\n');
    assert.deepEqual(destructiveStatements(sql), []);
  });

  it('ignores keywords in comments, strings and quoted identifiers', () => {
    const sql = [
      '-- DROP TABLE room;',
      '/* ALTER TABLE room',
      '   RENAME TO rooms; */',
      "INSERT INTO `note` (`text`) VALUES ('DROP TABLE room; it''s fine');",
      'CREATE TABLE "drop table" (`delete from` text, [rename] text, "a""drop table" text);',
      'ALTER TABLE `room` ADD `drop_reason` text;',
      '-- DELETE FROM room',
    ].join('\n');
    assert.deepEqual(destructiveStatements(sql), []);
    assert.deepEqual(destructiveStatements('/* note */ DROP TABLE x; /* DROP TABLE y'), [
      { line: 1, kind: 'DROP TABLE' },
    ]);
    assert.deepEqual(destructiveStatements("INSERT INTO t VALUES ('a; DROP TABLE y"), []);
  });

  it('flags a DELETE without its own WHERE inside a trigger or after a CTE', () => {
    const sql = [
      'CREATE TRIGGER `room_cache` AFTER UPDATE ON `room` BEGIN',
      '  DELETE FROM `cache`;',
      'END;',
      'WITH old AS (SELECT id FROM room WHERE deleted_at IS NOT NULL) DELETE FROM room;',
    ].join('\n');
    assert.deepEqual(destructiveStatements(sql), [
      { line: 2, kind: 'DELETE without WHERE' },
      { line: 4, kind: 'DELETE without WHERE' },
    ]);
  });
});

describe('checkMigrationStatements', () => {
  it('checks new and changed migrations in home-core only', () => {
    const findings = checkMigrationStatements(
      [
        { status: 'A', path: 'packages/home-core/drizzle/0002_new.sql' },
        { status: 'M', path: 'packages/home-core/drizzle/0000_init.sql' },
        {
          status: 'R',
          oldPath: 'packages/home-core/drizzle/0001_walls.sql',
          path: 'packages/home-core/drizzle/0001_walls2.sql',
        },
        { status: 'D', path: 'packages/home-core/drizzle/0001_rooms.sql' },
        { status: 'A', path: 'apps/heimro/scripts/reset.sql' },
        { status: 'A', path: 'packages/home-core/src/schema.ts' },
        { status: 'A', path: 'packages/home-core/drizzle/0003_gone.sql' },
      ],
      (path) => (path.endsWith('0003_gone.sql') ? null : 'SELECT 1;\nDROP TABLE `wall`;\n'),
    );
    assert.deepEqual(
      findings.map((f) => [f.rule, f.file, f.line]),
      [
        ['migration-destructive', 'packages/home-core/drizzle/0002_new.sql', 2],
        ['migration-destructive', 'packages/home-core/drizzle/0000_init.sql', 2],
        ['migration-destructive', 'packages/home-core/drizzle/0001_walls2.sql', 2],
      ],
    );
  });

  it('explains what is lost and the safe way instead', () => {
    const [dropped, notNull] = checkMigrationStatements(
      [{ status: 'A', path: 'packages/home-core/drizzle/0002_new.sql' }],
      () => 'DROP TABLE wall;\nALTER TABLE room ADD x text NOT NULL;\n',
    );
    assert.match(dropped.message, /^DROP TABLE deletes the table and its data on every device/);
    assert.match(dropped.message, /expand → migrate → contract/);
    assert.match(notNull.message, /Make the column nullable or give it a DEFAULT\.$/);
  });
});

describe('coveredStems', () => {
  it('maps test files to the files they cover', () => {
    assert.deepEqual(coveredStems('src/a.test.ts'), ['src/a']);
    assert.deepEqual(coveredStems('src/__tests__/a.spec.tsx'), ['src/__tests__/a', 'src/a']);
  });
});

describe('isForbiddenFile', () => {
  it('matches secrets, keys and env files but not .env.example', () => {
    for (const path of [
      '.env',
      'apps/heimro/.env.local',
      'AuthKey_ABC.p8',
      'certs/dist.p12',
      'release.keystore',
      'google-services.json',
      'ios/GoogleService-Info.plist',
    ]) {
      assert.equal(isForbiddenFile(path), true, path);
    }
    for (const path of ['.env.example', 'apps/heimro/.env.example', 'environment.ts', 'keys.ts']) {
      assert.equal(isForbiddenFile(path), false, path);
    }
  });
});

/** @param {string} text */
const trimmedLines = (text) => text.split('\n').map((line) => line.trimEnd());

describe('maskComments', () => {
  it('blanks line and block comments and keeps every offset and line break', () => {
    const source = [
      "import a from 'a'; // from 'b'",
      "/** see `import('c')`",
      ' */ export const d = 1; /* e */',
      '// last line, no line break',
    ].join('\n');
    const masked = maskComments(source);
    assert.equal(masked.length, source.length);
    assert.equal(masked.indexOf('export'), source.indexOf('export'));
    assert.deepEqual(trimmedLines(masked), [
      "import a from 'a';",
      '',
      '    export const d = 1;',
      '',
    ]);
  });

  it('keeps strings, template literals and regular expressions that contain // or /*', () => {
    const source = [
      'const url = \'https://example.com/a\'; const glob = "src/**/*.ts";',
      "const escaped = 'it\\'s // no comment';",
      'const link = `//${host}/*${path}*/` + `\\`//`;',
      'const nested = `${flag ? `//a` : "/*"} ${ { b: "}" }.b }//c`;',
      'const slashes = /\\/\\/|\\/\\*/g; const leading = /^\\/*/; const inClass = /[/*]/;',
      'if (ok) return /\\/\\//.test(path);',
      'const typed = typeof /x/;',
    ].join('\n');
    assert.equal(maskComments(source), source);
  });

  it('tells a division from a regular expression, so a comment after it is still blanked', () => {
    const source = [
      'const half = total / 2; // half',
      'const rate = (a + b) / count /* per item */;',
      'const xreturn = 1; const y = xreturn / 2; // not the keyword',
    ].join('\n');
    assert.deepEqual(trimmedLines(maskComments(source)), [
      'const half = total / 2;',
      `const rate = (a + b) / count ${' '.repeat('/* per item */'.length)};`,
      'const xreturn = 1; const y = xreturn / 2;',
    ]);
  });

  it('ends unterminated strings and regular expressions at the line break, as JavaScript does', () => {
    assert.deepEqual(trimmedLines(maskComments("const s = 'open\n// c\nconst r = /open\n// d")), [
      "const s = 'open",
      '',
      'const r = /open',
      '',
    ]);
    assert.equal(maskComments('/^x/.test(s) // c'), '/^x/.test(s)     ');
    assert.equal(maskComments('a /* open'), 'a        ');
    for (const open of ["const s = 'open", 'const r = /open', 'const t = `open // text\\']) {
      assert.equal(maskComments(open), open);
    }
  });
});

describe('forbiddenCoreImports', () => {
  it('ignores module names in comments, but not imports next to them', () => {
    const source = [
      "// Unlike migrate() from 'drizzle-orm/expo-sqlite/migrator', see ADR-0011.",
      "/** The app passes the database; `import('react-native')` never runs here. */",
      "/* setup */ import { View } from 'react-native'; // view",
      "import 'expo-crypto'; /* 'expo-file-system'",
      "   'react' */ export * from '@expo/vector-icons';",
      "const url = 'https://expo.dev/a'; const s = require('expo-sqlite');",
    ].join('\n');
    assert.deepEqual(forbiddenCoreImports(source), [
      'react-native',
      'expo-crypto',
      '@expo/vector-icons',
      'expo-sqlite',
    ]);
  });

  it('finds React Native, Expo and UI imports in every import form', () => {
    const source = [
      "import { View } from 'react-native';",
      "import * as Crypto from 'expo-crypto';",
      "import 'react-native-get-random-values';",
      "export { x } from '@expo/vector-icons';",
      "const s = require('@shopify/react-native-skia');",
      "const r = await import('react');",
    ].join('\n');
    assert.deepEqual(forbiddenCoreImports(source), [
      'react-native',
      'expo-crypto',
      'react-native-get-random-values',
      '@expo/vector-icons',
      '@shopify/react-native-skia',
      'react',
    ]);
  });

  it('allows plain TypeScript dependencies and mentions in comments', () => {
    const source = [
      "import { sqliteTable } from 'drizzle-orm/sqlite-core';",
      "import { createEntity } from './sync';",
      "// expo-crypto's randomUUID returns v4",
      "import type { Reactive } from 'reactive-thing';",
    ].join('\n');
    assert.deepEqual(forbiddenCoreImports(source), []);
  });

  it("finds Drizzle's Expo entries in every import form", () => {
    const source = [
      "import { drizzle } from 'drizzle-orm/expo-sqlite';",
      "export { useLiveQuery } from 'drizzle-orm/expo-sqlite';",
      "import 'drizzle-orm/expo';",
      "const { migrate } = require('drizzle-orm/expo-sqlite/migrator');",
      "const m = await import('drizzle-orm/expo-sqlite/migrator');",
      'const e = require(`drizzle-orm/expo-sqlite`);',
    ].join('\n');
    assert.deepEqual(forbiddenCoreImports(source), [
      'drizzle-orm/expo-sqlite',
      'drizzle-orm/expo-sqlite',
      'drizzle-orm/expo',
      'drizzle-orm/expo-sqlite/migrator',
      'drizzle-orm/expo-sqlite/migrator',
      'drizzle-orm/expo-sqlite',
    ]);
  });

  it('allows the rest of Drizzle', () => {
    const source = [
      "import { sql } from 'drizzle-orm';",
      "import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';",
      "import { drizzle } from 'drizzle-orm/better-sqlite3';",
    ].join('\n');
    assert.deepEqual(forbiddenCoreImports(source), []);
  });
});

describe('testOnlyCoreImports', () => {
  const testOnly = [
    "import Database from 'better-sqlite3';",
    "import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';",
    "export { migrate } from 'drizzle-orm/better-sqlite3/migrator';",
    "const driver = require('better-sqlite3');",
    "import initSqlJs from 'sql.js';",
    "import { drizzle } from 'drizzle-orm/sql-js';",
    "const helper = await import('../testing/in-memory-database');",
    "import { openInMemoryDatabase } from '../testing';",
    "import '../../src/testing/index.js';",
    'const wasm = require(`sql.js/dist/sql-wasm.js`);',
    'const lazy = await import(`../testing`);',
    "import { rooms } from './room.test';",
    "import { floors } from '../floor.spec.js';",
    "import { seed } from './__tests__/seed';",
    "import '../__tests__';",
    "import { readMigrationFiles } from 'drizzle-orm/migrator';",
    "const migrator = require('drizzle-orm/migrator');",
    "import { DatabaseSync } from 'node:sqlite';",
    "import type { Stats } from 'node:fs';",
    "export { createHash } from 'node:crypto';",
    "const fs = require('node:fs/promises');",
    "const path = await import('node:path');",
    'const os = require(`node:os`);',
  ].join('\n');

  it("finds test code, node: built-ins and Drizzle's migrator in source code, in every import form", () => {
    assert.deepEqual(testOnlyCoreImports('packages/home-core/src/schema/room.ts', testOnly), [
      'better-sqlite3',
      'drizzle-orm/better-sqlite3',
      'drizzle-orm/better-sqlite3/migrator',
      'better-sqlite3',
      'sql.js',
      'drizzle-orm/sql-js',
      '../testing/in-memory-database',
      '../testing',
      '../../src/testing/index.js',
      'sql.js/dist/sql-wasm.js',
      '../testing',
      './room.test',
      '../floor.spec.js',
      './__tests__/seed',
      '../__tests__',
      'drizzle-orm/migrator',
      'drizzle-orm/migrator',
      'node:sqlite',
      'node:fs',
      'node:crypto',
      'node:fs/promises',
      'node:path',
      'node:os',
    ]);
    assert.deepEqual(
      testOnlyCoreImports('packages/home-core/src/index.ts', "export * from './testing';"),
      ['./testing'],
    );
  });

  it('ignores test modules named in comments, but not imports next to them', () => {
    const source = [
      "/** Tests call `import('../testing')`. */",
      "// open it with require('better-sqlite3') in tests",
      "/* in memory */ import { open } from '../testing'; // helper",
      "// don't import this from source code",
      "import { rooms } from './room.test';",
      "const glob = 'src/*.ts'; const driver = require('better-sqlite3'); /* driver */",
      "const leading = /^\\/*/; const lazy = await import('sql.js');",
      "/* a */ import('drizzle-orm/migrator'); /* b */",
      "// tests read files with import { readFileSync } from 'node:fs'",
      "/** over `node:fs` in tests */ import { hash } from 'node:crypto';",
    ].join('\n');
    assert.deepEqual(testOnlyCoreImports('packages/home-core/src/migrations/runner.ts', source), [
      '../testing',
      './room.test',
      'better-sqlite3',
      'sql.js',
      'drizzle-orm/migrator',
      'node:crypto',
    ]);
  });

  it('allows them in tests and in src/testing/ itself', () => {
    for (const file of [
      'packages/home-core/src/schema/room.test.ts',
      'packages/home-core/src/schema/__tests__/room.ts',
      'packages/home-core/src/testing/in-memory-database.ts',
      'packages/home-core/src/testing/nested/fixtures.ts',
    ]) {
      assert.deepEqual(testOnlyCoreImports(file, testOnly), [], file);
    }
  });

  it('allows other modules, also ones whose path only starts like src/testing', () => {
    const source = [
      "import { sqliteTable } from 'drizzle-orm/sqlite-core';",
      "import { createEntity } from '../sync';",
      "import { sample } from '../testing-data';",
      "import { rules } from './testing/rules';",
      "import { sqlite } from 'better-sqlite3-helper';",
      "import { latest } from './latest';",
      "import { sql } from 'drizzle-orm';",
      "import { plan } from 'drizzle-orm/migrator-plan';",
      "import { nodeLike } from 'my-node:helper';",
      "import { platform } from './node:platform';",
      "// tests open better-sqlite3 through '../testing'",
      '/** Tests read rows from `better-sqlite3`, see import `../testing`. */',
      'const locale = await import(`../testing/${name}`);',
    ].join('\n');
    assert.deepEqual(testOnlyCoreImports('packages/home-core/src/schema/room.ts', source), []);
  });
});

describe('checkCoreImports', () => {
  it("explains how to get a database without Drizzle's Expo entry, in tests too", () => {
    const file = 'packages/home-core/src/room.test.ts';
    const findings = checkCoreImports(file, "import 'drizzle-orm/expo-sqlite';");
    assert.deepEqual(
      findings.map((f) => [f.rule, f.file]),
      [['home-core-import', file]],
    );
    const { message } = findings[0];
    assert.match(message, /^home-core must not import "drizzle-orm\/expo-sqlite": it pulls in /);
    assert.match(message, /BaseSQLiteDatabase from drizzle-orm\/sqlite-core/);
    assert.match(message, /tests use openInMemoryDatabase\(\) from src\/testing\/\.$/);
  });

  it('keeps the general message for other platform imports', () => {
    assert.deepEqual(checkCoreImports('packages/home-core/src/a.ts', "import 'expo-crypto';"), [
      error(
        'home-core-import',
        'packages/home-core/src/a.ts',
        'home-core must not import "expo-crypto". Inject platform code as a dependency.',
      ),
    ]);
  });

  it("points both Drizzle migrators to home-core's own runner", () => {
    const runner = 'home-core applies migrations with its own runner (ADR-0011, point 4).';
    for (const specifier of [
      'drizzle-orm/expo-sqlite/migrator',
      'drizzle-orm/expo-sqlite/migrator.js',
    ]) {
      const findings = checkCoreImports(
        'packages/home-core/src/migrations/runner.test.ts',
        `import { migrate } from '${specifier}';`,
      );
      assert.deepEqual(
        findings.map((f) => [f.rule, f.message]),
        [
          [
            'home-core-import',
            `home-core must not import "${specifier}": it imports react (ADR-0011, point 2). ${runner}`,
          ],
        ],
      );
    }

    const [node] = checkCoreImports(
      'packages/home-core/src/migrations/runner.ts',
      "import { readMigrationFiles } from 'drizzle-orm/migrator';",
    );
    assert.deepEqual(
      [node.rule, node.message],
      [
        'home-core-test-import',
        'Only tests may import "drizzle-orm/migrator": it imports node:fs and node:crypto, which ' +
          `the app bundle cannot load. ${runner} A build script that reads the .sql files ` +
          'belongs outside src/.',
      ],
    );
  });

  it("says what each of Drizzle's Expo entries loads", () => {
    const injected =
      'Type the database as BaseSQLiteDatabase from drizzle-orm/sqlite-core and let the app ' +
      'inject it; tests use openInMemoryDatabase() from src/testing/.';
    /** @param {string} specifier */
    const message = (specifier) =>
      checkCoreImports('packages/home-core/src/db.ts', `import '${specifier}';`)[0].message;
    for (const specifier of [
      'drizzle-orm/expo-sqlite/driver',
      'drizzle-orm/expo-sqlite/driver.js',
      'drizzle-orm/expo-sqlite/session',
    ]) {
      assert.equal(
        message(specifier),
        `home-core must not import "${specifier}": its types import expo-sqlite, and the app ` +
          `builds the Expo database (ADR-0011, point 2). ${injected}`,
      );
    }
    for (const specifier of ['drizzle-orm/expo-sqlite', 'drizzle-orm/expo-sqlite/query']) {
      assert.equal(
        message(specifier),
        `home-core must not import "${specifier}": it pulls in expo-sqlite and react ` +
          `(ADR-0011, point 2). ${injected}`,
      );
    }
    assert.doesNotMatch(message('drizzle-orm/expo-sqlite/drivers'), /its types import/);
  });

  it('tells source code what to do for each kind of test code, and src/index.ts to drop the export', () => {
    /** @param {string} specifier @param {string} [file] */
    const message = (specifier, file = 'packages/home-core/src/seed.ts') => {
      const [finding] = checkCoreImports(file, `import '${specifier}';`);
      assert.equal(finding.rule, 'home-core-test-import');
      return finding.message;
    };
    const why =
      'test drivers, src/testing/ and test files are test code that the app bundle cannot load.';
    const move = 'If this file is a test helper, move it into src/testing/;';
    assert.equal(
      message('sql.js'),
      `Only tests may import "sql.js": ${why} ${move} source code gets the database injected.`,
    );
    assert.equal(
      message('./testing/fixtures'),
      `Only tests may import "./testing/fixtures": ${why} ${move} source code gets what it needs ` +
        'injected, such as the database.',
    );
    assert.equal(
      message('./room.test'),
      `Only tests may import "./room.test": ${why} ${move} if it needs something from a test file, ` +
        'move that into src/testing/ and import it only from tests.',
    );
    assert.equal(
      message('node:sqlite'),
      'Only tests may import "node:sqlite": it is a Node.js built-in, which the app bundle ' +
        'cannot load. Define an interface in home-core and let the app inject the platform ' +
        'code; Node-backed test doubles belong in src/testing/.',
    );
    assert.match(
      message('node:fs', 'packages/home-core/src/index.ts'),
      /^Only tests may import "node:fs": it is a Node\.js built-in.* Remove the export: /,
    );

    const index = message('./testing', 'packages/home-core/src/index.ts');
    assert.match(
      index,
      /Remove the export: everything src\/index\.ts exports goes into the app\.$/,
    );
    assert.doesNotMatch(index, /move it into src\/testing/);
  });

  it('finds nothing in clean code', () => {
    assert.deepEqual(checkCoreImports('packages/home-core/src/a.ts', "import './sync';"), []);
  });
});
