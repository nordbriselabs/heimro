import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../../migrations/runner';
import type { Clock } from '../../sync';
import { openFileDatabase } from '../../testing/file-database';
import { fillVersionTwo } from '../../testing/upgrade-fixtures';
import {
  checkCopyHeader,
  checkHeader,
  checkRestoreHeader,
  InvalidSqliteHeaderError,
  isUnusedStagingHeader,
  SQLITE_HEADER_BYTES,
} from './header';

// ADR-0012 R4 (b) over real database files written by the test driver. Synthetic data only.

const clock: Clock = { now: () => new Date(Date.parse('2026-11-26T10:00:00.000Z')) };

/** Offset of the default page cache size in the header. */
const DEFAULT_CACHE_SIZE_OFFSET = 48;

const HEADER_FAILURE = { check: 'header', table: null, column: null, count: null };

let directory: string;
let filesWritten = 0;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-header-'));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** The first 100 bytes of `path`, as the app reads them before it opens the copy. */
const headerOf = (path: string): Uint8Array => readFileSync(path).subarray(0, SQLITE_HEADER_BYTES);

/** A closed database file with one table, after `configure` ran on its new connection. */
function databaseFile(configure: (client: Database.Database) => void = () => undefined): string {
  filesWritten += 1;
  const path = join(directory, `database-${filesWritten}.sqlite`);
  const client = new Database(path);
  configure(client);
  client.exec('CREATE TABLE note (id INTEGER PRIMARY KEY, body TEXT)');
  client.close();
  return path;
}

/** `path` with the 4-byte big-endian field at `offset` set to `value`. */
function patchField(path: string, offset: number, value: number): void {
  const bytes = readFileSync(path);
  bytes.writeUInt32BE(value, offset);
  writeFileSync(path, bytes);
}

describe('checkHeader', () => {
  it('passes the VACUUM INTO output of a live database', () => {
    const live = openFileDatabase(join(directory, 'home.db'));
    const copyPath = join(directory, 'database.sqlite');
    try {
      runMigrations(live, { clock, copyBeforeMigrating: { kind: 'none' } });
      fillVersionTwo(live.$client);
      live.run(sql`VACUUM INTO ${copyPath}`);
    } finally {
      live.$client.close();
    }

    expect(checkHeader(headerOf(copyPath))).toBeNull();
  });

  it('passes a database file written with the defaults', () => {
    expect(checkHeader(headerOf(databaseFile()))).toBeNull();
  });

  it('reads the header where it lies in a larger buffer', () => {
    const header = headerOf(databaseFile());
    const buffer = new Uint8Array(3 * SQLITE_HEADER_BYTES);
    buffer.set(header, SQLITE_HEADER_BYTES);

    expect(checkHeader(buffer.subarray(SQLITE_HEADER_BYTES, 2 * SQLITE_HEADER_BYTES))).toBeNull();
  });

  it.each([
    ['UTF-16le', "PRAGMA encoding = 'UTF-16le'"],
    ['UTF-16be', "PRAGMA encoding = 'UTF-16be'"],
    ['an application_id of 5', 'PRAGMA application_id = 5'],
    ['a user_version of 1', 'PRAGMA user_version = 1'],
  ])('fails a database with %s', (_case, pragma) => {
    const path = databaseFile((client) => client.exec(pragma));

    const failure = checkHeader(headerOf(path));

    expect(failure).toStrictEqual(HEADER_FAILURE);
    expect(Object.isFrozen(failure)).toBe(true);
  });

  it('fails a default cache size of 1000000 patched into byte 48, which SQLite still opens', () => {
    const path = databaseFile();
    patchField(path, DEFAULT_CACHE_SIZE_OFFSET, 1_000_000);

    expect(checkHeader(headerOf(path))).toStrictEqual(HEADER_FAILURE);
    // The test driver's build ignores the field when it opens the file, and VACUUM INTO carries it
    // into the next copy, so only the header shows it.
    const client = new Database(path);
    const copyPath = join(directory, 'carried.sqlite');
    try {
      expect(client.prepare('SELECT count(*) AS count FROM note').get()).toEqual({ count: 0 });
      client.prepare('VACUUM INTO ?').run(copyPath);
    } finally {
      client.close();
    }
    expect(readFileSync(copyPath).readUInt32BE(DEFAULT_CACHE_SIZE_OFFSET)).toBe(1_000_000);
  });

  it('fails a negative default cache size too', () => {
    const path = databaseFile();
    // -2000 as SQLite stores it: a 32-bit two's complement.
    patchField(path, DEFAULT_CACHE_SIZE_OFFSET, 0x1_0000_0000 - 2000);

    expect(checkHeader(headerOf(path))).toStrictEqual(HEADER_FAILURE);
  });

  it.each([
    ['99 bytes', (header: Uint8Array) => header.subarray(0, SQLITE_HEADER_BYTES - 1)],
    ['no bytes', () => new Uint8Array(0)],
    ['101 bytes', (header: Uint8Array) => Uint8Array.of(...header, 0)],
    [
      'a wrong magic',
      (header: Uint8Array) => {
        const changed = Uint8Array.from(header);
        // `SQLite format 4`
        changed[14] = 0x34;
        return changed;
      },
    ],
    [
      'a magic without its U+0000',
      (header: Uint8Array) => {
        const changed = Uint8Array.from(header);
        changed[15] = 0x20;
        return changed;
      },
    ],
  ])('throws for %s, which is no SQLite header', (_case, change) => {
    const header = change(headerOf(databaseFile()));

    expect(() => checkHeader(header)).toThrow(InvalidSqliteHeaderError);
    // A fixed message with a code and no data.
    expect(() => checkHeader(header)).toThrow(
      expect.objectContaining({
        code: 'invalidSqliteHeader',
        message: 'the bytes given are not a SQLite database header',
      }),
    );
  });
});

