/**
 * Reading SQLite's primary result code from a driver error (ADR-0013 §4). The code may sit on the
 * error itself or on its cause chain: home-core wraps a driver error in a `DatabaseError`, and
 * Drizzle (drizzle-orm 0.45.4, #45) wraps it for `db.run(…)` in a `DrizzleError` ("Failed to run
 * the query '<sql>'") and for an async query in a `DrizzleQueryError` (query and parameters).
 * `get`, `all` and the query builder throw the driver's error itself.
 *
 * The driver's error comes in two shapes:
 * - better-sqlite3 (tests): `code` is the name of the result code, extended where SQLite has one
 *   (`SQLITE_CONSTRAINT_FOREIGNKEY`). Its first two `_` segments are the primary code.
 * - expo-sqlite 58.0.18 (the app): every SQLite error has `code` `ERR_INTERNAL_SQLITE_ERROR`
 *   (`SQLiteErrorException` in `ios/Exceptions.swift`, `android/.../SQLExceptions.kt`). The
 *   number is only in the message, which starts with `Error code <n>: ` before SQLite's own text
 *   (`sqliteErrorMessage` in `ios/SQLiteResult.swift`, `android/src/main/cpp/SQLiteError.h`).
 *   When expo-modules-core 58.1.0 wraps the exception, the wrapper's text comes first and the
 *   prefix follows its first `\n→ Caused by: ` (`ios/Core/Exceptions/Exception.swift`,
 *   `android/.../exception/CodedException.kt`). `exec` throws SQLite's text without the prefix;
 *   home-core runs no SQL through it. The device checks in nordbriselabs/heimro#9 are still
 *   to confirm this shape on iOS and Android.
 *
 * Nothing else is read, so no SQL, parameter or stored value can pass for a code: a Drizzle
 * wrapper is skipped whole, and a message only for expo's code and only where expo writes the
 * prefix. Both shapes return a name from the same closed set, SQLite's primary error codes. Any
 * other shape or name reads as no code, which the callers treat as a generic error. So does a
 * result that is no error (`SQLITE_OK`, `SQLITE_NOTICE`, `SQLITE_WARNING`, `SQLITE_ROW`,
 * `SQLITE_DONE`): that is the safe side for B3, where ADR-0013 §3 counts every unlisted code as
 * damage.
 */

import { DrizzleError, DrizzleQueryError } from 'drizzle-orm';
import type { StorageFailure } from './errors';

/**
 * SQLite's primary error codes by number (`sqlite3.h` of SQLite 3.53.3 in expo-sqlite). The
 * results that are no error (0, 27, 28, 100, 101) are left out on purpose (see the module comment).
 */
const PRIMARY_ERROR_CODES = [
  [1, 'SQLITE_ERROR'],
  [2, 'SQLITE_INTERNAL'],
  [3, 'SQLITE_PERM'],
  [4, 'SQLITE_ABORT'],
  [5, 'SQLITE_BUSY'],
  [6, 'SQLITE_LOCKED'],
  [7, 'SQLITE_NOMEM'],
  [8, 'SQLITE_READONLY'],
  [9, 'SQLITE_INTERRUPT'],
  [10, 'SQLITE_IOERR'],
  [11, 'SQLITE_CORRUPT'],
  [12, 'SQLITE_NOTFOUND'],
  [13, 'SQLITE_FULL'],
  [14, 'SQLITE_CANTOPEN'],
  [15, 'SQLITE_PROTOCOL'],
  [16, 'SQLITE_EMPTY'],
  [17, 'SQLITE_SCHEMA'],
  [18, 'SQLITE_TOOBIG'],
  [19, 'SQLITE_CONSTRAINT'],
  [20, 'SQLITE_MISMATCH'],
  [21, 'SQLITE_MISUSE'],
  [22, 'SQLITE_NOLFS'],
  [23, 'SQLITE_AUTH'],
  [24, 'SQLITE_FORMAT'],
  [25, 'SQLITE_RANGE'],
  [26, 'SQLITE_NOTADB'],
] as const;

/** The name of one of SQLite's primary error codes, as `sqliteErrorCode` returns it. */
export type SqlitePrimaryCode = (typeof PRIMARY_ERROR_CODES)[number][1];

/** SQLite's result code for "database or disk is full". */
export const SQLITE_FULL = 'SQLITE_FULL' satisfies SqlitePrimaryCode;

const PRIMARY_CODE_NAMES: ReadonlyMap<number, SqlitePrimaryCode> = new Map(PRIMARY_ERROR_CODES);

