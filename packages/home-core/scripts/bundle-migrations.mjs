// @ts-check
/**
 * Generates `src/migrations/bundle.generated.ts` from the migrations drizzle-kit wrote to
 * `drizzle/` (ADR-0011, point 4): `pnpm --filter @nordbrise/home-core db:bundle`.
 *
 * Node only: it reads files and hashes, so it lives outside `src/`, which the app bundles. The
 * app and the tests import the generated module as plain code, without hashing at runtime.
 *
 * What it derives is stored in `schema_migration` on every device and is therefore permanent:
 * the version is the file's `NNNN` prefix, the name the rest of the stem (`[a-z0-9_]+`), and the
 * checksum SHA-256 over the UTF-8 bytes of the SQL with LF line endings, as lowercase hex.
 *
 * It reads and writes regular files only, never through a symbolic link, and only inside the
 * package, so the bundle always equals the files in the repository.
 */
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * @typedef {{ version: number, name: string, sql: string, checksum: string }} MigrationSource
 *   The same shape as `Migration` in `src/migrations/migration.ts`.
 * @typedef {{ fileName: string, version: number, name: string, stem: string }} MigrationFile
 */

/** A migration file drizzle-kit writes: `NNNN_<name>.sql`. */
const MIGRATION_FILE_NAME = /^(\d{4})_([a-z0-9_]+)\.sql$/;
const SQL_EXTENSION = '.sql';
const JOURNAL_PATH = join('meta', '_journal.json');
const BUNDLE_PATH = join('src', 'migrations', 'bundle.generated.ts');
const REGENERATE = 'pnpm --filter @nordbrise/home-core db:bundle';
/** How to get back to a clean state after a race or a hand edit. */
const REGENERATE_FROM_MAIN =
  "take main's drizzle/ and drizzle/meta/, then run db:generate --name <name> and db:bundle.";
/** Characters outside ASCII, escaped in the module so no tool on the way can mangle them. */
const NON_ASCII = /[^\x00-\x7f]/g;
/** U+FEFF. SQLite skips it before a keyword, so it could hide a forbidden statement. */
const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);
/** Decodes UTF-8 strictly and keeps a byte order mark, so both can be reported. */
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * The checksum of a migration: SHA-256 over the UTF-8 bytes of its SQL, 64 lowercase hex
 * characters. Permanent: a changed algorithm would make every device report a history mismatch.
 * @param {string} sql the SQL with LF line endings
 * @returns {string}
 */
export function checksumOf(sql) {
  return createHash('sha256').update(sql, 'utf8').digest('hex');
}

/**
 * Version and name of a migration file, or an error naming the expected form.
 * @param {string} fileName
 * @returns {MigrationFile}
 */
function parseFileName(fileName) {
  const match = MIGRATION_FILE_NAME.exec(fileName);
  if (match === null || match[1] === undefined || match[2] === undefined) {
    throw new Error(
      `drizzle/${fileName}: a migration file is named NNNN_<name>.sql, with four digits and a ` +
        'name of lowercase letters, digits and underscores (a-z0-9_). Generate it with ' +
        'db:generate --name <name>.',
    );
  }
  return {
    fileName,
    version: Number(match[1]),
    name: match[2],
    stem: fileName.slice(0, -SQL_EXTENSION.length),
  };
}

/**
 * The migration files among `fileNames`, parsed and sorted by version, then by name, whatever
 * order the folder lists them in.
 * @param {readonly string[]} fileNames the `.sql` files in `drizzle/`
 * @returns {MigrationFile[]}
 */
export function parseMigrationFileNames(fileNames) {
  return fileNames
    .map(parseFileName)
    .sort((a, b) => a.version - b.version || a.fileName.localeCompare(b.fileName));
}

/**
 * Throws unless the versions, sorted, run 0, 1, 2 … without gaps or duplicates. Two migration PRs
 * that both took the next number end up here.
 * @param {readonly MigrationFile[]} files sorted by version, then name
 */
