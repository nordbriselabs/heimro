import { describe, expect, it } from 'vitest';
import { skipTrivia, splitStatements, STATEMENT_BREAKPOINT } from './statements';

/** drizzle-kit's exact text for `generate --custom` (drizzle-kit 0.31.11). */
const CUSTOM_MIGRATION = '-- Custom SQL migration file, put your code below! --';

describe('splitStatements', () => {
  it('splits at --> statement-breakpoint, also mid-line', () => {
    const sql =
      'CREATE TABLE `parent` (`id` text PRIMARY KEY NOT NULL);\n' +
      `${STATEMENT_BREAKPOINT}\n` +
      'CREATE INDEX `parent_id` ON `parent` (`id`);' +
      `${STATEMENT_BREAKPOINT}\n` +
      'CREATE TABLE `child` (`id` text);';

    expect(splitStatements(sql)).toEqual([
      { index: 0, text: 'CREATE TABLE `parent` (`id` text PRIMARY KEY NOT NULL);\n' },
      { index: 1, text: '\nCREATE INDEX `parent_id` ON `parent` (`id`);' },
      { index: 2, text: '\nCREATE TABLE `child` (`id` text);' },
    ]);
  });

  it('returns the whole SQL as one statement when it has no breakpoint', () => {
    expect(splitStatements('SELECT 1;')).toEqual([{ index: 0, text: 'SELECT 1;' }]);
  });

  it('skips chunks that hold only whitespace and comments', () => {
    expect(splitStatements(CUSTOM_MIGRATION)).toEqual([]);
    expect(splitStatements('')).toEqual([]);
    expect(splitStatements(' \t\r\n\f')).toEqual([]);
    expect(
      splitStatements(
        `-- one\n/* two */\n${STATEMENT_BREAKPOINT}\n  -- three\n${STATEMENT_BREAKPOINT}`,
      ),
    ).toEqual([]);
  });

  it('keeps the chunk index of the file', () => {
    const sql = [CUSTOM_MIGRATION, 'SELECT 1;', '\n', 'SELECT 2;'].join(STATEMENT_BREAKPOINT);

    expect(splitStatements(sql).map(({ index }) => index)).toEqual([1, 3]);
  });

  it('treats an unterminated block comment as blank', () => {
    expect(splitStatements('/* SELECT 1;')).toEqual([]);
    expect(splitStatements(`SELECT 1;${STATEMENT_BREAKPOINT}/* never closed`)).toEqual([
      { index: 0, text: 'SELECT 1;' },
    ]);
  });

  it('keeps a chunk whose comment is followed by SQL', () => {
    const text = `${CUSTOM_MIGRATION}\nUPDATE child SET note = 'n' WHERE note IS NULL;`;

    expect(splitStatements(text)).toEqual([{ index: 0, text }]);
    expect(splitStatements('/* c */SELECT 1;')).toEqual([{ index: 0, text: '/* c */SELECT 1;' }]);
  });

  it('keeps a chunk that starts with a character SQLite does not treat as white space', () => {
    // A no-break space is no SQL white space: SQLite rejects the chunk instead of skipping it.
    // Built from its code, so no editor turns it into a plain space.
    const noBreakSpace = String.fromCharCode(0xa0);

    expect(splitStatements(noBreakSpace)).toEqual([{ index: 0, text: noBreakSpace }]);
  });
});

describe('skipTrivia', () => {
  it('returns the position of the first token after white space and comments', () => {
    expect(skipTrivia('  -- c\n /* d */ BEGIN')).toBe(16);
    expect(skipTrivia('PRAGMA main.x', 11)).toBe(11);
  });

  it('returns -1 when only trivia follows', () => {
    expect(skipTrivia('-- only a comment')).toBe(-1);
    expect(skipTrivia('SELECT 1; ', 9)).toBe(-1);
  });
});