const KNOWN_NAMES: ReadonlySet<string> = new Set(PRIMARY_CODE_NAMES.values());

/**
 * How many errors of a chain are read, the first one included. home-core's longest chain has three
 * (`DatabaseError` → `DrizzleError` → driver error); the bound is there so a cycle ends.
 */
const MAX_CHAIN_LENGTH = 8;

/** better-sqlite3's `code`; the match is its primary code (the first two `_` segments). */
const BETTER_SQLITE3_CODE = /^SQLITE_[A-Z]+/;

/** The `code` of every SQLite error from expo-sqlite; never a result code itself. */
const EXPO_SQLITE_ERROR = 'ERR_INTERNAL_SQLITE_ERROR';

/** expo's prefix before SQLite's text. Five digits fit every extended code. */
const EXPO_RESULT_PREFIX = /^Error code (\d{1,5}): /;

/** expo-modules-core's separator between a wrapping exception's text and its cause's. */
const EXPO_CAUSE_SEPARATOR = '\n→ Caused by: ';

/** An extended result code keeps its primary code in the low eight bits. */
const PRIMARY_CODE_MASK = 0xff;

/**
 * The primary result code of `error` (`SQLITE_FULL`, `SQLITE_CONSTRAINT` …), or null. The first
 * error on the cause chain that states one decides.
 *
 * A caller that may get a `DatabaseError` home-core already classified checks its
 * `StorageFailure` first and lets it stand (ADR-0013 §4). Today every `storage-full` comes from
 * `isStorageFull`, so `SQLITE_FULL` is on its chain and this function agrees with it.
 */
export function sqliteErrorCode(error: unknown): SqlitePrimaryCode | null {
  let current = error;
  for (let read = 0; read < MAX_CHAIN_LENGTH && isObject(current); read += 1) {
    const code = isDrizzleWrapper(current) ? null : ownPrimaryCode(current);
    if (code !== null) return code;
    current = current['cause'];
  }
  return null;
}

/** True if `error` reports that the database or the disk is full. */
export const isStorageFull = (error: unknown): boolean => sqliteErrorCode(error) === SQLITE_FULL;

/** The primary code an error states itself, in better-sqlite3's or expo-sqlite's shape, or null. */
function ownPrimaryCode(error: Readonly<Record<string, unknown>>): SqlitePrimaryCode | null {
  const code = error['code'];
  if (typeof code !== 'string') return null;
  if (code === EXPO_SQLITE_ERROR) return expoPrimaryCode(error['message']);
  const name = BETTER_SQLITE3_CODE.exec(code)?.[0];
  return name !== undefined && isPrimaryCode(name) ? name : null;
}

/** The primary code in an expo-sqlite message, or null if the prefix is not where expo writes it. */
function expoPrimaryCode(message: unknown): SqlitePrimaryCode | null {
  if (typeof message !== 'string') return null;
  const digits = resultCodeDigits(message) ?? resultCodeDigits(textAfterFirstCause(message));
  if (digits === null) return null;
  return PRIMARY_CODE_NAMES.get(Number(digits) & PRIMARY_CODE_MASK) ?? null;
}

/** The digits of expo's prefix at the start of `text`, or null. */
function resultCodeDigits(text: string): string | null {
  return EXPO_RESULT_PREFIX.exec(text)?.[1] ?? null;
}

/** The text after the first `\n→ Caused by: `, or '' if there is none. */
function textAfterFirstCause(message: string): string {
  const separator = message.indexOf(EXPO_CAUSE_SEPARATOR);
  return separator === -1 ? '' : message.slice(separator + EXPO_CAUSE_SEPARATOR.length);
}

function isPrimaryCode(name: string): name is SqlitePrimaryCode {
  return KNOWN_NAMES.has(name);
}

/**
 * Drizzle's wrappers. Their messages hold the query's SQL or parameters, so only their cause is
 * read, whatever fields a later Drizzle version adds to them. `instanceof` assumes a single copy
 * of drizzle-orm. Should a second one slip in, their messages are still not read: only an error
 * with expo's `code` has its message read, and the wrappers carry no `code` (pinned by the tests).
 */
function isDrizzleWrapper(error: object): boolean {
  return error instanceof DrizzleError || error instanceof DrizzleQueryError;
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null;
}

/** `storage-full` with `bytesNeeded` if `error` is `SQLITE_FULL`, otherwise a generic `error`. */
export function storageFailure(error: unknown, bytesNeeded: number): StorageFailure {
  return isStorageFull(error) ? { reason: 'storage-full', bytesNeeded } : { reason: 'error' };
}
