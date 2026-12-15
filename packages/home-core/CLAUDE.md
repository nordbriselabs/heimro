# CLAUDE.md – packages/home-core

Shared data model around the home. Used by Wallory and later products
(maintenance, meter readings, inventory …).

## Rules

- **No imports** from `react`, `react-native`, `expo-*` or UI libraries. Plain TypeScript only.
- Platform-dependent things (clock, ID generation, file system, database driver) are passed in
  as dependencies, never imported directly. Example: `SyncDeps` in `src/sync.ts`.
- Every entity has the sync fields from `SyncFields` (ADR-0004). No hard deletes – only `softDelete`.
- Schema changes only via migrations; never edit existing migrations after the fact.
- New exports go through `src/index.ts`. Everything exported is public API – be sparing.
- Every function with logic gets a test (`*.test.ts`, Vitest).
- Errors are typed: a code plus the data a message needs, never user-facing text. The app turns
  them into messages (`apps/heimro/CLAUDE.md` → "Error messages").
- `DatabaseError` codes are kebab-case (`write-failed`, `device-id-invalid`). `ValidationIssue`
  codes are camelCase (`required`, `tooLong`); the app maps both. Internal programmer or wiring
  errors are classes of their own, kept out of the public API, with a camelCase `code`
  (`invalidTimestamp`, `invalidGeneratedDeviceId`, `thenableStatementResult`).
- The `cause` and `cleanupError` of a `DatabaseError` are logged in dev builds only and never
  serialized into exports, reports or support data (ADR-0012 §11): driver messages can name
  stored values.

## Database (ADR-0011)

- Every table is exported from `src/schema/index.ts`, which drizzle-kit reads. Never import
  `drizzle-orm/expo-sqlite` here: it pulls in `expo-sqlite` and `react`.
- Every table and column gets an explicit snake_case name (`integer('created_at')`); leave
  `casing` unset. A stored name can only change by a `RENAME`, which the guard blocks, so it must
  not follow a TypeScript key or a setting.
- Generate a migration with `pnpm --filter @nordbrise/home-core db:generate --name <name>`; always
  pass `--name`, the file name is permanent. Hand-written SQL goes into a file from
  `db:generate --custom --name <name>`. Commit the `.sql` together with `drizzle/meta/`, and never
  edit either by hand.
- In a hand-written migration, end every statement with `--> statement-breakpoint` (one statement
  per chunk); the bundle test rejects a chunk with more than one statement. Save it as UTF-8
  without BOM.
- The name is lowercase letters, digits and underscores (`[a-z0-9_]+`); the version is the
  file's `NNNN` prefix. Both end up in `schema_migration` on every device.
