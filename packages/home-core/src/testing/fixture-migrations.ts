/**
 * Test-only: synthetic migrations for the runner's tests, built like the bundle builds real ones
 * (`src/migrations/migration.ts`). Runs on Node only; import it from `*.test.ts`.
 */
import { createHash } from 'node:crypto';
import type { Migration } from '../migrations/migration';
import { STATEMENT_BREAKPOINT } from '../migrations/statements';

/**
 * A migration with `statements` joined by drizzle-kit's breakpoint marker, with its SHA-256
 * checksum.
 */
export function fixtureMigration(
  version: number,
  name: string,
  statements: readonly string[],
): Migration {
  const sql = statements.join(`\n${STATEMENT_BREAKPOINT}\n`);
  return { version, name, sql, checksum: createHash('sha256').update(sql, 'utf8').digest('hex') };
}
