import { defineConfig } from 'drizzle-kit';

/**
 * drizzle-kit only generates SQL here (ADR-0011, point 4): `pnpm db:generate --name <name>` diffs
 * the schema against `drizzle/meta/` and writes `drizzle/NNNN_<name>.sql`. It never connects to a
 * database, so there are no credentials and no `driver: 'expo'` (that driver adds a bundle for
 * Drizzle's own migrator, which we do not use).
 */
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/schema/index.ts',
  out: './drizzle',
  // Our runner splits each migration at `--> statement-breakpoint` and reads the version from the
  // `NNNN_` prefix (ADR-0011, point 4). Both are drizzle-kit's defaults; set explicitly so a
  // changed default cannot change how a migration is applied.
  breakpoints: true,
  migrations: { prefix: 'index' },
});