- After every `db:generate`, run `pnpm --filter @nordbrise/home-core db:bundle` and commit
  `src/migrations/bundle.generated.ts` with the migration. It holds each migration's SQL and its
  SHA-256 checksum (LF line endings); never edit it by hand. `src/migrations/bundle.test.ts`
  fails while it differs from `drizzle/`, while versions have gaps or duplicates, while a chunk
  holds more than one statement, or while a statement starts with `BEGIN`, `COMMIT`, `END`,
  `ROLLBACK`, `SAVEPOINT`, `RELEASE`, `VACUUM`, `ATTACH`, `DETACH`, `EXPLAIN` or any `PRAGMA`
  except `defer_foreign_keys` (a trigger's `BEGIN … END` is fine).
- No table rebuilds (ADR-0011: merged tables change only additively). If drizzle-kit wants to
  rebuild a table, change the schema change instead; a data fix goes into a `--custom`
  migration, using `PRAGMA defer_foreign_keys = ON` if needed.
- At most one open PR with a migration at a time (ADR-0011, point 4). If main got a migration
  while yours was open: keep the one merged first. In your branch, delete your `.sql` file, take
  main's `drizzle/meta/`, then run `db:generate --name <name>` and `db:bundle`.
- Source code uses only the query builder or `sql` tagged templates. SQL as a string
  (`db.run`/`all`/`values` with a string, `sql.raw`, `sql.identifier`) only in the migration
  runner, the connection setup (`src/database/connection.ts`) and in tests. Never build an
  identifier from user input; pick it from an allow-list. Never pass a value through `sql.raw`:
  values go into `sql` templates as bound parameters. One more use, of `sql.identifier` only,
  never for a value and never through `sql.raw`: in `src/backup/`, for table and column names
  read from a schema (`sqlite_schema`, `pragma_table_xinfo`), every column qualified with its
  table (`"t"."c"`), because expo-sqlite's SQLite (built with the default `SQLITE_DQS=3`) reads an
  unknown double-quoted name as a string, so a missing column would read as its own name. Which
  schema depends on the database read:
  - the live database and its working copy (B2's estimate, B3 not at the app's latest schema
    (older or newer – safe mode), orphan cleanup, purge): its own schema; orphan cleanup and
    purge (normal mode only) also check their columns against the reference (see the file path
    bullet below);
  - B3 at the app's latest schema and a restore's staged copy: the reference schema (ADR-0012
    R4 (c), R6), never the backup file's (R4). The reference is built by the migrations at the
    schema version of the database read, never from Drizzle's table objects.
- Never call `.get()` on a Drizzle query in home-core; `db.get(sql)` leaves the statement active
  on expo-sqlite (#127), and a builder's `.get()` does not in drizzle-orm 0.45.4 but may after an
  upgrade. Read one row with `.all()` and take `[0]` (SQL text through `readColumn` in
  `src/database/connection.ts`), a written row with `.returning().all()`. An active statement
  fails `VACUUM INTO`, an active writer (such as `PRAGMA journal_mode = WAL`) every `COMMIT`, and
  an active reader `DROP TABLE`. better-sqlite3 resets after every call, so tests on it never see
  this; `src/database/no-drizzle-get.test.ts` fails on any `.get` of Drizzle in source.
- `run` (`db.run`, a builder's `.run()`) never executes a statement that returns a row: on
  expo-sqlite it takes one step, so the statement stays active as above. That covers a `SELECT`,
  a write with `RETURNING`, the setter pragmas that answer with a row (`journal_mode`,
  `secure_delete`, `busy_timeout`, `wal_checkpoint`) and the check pragmas (`integrity_check`,
  `quick_check`, `foreign_key_check`); read those with `db.all`. The bundle test holds every
  migration chunk to this.
- Every new database path (a read, a write, a step of the start, backup or restore path) gets a
  test on `openExpoLikeDatabase()` (`src/testing/expo-like-database.ts`), which keeps statements
  active as expo-sqlite does: the scan only catches `.get`. When drizzle-orm (catalog pin) or the
  app's expo-sqlite (`~58.0.18`) is upgraded, check that double again against
  `drizzle-orm/expo-sqlite/session.js` and expo's native `run`, `step` and `getAll`.
- Repositories write synced tables (`SYNCED_ENTITIES`) only through `insertEntity`,
  `updateEntity` and `softDeleteEntity` (`src/store/entity-writes.ts`) inside one
  `writeTransaction`, never with their own `Writer.run` and a raw statement: only the helpers
  write the `change_log` entry with the row. A caller creates an entity's ID before the
  transaction and reuses it on a retry (which then gets `entity-exists` if the first try landed).
  It never sets `createdAt`, `updatedAt` or `deletedAt`: the helpers stamp every row with the
  transaction's `writer.now`. `writeTransaction`, `Writer` and the helpers stay out of
  `src/index.ts`.
- The ID a caller creates is a lowercase UUID v7 (ADR-0007); `insertEntity` refuses any other
  before its own statements (`invalidId`); the transaction rolls back. Such an ID would stay in
  the row and in `change_log` for good.
- Repositories live in `src/repositories/`. Reads of active rows filter with `whereActive`
  (`src/repositories/reads.ts`; the trash is left out centrally, ADR-0004). Outside a transaction
  they go through `readRows` (a driver error becomes `read-failed`), inside one through
  `Writer.run` (`write-failed`). Reads of the trash select `deleted_at IS NOT NULL` explicitly and
  say so in their name. Tables with enum columns check stored values on read (ADR-0011, point 10).
  A create or reorder below a parent first checks the chain up to its Property
  (`requireActiveFloor` and friends in `src/repositories/chain.ts`, built on `readActiveRow`:
  `entity-not-found`, `entity-deleted`) in the same transaction, never with a read of its own, so
  nothing is created or reordered below a row in the trash; an `update` checks only the row
  itself. A reorder of siblings goes through `reorderChildren`
  (`src/repositories/sibling-order.ts`).
- Copied parent IDs and repository reads (#54, #109):
  - A row that copies parent IDs checks them in its create transaction, and no patch changes a
    copied parent ID. `requireActiveAssignment` (`src/repositories/chain.ts`) covers the
    property, room and wall part (Photo; later Event and Device): active from the most specific
    given parent up, and each copied ID equal to the one the stored chain leads to
    (`assignment-mismatch`). Document also checks `device_id` against the same `property_id` and
    `room_id`. Material checks `wall.room_id` against its `room_id`, without a property.
  - Every other link that can cross a Property – e.g. `contact_id`, `label_photo_id`,
    `cover_photo_id`, event links, `photo_alignment` pairs, `annotation.source_annotation_id` –
    needs its own check in the write transaction: the target is active and in the same Property.
    Refinements:
    - `contact_id`: the Contact is active, and its `property_id` is that Property or null (a
      general contact, spec → "Data model", F9).
    - `photo_alignment` pairs: two different active photos with the same `wall_id` (F7; see the
      `photoAlignment` doc in `src/schema/drawing.ts`).
  - The cover photo (#132): `property.cover_photo_id` of an active Property is `null` or names
    an active Photo of that Property whose stored chain is active. Only
    `PhotoRepository.setCoverPhoto` writes it (`PropertyPatch` has no `coverPhotoId`); it checks
    the Property first, also when clearing, then the Photo and its chain. Keeping the invariant
    when the cover photo goes to the trash is the soft-delete cascade's (#55).
  - A repository read refuses every ID it is given with `refuseNonStringId` before `readRows`,
    and maps the rows it returns (enum check) after `readRows`: inside, `readRows` would turn
    `invalidId` and `unknown-enum-value` into `read-failed`. A read inside a write transaction
    (e.g. in `sibling-order.ts`) refuses its IDs the same way before `Writer.run`.
- The helpers refuse, before any SQL, every value for a JSON column (`JSON_COLUMNS`) that does not
  pass its Zod schema in `JSON_COLUMN_SCHEMAS` (`src/schema/json-column-schemas.ts`); a column
  without a registered schema refuses every value (`unvalidatedJsonColumn`, rule (a) below). So
  until M3 no row of `annotation`, `calibration` or `photo_alignment` can be inserted (their JSON
  columns are NOT NULL), and no `measurement` either (it needs an `annotation`). Likewise no
  `setting` row until its first user (M4 or M5) registers the schema of `setting.value`. That is
  intended. The PR that fixes a structure (M3 for the drawing columns, M4 or M5 for
  `setting.value`) registers its schema there; `JSON_COLUMNS` stays the only list of JSON columns.
- ADR-0012 R6 checks every backup against storage rules; one stored value that breaks them fails
  every later backup. The helpers enforce these of them, before any SQL: a TEXT column gets only
  `null` or a string, a REAL column only `null` or a finite number, a boolean column only `null`,
  `true` or `false` (`wrongValueType`), and an INTEGER column that is not a boolean one only
  `null` or a safe integer (`Number.isSafeInteger`; `unsafeInteger`). So no Drizzle `SQL` object
  or column, which Drizzle would put into the statement as it is, reaches the query builder as a
  column value of a row or patch, or as the `id` of a helper call (an `id` that is no string is
  `invalidId`). Drizzle writes the intended 0 or 1 only for a real boolean, since it maps every
  other value with `value ? 1 : 0` (`'false'` becomes 1). A ms timestamp the caller sets (a column
  in `TIMESTAMP_COLUMNS`, `src/schema/timestamp-columns.ts`; today `photo.taken_at`) stays within
  ±`TIMESTAMP_LIMIT` (8.64e15; `timestampOutOfRange`), and `writeTransaction` refuses a clock time
  beyond it. No string takes more than `TEXT_VALUE_MAX_BYTES` (1 MiB in UTF-8,
  `src/schema/text-value-limit.ts`; `valueTooLarge`), for JSON columns checked before
  `JSON.parse`. Beyond R6 (founder decisions on #98), no string holds U+0000 (`nulCharacter`) or
  a lone surrogate (`loneSurrogate`), so every platform stores the same bytes. The R6 check of a
  backup uses the same `TEXT_VALUE_MAX_BYTES`, `TIMESTAMP_LIMIT` and `TIMESTAMP_COLUMNS`; U+0000
  and lone surrogates are rules of the helpers, not of R6. The 1 MiB ceiling is never lowered;
  raising it needs a new schema version. It bounds the size of a JSON text, not its nesting depth,
  so the M3 schema check still has to catch the `RangeError` of deeply nested input.
- No Drizzle `logger` option outside tests (`logger: true`, `DefaultLogger` or a custom one):
  a logger sees every query with its parameters, so user data would end up in device logs.
- Every connection runs `setUpConnection()` first, outside a transaction (ADR-0011, point 5;
  ADR-0028 §1): SQLite ≥ 3.35.0, foreign keys on, WAL, `synchronous` FULL, `secure_delete` ON
  (never FAST), each read back. It never changes
  `trusted_schema` or `cell_size_check`, which the app sets first on a backup copy it checks
  (ADR-0012, amendment 8).
- After the setup, `runMigrations()` brings the schema to the bundled version (ADR-0011, point 4;
  ADR-0012, amendment 2). The live database passes `copyBeforeMigrating: { kind: 'vacuum-into' }`;
  only a staged backup copy or an in-memory database passes `{ kind: 'none' }`. Runner tests use
  fixture migrations (`src/testing/fixture-migrations.ts`) through `applyMigrations()`.
- Tests run on real SQLite: `openInMemoryDatabase()` from `src/testing/` runs the same
  `setUpConnection()` as the app. Files there run on Node only; import them from `*.test.ts`,
  never from source or `src/index.ts`.
- Every foreign key keeps Drizzle's default `ON UPDATE no action ON DELETE no action`: no
  `cascade` or `set null`. The repositories cascade soft deletes, and a purge deletes leaves first
  in one transaction (clearing `property.cover_photo_id` too, and `annotation.source_annotation_id`
  pointing into the purged rows), so a forgotten reference fails loudly instead of being deleted
  or nulled by the database. The soft-delete and purge cascade from a photo reaches every
  `photo_alignment` where that photo is `base_photo_id` **or** `overlay_photo_id`.
- Purge is not built yet; its full rules (which references it clears or refuses, the order,
  deferred foreign keys, `purge` entries, the record tables of 0002 and the event tables of 0003)
  are designed in #105 before the first purge code. Fixed already: a purge deletes exactly one
  purged group – the trashed root row and the rows its cascade took to the trash with it – never
  rows selected by `deleted_at` alone, and never a row outside the group, active or trashed.
- Restoring from the trash can hit a partial unique index (one active calibration per photo, one
  active alignment per ordered photo pair, one active reminder per document, one active link per
  event and photo, material or document, one active setting per key). The repository checks for
  an active row first and returns a typed error instead of letting the `UNIQUE constraint failed`
  reach the app.
- Enum value lists live in home-core as frozen `as const` arrays (`Object.freeze([…] as const)`)
  next to their entity (`PHOTO_STAGES`, `CHANGE_OPERATIONS`, `SYNCED_ENTITIES`, `ANNOTATION_KINDS`,
  `UTILITY_TYPES`, `MEASUREMENT_REFERENCES`, `MATERIAL_CATEGORIES`, `CONTACT_TRADES`,
  `DOCUMENT_FILE_TYPES`, `CURRENCIES`, `EVENT_KINDS`); the column uses `text(name, { enum: … })`,
  which types it and writes no CHECK.
- Booleans (`is_transferred`, `is_estimated`, `done`) are
  ``integer(name, { mode: 'boolean' }).notNull().default(sql`0`)``: stored as
  `INTEGER NOT NULL DEFAULT 0` (#40), exactly 0 or 1 (ADR-0012 R6 relies on it). The literal
  ``sql`0` `` pins the DDL to `DEFAULT 0`. Measures (`distance_cm`, `real_length_cm`, `error_px`,
  `quantity`) are `real(name)` and read back as `typeof` `real`.
- Money is INTEGER cents (`amount_cents`, `cost_cents`) next to `currency`
  `TEXT NOT NULL DEFAULT 'EUR'`, whose values are `CURRENCIES`: ISO 4217 codes in upper case, the
  one exception to lower-case enum values. Calendar days (`purchased_at`, `installed_at`, `date`,
  `warranty_until`, `remind_at`, `started_on`, `ended_on`) are TEXT `YYYY-MM-DD`, never ms
  timestamps, whatever their name (spec → "Field types and conventions"). No check may infer a
  timestamp from a column name such as an `_at` suffix; it names its columns in an explicit list.
- File path columns follow the naming rule of ADR-0012 §1 (`file_path`, `*_file_path`, ASCII
  case-insensitive as SQLite compares names; `isFilePathColumnName` in `src/backup/path-rule.ts`);
  today `photo.file_path` and `document.file_path`. No other column name contains `path` in any
  case, and none contains `uri`, `url` or `file_` except `document.file_type`
  (`src/schema/schema.test.ts` fails otherwise). A file path column lives only in an ordinary
  table – never in a virtual table or a view, which `findFilePathColumns` and
  `filePathColumnsIn` skip. Every code path that decides whether a stored file is still needed
  (orphan cleanup, the purge's file deletion, B3's file list) gets the referenced paths from one
  home-core function, `readReferencedFilePaths` (`src/backup/file-paths.ts`), with the columns
  that `findFilePathColumns` (or `filePathColumnsIn`, over a reference schema) finds by the naming
  rule in the schema it reads, in every ordinary table, trashed rows included – never from a
  column list or `photo.file_path` alone. A caller that deletes files deletes none while
  `invalid` is not null: `paths` leaves out values that break the path rule, and such a value may
  still name a file (`Photo/A.jpg` names `photo/a.jpg` on a case-insensitive file system). It
  also deletes none unless every file path column of the reference schema at the database's
  version is among the columns found (table and column names compared with `asciiLowerCase`), so
  a database without the bundled schema's tables (fresh, or not migrated) deletes nothing. A
  database with the schema but no rows does leave every file unreferenced; whether that needs
  another guard is decided in #105. When a stored file
  may be deleted (after the commit, unreferenced in every such column, never while it is being
  captured – ADR-0011 point 8 –, never while a backup or restore holds the data lock, never in
  safe mode) is designed in #105; until then no code deletes files under `files/`.
- The helpers refuse, before any SQL, every value of a file path column that breaks the path rule
  of ADR-0012 §1 (`isStoredFilePath` in `src/backup/path-rule.ts`; `invalidFilePath`): 1–8
  segments joined by `/`, each 1–100 bytes of `a-z`, `0-9`, `.`, `_`, `-` starting with a letter
  or digit, at most 200 bytes in total. So no `''`, no `..` or `.` segment, no leading `/`, no
  `\`, no upper case, no space and no non-ASCII character. `null` passes where the column is
  nullable. They find the columns by the naming rule in each synced table's own columns
  (`SYNCED_TABLES`), never in a list, so a new `*_file_path` column is checked with no further
  code change. This check runs after the U+0000 and lone surrogate checks and before the JSON
  check (order in `checkedValues`). A file path column has no default, neither in SQL nor in
  Drizzle (`default`, `$defaultFn`, `$onUpdateFn`; `src/schema/schema.test.ts` fails otherwise):
  the database or Drizzle would write a default without this check.
- JSON columns (`annotation.points`, `calibration.point_a`/`point_b`,
  `photo_alignment.transform`/`control_points`, `setting.value`) are listed in `JSON_COLUMNS`
  (`src/schema/json-columns.ts`), the source for the JSON check of ADR-0012 R6. Every other TEXT
  column is listed in `PLAIN_TEXT_COLUMNS` (`src/schema/json-columns.test.ts`); the test fails
  while a TEXT column is in neither, so a new one must be classified. No JSON column holds a
  stored file path: a path lives only in a column named by the ADR-0012 §1 naming rule;
  otherwise B3, the orphan cleanup and the purge miss it. JSON columns are `TEXT NOT NULL`; their
  structure is fixed by the first code that writes them (M3 for the drawing columns, M4 or M5 for
  `setting.value`), not by the schema. (a) Until then a JSON column has no Zod schema, and the
  backup check (ADR-0012 R6) rejects every value in it: a staged backup with rows in such a table
  fails as `backup-corrupted`, naming table, column and count. (b) The PR that fixes a structure
  (M3 for the drawing columns, M4 or M5 for `setting.value`) adds its Zod schema together with a
  migration that raises the schema version (`db:generate --custom`, comment-only if nothing else
  changes), so an older app rejects a backup with such rows as newer instead of guessing. The
  caps of that schema keep every value it accepts within `TEXT_VALUE_MAX_BYTES`, so no valid
  value is refused as `valueTooLarge`.
- `setting` holds synced personal preferences only (spec → "Data model"): never a device-local
  value (those go into `device_local`, ADR-0011 point 9), never a stored file path, and never a
  secret or token (ADR-0012 §11: backups are unencrypted); those belong in the platform keystore.
- Every new migration updates `src/schema/sqlite-schema.snapshot.txt`
  (`pnpm --filter @nordbrise/home-core exec vitest run -u src/schema`); review its diff with the
  migration.

## Untrusted input (Zod, ADR-0011 point 1, ADR-0012)

- Import Zod only as `import * as z from 'zod/mini'`: it tree-shakes, classic `zod` does not.
- Untrusted input (a backup, a JSON column, a file) goes through a Zod schema with a cap on every
  string and array. Use `z.object` (unknown fields are stripped); no `passthrough`, `loose` or
  `strict` objects.
- Zod issues and messages never go into error data: they can quote values from the input. Map a
  failure to a fixed code or reason.
- Never call `z.config(...)`: it changes global state for every caller.

## Compatibility with data on devices

Data integrity is priority A+ (root `CLAUDE.md`). Every change must work with the data that older
app versions have already written:

- **Schema changes are additive first.** A new column is nullable or has a default. A column or
  table that holds data is dropped or renamed only in a later release, after a migration has moved
  its data (expand → migrate → contract).
- **Data migrations are safe.** A migration that moves or transforms data runs in one transaction
  and has a test that starts from a database filled with data in the previous schema and checks
  that every record survives with the same meaning. An upgrade test seeds the previous version
  through raw SQL in `src/testing/upgrade-fixtures.ts` (`fillVersionN`, frozen once merged) and
  pins `targetVersion` on every run.
- **Stored formats never change in place.** IDs, timestamps (ADR-0007), stored enum values, JSON
  columns and the `change_log` format keep their meaning. A new format means a new column or a
  migration.
- **A backup format version is judged by its own rules.** Rules in the doc comment of
  `manifestV1Schema` (`src/backup/manifest-v1.ts`).
- **Breaking API changes stay visible.** Renaming, removing or changing an export of `src/index.ts`
  is allowed only if every caller in the repo is updated in the same PR, and the PR description
  lists the change.
