/**
 * Test-only: a Drizzle database whose statements stay active where they do on the app's
 * expo-sqlite database (#127), so CI sees what better-sqlite3 hides. Runs on Node only
 * (`node:sqlite`, experimental, with `setReturnArrays` from Node 22.16.0 on); import it from
 * `*.test.ts`.
 *
 * On expo-sqlite 58, each run of a statement resets it, binds its values and takes one step
 * (`NativeStatement.run` on iOS and Android); it then stays where it stopped until its next run,
 * its finalize or the close of the connection, and Drizzle finalizes none of the statements it
 * prepares. A statement stopped at a row is active. SQLite then refuses `VACUUM INTO` ("cannot
 * VACUUM - SQL statements in progress"), refuses `COMMIT` while a statement that writes, such as
 * `PRAGMA journal_mode = WAL`, is active (`SQLITE_BUSY`), and refuses `DROP TABLE` while any is
 * (`SQLITE_LOCKED`).
 *
 * The database is Drizzle's better-sqlite3 database over a stand-in for its client, built on
 * `node:sqlite`. better-sqlite3 itself cannot hold a statement active: it refuses every write while
 * one of its statements is paused at a row ("This database connection is busy executing a
 * query"). The stand-in steps each statement as the same Drizzle call steps it on expo-sqlite
 * (drizzle-orm 0.45.4, `expo-sqlite/session.js`). Per Drizzle call, what its better-sqlite3
 * session calls on the stand-in, and what its expo-sqlite session does:
 * - `db.run` and a builder's `.run()`: `run`; `executeSync` takes one step. So does `run` here.
 * - `db.get`: `get`; `executeSync().getFirstSync()` takes one step. So does `get` here.
 * - `db.all`: `all`; `executeSync().getAllSync()` reads to the end. So does `all` here.
 * - `db.values` and a builder's `.all()`: `raw().all`; `executeForRawResultSync().getAllSync()`
 *   reads to the end. So does `raw().all` here.
 * - A builder's `.get()`: `raw().get`; it reads like `values()` to the end and takes the first
 *   row. So does `raw().get` here.
 *
 * Like expo-sqlite, the connection starts with foreign keys off (`node:sqlite` turns them on by
 * default), so `setUpConnection` has to turn them on, as on the device.
 *
 * Not modelled: `db.transaction` (home-core runs its own `BEGIN IMMEDIATE`, `COMMIT` and
 * `ROLLBACK`; Drizzle's session would call a `transaction` the stand-in does not have), expo's
 * second step in `getFirstSync` after a first step without a row, and expo's error types: errors
 * are `node:sqlite`'s. Rows hold the same values as better-sqlite3's, but the object rows of
 * `db.get` and `db.all` have a null prototype, a BLOB comes back as a `Uint8Array`, and a text ends
 * at its first U+0000, as iOS expo-sqlite reads it (`String(cString:)`); better-sqlite3 keeps
 * every byte, as Android expo-sqlite does.
 *
 * Keep it in step with Drizzle and expo-sqlite: on every upgrade of drizzle-orm or expo-sqlite,
 * check it again against `drizzle-orm/expo-sqlite/session.js` and expo's native `run`, `step`
 * and `getAll` (`NativeStatement.kt`, `NativeStatement.swift`).
 */
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import type Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { SyncDatabase } from '../database/types';

/** What `run` returns, as better-sqlite3's `RunResult` has it: read right after the step. */
const RUN_RESULT_SQL = 'SELECT changes() AS changes, last_insert_rowid() AS lastInsertRowid';

/** One statement the stand-in prepared, stepped as the file comment describes. */
class ExpoLikeStatement {
  readonly #statement: StatementSync;
  readonly #runResult: StatementSync;
  #raw = false;
  /** The current run, kept so the statement stays where it stopped, as on expo-sqlite. */
  #cursor: Iterator<unknown> | undefined;
  #active = false;

  constructor(statement: StatementSync, runResult: StatementSync) {
    this.#statement = statement;
    this.#runResult = runResult;
  }

  /** True while the last run stopped at a row and was not read to the end. */
  get isActive(): boolean {
    return this.#active;
  }

  /** Rows as value arrays from now on; Drizzle's session asks for them for every builder. */
  raw(): this {
    this.#raw = true;
    return this;
  }

  /** One step: a statement that returns a row stays active. */
  run(...params: SQLInputValue[]): unknown {
    this.firstRow(params);
    return this.#runResult.get();
  }

