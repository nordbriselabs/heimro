# ADR-0011: Data access, migrations and storage layout in home-core

- **Status:** Accepted
- **Date:** 2026-11-22
- **Scope:** home-core (the app side of points 2, 6 and 8 lives in Wallory)
- **Decided by:** open – the founder decides by accepting or rejecting this ADR, including D1
  (point 10)
- **Related:** ADR-0001, ADR-0002, ADR-0003, ADR-0004, ADR-0007, ADR-0010; issue #41; the backup
  format follows in ADR-0012 (#42)

## Context

M1 starts the schema. Before the first Drizzle table exists, we fix how `home-core` gets the
database, how migrations run and where the data lives.

- The data exists only on the device (ADR-0003). What a migration breaks, nobody can repair.
- `home-core` imports no React, React Native or Expo; the app injects platform pieces
  (`packages/home-core/CLAUDE.md`). Today `home-core` has no runtime dependency.
- The spec asks for migrations on app start, a database copy before every migration, and on
  failure a rollback plus read-only mode with export (spec → "Edge cases and error handling"). It
  asks for enums as CHECK constraints (spec → "Field types and conventions"); #40 moved that
  question (D1) here.
- The guard never lets a merged `.sql` file under `packages/home-core/` change, and blocks
  `DROP TABLE`, `DROP COLUMN`, `RENAME`, `DELETE` without `WHERE` and `NOT NULL` without
  `DEFAULT` in new ones.
- SQLite facts that shape the design: foreign keys are off by default and must be enabled per
  connection [sqlite-fk]; `PRAGMA foreign_keys` is a no-op inside a transaction
  [sqlite-pragma-fk]; `ALTER TABLE` can only rename, add and drop (plus set or drop `NOT NULL`
  since 3.53.0) [sqlite-alter]; every other change is a table rebuild that turns foreign keys off
  _before_ its transaction [sqlite-alter-other].

**Permanent once merged:** every migration (its SQL and version number), the migration history
table, the data folder layout and the file path rule, the `device_local` table with its
`device_id` key, every stored enum value, and the `change_log` format (spec). Changing any of them
later means a migration on every device or a new ADR.

## Decision

We use Drizzle 0.45.x in one exactly pinned version. The app builds the Drizzle instance over
expo-sqlite and injects it. `home-core` applies all pending migrations with its own runner in one
transaction, after a `VACUUM INTO` copy, and runs no repository on any other schema. All data
lives in one data folder. Enum values are checked in `home-core`, not by CHECK constraints (D1,
option (b)).

### 1. Dependencies

- A pnpm catalog in `pnpm-workspace.yaml` with exact versions; `home-core` and the app reference
  it with `catalog:` [pnpm-catalogs]:
  - `drizzle-orm` 0.45.4 – latest stable, Apache-2.0, no dependencies of its own. In
    `dependencies` of `home-core` and the app.
  - `drizzle-kit` 0.31.11 – MIT, devDependency of `home-core`, only to generate SQL. It requires
    the API version that drizzle-orm 0.45.4 provides (10) [drizzle-kit-code].
  - `zod` 4.6.7 – MIT, no dependencies, Zod 4 is stable [zod]. In `dependencies` of `home-core`
    for JSON fields (spec), enum and input checks.
- Exact pins, because generated SQL and validation end up in stored data. Upgrades come as their
  own PR.
- One version for both packages: `BaseSQLiteDatabase` has a private member, so a second copy of
  drizzle-orm would make the app's instance unassignable to `home-core`'s type
  [drizzle-orm-code], and duplicates "can conflict at runtime" [pnpm-catalogs].
- The app adds `expo-sqlite` with `npx expo install` and keeps the default `enableFTS: true`
  (FTS3, FTS4 and FTS5 on Android and iOS) [expo-sqlite-config].

### 2. How home-core gets the database

- `home-core` is typed against Drizzle's synchronous SQLite type,
  `BaseSQLiteDatabase<'sync', unknown, Schema>`. The Expo, better-sqlite3 and sql.js databases of
  0.45.4 all extend it [drizzle-orm-code].
- The app opens `home.db` with `openDatabaseSync(name, options, directory)` in the data folder
  [expo-sqlite-open], wraps it with `drizzle()` from `drizzle-orm/expo-sqlite` [drizzle-expo] and
  passes it in together with clock and ID generator.
- `home-core` never imports `drizzle-orm/expo-sqlite`: that entry re-exports `useLiveQuery`, which
  imports `expo-sqlite` and `react` [drizzle-orm-code].
- One connection for the app's lifetime. No `withExclusiveTransactionAsync`: it opens a new
  connection where `PRAGMA foreign_keys = ON` does not apply [expo-sqlite-tx]. Any other
  connection (e.g. a backup staging copy, ADR-0012) goes through the setup in point 5.
- Writes that belong together use `db.transaction((tx) => …)`. With the sync API the callback
  cannot await, so no unrelated query can slip into the transaction, which the Expo docs show for
  async transactions [expo-sqlite-tx].

### 3. Test driver

- `better-sqlite3` 13.2.0 (MIT) with `drizzle-orm/better-sqlite3` [drizzle-sqlite] and
  `@types/better-sqlite3`, as devDependencies of `home-core`: synchronous like the app, real
  SQLite 3.54.1 with FTS5 [bsq-compile].
- It ships prebuilt binaries and "does not compile anything when it's installed" [bsq-compile];
  13.2.0 has no install script, so pnpm needs no build-script approval. It requires Node ≥ 22,
  like the repo.
- Its build turns foreign keys on by default and sets WAL synchronous to NORMAL [bsq-compile], so
  tests would hide a missing pragma. Point 5 therefore sets every pragma explicitly, and a test
  reads them back.
- Fallback if the install fails in a cloud session: `sql.js` (MIT, WebAssembly,
  `drizzle-orm/sql-js`). Its build has FTS3 but not FTS5 [sqljs-make] and keeps files in memory,
  so FTS5 (M5) and on-disk tests (WAL, `VACUUM INTO`) still need better-sqlite3.

### 4. A migration runner of our own

- **Source:** drizzle-kit writes `packages/home-core/drizzle/NNNN_<name>.sql` plus `meta/`, always
  with `--name` [drizzle-generate]; hand-written SQL goes into a file from
  `drizzle-kit generate --custom` [drizzle-custom]. The guard already watches these files.
- **Bundle:** a script turns the `.sql` files into a generated TypeScript module with `version`,
  `name`, `sql` and a SHA-256 `checksum` of the SQL (LF line endings). Metro and Vitest import it
  as plain code: no Babel plugin, no Metro config, no hashing at runtime. A test (#45) checks that
  the module equals the files, that versions run 0, 1, 2 … without gaps or duplicates, and that no
  migration contains `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`, `VACUUM`, `PRAGMA foreign_keys` or
  `PRAGMA journal_mode` (they fail or do nothing inside the runner's transaction
  [sqlite-pragma-fk], [sqlite-vacuum]).
- **History:** table `schema_migration` (`version INTEGER PRIMARY KEY`, `name TEXT NOT NULL`,
  `checksum TEXT NOT NULL`, `applied_at INTEGER NOT NULL`, ms UTC), created by the runner. Order is
  by version, never by timestamp. Identity is version plus checksum; the name is for diagnosis.
  The highest applied version is the schema version.
- **Run** – on every start and on every backup staging copy (ADR-0012):
  1. Read the history without writing.
  2. Classify. Up to date → done. Highest applied version above the highest bundled one →
     `database-newer-than-app`. An applied checksum that differs, a gap, or tables without a
     history → `migration-history-mismatch`. Nothing is written in these cases.
  3. Pending migrations on a database with at least one applied → copy first (point 6).
  4. `BEGIN IMMEDIATE` [drizzle-tx]; create the history table if missing; run each pending
     migration statement by statement, split at `--> statement-breakpoint` (Drizzle's default for
     SQLite [drizzle-config]); insert its history row.
  5. `PRAGMA foreign_key_check` must return no rows [sqlite-fkc]; then `COMMIT`.
  6. Any error → `ROLLBACK` and `migration-failed` with the version and whether a statement or the
     foreign key check failed.
- A data migration that needs a foreign key violation for a moment may set
  `PRAGMA defer_foreign_keys = ON`, which resets at commit [sqlite-defer]; step 5 still applies.
  Foreign key targets are created in the same or an earlier migration.
- Typed errors, codes with data and no text: `connection-setup-failed`, `database-newer-than-app`,
  `migration-history-mismatch`, `snapshot-failed`, `migration-failed`.
- At most one open PR with a migration. A PR that loses the race regenerates its migration after
  rebasing (unmerged migrations may still change).

### 5. Connection setup

`home-core` runs this on every connection, first, outside a transaction:

- `PRAGMA foreign_keys = ON`, then read it back. Not `1` → `connection-setup-failed`; a build
  without foreign key support returns no row [sqlite-fk].
- `PRAGMA journal_mode = WAL` [sqlite-journal], as Expo [expo-sqlite-pragma] and better-sqlite3
  [bsq] recommend.
- `PRAGMA synchronous = FULL`: in WAL mode FULL is ACID, while with NORMAL a committed transaction
  "might roll back following a power loss or system crash" [sqlite-sync]. At the write rate of a
  home record, the extra sync costs little.
- `sqlite_version()` at least 3.35.0 (`RETURNING` [sqlite-returning]; `VACUUM INTO` needs 3.27.0
  [sqlite-vacuum]), else `connection-setup-failed`. expo-sqlite builds SQLite into the app, but its
  docs do not name the version [expo-sqlite-config].
- An in-memory test database cannot use WAL (`journal_mode` stays `memory` [sqlite-journal]);
  setup accepts that, so in-memory test helpers keep working.

### 6. Copy before every migration

- Before step 4, `VACUUM INTO` a path the app passes in. The copy is a consistent snapshot; it
  must run outside a transaction, and the target must not exist yet [sqlite-vacuum]. With
  `synchronous` FULL, SQLite syncs the copy to disk [sqlite-vacuum].
- If the copy fails (e.g. storage full), no migration runs: `snapshot-failed`, safe mode (point 7).
  The app removes a partial file.
- Location: outside the data folder, so a restore never replaces it, and in the document
  directory, not the cache, which the system may clear [expo-fs]:
  `<document>/snapshots/pre-migration-<from>-<to>-<ms>.db`. After a successful migration the app
  keeps the newest copy and deletes older ones.
- The copy holds the database only; migrations never touch `files/`.
- Nothing may rely on implicit rowids: VACUUM may change the rowid of tables without an explicit
  `INTEGER PRIMARY KEY` [sqlite-vacuum]. This matters for FTS5 in M5 (not built: the search has no
  stored index, [ADR-0063](0063-search-without-a-stored-index.md)).

### 7. Safe mode instead of a wrong schema

- `home-core` hands out a migrated database handle only after a successful run, and repositories
  accept only that type. No repository runs against an older, newer or unknown schema.
- On any error from points 4–6, the app shows a notice and offers two actions only: create a
  backup (ADR-0012) and retry (e.g. after freeing storage). No data screens.
- `database-newer-than-app` (e.g. after a test build downgrade) is handled the same way, with
  "update the app" as the hint.
- This is how we read the spec's "read-only mode with … export option": repositories written for
  another schema could misread data, so the only export is the full backup.

### 8. Storage layout

```text
<document directory>/
  data/              one unit: ADR-0012 swaps it with renames
    home.db          plus home.db-wal and home.db-shm while open
    files/           photos and PDFs
  snapshots/         copies before migrations (point 6)
```

- The database and its `-wal` and `-shm` files stay together. Separated, committed transactions
  can be lost or the database corrupted [sqlite-walfile]. Nothing copies `home.db` as a file:
  copies use `VACUUM INTO`, moves move the whole folder.
- Stored file paths are relative to `files/`: separated by `/`, no leading `/`, no `..`, no `\`,
  no empty segment. The layout inside `files/` is up to the photo file service (M2); each path is
  data, so a later layout only applies to new rows.
- Capture: write the file completely, then insert the row. Purge: delete the row, commit, then
  delete the file. A crash leaves at most an orphan file, cleaned up on start (M2; rows in the
  trash still count as references), never a row pointing to a missing file.
- A stored file is never overwritten; a changed file is a new file, and the row points to it in
  one update.
- The app creates the folders and passes paths in; `home-core` does no file I/O.

### 9. `device_id`

- Table `device_local` (`key TEXT PRIMARY KEY`, `value TEXT NOT NULL`), created by a normal
  migration: no sync fields, never in `change_log`, never synced.
- After a successful run, `home-core` inserts the `device_id` row if it is missing
  (`INSERT … ON CONFLICT DO NOTHING`), with a UUID v7 from the injected generator (ADR-0007).
- A restore keeps the current device's `device_local` rows and ignores the backup's; ADR-0012 does
  the mechanics.
- Other device-local values may use the table later; each key documents its format.

### 10. D1 – Enum enforcement: option (b), checks in home-core

- No CHECK constraints. Enum columns are `TEXT`. The value sets live in `home-core` as `as const`
  lists, which also give the TypeScript types and Zod enums.
- `home-core` checks every enum value on every write. On backup import it checks every enum
  column of the staging copy (`… WHERE column NOT IN (…)`), next to ADR-0012's other checks.
- Values are never renamed or removed. A new value comes with a migration that raises the schema
  version, even if that migration (from `--custom`) holds only a comment. The spec's "new values
  only via migration" stays true, and an older app treats a database or backup with the new value
  as newer (point 4) instead of reading a value it does not know.
- A read that meets an unknown value raises a typed error instead of mapping it (to `other`, say),
  so a later save cannot overwrite its meaning.
- Same reasoning as #31 for length limits: SQLite cannot alter a CHECK constraint [sqlite-alter].

### 11. Merged tables change only additively

- Once a table is on `main`, its Drizzle definition changes only in ways that drizzle-kit writes
  as `CREATE TABLE`, `ALTER TABLE … ADD COLUMN` or `CREATE INDEX`:
  - a new table, a new column that is nullable or has a constant default, a new index;
  - a new foreign key only on a new nullable column: with foreign keys on, an added `REFERENCES`
    column must default to NULL [sqlite-alter-add];
  - a new unique index only with a migration test on data with duplicates, since it fails on such
    data on devices.
- Everything else – type, nullability, default, primary key, unique constraint, CHECK, or the
  foreign key of an existing column – drizzle-kit 0.31.11 writes as a table rebuild:
  `PRAGMA foreign_keys=OFF`, `CREATE TABLE __new_…`, `INSERT … SELECT`, `DROP TABLE`,
  `ALTER TABLE … RENAME` [drizzle-kit-code]. The guard blocks it, and it would be unsafe in our
  runner: `PRAGMA foreign_keys=OFF` is a no-op inside the transaction [sqlite-pragma-fk], so
  `DROP TABLE` runs an implicit `DELETE` that fires foreign key actions or fails
  [sqlite-droptable].
- If such a change is ever needed: expand → migrate → contract, with a founder decision and a
  new ADR.

## Alternatives

### 1. Dependencies

- **drizzle-orm 1.0 (release candidate 6 since 2026-11-20)** – not stable. It moves each migration
  into its own folder (`drizzle-kit up` renames every `.sql` file, which the guard blocks) and
  changes Drizzle's history table [drizzle-v1-upgrade], [drizzle-v1-changes].
- **Version ranges such as `^0.45.4`** – an update could change generated SQL or validation
  without review.
- **Versions per package instead of a catalog** – drift between `home-core` and the app breaks the
  shared type.
- **drizzle-orm as a peer dependency of `home-core`** – says the same as the catalog with more
  setup.
- **drizzle-zod** – not needed for hand-written schemas of a few JSON fields and inputs; one
  package less.

### 2. How home-core gets the database

- **`home-core` imports `drizzle-orm/expo-sqlite`** – pulls in `expo-sqlite` and `react`; breaks
  the `home-core` rule and the Node tests.
- **`home-core` takes the raw expo-sqlite handle** – Expo types in `home-core`, no Node tests.
- **An own port interface (run, get, all, transaction)** – a second abstraction over what Drizzle
  already is; more code to test.
- **The async type** – would allow async drivers, but Drizzle's Expo driver is sync, and async
  transactions on one connection can pull in unrelated queries [expo-sqlite-tx].

### 3. Test driver

- **sql.js as the main driver** – no FTS5, no files on disk.
- **`node:sqlite`** – no native module at all, but Drizzle supports it only in 1.0
  (`drizzle-orm@rc` [drizzle-node-sqlite]).
- **expo-sqlite under Jest** – a native module; no real SQLite in Node.
- **libSQL** – async client, does not fit the sync type.

### 4. Migration runner

- **Drizzle's `useMigrations` or `migrate` from `drizzle-orm/expo-sqlite/migrator`**
  [drizzle-expo]:
  - imports `react`;
  - applies a migration only if its generation timestamp is newer than the last applied one, so a
    migration generated earlier on a branch but merged later is skipped without an error
    (0.45.4 [drizzle-orm-code]; 1.0 matches "by their full folder name instead of timestamps"
    [drizzle-v1-changes]);
  - stores an empty hash on Expo, creates its table outside the transaction, has no foreign key
    check and no "database newer than the app";
  - needs `babel-plugin-inline-import` and Metro `sourceExts` for `.sql` [drizzle-expo];
  - its history table changes with 1.0 [drizzle-v1-changes].
- **Drizzle's better-sqlite3 migrator in tests, the Expo one in the app** – two code paths; tests
  would not prove what the app does.
- **One transaction per migration** – a failure halfway leaves the schema between two app
  versions.
- **`PRAGMA user_version` instead of a history table** – one integer and no checksum, so a changed
  history goes unnoticed. The docs do not say whether it is transactional [sqlite-uv].
- **Migrations in TypeScript** – no schema diff from drizzle-kit, and the guard reads `.sql` only.
- **`drizzle-kit migrate` or `push`** – need a connection to the target database; only the app
  reaches device databases.

### 5. Connection setup

- **Driver defaults** – foreign keys are off in SQLite but on in better-sqlite3 [bsq-compile];
  SQLite asks applications not to depend on the default [sqlite-pragma-fk].
- **`journal_mode = DELETE` (SQLite's default)** – a single file when closed, but in rollback mode
  even FULL is not necessarily durable across a power loss [sqlite-sync], and WAL needs fewer
  syncs [sqlite-wal].
- **WAL with `synchronous = NORMAL`** – faster commits, but the last ones may be lost on a power
  loss [sqlite-sync].

### 6. Copy before every migration

- **expo-sqlite's `backupDatabaseSync`** [expo-sqlite-backup] – Expo only, so not in `home-core`
  and not in tests.
- **Copy the file** – with WAL, `home.db` alone may lack committed transactions [sqlite-walfile].
- **No copy, rely on the rollback** – protects against a failing migration, not against one that
  succeeds with a data bug.
- **Copy inside the data folder** – a restore (ADR-0012) would replace it.

### 7. Safe mode

- **Browsing read-only with the new repositories** – they expect the new schema and fail on or
  misread the old one.
- **Start anyway** – risks writes into a schema the code does not know.

### 8. Storage layout

- **expo-sqlite's default database directory, files elsewhere** – a restore needs two renames; a
  crash between them mixes a database and files from different moments.
- **Absolute paths, or paths relative to the document directory** – absolute paths change with iOS
  updates and on restore (spec); relative to `files/` stays valid when the folder moves.
- **Row first, then file** – a crash leaves a row pointing to a missing file.
- **The cache directory** – the system may delete it [expo-fs].

### 9. `device_id`

- **In `setting`** – synced and backed up, so it would travel to other devices; the spec keeps
  device-local values out of Setting.
- **Outside the database (SecureStore, AsyncStorage, a file)** – outside the database's
  transactions, another dependency, not in `home-core` tests; an iOS Keychain entry can outlive an
  uninstall.
- **A typed single-row table** – works too, but every further device-local value needs a new
  column.

### 10. D1 – Enum enforcement

- **(a) CHECK constraints, as the spec says** – the database itself rejects wrong values. But a
  new value (a new `utility_type`, a new trade) needs a table rebuild of `annotation` or
  `contact`, tables with the most valuable data. The guard blocks it, and in our runner it would
  fire foreign key actions on child rows or fail (point 11). The only other way is editing
  `sqlite_schema` with `writable_schema`, which "will render the database corrupt and unreadable"
  on a syntax error [sqlite-alter-other]. Choosing (a) needs a later ADR on how to add a value
  safely.
- **(c) CHECK only for sets that can never grow** – hard to predict: `change_log.op` gained
  `purge` during planning (#40), and `annotation.kind` may well get an area. A wrong guess costs a
  rebuild, and there are two ways of enforcing to maintain.
- **(d) Lookup tables with foreign keys** – the database enforces the values, and a new value is
  an `INSERT`. But nine more permanent tables (one per enum in M1), each enum column an indexed
  foreign key, and a later enum column cannot be `NOT NULL DEFAULT 'x' REFERENCES …` through
  `ADD COLUMN` [sqlite-alter-add]. A bare "FOREIGN KEY constraint failed" names no field, so the
  code checks are needed anyway.

### 11. Merged tables change only additively

- **Rebuilds through a second runner path with foreign keys off** – needs its own transaction
  handling, copy and tests, for no change we know of. Its own ADR if ever needed.

## Consequences

- **Data on devices from the first release on:** a migration is all or nothing, checked for
  foreign keys, with a copy taken before; a newer or unknown database is never written; no
  repository runs on a wrong schema; additive changes keep older data readable; enum values keep
  their meaning and new ones raise the schema version; no row points to a missing file; committed
  writes survive a power loss.
- **Easier:** one code path for app start, tests and backup import; tests on real SQLite; a
  Drizzle upgrade does not touch the history on devices.
- **Harder:** the runner, the bundle script and their tests are ours to maintain (#45). Every
  change to a merged table needs care (point 11). Migrations and copies block the JS thread
  [expo-sqlite-open]; they run on start behind the splash screen, and the database holds metadata
  only.
- **Spec, once this ADR is decided (#43 or a follow-up):**
  - "Enums: TEXT with a CHECK constraint … new values only via migration" becomes: TEXT without
    CHECK; values lower-case English and permanent; checked in `home-core` on every write and on
    backup import; a new value comes with a migration that raises the schema version. "CHECK
    constraints are used only for enums" becomes: no CHECK constraints.
  - "File paths: relative to the app data directory" becomes: relative to `files/` in the data
    folder.
  - "read-only mode with a notice and export option" means safe mode: notice, backup, retry, no
    data screens. A row for "database newer than the app" can be added.
- **Issues:** #44 needs no pnpm build approval for better-sqlite3 13.x; tests of connection setup
  and the runner use a temporary file (WAL, `VACUUM INTO`). #45 builds points 4–7. ADR-0012
  builds on points 4, 8 and 9 and keeps the safe-mode backup independent of the schema (e.g. it
  copies all of `files/` instead of querying paths).
- **Guard follow-ups, each its own PR:** forbid `drizzle-orm/expo-sqlite` in
  `packages/home-core/src` (the current check matches only specifiers that start with `expo-`);
  consider protecting `drizzle/meta/*.json`, which drizzle-kit diffs against (devices never see
  them).
- **Revisit when:** Drizzle 1.0 is stable (its own ADR, including how the migration files move);
  sync calls measurably slow the UI; the v1.1 sync starts (payloads carry the schema version for
  the enum rule; an iOS device backup can give two devices the same `device_id`, spec); FTS5
  arrives in M5 (check FTS5 in the device build [sqlite-fts5], no rowid dependency) – replaced by
  [ADR-0063](0063-search-without-a-stored-index.md): no FTS5 table, the search reads the entries.

## Sources

Read on 2026-11-22; every `[label]` above links to its source. orm.drizzle.team now documents the
1.0 release candidate. Where it does not cover 0.45.x, the claim comes from the published package
code:

- [drizzle-orm-code], drizzle-orm 0.45.4: `expo-sqlite/migrator.js` imports `react` and stores
  `hash: ""`; `SQLiteSyncDialect.migrate` applies a migration only if `created_at < folderMillis`;
  `expo-sqlite/index.js` re-exports `query.js`, which imports `expo-sqlite` and `react`; the
  driver types extend `BaseSQLiteDatabase<'sync', …>`, which has a private member.
- [drizzle-kit-code], drizzle-kit 0.31.11: `sqliteCombineStatements` lists the changes that become
  a rebuild, `SQLiteRecreateTableConvertor` writes it; `requiredApiVersion = 10`.

pnpm.io and zod.dev were not reachable from the session; their pages were read from their sources
on GitHub. Not confirmed by any doc: the SQLite version that expo-sqlite ships (hence the check in
point 5) and whether `user_version` is transactional (not relied on).

[drizzle-expo]: https://orm.drizzle.team/docs/sqlite/connect-expo-sqlite
[drizzle-sqlite]: https://orm.drizzle.team/docs/sqlite/get-started-sqlite
[drizzle-node-sqlite]: https://orm.drizzle.team/docs/sqlite/connect-node-sqlite
[drizzle-config]: https://orm.drizzle.team/docs/sqlite/drizzle-config-file
[drizzle-generate]: https://orm.drizzle.team/docs/sqlite/drizzle-kit-generate
[drizzle-custom]: https://orm.drizzle.team/docs/sqlite/kit-custom-migrations
[drizzle-tx]: https://orm.drizzle.team/docs/sqlite/transactions
[drizzle-v1-upgrade]: https://orm.drizzle.team/docs/sqlite/upgrade-v1
[drizzle-v1-changes]: https://orm.drizzle.team/docs/sqlite/v0-v1-changes
[drizzle-orm-code]: https://www.npmjs.com/package/drizzle-orm/v/0.45.4?activeTab=code
[drizzle-kit-code]: https://www.npmjs.com/package/drizzle-kit/v/0.31.11?activeTab=code
[expo-sqlite-config]: https://docs.expo.dev/versions/latest/sdk/sqlite/#configurable-properties
[expo-sqlite-open]: https://docs.expo.dev/versions/latest/sdk/sqlite/#sqliteopendatabasesyncdatabasename-options-directory
[expo-sqlite-tx]: https://docs.expo.dev/versions/latest/sdk/sqlite/#executing-queries-within-an-async-transaction
[expo-sqlite-pragma]: https://docs.expo.dev/versions/latest/sdk/sqlite/#executing-pragma-queries
[expo-sqlite-backup]: https://docs.expo.dev/versions/latest/sdk/sqlite/#sqlitebackupdatabasesyncoptions
[expo-fs]: https://docs.expo.dev/versions/latest/sdk/filesystem/#paths
[sqlite-fk]: https://www.sqlite.org/foreignkeys.html#fk_enable
[sqlite-pragma-fk]: https://www.sqlite.org/pragma.html#pragma_foreign_keys
[sqlite-fkc]: https://www.sqlite.org/pragma.html#pragma_foreign_key_check
[sqlite-defer]: https://www.sqlite.org/pragma.html#pragma_defer_foreign_keys
[sqlite-journal]: https://www.sqlite.org/pragma.html#pragma_journal_mode
[sqlite-sync]: https://www.sqlite.org/pragma.html#pragma_synchronous
[sqlite-uv]: https://www.sqlite.org/pragma.html#pragma_user_version
[sqlite-wal]: https://www.sqlite.org/wal.html
[sqlite-walfile]: https://www.sqlite.org/wal.html#walfile
[sqlite-vacuum]: https://www.sqlite.org/lang_vacuum.html#vacuuminto
[sqlite-alter]: https://www.sqlite.org/lang_altertable.html
[sqlite-alter-add]: https://www.sqlite.org/lang_altertable.html#altertabaddcol
[sqlite-alter-other]: https://www.sqlite.org/lang_altertable.html#otheralter
[sqlite-droptable]: https://www.sqlite.org/lang_droptable.html
[sqlite-returning]: https://www.sqlite.org/lang_returning.html
[sqlite-fts5]: https://www.sqlite.org/fts5.html
[bsq]: https://github.com/WiseLibs/better-sqlite3#readme
[bsq-compile]: https://github.com/WiseLibs/better-sqlite3/blob/master/docs/compilation.md
[sqljs-make]: https://github.com/sql-js/sql.js/blob/master/Makefile
[pnpm-catalogs]: https://pnpm.io/catalogs
[zod]: https://zod.dev/v4