describe('checkCopyHeader', () => {
  it('leaves out user_version and application_id, which checkHeader still refuses', () => {
    const path = databaseFile((client) => {
      client.exec('PRAGMA application_id = 407');
      client.exec('PRAGMA user_version = -5');
    });

    expect(checkCopyHeader(headerOf(path))).toBeNull();
    expect(checkHeader(headerOf(path))).toStrictEqual(HEADER_FAILURE);
    expect(checkRestoreHeader(headerOf(path))).toStrictEqual(HEADER_FAILURE);
  });

  it('refuses every other field and byte that checkHeader refuses', () => {
    const utf16 = databaseFile((client) => client.exec("PRAGMA encoding = 'UTF-16le'"));
    const cacheSize = databaseFile();
    patchField(cacheSize, DEFAULT_CACHE_SIZE_OFFSET, 1_000_000);

    expect(checkCopyHeader(headerOf(utf16))).toStrictEqual(HEADER_FAILURE);
    expect(checkCopyHeader(headerOf(cacheSize))).toStrictEqual(HEADER_FAILURE);
    expect(() => checkCopyHeader(new Uint8Array(0))).toThrow(InvalidSqliteHeaderError);
  });
});

/** Offsets of the restore's rules (ADR-0014 §5). */
const WRITE_VERSION_OFFSET = 18;
const READ_VERSION_OFFSET = 19;
const SCHEMA_FORMAT_OFFSET = 44;

/** The header of a closed WAL database file with one table, as a B3 output has it. */
function walHeader(): Uint8Array {
  return Uint8Array.from(headerOf(databaseFile((client) => client.pragma('journal_mode = WAL'))));
}

/** `header` with byte `offset` set to `value`. */
function withByte(header: Uint8Array, offset: number, value: number): Uint8Array {
  const changed = Uint8Array.from(header);
  changed[offset] = value;
  return changed;
}

/** `header` with both file format versions set. */
function withVersions(header: Uint8Array, write: number, read: number): Uint8Array {
  return withByte(withByte(header, WRITE_VERSION_OFFSET, write), READ_VERSION_OFFSET, read);
}

/** `header` with the schema format number set to `value`. */
function withSchemaFormat(header: Uint8Array, value: number): Uint8Array {
  const changed = Uint8Array.from(header);
  new DataView(changed.buffer).setUint32(SCHEMA_FORMAT_OFFSET, value);
  return changed;
}