  /** `db.get` (objects): one step, active after a row. A builder's `.get()` (raw): to the end. */
  get(...params: SQLInputValue[]): unknown {
    return this.#raw ? this.allRows(params)[0] : this.firstRow(params);
  }

  /** To the end, so the statement is no longer active. */
  all(...params: SQLInputValue[]): unknown[] {
    return this.allRows(params);
  }

  /** Starts a new run, which resets the last one as `NativeStatement.run` does, and steps once. */
  private firstRow(params: readonly SQLInputValue[]): unknown {
    const first = this.start(params).next();
    this.#active = first.done !== true;
    return first.done === true ? undefined : first.value;
  }

  private allRows(params: readonly SQLInputValue[]): unknown[] {
    const cursor = this.start(params);
    const rows: unknown[] = [];
    for (let next = cursor.next(); next.done !== true; next = cursor.next()) rows.push(next.value);
    return rows;
  }

  /** A new run; until a step returns a row, the statement is not active (also after an error). */
  private start(params: readonly SQLInputValue[]): Iterator<unknown> {
    this.#active = false;
    this.#statement.setReturnArrays(this.#raw);
    this.#cursor = this.#statement.iterate(...params);
    return this.#cursor;
  }
}

/**
 * The stand-in for the better-sqlite3 `Database` Drizzle's session gets; the session only calls
 * `prepare`. Like expo-sqlite's `NativeDatabase`, it keeps every statement it prepared until the
 * connection closes, so none is finalized, and so stopped, by the garbage collector.
 */
class ExpoLikeClient {
  readonly #database: DatabaseSync;
  readonly #runResult: StatementSync;
  readonly #statements: ExpoLikeStatement[] = [];

  constructor(path: string, options: ExpoLikeOptions) {
    // expo-sqlite opens with SQLite's default, foreign keys off; node:sqlite turns them on.
    this.#database = new DatabaseSync(path, {
      enableForeignKeyConstraints: false,
      enableDoubleQuotedStringLiterals: options.doubleQuotedStrings === true,
    });
    this.#runResult = this.#database.prepare(RUN_RESULT_SQL);
  }

  prepare(source: string): ExpoLikeStatement {
    const statement = new ExpoLikeStatement(this.#database.prepare(source), this.#runResult);
    this.#statements.push(statement);
    return statement;
  }

  activeStatements(): number {
    return this.#statements.filter((statement) => statement.isActive).length;
  }

  close(): void {
    this.#database.close();
  }
}

/** How `openExpoLikeDatabase` opens the connection. */
export interface ExpoLikeOptions {
  /**
   * Reads a double-quoted name that matches no column as a string, as expo-sqlite 58.0.18's
   * SQLite 3.53.3 does: it is built with SQLite's default `SQLITE_DQS=3`. Off by default, as in
   * node:sqlite and better-sqlite3; a test turns it on to see what the app's SQLite does.
   */
  readonly doubleQuotedStrings?: boolean;
}

/** What `openExpoLikeDatabase` returns. */
export interface ExpoLikeDatabase {
  /** The Drizzle database over the stand-in. */
  readonly db: SyncDatabase;
  /**
   * How many statements stopped at a row and were not read to the end: the ones expo-sqlite
   * leaves active. The stand-in counts them itself; `vacuumIntoError` asks SQLite instead.
   */
  activeStatements(): number;
  /** Closes the connection; call it when the test is done. */
  close(): void;
}

/**
 * Opens `path` (`:memory:`, or a file that is created if missing) through the stand-in. Unlike
 * `openFileDatabase`, it does not run `setUpConnection`: the tests of #127 run it, since whether it
 * leaves a statement active is what they check. `options` as `ExpoLikeOptions` describes.
 */
export function openExpoLikeDatabase(
  path: string,
  options: ExpoLikeOptions = {},
): ExpoLikeDatabase {
  const client = new ExpoLikeClient(path, options);
  // The cast stands for the part of better-sqlite3's `Database` Drizzle's session uses, which is
  // what the stand-in has (see the file comment).
  const db = drizzle({ client: client as unknown as Database.Database });
  return { db, activeStatements: () => client.activeStatements(), close: () => client.close() };
}

/**
 * The error `VACUUM INTO path` throws on `db`, or null if it wrote the copy. SQLite refuses it
 * while any other statement of the connection is active, so a test asks with it whether one is.
 * `path` must not exist yet.
 */
export function vacuumIntoError(db: SyncDatabase, path: string): unknown {
  try {
    db.run(sql`VACUUM INTO ${path}`);
    return null;
  } catch (error) {
    return error;
  }
}
