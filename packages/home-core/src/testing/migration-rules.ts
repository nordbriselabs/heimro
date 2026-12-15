/**
 * Test-only: the rules every bundled migration must follow (ADR-0011, point 4), checked by the
 * bundle test.
 *
 * Forbidden statements fail or do nothing inside the runner's transaction, or break what later
 * steps rely on. Only the keyword a statement **starts** with counts (founder decision F1 = (a) on
 * #45), so the `BEGIN … END` of a `CREATE TRIGGER` stays allowed. The rule is stricter than the
 * ADR's list, which would have holes otherwise:
 * - `END` (a synonym of `COMMIT`) and `RELEASE` end a transaction or savepoint too.
 * - `ATTACH` and `DETACH` cannot run inside a transaction and reach outside the database.
 * - `EXPLAIN` would let a pragma through: `EXPLAIN PRAGMA <flag> = …` sets the flag.
 * - Every `PRAGMA` except `defer_foreign_keys` is forbidden: `user_version` and `application_id`
 *   would break every later backup (ADR-0012 R4 (b)), and `writable_schema`, `trusted_schema`,
 *   `synchronous` and the rest are connection settings, not schema.
 * - A statement whose first token is not a plain word fails closed, so a leading byte order mark
 *   or other character SQLite might skip cannot hide a keyword.
 */
import type Database from 'better-sqlite3';
import { skipTrivia, splitStatements } from '../migrations/statements';

/** Statements that end, open or nest a transaction, cannot run inside one, or reach outside. */
const FORBIDDEN_KEYWORDS = new Set([
  'attach',
  'begin',
  'commit',
  'detach',
  'end',
  // SQLite applies a flag pragma while it prepares `EXPLAIN PRAGMA …`, and the change outlives a
  // ROLLBACK. drizzle-kit never writes EXPLAIN.
  'explain',
  'release',
  'rollback',
  'savepoint',
  'vacuum',
]);

/** The only pragma a migration may set: it resets at commit (ADR-0011, point 4). */
const ALLOWED_PRAGMAS = new Set(['defer_foreign_keys']);

/** What `forbiddenStatements` reports for a statement whose first token is not a plain word. */
export const UNREADABLE_START = 'unreadable start';

/** The closing quote for each way SQLite quotes an identifier. */
const CLOSING_QUOTE: Readonly<Record<string, string>> = { '"': '"', "'": "'", '`': '`', '[': ']' };

const BARE_WORD = /^[A-Za-z0-9_$]+/;

/** A statement of a migration that the runner's transaction cannot hold. */
export interface ForbiddenStatement {
  /** Position of the chunk in the file, as `splitStatements` counts it. */
  readonly index: number;
  /**
   * What it starts with, in lower case: `begin`, `attach`, … or `pragma <name>` (`pragma` alone if
   * the name cannot be read), or `UNREADABLE_START`.
   */
  readonly statement: string;
}

/** A word or identifier read from SQL, and the position right after it. */
interface Token {
  readonly word: string;
  readonly end: number;
}

/** The bare word that starts at `position`, in lower case, or null if none starts there. */
function readBareWord(sql: string, position: number): Token | null {
  const match = BARE_WORD.exec(sql.slice(position));
  return match === null ? null : { word: match[0].toLowerCase(), end: position + match[0].length };
}

/**
 * The bare or quoted identifier that starts at `position`, in lower case without its quotes, or
 * null if none starts there. A doubled closing quote inside stands for the quote itself.
 */
function readIdentifier(sql: string, position: number): Token | null {
  const close = CLOSING_QUOTE[sql.charAt(position)];
  if (close === undefined) return readBareWord(sql, position);
  let word = '';
  let from = position + 1;
  for (;;) {
    const end = sql.indexOf(close, from);
    if (end === -1) return null;
    word += sql.slice(from, end);
    const doubledQuote = close !== ']' && sql.charAt(end + 1) === close;
    if (!doubledQuote) return { word: word.toLowerCase(), end: end + 1 };
    word += close;
    from = end + 2;
  }
}

/** The identifier after the trivia that follows `position`, or null. */
function nextIdentifier(sql: string, position: number): Token | null {
  const start = skipTrivia(sql, position);
  return start === -1 ? null : readIdentifier(sql, start);
}

/** The pragma name of `PRAGMA [schema.]name` whose `PRAGMA` keyword ends at `position`. */
function pragmaName(sql: string, position: number): string | null {
  const first = nextIdentifier(sql, position);
  if (first === null) return null;
  const dot = skipTrivia(sql, first.end);
  if (dot === -1 || sql.charAt(dot) !== '.') return first.word;
  return nextIdentifier(sql, dot + 1)?.word ?? null;
}