describe('checkRestoreHeader', () => {
  it('passes the header of a WAL database file, with file format versions 2 and format 4', () => {
    const header = walHeader();

    expect([header[WRITE_VERSION_OFFSET], header[READ_VERSION_OFFSET]]).toEqual([2, 2]);
    expect(new DataView(header.buffer).getUint32(SCHEMA_FORMAT_OFFSET)).toBe(4);
    expect(checkRestoreHeader(header)).toBeNull();
  });

  it.each([
    ['no bytes', () => new Uint8Array(0)],
    ['99 bytes', (header: Uint8Array) => header.subarray(0, SQLITE_HEADER_BYTES - 1)],
    ['a wrong magic', (header: Uint8Array) => withByte(header, 14, 0x34)],
  ])('fails %s as header, without throwing', (_case, change) => {
    expect(checkRestoreHeader(change(walHeader()))).toStrictEqual(HEADER_FAILURE);
  });

  it('fails a field that checkHeader fails', () => {
    const path = databaseFile((client) => client.exec('PRAGMA user_version = 1'));

    expect(checkRestoreHeader(headerOf(path))).toStrictEqual(HEADER_FAILURE);
  });

  // #501: only 2/2 is WAL mode. The setup would switch any other file with a `home.db-journal`.
  it.each([
    [1, 1],
    [1, 2],
    [2, 1],
    [0, 0],
    [3, 2],
    [2, 3],
  ])('fails the file format write version %i with the read version %i', (write, read) => {
    expect(checkRestoreHeader(withVersions(walHeader(), write, read))).toStrictEqual(
      HEADER_FAILURE,
    );
  });

  it('fails the header of a database file SQLite wrote with a rollback journal', () => {
    const header = headerOf(databaseFile());

    expect([header[WRITE_VERSION_OFFSET], header[READ_VERSION_OFFSET]]).toEqual([1, 1]);
    expect(checkRestoreHeader(header)).toStrictEqual(HEADER_FAILURE);
  });

  it.each([0, 5, 256, 261])('fails a schema format number of %i', (value) => {
    const failure = checkRestoreHeader(withSchemaFormat(walHeader(), value));

    expect(failure).toStrictEqual(HEADER_FAILURE);
    expect(Object.isFrozen(failure)).toBe(true);
  });

  it.each([1, 4])('passes a schema format number of %i', (value) => {
    expect(checkRestoreHeader(withSchemaFormat(walHeader(), value))).toBeNull();
  });

  it('reads the header where it lies in a larger buffer', () => {
    const buffer = new Uint8Array(3 * SQLITE_HEADER_BYTES);
    buffer.set(walHeader(), SQLITE_HEADER_BYTES);

    expect(
      checkRestoreHeader(buffer.subarray(SQLITE_HEADER_BYTES, 2 * SQLITE_HEADER_BYTES)),
    ).toBeNull();
  });
});

describe('isUnusedStagingHeader', () => {
  // R5 to R7 write with a journal in memory, and the header says 1/1 meanwhile (ADR-0053, #421).
  it.each([
    [2, 2],
    [1, 1],
  ])('is true for the file format versions %i and %i', (write, read) => {
    expect(isUnusedStagingHeader(withVersions(walHeader(), write, read))).toBe(true);
  });

  it.each<[string, (header: Uint8Array) => Uint8Array]>([
    ['99 bytes', (header) => header.subarray(0, SQLITE_HEADER_BYTES - 1)],
    ['a wrong magic', (header) => withByte(header, 14, 0x34)],
    ['a user_version of 1', (header) => withByte(header, 63, 1)],
    ['a file format write version of 3', (header) => withVersions(header, 3, 2)],
    ['a file format read version of 3', (header) => withVersions(header, 2, 3)],
    ['a schema format number of 5', (header) => withSchemaFormat(header, 5)],
  ])('is false for %s', (_case, change) => {
    expect(isUnusedStagingHeader(change(walHeader()))).toBe(false);
  });
});