function checkVersions(files) {
  files.forEach(({ version, fileName }, index) => {
    const previous = files[index - 1];
    if (previous !== undefined && previous.version === version) {
      throw new Error(
        `drizzle/: two migrations have version ${version}: ${previous.fileName} and ${fileName}. ` +
          "Keep the one merged first. In your branch, delete the other one, take main's " +
          'drizzle/meta/, then run db:generate --name <name> and db:bundle.',
      );
    }
    if (version !== index) {
      throw new Error(
        `drizzle/: versions run 0, 1, 2 … without gaps, but version ${index} is missing ` +
          `(next is ${fileName}). Rename files only through db:generate; ${REGENERATE_FROM_MAIN}`,
      );
    }
  });
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Throws unless `path` is a regular file; a symbolic link could point anywhere.
 * @param {string} path
 * @param {string} shown how the message names the file
 */
function requireRegularFile(path, shown) {
  if (!lstatSync(path).isFile()) {
    throw new Error(`${shown} is not a regular file (a symbolic link?). Replace it with the file.`);
  }
}

/**
 * The entries of drizzle-kit's journal, after checking that it is a SQLite journal.
 * @param {string} journalPath
 * @returns {unknown[]}
 */
function readJournalEntries(journalPath) {
  const metaDir = dirname(journalPath);
  requireInside(dirname(metaDir), metaDir, 'drizzle/meta/');
  requireRegularFile(journalPath, 'drizzle/meta/_journal.json');
  /** @type {unknown} */
  let journal;
  try {
    journal = JSON.parse(readFileSync(journalPath, 'utf8'));
  } catch (error) {
    throw new Error(
      'drizzle/meta/_journal.json is not valid JSON, often after a merge conflict. ' +
        `Never edit it by hand: ${REGENERATE_FROM_MAIN}`,
      { cause: error },
    );
  }
  if (!isRecord(journal) || journal.dialect !== 'sqlite' || !Array.isArray(journal.entries)) {
    throw new Error(
      'drizzle/meta/_journal.json: expected drizzle-kit\'s journal with dialect "sqlite" and an ' +
        '"entries" list. Keep dialect: "sqlite" in drizzle.config.ts; ' +
        REGENERATE_FROM_MAIN,
    );
  }
  return journal.entries;
}

/**
 * Throws unless the journal lists exactly the files, in order: `idx` is the version, `tag` the
 * file stem, and `breakpoints` is on. Without breakpoints a file is one chunk with several
 * statements, which a driver may run only in part.
 * @param {unknown[]} entries
 * @param {readonly MigrationFile[]} files sorted by version
 */
function checkJournal(entries, files) {
  const count = Math.max(entries.length, files.length);
  for (let index = 0; index < count; index += 1) {
    const entry = entries[index];
    const file = files[index];
    if (file === undefined) {
      throw new Error(
        `drizzle/meta/_journal.json: entry ${index} has no migration file. Restore the file, or ` +
          REGENERATE_FROM_MAIN,
      );
    }
    if (!isRecord(entry)) {
      throw new Error(
        `drizzle/meta/_journal.json: ${file.stem}.sql has no journal entry. Generate migrations ` +
          'with db:generate, never by hand.',
      );
    }
    if (entry.idx !== file.version || entry.tag !== file.stem) {
      throw new Error(
        `drizzle/meta/_journal.json: entry ${index} names idx ${String(entry.idx)} and tag ` +
          `${JSON.stringify(entry.tag)}, but the migration is ${file.stem}.sql. Rename files ` +
          `only through db:generate; ${REGENERATE_FROM_MAIN}`,
      );
    }
    if (entry.breakpoints !== true) {
      throw new Error(
        `drizzle/meta/_journal.json: entry ${index} (${file.stem}) has no statement breakpoints. ` +
          'Keep breakpoints: true in drizzle.config.ts and regenerate.',
      );
    }
  }
}

/**
 * The SQL of a migration file: strict UTF-8 without a byte order mark, CRLF turned into LF.
 * @param {string} drizzleDir
 * @param {string} fileName
 * @returns {string}
 */
function readSql(drizzleDir, fileName) {
  /** @type {string} */
  let text;
  try {
    text = UTF8.decode(readFileSync(join(drizzleDir, fileName)));
  } catch (error) {
    throw new Error(
      `drizzle/${fileName} is not valid UTF-8, so the bundle could not equal the file. Save it ` +
        'as UTF-8 without BOM.',
      { cause: error },
    );
  }
  const bomAt = text.indexOf(BYTE_ORDER_MARK);
  if (bomAt !== -1) {
    const line = text.slice(0, bomAt).split('\n').length;
    throw new Error(
      `drizzle/${fileName}: line ${line} holds a byte order mark (U+FEFF), which SQLite skips ` +
        'and which could hide a statement. Save the file as UTF-8 without BOM.',
    );
  }
  return text.replace(/\r\n/g, '\n');
}

/**
 * The `.sql` files directly in `drizzleDir`, after checking that each one is a regular file.
 * @param {string} drizzleDir
 * @returns {string[]}
 */
function sqlFileNames(drizzleDir) {
  return readdirSync(drizzleDir, { withFileTypes: true })
    .filter((entry) => entry.name.endsWith(SQL_EXTENSION))
    .map((entry) => {
      if (!entry.isFile()) {
        throw new Error(
          `drizzle/${entry.name} is not a regular file (a symbolic link?). Replace it with the file.`,
        );
      }
      return entry.name;
    });
}

/**
 * The migrations in `drizzleDir`, checked against each other and against drizzle-kit's journal,
 * sorted by version. No folder and no journal means no migrations yet.
 * @param {string} drizzleDir
 * @returns {MigrationSource[]}
 */
export function readMigrationSources(drizzleDir) {
  const folder = lstatSync(drizzleDir, { throwIfNoEntry: false });
  if (folder === undefined) return [];
  if (!folder.isDirectory()) {
    throw new Error('drizzle/ is not a folder (a symbolic link?). Replace it with the folder.');
  }
  const journalPath = join(drizzleDir, JOURNAL_PATH);
  const hasJournal = lstatSync(journalPath, { throwIfNoEntry: false }) !== undefined;
  const fileNames = sqlFileNames(drizzleDir);
  if (!hasJournal && fileNames.length === 0) return [];
  if (!hasJournal) {
    throw new Error(
      'drizzle/: there are migration files but no meta/_journal.json. Commit the .sql files ' +
        'together with drizzle/meta/.',
    );
  }
  const files = parseMigrationFileNames(fileNames);
  checkVersions(files);
  checkJournal(readJournalEntries(journalPath), files);
  return files.map(({ version, name, fileName }) => {
    const sql = readSql(drizzleDir, fileName);
    return { version, name, sql, checksum: checksumOf(sql) };
  });
}

/**
 * The text of `bundle.generated.ts` for `sources`. The value is JSON, so escaping is JSON's job,
 * and every non-ASCII character is written as `\uXXXX`, so the module is pure ASCII.
 * @param {readonly MigrationSource[]} sources
 * @returns {string}
 */
export function renderBundle(sources) {
  const value = JSON.stringify(sources, null, 2).replace(
    NON_ASCII,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
  return [
    '// Generated by scripts/bundle-migrations.mjs from drizzle/*.sql. Do not edit.',
    `// Regenerate after every db:generate: ${REGENERATE}`,
    "import type { Migration } from './migration';",
    '',
    '/** Every migration in drizzle/, sorted by version (ADR-0011, point 4). */',
    `export const bundledMigrations: readonly Migration[] = ${value};`,
    '',
  ].join('\n');
}

/**
 * Throws unless `path` resolves inside `root`; both must exist.
 * @param {string} root
 * @param {string} path
 * @param {string} shown how the message names the path
 */
function requireInside(root, path, shown) {
  const fromRoot = relative(realpathSync(root), realpathSync(path));
  if (fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    throw new Error(
      `${shown} resolves outside the package. Replace the symbolic link with the folder.`,
    );
  }
}

/**
 * Throws unless the bundle can be written to `path` inside `packageDir`: its folder lies inside
 * the package, and the file is missing or a regular file, never a symbolic link.
 * @param {string} packageDir
 * @param {string} path
 */
function checkBundlePath(packageDir, path) {
  requireInside(packageDir, dirname(path), 'src/migrations/');
  if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) {
    requireRegularFile(path, 'src/migrations/bundle.generated.ts');
  }
}

/**
 * Reads `drizzle/` of the package in `packageDir` and writes its bundle module. Writes nothing if
 * a check fails.
 * @param {{ packageDir: string }} options
 * @returns {{ path: string, count: number }} where the module went and how many migrations it holds
 */
export function bundleMigrations({ packageDir }) {
  const sources = readMigrationSources(join(packageDir, 'drizzle'));
  const path = join(packageDir, BUNDLE_PATH);
  checkBundlePath(packageDir, path);
  writeFileSync(path, renderBundle(sources), 'utf8');
  return { path, count: sources.length };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { path, count } = bundleMigrations({
    packageDir: dirname(dirname(fileURLToPath(import.meta.url))),
  });
  console.log(`Bundled ${count} migration(s) into ${path}`);
}
