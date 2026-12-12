import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bundleMigrations,
  checksumOf,
  parseMigrationFileNames,
  readMigrationSources,
  renderBundle,
} from './bundle-migrations.mjs';

/** U+FEFF, built from its code so no editor or tool turns it into something else. */
const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

// Synthetic migrations only, written to a temporary folder: every `.sql` file under
// packages/home-core counts as a migration for the guard, so none may live in the repo.

/** A journal entry as drizzle-kit 0.31 writes it. */
interface JournalEntry {
  readonly idx: unknown;
  readonly version: string;
  readonly when: number;
  readonly tag: unknown;
  readonly breakpoints: unknown;
}

const CREATE_ROOM = 'CREATE TABLE `room` (\n\t`id` text PRIMARY KEY NOT NULL\n);\n';
const CREATE_FLOOR = 'CREATE TABLE `floor` (`id` text PRIMARY KEY NOT NULL);';

let packageDir: string;
let drizzleDir: string;

beforeEach(() => {
  packageDir = mkdtempSync(join(tmpdir(), 'home-core-bundle-'));
  drizzleDir = join(packageDir, 'drizzle');
});

afterEach(() => {
  rmSync(packageDir, { recursive: true, force: true });
});

/** The journal entry drizzle-kit writes for the migration file `fileName` at position `idx`. */
const entryFor = (fileName: string, idx: number): JournalEntry => ({
  idx,
  version: '6',
  when: 1_700_000_000_000 + idx,
  tag: fileName.replace(/\.sql$/, ''),
  breakpoints: true,
});

function writeJournal(entries: readonly JournalEntry[], dialect = 'sqlite'): void {
  mkdirSync(join(drizzleDir, 'meta'), { recursive: true });
  writeFileSync(
    join(drizzleDir, 'meta', '_journal.json'),
    JSON.stringify({ version: '7', dialect, entries }),
  );
}

function writeSqlFiles(files: Readonly<Record<string, string>>): void {
  mkdirSync(drizzleDir, { recursive: true });
  for (const [fileName, sql] of Object.entries(files)) {
    writeFileSync(join(drizzleDir, fileName), sql);
  }
}

/** Writes the files and the journal drizzle-kit would write for them, in the given order. */
function writeMigrations(files: Readonly<Record<string, string>>): void {
  writeSqlFiles(files);
  writeJournal(Object.keys(files).map(entryFor));
}

