/**
 * ADR-0012 R4 (b) over the SQLite database header: the first 100 bytes of the file, which the
 * app reads before it opens the copy.
 *
 * The values come from the header bytes, not from pragmas. They are the same values, but
 * `PRAGMA default_cache_size` returns no row in a build with `SQLITE_OMIT_DEPRECATED` (such as
 * better-sqlite3's), while a build without it applies the header's value and `VACUUM INTO` carries
 * it into the next backup. The bytes read the same in every build. Each field is the reference's
 * value: migrations cannot set any of them, since the bundle test refuses every PRAGMA except
 * `defer_foreign_keys`.
 *
 * The header is authoritative because the file is closed and has no WAL when it is read: B3 reads
 * the closed `VACUUM INTO` output, a restore the staged file. B3 runs `checkCopyHeader`, which
 * leaves out `user_version` and `application_id`, since B3 sets both to 0 after the read
 * (ADR-0055 §5). It also leaves bytes 18 and 19 (the file format versions) and the schema format
 * number unchecked, since that header is SQLite's own. A restore runs `checkRestoreHeader`:
 * `checkHeader`, which is R4 (b) in full, and the rules for those numbers (ADR-0014 §5).
 *
 * Layout as SQLite 3.53.3 (expo-sqlite 58.0.18) defines it: the magic `SQLite format 3` and
 * U+0000 at offset 0 (`SQLITE_FILE_HEADER`), then 4-byte big-endian fields at offset
 * 36 + 4 × index (`BTREE_DEFAULT_CACHE_SIZE` 3, `BTREE_TEXT_ENCODING` 5, `BTREE_USER_VERSION` 6,
 * `BTREE_APPLICATION_ID` 8). Internal, except what `src/index.ts` exports: `SQLITE_HEADER_BYTES`,
 * since the app's adapters read the bytes; `checkRestoreHeader`, which a restore runs before it
 * creates `home.db` (ADR-0055 §2); and `isUnusedStagingHeader` for what a restore left behind.
 */
import { checkFailure, type CheckFailure } from './check-failure';

/** How many bytes the SQLite database header has. */
export const SQLITE_HEADER_BYTES = 100;

/** The first 16 bytes of every SQLite database file: `SQLite format 3` and U+0000. */
const MAGIC = 'SQLite format 3\u0000';

/** Offsets of the two fields that hold the number of a passed restore (ADR-0055 §1). */
export const USER_VERSION_OFFSET = 60;
export const APPLICATION_ID_OFFSET = 68;

/** A field a check reads: its offset in the header, and the only value the check accepts. */
interface RequiredField {
  readonly offset: number;
  readonly value: number;
}

/** The fields B3 checks, in the bytes read before it reset the other two (`checkCopyHeader`). */
const COPY_FIELDS: readonly RequiredField[] = [
  // The default page cache size: 0, so SQLite's own default applies.
  { offset: 48, value: 0 },
  // The text encoding: 1 is UTF-8 (2 and 3 are UTF-16).
  { offset: 56, value: 1 },
];

/** The fields R4 (b) checks. */
const REQUIRED_FIELDS: readonly RequiredField[] = [
  ...COPY_FIELDS,
  { offset: USER_VERSION_OFFSET, value: 0 },
  { offset: APPLICATION_ID_OFFSET, value: 0 },
];

/**
 * The file format write and read version (bytes 18 and 19) of a database in WAL mode; 1 is a
 * rollback journal. Also the highest version SQLite opens read-write.
 */
const WAL_FILE_FORMAT_VERSION = 2;

/** Offsets of the file format write and read versions, one byte each. */
const FILE_FORMAT_WRITE_VERSION_OFFSET = 18;
const FILE_FORMAT_READ_VERSION_OFFSET = 19;

/** Offset of the schema format number, a 4-byte big-endian value. */
const SCHEMA_FORMAT_OFFSET = 44;

/** The schema format numbers SQLite 3.53.3 reads (`SQLITE_MAX_FILE_FORMAT` is 4). */
const MIN_SCHEMA_FORMAT = 1;
const MAX_SCHEMA_FORMAT = 4;

/**
 * The bytes given are not a SQLite database header at all: not exactly 100 bytes, or without the
 * magic. They are what the app's adapter read, so ADR-0013 (section 2) counts this as tooling,
 * not as damage of the copy. B3 meets it through `checkCopyHeader`, mapped as `error` (an error
 * without a SQLite result code). `checkHeader` throws it too, but a restore never meets it:
 * `checkRestoreHeader` checks these bytes first and gives `header`, since they are the backup's.
 * Kept out of the public API; it carries no data.
 */
export class InvalidSqliteHeaderError extends Error {
  override readonly name = 'InvalidSqliteHeaderError';
  readonly code = 'invalidSqliteHeader';

