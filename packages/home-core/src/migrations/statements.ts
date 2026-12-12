/**
 * Splitting a migration's SQL into the statements the runner executes one by one (ADR-0011,
 * point 4).
 */

/** drizzle-kit's marker between two statements of a migration (`breakpoints: true`). */
export const STATEMENT_BREAKPOINT = '--> statement-breakpoint';

/** The characters SQLite treats as white space between tokens. */
const SQL_WHITESPACE = new Set([' ', '\t', '\n', '\f', '\r']);

/** One chunk of a migration that holds a statement. */
export interface Statement {
  /** Position of the chunk in the file, counting blank chunks too, so it matches the file. */
  readonly index: number;
  /** The chunk exactly as it stands in the migration's checksummed `sql`. */
  readonly text: string;
}

/**
 * End (exclusive) of the comment that starts at `position` in `sql`, or -1 if none starts there.
 * An unterminated block comment runs to the end, as SQLite reads it.
 */
function commentEnd(sql: string, position: number): number {
  if (sql.startsWith('--', position)) {
    const lineEnd = sql.indexOf('\n', position);
    return lineEnd === -1 ? sql.length : lineEnd + 1;
  }
  if (sql.startsWith('/*', position)) {
    const blockEnd = sql.indexOf('*/', position + 2);
    return blockEnd === -1 ? sql.length : blockEnd + 2;
  }
  return -1;
}

/**
 * The first position at or after `from` in `sql` that is neither white space nor part of a
 * comment, or -1 if only white space and comments follow.
 */
export function skipTrivia(sql: string, from = 0): number {
  let position = from;
  while (position < sql.length) {
    const char = sql.charAt(position);
    if (SQL_WHITESPACE.has(char)) {
      position += 1;
      continue;
    }
    const end = commentEnd(sql, position);
    if (end === -1) return position;
    position = end;
  }
  return -1;
}

/**
 * The statements of a migration: its `sql` split at the literal `--> statement-breakpoint`, not
 * per line, because drizzle-kit writes `CREATE INDEX …;--> statement-breakpoint` on one line.
 *
 * Chunks that hold only white space and comments are left out: SQLite refuses to prepare them
 * ("contains no statements"), and `drizzle-kit generate --custom` writes a file that holds only a
 * comment. Each statement keeps its position in the file, so an error can name it.
 */
export function splitStatements(sql: string): readonly Statement[] {
  return sql
    .split(STATEMENT_BREAKPOINT)
    .map((text, index) => ({ index, text }))
    .filter(({ text }) => skipTrivia(text) !== -1);
}
