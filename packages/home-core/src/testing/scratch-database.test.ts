import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { openNodeScratchDatabase } from './scratch-database';

describe('openNodeScratchDatabase', () => {
  it('opens a new, empty database on its own connection on every call', () => {
    const first = openNodeScratchDatabase();
    const second = openNodeScratchDatabase();
    try {
      first.db.run(sql`CREATE TABLE note (id INTEGER PRIMARY KEY)`);

      expect(first.db.all(sql`SELECT name FROM sqlite_schema`)).toEqual([{ name: 'note' }]);
      expect(second.db.all(sql`SELECT name FROM sqlite_schema`)).toEqual([]);
    } finally {
      first.close();
      second.close();
    }
  });

  it('closes its connection', () => {
    const scratch = openNodeScratchDatabase();

    scratch.close();

    expect(() => scratch.db.all(sql`SELECT 1`)).toThrow(/not open/);
  });
});