  constructor() {
    super('the bytes given are not a SQLite database header');
  }
}

/**
 * R4 (b): a `header` failure unless the text encoding is UTF-8 and `user_version`,
 * `application_id` and the default cache size are 0, as in the reference; null when they are.
 * A pure function over the bytes.
 *
 * @throws {InvalidSqliteHeaderError} when `header` is not exactly 100 bytes or lacks the magic.
 */
export function checkHeader(header: Uint8Array): CheckFailure | null {
  return checkFields(header, REQUIRED_FIELDS);
}

/**
 * The header check of B3 (ADR-0055 §5): `checkHeader` without `user_version` and `application_id`.
 * `VACUUM INTO` copies the number of a passed restore into both. The bytes were read before B3 set
 * the two fields to 0 and read them back (`check-copy.ts`), so here they say nothing about the
 * backup. A restore never uses this: it checks the backup's bytes with `checkRestoreHeader`.
 *
 * @throws {InvalidSqliteHeaderError} when `header` is not exactly 100 bytes or lacks the magic.
 */
export function checkCopyHeader(header: Uint8Array): CheckFailure | null {
  return checkFields(header, COPY_FIELDS);
}

function checkFields(header: Uint8Array, required: readonly RequiredField[]): CheckFailure | null {
  if (!isSqliteHeader(header)) throw new InvalidSqliteHeaderError();
  const fields = new DataView(header.buffer, header.byteOffset, header.byteLength);
  // DataView reads big-endian by default, as SQLite stores the fields.
  const matches = required.every(({ offset, value }) => fields.getUint32(offset) === value);
  return matches ? null : checkFailure('header');
}

/** True for exactly 100 bytes that start with the magic. */
export function isSqliteHeader(header: Uint8Array): boolean {
  if (header.length !== SQLITE_HEADER_BYTES) return false;
  return [...MAGIC].every((character, index) => header[index] === character.charCodeAt(0));
}

/**
 * R4 (b) of a restore (ADR-0014 §5), on the header bytes of the closed staged file, before the
 * open port is called: a `header` failure unless every rule holds, null when they do. Pure.
 * 1. exactly 100 bytes with the magic: the file passed R3, so other bytes are the backup's, not
 *    the adapter's error as in B3;
 * 2. the fields of `checkHeader`;
 * 3. the file format write and read versions (bytes 18 and 19) both 2, which is WAL mode (ADR-0014,
 *    addendum of #501): the setup would switch any other file to WAL through a `home.db-journal`,
 *    whose delete SQLite does not sync, so a power loss could bring it back and roll old pages into
 *    the data. A write version above 2 opens the file read-only, so the setup would fail with a
 *    listed code on every retry;
 * 4. the schema format number at offset 44 from 1 to 4, compared as the whole 32-bit value
 *    (SQLite reads only its low byte, so 256 would pass as 0 and 261 fail as 5).
 *
 * B3 output (WAL mode, format 4) passes every rule, so no backup an app writes is rejected.
 */
export function checkRestoreHeader(header: Uint8Array): CheckFailure | null {
  const isAccepted =
    isSqliteHeader(header) &&
    checkHeader(header) === null &&
    fileFormatVersions(header).every((version) => version === WAL_FILE_FORMAT_VERSION) &&
    hasReadableSchemaFormat(header);
  return isAccepted ? null : checkFailure('header');
}

/**
 * Whether `header` is one that a restore which ended early leaves in its `restore-staging/`: the
 * rules of `checkRestoreHeader`, but with file format versions below 2 too. R5 to R7 write to the
 * staged copy with a journal in memory, and its header says 1 and 1 until the switch back to WAL
 * (ADR-0053, addendum of #421). Never use it to accept a backup.
 */
export function isUnusedStagingHeader(header: Uint8Array): boolean {
  return (
    isSqliteHeader(header) &&
    checkHeader(header) === null &&
    fileFormatVersions(header).every((version) => version <= WAL_FILE_FORMAT_VERSION) &&
    hasReadableSchemaFormat(header)
  );
}

/** The file format write and read versions of a header of exactly 100 bytes. */
function fileFormatVersions(header: Uint8Array): readonly number[] {
  const fields = new DataView(header.buffer, header.byteOffset, header.byteLength);
  return [
    fields.getUint8(FILE_FORMAT_WRITE_VERSION_OFFSET),
    fields.getUint8(FILE_FORMAT_READ_VERSION_OFFSET),
  ];
}

/** Rule 4 of `checkRestoreHeader`, on a header of exactly 100 bytes. */
function hasReadableSchemaFormat(header: Uint8Array): boolean {
  const fields = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const schemaFormat = fields.getUint32(SCHEMA_FORMAT_OFFSET);
  return schemaFormat >= MIN_SCHEMA_FORMAT && schemaFormat <= MAX_SCHEMA_FORMAT;
}
