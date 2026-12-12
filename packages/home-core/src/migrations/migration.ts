/**
 * One migration as the runner applies it, generated from `drizzle/NNNN_<name>.sql` by
 * `scripts/bundle-migrations.mjs` (ADR-0011, point 4). Each value ends up in `schema_migration`
 * on the device, so how it is derived is permanent:
 * - `version`: the file's `NNNN` prefix as a number; versions run 0, 1, 2 … without gaps.
 * - `name`: the rest of the file stem, `[a-z0-9_]+`. For diagnosis only; identity is version plus
 *   checksum.
 * - `sql`: the file content with CRLF line endings turned into LF. The runner executes exactly
 *   this text.
 * - `checksum`: SHA-256 over the UTF-8 bytes of `sql`, as 64 lowercase hex characters.
 */
export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}