/**
 * Where the first keyword of `text` starts, or -1 if there is none. SQLite skips empty
 * statements, so a run of `;` mixed with white space and comments before it does not count:
 * `;COMMIT` runs a COMMIT.
 */
function firstKeywordStart(text: string): number {
  let position = skipTrivia(text);
  while (position !== -1 && text.charAt(position) === ';') {
    position = skipTrivia(text, position + 1);
  }
  return position;
}

/** What the statement `text` starts with, if the runner's transaction cannot hold it. */
function forbiddenStart(text: string): string | null {
  const start = firstKeywordStart(text);
  // Nothing but semicolons: no keyword to hide; the one-statement check rejects the chunk.
  if (start === -1) return null;
  const keyword = readBareWord(text, start);
  if (keyword === null) return UNREADABLE_START;
  if (FORBIDDEN_KEYWORDS.has(keyword.word)) return keyword.word;
  if (keyword.word !== 'pragma') return null;
  const name = pragmaName(text, keyword.end);
  if (name === null) return 'pragma';
  return ALLOWED_PRAGMAS.has(name) ? null : `pragma ${name}`;
}

/**
 * The statements in a migration's `sql` that start with a forbidden keyword, set a pragma other
 * than `defer_foreign_keys`, or start with something other than a plain word, in file order.
 * Comments and empty statements (`;`) before the keyword do not hide it; keywords inside a
 * statement (a trigger's `BEGIN … END`) do not count.
 */
export function forbiddenStatements(sql: string): readonly ForbiddenStatement[] {
  return splitStatements(sql).flatMap(({ index, text }) => {
    const statement = forbiddenStart(text);
    return statement === null ? [] : [{ index, statement }];
  });
}

/**
 * Connection settings no migration may change. A change here survives a ROLLBACK, so the static
 * rule above is backed by reading them before and after running the chunks.
 */
const CONNECTION_PRAGMAS = [
  'foreign_keys',
  'journal_mode',
  'synchronous',
  'secure_delete',
  'ignore_check_constraints',
  'query_only',
  'trusted_schema',
  'cell_size_check',
  'recursive_triggers',
  'legacy_alter_table',
] as const;

/** The value of each connection setting a migration must leave alone, by pragma name. */
export function readConnectionPragmas(
  client: Database.Database,
): Readonly<Record<string, unknown>> {
  // The names come from the fixed list above, never from input.
  return Object.fromEntries(
    CONNECTION_PRAGMAS.map((name) => [name, client.pragma(name, { simple: true })]),
  );
}

/** better-sqlite3's messages for a chunk that does not hold exactly one statement. */
const MORE_THAN_ONE = 'more than one statement';
const NO_STATEMENT = 'contains no statements';

/**
 * Runs the statements of a migration's `sql` on `client`, one `prepare` per chunk, as the runner
 * will. Throws if a chunk holds more than one statement or none: on the device a driver may run
 * only the first statement of a chunk, or none, without an error (ADR-0011, point 4), and
 * better-sqlite3 is the one that refuses. Errors of the SQL itself propagate unchanged.
 *
 * @returns The index of every chunk whose statement returns rows (better-sqlite3's `reader`): a
 *   `SELECT`, a pragma that reads, a write with `RETURNING`. The runner runs each chunk with
 *   `db.run`, which takes one step on expo-sqlite, so such a chunk would stay active there (#127):
 *   one that writes fails the runner's `COMMIT`, and any one fails the next `VACUUM INTO`.
 */
export function applyOneStatementPerChunk(
  client: Database.Database,
  sql: string,
): readonly number[] {
  const rowReturningChunks: number[] = [];
  for (const { index, text } of splitStatements(sql)) {
    let statement: Database.Statement;
    try {
      statement = client.prepare(text);
    } catch (error) {
      if (error instanceof RangeError && error.message.includes(MORE_THAN_ONE)) {
        throw new Error(
          `Chunk ${index} holds more than one statement. End every statement with ` +
            '--> statement-breakpoint (ADR-0011, point 4).',
          { cause: error },
        );
      }
      if (error instanceof RangeError && error.message.includes(NO_STATEMENT)) {
        throw new Error(
          `Chunk ${index} holds no statement, only semicolons. Remove the stray ";".`,
          { cause: error },
        );
      }
      throw error;
    }
    if (statement.reader) rowReturningChunks.push(index);
    statement.run();
  }
  return rowReturningChunks;
}