describe('readMigrationSources', () => {
  it('reads version and name from NNNN_name.sql', () => {
    writeMigrations({ '0000_init.sql': CREATE_ROOM, '0001_add_floor_v2.sql': CREATE_FLOOR });

    const sources = readMigrationSources(drizzleDir);

    expect(sources.map(({ version, name }) => ({ version, name }))).toEqual([
      { version: 0, name: 'init' },
      { version: 1, name: 'add_floor_v2' },
    ]);
    expect(sources[0]?.sql).toBe(CREATE_ROOM);
    expect(sources[1]?.sql).toBe(CREATE_FLOOR);
  });

  it('sorts by version, then by name, whatever order the folder lists the files in', () => {
    // Through the pure helper: a real folder may list its files sorted already.
    const reversed = ['0002_c.sql', '0001_wall.sql', '0001_floor.sql', '0000_a.sql'];

    expect(parseMigrationFileNames(reversed).map(({ fileName }) => fileName)).toEqual([
      '0000_a.sql',
      '0001_floor.sql',
      '0001_wall.sql',
      '0002_c.sql',
    ]);
    expect(parseMigrationFileNames(['0010_x.sql', '0009_y.sql'])).toEqual([
      { fileName: '0009_y.sql', version: 9, name: 'y', stem: '0009_y' },
      { fileName: '0010_x.sql', version: 10, name: 'x', stem: '0010_x' },
    ]);
  });

  it('rejects a byte order mark at the start of a file or anywhere in it', () => {
    writeMigrations({ '0000_init.sql': `${BYTE_ORDER_MARK}${CREATE_ROOM}` });

    expect(() => readMigrationSources(drizzleDir)).toThrow(
      'drizzle/0000_init.sql: line 1 holds a byte order mark (U+FEFF), which SQLite skips and ' +
        'which could hide a statement. Save the file as UTF-8 without BOM.',
    );

    writeMigrations({
      '0000_init.sql': `${CREATE_ROOM}--> statement-breakpoint\n${BYTE_ORDER_MARK}COMMIT;`,
    });
    expect(() => readMigrationSources(drizzleDir)).toThrow('line 5 holds a byte order mark');
  });

  it('rejects a file that is not valid UTF-8', () => {
    writeMigrations({ '0000_init.sql': '' });
    // 0xC3 starts a two-byte sequence that 0x28 does not continue.
    writeFileSync(
      join(drizzleDir, '0000_init.sql'),
      Buffer.from([0x53, 0x45, 0x4c, 0x45, 0x43, 0x54, 0x20, 0xc3, 0x28, 0x3b]),
    );

    expect(() => readMigrationSources(drizzleDir)).toThrow(
      'drizzle/0000_init.sql is not valid UTF-8, so the bundle could not equal the file. Save it ' +
        'as UTF-8 without BOM.',
    );
  });

  it('normalises CRLF to LF, and both give the same checksum', () => {
    writeMigrations({ '0000_init.sql': CREATE_ROOM.replace(/\n/g, '\r\n') });

    const [source] = readMigrationSources(drizzleDir);

    expect(source?.sql).toBe(CREATE_ROOM);
    expect(source?.checksum).toBe(checksumOf(CREATE_ROOM));
  });

  it('computes SHA-256 of the UTF-8 SQL as 64 lowercase hex characters', () => {
    // Expected values from coreutils' sha256sum, independent of node:crypto.
    expect(checksumOf('CREATE TABLE room (id TEXT PRIMARY KEY);\n')).toBe(
      '4655656cc595c37af4fab6feb7f53d42d8e81c5548ad7f053f125be4e63bb797',
    );
    expect(checksumOf('-- Küche\nSELECT 1;\n')).toBe(
      '8cd6ae5069c55834f93be12908488013131e77dca660afeb958535dc9d06f9a8',
    );
    writeMigrations({ '0000_init.sql': '-- Küche\nSELECT 1;\n' });
    expect(readMigrationSources(drizzleDir)[0]?.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(readMigrationSources(drizzleDir)[0]?.checksum).toBe(
      '8cd6ae5069c55834f93be12908488013131e77dca660afeb958535dc9d06f9a8',
    );
  });

  it('rejects two migrations with the same number (0001_floor.sql and 0001_wall.sql)', () => {
    writeMigrations({
      '0000_init.sql': CREATE_ROOM,
      '0001_floor.sql': CREATE_FLOOR,
      '0001_wall.sql': 'CREATE TABLE `wall` (`id` text);',
    });

    expect(() => readMigrationSources(drizzleDir)).toThrow(
      'two migrations have version 1: 0001_floor.sql and 0001_wall.sql. Keep the one merged ' +
        "first. In your branch, delete the other one, take main's drizzle/meta/, then run " +
        'db:generate --name <name> and db:bundle.',
    );
  });

  it('rejects a gap in the versions', () => {
    writeMigrations({ '0000_init.sql': CREATE_ROOM, '0002_floor.sql': CREATE_FLOOR });

    expect(() => readMigrationSources(drizzleDir)).toThrow(
      'version 1 is missing (next is 0002_floor.sql). Rename files only through db:generate; ' +
        "take main's drizzle/ and drizzle/meta/, then run db:generate --name <name> and db:bundle.",
    );
  });

  it('rejects versions that do not start at 0', () => {
    writeMigrations({ '0001_init.sql': CREATE_ROOM });

    expect(() => readMigrationSources(drizzleDir)).toThrow(
      'version 0 is missing (next is 0001_init.sql)',
    );
  });

  it.each([
    '0000_Init.sql',
    '0000_add-floor.sql',
    '000_init.sql',
    '00000_init.sql',
    '0000init.sql',
    '0000_.sql',
    'init.sql',
  ])('rejects a file name that does not match NNNN_lower_snake.sql (%s)', (fileName) => {
    writeMigrations({ [fileName]: CREATE_ROOM });

    expect(() => readMigrationSources(drizzleDir)).toThrow(
      `drizzle/${fileName}: a migration file is named NNNN_<name>.sql`,
    );
  });

  it('ignores files that are not .sql, such as the meta folder', () => {
    writeMigrations({ '0000_init.sql': CREATE_ROOM });
    writeFileSync(join(drizzleDir, 'README.md'), 'notes');

    expect(readMigrationSources(drizzleDir)).toHaveLength(1);
  });

  describe('rejects a journal that lacks a file, lists an extra one, or has a wrong tag or idx', () => {
    beforeEach(() => {
      writeSqlFiles({ '0000_init.sql': CREATE_ROOM, '0001_floor.sql': CREATE_FLOOR });
    });

    it('lacks a file', () => {
      writeJournal([entryFor('0000_init.sql', 0)]);

      expect(() => readMigrationSources(drizzleDir)).toThrow('0001_floor.sql has no journal entry');
    });

    it('lists an extra one', () => {
      writeJournal([
        entryFor('0000_init.sql', 0),
        entryFor('0001_floor.sql', 1),
        entryFor('0002_wall.sql', 2),
      ]);

      expect(() => readMigrationSources(drizzleDir)).toThrow('entry 2 has no migration file');
    });

    it('has a wrong tag', () => {
      writeJournal([
        entryFor('0000_init.sql', 0),
        { ...entryFor('0001_floor.sql', 1), tag: '0001_wall' },
      ]);

      expect(() => readMigrationSources(drizzleDir)).toThrow(
        'entry 1 names idx 1 and tag "0001_wall", but the migration is 0001_floor.sql. Rename ' +
          "files only through db:generate; take main's drizzle/ and drizzle/meta/, then run " +
          'db:generate --name <name> and db:bundle.',
      );
    });

    it('has a wrong idx', () => {
      writeJournal([entryFor('0000_init.sql', 0), { ...entryFor('0001_floor.sql', 1), idx: 2 }]);

      expect(() => readMigrationSources(drizzleDir)).toThrow(
        'entry 1 names idx 2 and tag "0001_floor"',
      );
    });

    it('lists the files in another order', () => {
      writeJournal([entryFor('0001_floor.sql', 1), entryFor('0000_init.sql', 0)]);

      expect(() => readMigrationSources(drizzleDir)).toThrow('entry 0 names idx 1');
    });

    it('has an entry that is not an object', () => {
      writeJournal([entryFor('0000_init.sql', 0), null as unknown as JournalEntry]);

      expect(() => readMigrationSources(drizzleDir)).toThrow('0001_floor.sql has no journal entry');
    });
  });

  it.each([
    ['for another dialect', () => writeJournal([entryFor('0000_init.sql', 0)], 'postgresql')],
    [
      'without entries',
      () => {
        mkdirSync(join(drizzleDir, 'meta'), { recursive: true });
        writeFileSync(join(drizzleDir, 'meta', '_journal.json'), '{"dialect":"sqlite"}');
      },
    ],
    [
      'that is not an object',
      () => {
        mkdirSync(join(drizzleDir, 'meta'), { recursive: true });
        writeFileSync(join(drizzleDir, 'meta', '_journal.json'), '[]');
      },
    ],
  ])('rejects a journal %s', (_case, writeBadJournal) => {
    writeSqlFiles({ '0000_init.sql': CREATE_ROOM });
    writeBadJournal();

    expect(() => readMigrationSources(drizzleDir)).toThrow(
      'expected drizzle-kit\'s journal with dialect "sqlite"',
    );
  });

  it('rejects a journal that is not valid JSON, naming the file and how to fix it', () => {
    writeSqlFiles({ '0000_init.sql': CREATE_ROOM });
    mkdirSync(join(drizzleDir, 'meta'), { recursive: true });
    writeFileSync(join(drizzleDir, 'meta', '_journal.json'), '{\n<<<<<<< HEAD\n');

    expect(() => readMigrationSources(drizzleDir)).toThrow(
      "drizzle/meta/_journal.json is not valid JSON, often after a merge conflict. Never edit it by hand: take main's drizzle/",
    );
  });

  it('rejects a journal entry without breakpoints', () => {
    writeSqlFiles({ '0000_init.sql': CREATE_ROOM });
    writeJournal([{ ...entryFor('0000_init.sql', 0), breakpoints: false }]);

    expect(() => readMigrationSources(drizzleDir)).toThrow(
      'entry 0 (0000_init) has no statement breakpoints',
    );
  });

  it('rejects .sql files without a journal', () => {
    writeSqlFiles({ '0000_init.sql': CREATE_ROOM });

    expect(() => readMigrationSources(drizzleDir)).toThrow(
      'there are migration files but no meta/_journal.json',
    );
  });

  it('rejects a journal whose migration files are missing', () => {
    writeJournal([entryFor('0000_init.sql', 0)]);

    expect(() => readMigrationSources(drizzleDir)).toThrow('entry 0 has no migration file');
  });

  it('bundles nothing when drizzle/ does not exist', () => {
    expect(readMigrationSources(drizzleDir)).toEqual([]);
  });

  it('bundles nothing when drizzle/ holds neither migrations nor a journal', () => {
    mkdirSync(drizzleDir);

    expect(readMigrationSources(drizzleDir)).toEqual([]);
  });
});

describe('renderBundle', () => {
  it('renders a module whose JSON value equals the sources, with non-ASCII escaped', () => {
    const sql = '-- Küche, Bad und Flur 🏠\nINSERT INTO note VALUES (\'"quoted"\\path\u2028\');\n';
    const sources = [{ version: 0, name: 'umlaut', sql, checksum: checksumOf(sql) }];

    const module = renderBundle(sources);

    expect(module).toMatch(/^[\x00-\x7f]*$/);
    expect(module).toContain('\\u00fc');
    expect(module).toContain('\\ud83c\\udfe0');
    expect(module).toContain("import type { Migration } from './migration';");
    expect(module).toContain('Do not edit.');
    expect(module).toContain('pnpm --filter @nordbrise/home-core db:bundle');
    const value = /= (\[[\s\S]*\]);\n$/.exec(module)?.[1];
    expect(JSON.parse(value ?? 'null')).toEqual(sources);
  });

  it('renders an empty list when there are no migrations', () => {
    expect(renderBundle([])).toContain(
      'export const bundledMigrations: readonly Migration[] = [];\n',
    );
  });
});

describe('bundleMigrations', () => {
  it('writes the module to src/migrations/bundle.generated.ts', () => {
    writeMigrations({ '0000_init.sql': CREATE_ROOM, '0001_floor.sql': CREATE_FLOOR });
    mkdirSync(join(packageDir, 'src', 'migrations'), { recursive: true });

    const result = bundleMigrations({ packageDir });

    const expectedPath = join(packageDir, 'src', 'migrations', 'bundle.generated.ts');
    expect(result).toEqual({ path: expectedPath, count: 2 });
    expect(readFileSync(expectedPath, 'utf8')).toBe(renderBundle(readMigrationSources(drizzleDir)));
  });

  it('writes nothing when the migrations do not check out', () => {
    writeSqlFiles({ '0000_init.sql': CREATE_ROOM });
    const bundlePath = join(packageDir, 'src', 'migrations', 'bundle.generated.ts');
    mkdirSync(join(packageDir, 'src', 'migrations'), { recursive: true });
    writeFileSync(bundlePath, 'previous bundle');

    expect(() => bundleMigrations({ packageDir })).toThrow('no meta/_journal.json');
    expect(readFileSync(bundlePath, 'utf8')).toBe('previous bundle');
  });
});

describe('symbolic links', () => {
  let outsideDir: string;

  beforeEach(() => {
    outsideDir = mkdtempSync(join(tmpdir(), 'home-core-outside-'));
  });

  afterEach(() => {
    rmSync(outsideDir, { recursive: true, force: true });
  });

  it('rejects a migration file that is a symbolic link', () => {
    writeMigrations({ '0000_init.sql': CREATE_ROOM });
    writeFileSync(join(outsideDir, 'elsewhere.sql'), CREATE_FLOOR);
    symlinkSync(join(outsideDir, 'elsewhere.sql'), join(drizzleDir, '0001_floor.sql'));

    expect(() => readMigrationSources(drizzleDir)).toThrow(
      'drizzle/0001_floor.sql is not a regular file (a symbolic link?). Replace it with the file.',
    );
  });

  it('rejects a journal that is a symbolic link', () => {
    writeSqlFiles({ '0000_init.sql': CREATE_ROOM });
    mkdirSync(join(drizzleDir, 'meta'));
    writeFileSync(
      join(outsideDir, 'journal.json'),
      JSON.stringify({ dialect: 'sqlite', entries: [entryFor('0000_init.sql', 0)] }),
    );
    symlinkSync(join(outsideDir, 'journal.json'), join(drizzleDir, 'meta', '_journal.json'));

    expect(() => readMigrationSources(drizzleDir)).toThrow(
      'drizzle/meta/_journal.json is not a regular file',
    );
  });

  it('rejects a meta folder that resolves outside drizzle/', () => {
    writeSqlFiles({ '0000_init.sql': CREATE_ROOM });
    writeFileSync(
      join(outsideDir, '_journal.json'),
      JSON.stringify({ dialect: 'sqlite', entries: [entryFor('0000_init.sql', 0)] }),
    );
    symlinkSync(outsideDir, join(drizzleDir, 'meta'));

    expect(() => readMigrationSources(drizzleDir)).toThrow(
      'drizzle/meta/ resolves outside the package. Replace the symbolic link with the folder.',
    );
  });

  it('rejects a drizzle folder that is a symbolic link', () => {
    symlinkSync(outsideDir, drizzleDir);

    expect(() => readMigrationSources(drizzleDir)).toThrow(
      'drizzle/ is not a folder (a symbolic link?). Replace it with the folder.',
    );
  });

  it('refuses to write the bundle through a symbolic link, and writes nothing', () => {
    mkdirSync(join(packageDir, 'src', 'migrations'), { recursive: true });
    const target = join(outsideDir, 'target.ts');
    writeFileSync(target, 'untouched');
    symlinkSync(target, join(packageDir, 'src', 'migrations', 'bundle.generated.ts'));

    expect(() => bundleMigrations({ packageDir })).toThrow(
      'src/migrations/bundle.generated.ts is not a regular file',
    );
    expect(readFileSync(target, 'utf8')).toBe('untouched');
  });

  it('refuses to write the bundle into a folder outside the package', () => {
    mkdirSync(join(packageDir, 'src'));
    symlinkSync(outsideDir, join(packageDir, 'src', 'migrations'));

    expect(() => bundleMigrations({ packageDir })).toThrow(
      'src/migrations/ resolves outside the package.',
    );
    expect(readdirSync(outsideDir)).toEqual([]);
  });
});
