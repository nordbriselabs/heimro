/**
 * Test-only: the `OpenCheckCopy` port of B3 on Node, the stand-in for the app's expo-sqlite
 * adapter (ADR-0012 R4 (a)), with the variants the tests of #124 need. Runs on Node only; import
 * it from `*.test.ts`.
 */
import { closeSync, openSync, readSync } from 'node:fs';
import Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { CheckCopy, OpenCheckCopy } from '../backup/check-copy';
import { SQLITE_HEADER_BYTES } from '../backup/checks/header';
import type { SyncDatabase } from '../database/types';
import { openExpoLikeDatabase } from './expo-like-database';

/** Which driver opens the copy. */
export type CheckCopyDriver = 'better-sqlite3' | 'expo-like';

/** How `nodeCheckCopies` opens and closes each copy. */
export interface NodeCheckCopyOptions {
  /** By default better-sqlite3; `expo-like` keeps statements active as expo-sqlite does. */
  readonly driver?: CheckCopyDriver;
  /** Wraps the copy's database, e.g. with `failingWhen`; by default the database itself. */
  readonly wrap?: (db: SyncDatabase) => SyncDatabase;
  /** Leaves out `trusted_schema = OFF` and `cell_size_check = ON`, as a faulty adapter would. */
  readonly unhardened?: boolean;
  /** Changes the header bytes read, as a faulty adapter or a changed file would. */
  readonly editHeader?: (header: Uint8Array) => Uint8Array;
  /** If set, `close()` closes the connection and then rejects with it. */
  readonly closeError?: unknown;
}

/** One close of a copy, as `nodeCheckCopies` records it. */
export interface RecordedClose {
  /** Statements left active when it closed: expo-sqlite's view; always 0 on better-sqlite3. */
  readonly activeStatements: number;
}

/** What `nodeCheckCopies` returns. */
export interface NodeCheckCopies {
  readonly open: OpenCheckCopy;
  /** The paths opened so far, in order. */
  readonly opened: readonly string[];
  /** Every close so far, in order, also those that rejected. */
  readonly closes: readonly RecordedClose[];
}

/** A connection the opener made, with how to close it. */
interface Connection {
  readonly db: SyncDatabase;
  activeStatements(): number;
  close(): void;
}

/**
 * An `OpenCheckCopy` as the app's adapter works: reads the header bytes of the closed file, opens
 * a new connection, sets `trusted_schema = OFF` and `cell_size_check = ON`, and loads the schema
 * with `SELECT count(*) FROM sqlite_schema`, all before home-core runs anything on it.
 */
export function nodeCheckCopies(options: NodeCheckCopyOptions = {}): NodeCheckCopies {
  const opened: string[] = [];
  const closes: RecordedClose[] = [];
  const open: OpenCheckCopy = (path) => {
    opened.push(path);
    const read = readHeader(path, SQLITE_HEADER_BYTES);
    const header = options.editHeader === undefined ? read : options.editHeader(read);
    const connection = connect(path, options);
    const copy: CheckCopy = {
      header,
      db: (options.wrap ?? ((db) => db))(connection.db),
      close: () => {
        closes.push({ activeStatements: connection.activeStatements() });
        connection.close();
        return 'closeError' in options ? Promise.reject(options.closeError) : Promise.resolve();
      },
    };
    return Promise.resolve({ status: 'opened', copy });
  };
  return { open, opened, closes };
}

/** An `OpenCheckCopy` whose schema load timed out; it opens nothing. */
export const timedOutCheckCopy: OpenCheckCopy = () => Promise.resolve({ status: 'timed-out' });

/** The first `bytes` bytes of the file at `path` (fewer if it is shorter). */
function readHeader(path: string, bytes: number): Uint8Array {
  const header = new Uint8Array(bytes);
  const descriptor = openSync(path, 'r');
  try {
    const read = readSync(descriptor, header, 0, bytes, 0);
    return header.subarray(0, read);
  } finally {
    closeSync(descriptor);
  }
}

function connect(path: string, options: NodeCheckCopyOptions): Connection {
  if (options.driver === 'expo-like') {
    // Double-quoted strings on, as in the app's SQLite (`SQLITE_DQS=3`).
    const expoLike = openExpoLikeDatabase(path, { doubleQuotedStrings: true });
    if (options.unhardened !== true) {
      expoLike.db.run(sql`PRAGMA trusted_schema = OFF`);
      expoLike.db.run(sql`PRAGMA cell_size_check = ON`);
    }
    expoLike.db.all(sql`SELECT count(*) FROM sqlite_schema`);
    return expoLike;
  }
  const client = new Database(path);
  if (options.unhardened !== true) {
    client.pragma('trusted_schema = OFF');
    client.pragma('cell_size_check = ON');
  }
  client.prepare('SELECT count(*) FROM sqlite_schema').get();
  return { db: drizzle({ client }), activeStatements: () => 0, close: () => client.close() };
}
