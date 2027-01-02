# ADR-0028: `secure_delete` on every connection, and a WAL checkpoint after a purge and before support data

- **Status:** Accepted
- **Date:** 2026-12-06
- **Scope:** home-core (connection setup, checkpoint function, purge); heimro (support data)
- **Decided by:** architect (agent), 2026-12-06, after review by pr-reviewer, security-reviewer
- **Founder gate:** yes – it changes how user data is deleted (deleted content is overwritten
  with zeros, and the write-ahead log is emptied after a purge), and it amends the connection
  setup of ADR-0011 point 5, which the founder decided
- **Amends:** ADR-0011 point 5 (a fifth setup step); ADR-0012 §6 "Support data" and amendment 9
  (a checkpoint on the live connection before the files are packed); ADR-0013 and ADR-0014 (the
  reason `secure-delete` joins their lists of setup read-backs that describe how the app opened a
  copy). Marking ADR-0011, ADR-0012, ADR-0013 and ADR-0014 "amended by ADR-0028" is a founder edit.
- **Related:** ADR-0026 "Residual risk – free pages", §3, §4 and "Follow-ups once accepted";
  ADR-0010 (iOS device backup); ADR-0012 §11; ADR-0016; #335 (this decision, point 1), #103
  option (c), #192, #241, #61

## Context

A purge deletes rows for good (ADR-0026). With SQLite's default `secure_delete` off, the bytes of
a deleted row stay in the database file until SQLite reuses the space, and older versions of a
page stay in `home.db-wal` until the log is overwritten [sqlite-secure-delete], [sqlite-wal].
Raw copies of these files leave the app in two ways:

- **Support data** (ADR-0012 §6) packs `home.db` and `home.db-wal` of every data folder as raw
  bytes. Sent to Nordbrise, it carries remnants of entries the user deleted for good, for example
  a craftsperson's contact data. A backup does not: `VACUUM INTO` writes only live pages.
- **The iOS device backup** (ADR-0010) copies the data folder as files.

ADR-0026 named this residual risk, left the fix to its own decision with high priority, and
suggested `PRAGMA secure_delete = FAST` with `wal_checkpoint(TRUNCATE)` after a manual purge.
#103 option (c) suggested the same pragma at connection setup. #335 asks for the decision before
support data ships `home.db`, with measured costs.

SQLite facts this design rests on:

- `secure_delete` ON "overwrites deleted content with zeros". FAST does so "only if doing so does
  not increase the amount of I/O", which purges old content from b-tree pages "but leaving
  forensic traces on freelist pages" [sqlite-secure-delete]. A value larger than a page (4096 bytes
  by default) spills into overflow pages, which go to the freelist whole when the row is deleted.
- The setting is per connection and not stored in the file; the default comes from the
  `SQLITE_SECURE_DELETE` compile option [sqlite-secure-delete]. expo-sqlite does not document its
  compile options (ADR-0011, Sources).
- FTS3 and FTS5 "might leave forensic traces in their shadow tables" even with `secure_delete`
  [sqlite-secure-delete].
- In WAL mode, a changed page is appended to the log; the database file keeps the old version
  until a checkpoint copies the new one back, and the log file is not truncated after a checkpoint
  but reused [sqlite-wal], [sqlite-journal-size-limit]. So zeroed pages alone do not clean the
  files: the old page sits in `home.db` and older frames in `-wal`.
- `wal_checkpoint(TRUNCATE)` checkpoints every frame, waits for readers, and "truncates the log
  file to zero bytes just prior to a successful return" [sqlite-checkpoint-v2]. It returns one row
  `(busy, log, checkpointed)`; `busy` is 1 when the checkpoint was blocked, and `log` and
  `checkpointed` are -1 without a write-ahead log (an in-memory database) [sqlite-wal-checkpoint].
- Checked on better-sqlite3 13.2.0 with synthetic data (pr-reviewer of #343): `busy` 1 (with the
  log not truncated) came only while a **second connection** was reading. On the same connection,
  a statement still active (`iterate()`) made the pragma **throw** a `TypeError` ("This database
  connection is busy executing a query", not a `SqliteError`), and an open transaction that had
  read made it throw `SQLITE_LOCKED`. The app has no second connection to `data/home.db`
  (ADR-0012 amendment 1), so on the live connection a failed checkpoint is a throw, not `busy`.

### Measurement

A benchmark in a scratch folder with synthetic data, not committed: better-sqlite3 13.2.0 (the
test driver, SQLite 3.54.1), Node 22, an x86_64 Linux cloud container with 4 cores, the settings of
ADR-0011 point 5 (WAL, `synchronous` FULL), page size 4096. A table shaped like `contact` with two
indexes; 10 % of the rows are in the trash, among them one row with a short marker string and one
with a 12 KB value. Each mode ran once per size: 100 single-row deletes, each in its own
transaction; then the purge of the trashed rows in one transaction; then `wal_checkpoint(TRUNCATE)`.

| Rows   | `secure_delete` | Single delete, median / p95 | Purge (rows, time) | WAL bytes of the purge | Checkpoint |
| ------ | --------------- | --------------------------- | ------------------ | ---------------------- | ---------- |
| 1,000  | OFF             | 0.58 / 1.25 ms              | 90 rows, 3.1 ms    | 304,912                | 2.3 ms     |
| 1,000  | FAST            | 0.42 / 0.69 ms              | 90 rows, 2.8 ms    | 304,912                | 2.5 ms     |
| 1,000  | ON              | 0.39 / 0.71 ms              | 90 rows, 2.7 ms    | 313,152 (+2.7 %)       | 2.2 ms     |
| 10,000 | OFF             | 0.51 / 1.47 ms              | 990 rows, 14.7 ms  | 2,958,192              | 14.4 ms    |
| 10,000 | FAST            | 0.45 / 0.93 ms              | 990 rows, 10.8 ms  | 2,958,192              | 12.0 ms    |
| 10,000 | ON              | 0.43 / 0.90 ms              | 990 rows, 12.0 ms  | 2,970,552 (+0.4 %)     | 14.7 ms    |
| 50,000 | OFF             | 0.45 / 1.03 ms              | 4,990 rows, 89 ms  | 14,790,832             | 15.6 ms    |
| 50,000 | FAST            | 0.53 / 1.15 ms              | 4,990 rows, 96 ms  | 14,790,832             | 12.5 ms    |
| 50,000 | ON              | 0.68 / 1.53 ms              | 4,990 rows, 92 ms  | 14,840,272 (+0.3 %)    | 12.5 ms    |

Remnants, counted as occurrences of the marker bytes after the purge and the checkpoint:

| `secure_delete` | Short value in `home.db` / `-wal` | 12 KB value (overflow pages) in `home.db` / `-wal` |
| --------------- | --------------------------------- | -------------------------------------------------- |
| OFF             | 3–4 / 0                           | 2 / 0                                              |
| FAST            | 0 / 0                             | 1 / 0                                              |
| ON              | 0 / 0                             | 0 / 0                                              |

- Before the checkpoint, the short marker was still in `home.db` under FAST and ON (the old page
  version, runs of 1,000 and 10,000 rows): `secure_delete` alone does not clean the files.
- A second run confirmed it: a 20 KB value stayed under OFF (2) and FAST (1), not under ON; a
  3 KB value (no overflow) and an overwritten value left nothing in any mode; a purge without a
  checkpoint before it (insert frames still in the log) left nothing under FAST and ON.
- `wal_checkpoint(TRUNCATE)` returned `(0, 0, 0)` every time and left a `-wal` of 0 bytes.
- All numbers are single runs, not repeated. The largest timing gap: at 50,000 rows a single
  delete under ON took about 50 % longer than under OFF (median +51 %, p95 +49 %), while at 1,000
  and 10,000 rows ON was faster than OFF. Read as single-run noise around half a millisecond; the
  device measurement with repetitions decides (Follow-up 6, "Revisit when"). ON costs extra I/O
  only for pages that become free; FAST costs none, but leaves values larger than a page behind.
  Values of that size are realistic here: notes, and the JSON fields of drawings and annotations.
- Phones have slower storage and the app runs these calls on the JS thread (ADR-0018). The device
  measurement belongs to the implementation (see "Follow-ups").

## Decision

We set `PRAGMA secure_delete = ON` (not FAST) on every connection as part of the setup of
ADR-0011 point 5, read back as 1. After every purge run that deleted at least one row, once in
the housekeeping round on start, and before the support data packs the live database, `home-core`
runs `PRAGMA wal_checkpoint(TRUNCATE)` on the live connection. A checkpoint that throws or is
blocked never undoes a purge, never makes a purge or the start fail, and never blocks the way out
through the support data.

### 1. Connection setup (amends ADR-0011 point 5)

- A fifth step after `synchronous`: `PRAGMA secure_delete = ON`, read with `all` (the pragma
  answers with a row; `packages/home-core/CLAUDE.md` → "Database"), the value must be 1. Any other
  value, or no row → `connection-setup-failed` with a new reason `secure-delete` and `actual`.
- It runs on every connection that runs the setup: the live connection, the pre-migration and
  backup copies, the restore's staged copy and the scratch databases. The setup stays idempotent.
- The new reason means the same as `foreign-keys`, `journal-mode` and `synchronous`: a build
  problem on our side (the SQLite we ship, or how we open it), nothing the user can fix. Where
  ADR-0013 and ADR-0014 list these reasons as "how the app opened the copy, not the copy",
  `secure-delete` belongs to that list: `error` in B2 and B3, `restore-check-failed` in R4–R7,
  never damage.
- **Fail closed**, like the other read-backs (#335 acceptance criterion 3). The pragma has existed
  in every SQLite this app accepts (≥ 3.35.0), so a refusal points to a broken build. Follow-up 6
  makes it an acceptance check that a release build on iOS and on Android reads it back as 1, so
  such a build is caught before a release and never locks users out of their data.
- B3 step 3 of ADR-0013 keeps setting `secure_delete = ON` and reading back 1 on the check copy.
  It now repeats what the setup already set; it stays as the guard of the copy's hardening, and
  both agree on the value.
- No migration can change the setting: the migration rules forbid every `PRAGMA` except
  `defer_foreign_keys`. `secure_delete` joins the connection settings that the migration rule
  tests read before and after (`CONNECTION_PRAGMAS` in `src/testing/migration-rules.ts`).

### 2. The checkpoint

- A `home-core` function next to the setup in `src/database/` runs
  `PRAGMA wal_checkpoint(TRUNCATE)` with `all`, outside a transaction (ADR-0016), with no active
  statement (#127), and returns one of:
  - `truncated` – `busy` 0 and a write-ahead log (`log` ≥ 0);
  - `blocked` – `busy` 1: **another connection** is reading the same database file; the log is
    not truncated [sqlite-checkpoint-v2]. The app has no such connection on `data/home.db`
    (ADR-0012 amendment 1), so this is a defensive outcome; tests produce it with a second
    better-sqlite3 connection that holds a read;
  - `not-wal` – `log` -1, an in-memory test database.
- **Everything else throws**, wrapped as a `DatabaseError` with the new code `checkpoint-failed`
  and the original error as `cause`: a statement still active on the same connection (the
  `TypeError` of better-sqlite3), an open transaction on it (`SQLITE_LOCKED`), an I/O error, a
  result row of the wrong shape or no row, and any error that is not an SQLite error at all. The
  function never reports such a case as `blocked`.
- None of these outcomes loses a committed transaction: the log is truncated only after a
  successful checkpoint [sqlite-checkpoint-v2], and a checkpoint is what SQLite does on close and
  every 1,000 pages anyway [sqlite-wal].
- **After a purge:** every purge run that deleted at least one row, manual ("Papierkorb leeren",
  "Endgültig löschen") and automatic (ADR-0026, housekeeping on start), calls it **once, after the
  last `COMMIT` of the run** – not per group, since "Papierkorb leeren" and the automatic purge
  commit one transaction per group (ADR-0026 §3) – still under the data lock, before the file
  step of ADR-0026 §4. A run in which some groups failed or were blocked still checkpoints when at
  least one group committed. Not only the manual purge as ADR-0026 suggested: the automatic purge
  is the common path, the iOS device backup copies the files at any time, and the checkpoint
  costs milliseconds.
- **A checkpoint never fails a purge.** The purge catches every throw of the checkpoint and
  records it as `failed`. Its result carries the outcome in a field `walCheckpoint`: `truncated`,
  `blocked`, `not-wal`, `failed`, or `skipped` for a run that deleted no row. Apart from that
  field the result is unchanged (deleted rows, blocked groups, the paths for the file step), the
  purge never throws and never reports `write-failed` because of the checkpoint, the file step of
  ADR-0026 §4 runs as after a `truncated`, and the app shows its normal success message. The user
  sees nothing of the checkpoint.
- **Counting:** an outcome other than `truncated` or `skipped` goes into a device-local counter
  under the rules of ADR-0026 §4 "Counters" (no IDs or paths; in memory or `device_local`, decided
  with the support data and #241): the count per outcome and the time of the last one. The support
  data reports it in `manifest.json` as `wal_checkpoint_misses` (below).
- **On start (retry):** apps are killed more often than closed, so a purge whose checkpoint
  missed, or a kill between the last `COMMIT` and the checkpoint, could leave the frames in `-wal`
  until a later checkpoint. The housekeeping round on start (#241) therefore runs the checkpoint
  once in normal mode, under the data lock, after the automatic purge – also when the purge was
  skipped (clock guard) or deleted nothing; when the automatic purge already checkpointed, the
  round does not run a second one. This needs no stored "checkpoint pending" flag. A throw is
  caught, counted like above, and never stops the start or the rest of the round.
- **Before the support data (amends ADR-0012 §6 and amendment 9):** once writes are blocked and
  before the first file is read, the app calls the checkpoint on the live connection, if one is
  open and its setup ran. Then it packs as before; `home.db-wal` is then empty.
  - No live connection (for example `restore-recovery-failed` before a handle exists), a result
    other than `truncated`, or a throw: the app catches the throw, records it as `failed`, and
    packs as before. The support data is still offered, since in a dead end it may be the only way
    to get photos and invoices out (ADR-0012 §9). Its share confirmation keeps saying, without a
    condition, that it may hold remnants of entries deleted for good (ADR-0012 §6): a checkpoint
    can miss, and deletes from before this setting and FTS5 traces stay possible.
  - `manifest.json` of the support data records the outcome of this checkpoint in the field
    `wal_checkpoint`, a code: `truncated`, `blocked`, `not-wal`, `failed` or `no-connection`; and
    the counter above in the field `wal_checkpoint_misses` (count per outcome, time of the last
    one, no IDs). Support data is never imported, and its format v1 has not shipped, so both fields
    are part of v1.
  - The other data folders (`data.previous/` and the rest) are never opened as databases
    (ADR-0012 §6) and get no checkpoint: they hold the purged rows as live rows anyway
    (ADR-0026 "Residual risk – older copies").
  - Diagnosis loses the superseded log frames of the live database. The committed state stays
    complete in `home.db`. Privacy wins over these frames.

### 3. Not decided here

- No one-time `VACUUM` to clean remnants of deletes made before this setting (see
  "Consequences").
- The expiry of the newest pre-migration copy (#103 (b)) and the encryption of backups stay with
  their own ADR.
- FTS5 (M5) needs its own check for traces in its shadow tables. The M5 issue that adds
  `search_index` carries an acceptance criterion with synthetic data: a purged row's indexed value
  is found neither in `home.db` nor in `-wal` after the purge and the checkpoint. It weighs FTS5's
  own `secure-delete` option (`INSERT INTO <table>(<table>, rank) VALUES('secure-delete', 1)`)
  [sqlite-fts5], and checks that the SQLite the app ships supports it. Since
  [ADR-0063](0063-search-without-a-stored-index.md) the search stores no index, so no FTS5 table is
  planned and this check, like every other mention of FTS5 (M5) here, applies only if one is added.

## Alternatives

- **`secure_delete = FAST`, as ADR-0026, #103 (c) and #335 suggested** – measured: no extra
  I/O, but values larger than a page stay on the freelist (12 KB and 20 KB values remained), and
  notes and drawing JSON reach that size. ON's extra I/O was +0.3 % to +2.7 % of the purge's WAL
  bytes with no measurable time difference.
- **`secure_delete` without a checkpoint** – the old page versions stay in `home.db` and older
  frames in `-wal` until a checkpoint happens to run (measured: the marker was still in
  `home.db` before the checkpoint).
- **A checkpoint without `secure_delete`** – the checkpoint copies pages whose free space still
  holds the deleted bytes (measured under OFF: 3–4 occurrences after the checkpoint).
- **`VACUUM` after a purge** – rewrites the whole database, needs free space of its size, runs
  outside a transaction and blocks the JS thread for the full file; it can change implicit rowids
  (ADR-0011 point 6). `secure_delete` plus a checkpoint reach the same for the purged rows.
- **Support data from a `VACUUM INTO` copy instead of raw files** – support data exists for the
  dead ends, and `snapshot-failed` and `snapshot-damaged` are the cases where `VACUUM INTO` failed
  or the copy failed its checks.
- **Leave `home.db` out of the support data** (#335 acceptance criterion 1, second branch) – the
  database is what support needs to diagnose a dead end, and leaving it out removes the only
  raw copy of the user's entries the user can hand over.
- **`PRAGMA journal_size_limit = 0`** – truncates the log when it resets, but does not checkpoint:
  the old page versions stay in `home.db` until the next automatic checkpoint, after 1,000 pages
  [sqlite-journal-size-limit].
- **Checkpoint `FULL` or `RESTART`** – both checkpoint every frame but leave the log file at its
  size with the old frames in it until they are overwritten [sqlite-wal-checkpoint].
- **A stored "checkpoint pending" flag, or a check of the `-wal` size, for the retry on start** –
  the flag is one more device-local write that must itself be ordered around the purge's
  `COMMIT`, and the size check needs a file stat outside the database; a checkpoint on every start
  costs milliseconds, needs neither, and also covers a kill before the flag could be set.
- **Soft-fail the read-back (log and continue)** – would keep the app usable with a build that
  ignores the pragma, but would ship remnants silently. Fail-closed matches the other setup
  read-backs, and a device test catches such a build.

## Consequences

### Compatibility and data integrity

- **Database:** no schema, table, column, index, stored enum value or JSON format changes.
  `secure_delete` is a per-connection setting, not stored in the file; a checkpoint is a normal
  SQLite operation. A database written with ON is byte-compatible with every SQLite: an older app
  version reads it unchanged, and a downgrade only stops zeroing.
- **Files in app storage:** no path or name changes. `home.db-wal` is empty more often; SQLite
  handles an empty or missing log on open.
- **Backup and export:** format v1 unchanged. `VACUUM INTO` already writes no free pages; older
  and newer backups import as before.
- **`change_log` and future sharing payloads:** unchanged. A purge writes the same entries
  (ADR-0026).
- **Support data:** two additive fields in `manifest.json` of its unshipped format v1
  (`wal_checkpoint`, `wal_checkpoint_misses`); it is never imported.
- **`home-core` public API:** additive. `ConnectionSetupFailure` gains the reason
  `secure-delete` (an exhaustive `switch` in the app must handle it, which the compiler enforces);
  a new exported checkpoint function with its outcome type and the error code `checkpoint-failed`;
  the purge result gains the field `walCheckpoint`. No existing outcome of the purge changes.
- **Failure paths:** a checkpoint that throws or is blocked loses nothing: the purge is committed
  before it runs, the log is truncated only after a successful checkpoint, and the purge, the
  start and the support data catch its throw and go on. A kill during the checkpoint is SQLite's
  normal crash recovery: the next open replays the log. A setup that refuses the connection
  changes no data: it runs before anything else and writes no row.
- **Remnants from before:** deletes made before this setting leave free pages until SQLite reuses
  them. There is no release yet, so only test devices hold such pages, and a one-time `VACUUM` is
  not worth its cost and risk – on one condition: Follow-ups 1, 3 and 4 land before the first
  build that reaches users' devices, the beta included (in line with #335 criterion 1). If one of
  them does not, a one-time `VACUUM` on the first start with the setting is decided again in its
  own ADR before that build ships.
- **Tests that prove it** (implementation PRs):
  - setup: reads `secure_delete` back as 1 on better-sqlite3 and on `openExpoLikeDatabase()`, and
    refuses with `secure-delete` for 0 and 2; the migration rule test reads `secure_delete` before
    and after;
  - checkpoint function, on better-sqlite3: `truncated` (and a `-wal` of 0 bytes); `blocked`
    with a second better-sqlite3 connection on the same file that holds a read; throws wrapped as
    `checkpoint-failed` with the cause kept for a statement still active (`iterate()`), for an
    open transaction that has read, and for a stubbed driver that throws an error that is not an
    SQLite error; `not-wal` in memory; plus `truncated` on the expo double;
  - purge: #335 acceptance criterion 2 with synthetic data – a trashed row with a short value and
    one with a value larger than a page, purged, then neither `home.db` nor `-wal` holds their
    bytes; "Papierkorb leeren" over several groups checkpoints exactly once, after the last
    `COMMIT`; **a checkpoint that throws → the purge stays committed, returns its result and the
    file paths for ADR-0026 §4 unchanged, does not throw, and reports `walCheckpoint: failed`**;
    the same with `blocked`; a run that deletes nothing reports `skipped`;
  - start: the housekeeping round checkpoints once, also after a skipped purge, and a throw does
    not stop the start;
  - support data: a throwing checkpoint records `failed` in `manifest.json` and the files are
    still packed.

### Other consequences

- **Easier:** support data and the iOS device backup no longer carry purged rows of the live
  database; the old bytes of an edited row (including the update that moves it to the trash) are
  zeroed too, since ON also covers updates [sqlite-secure-delete] – a row in the trash itself
  stays readable and restorable; the live connection and the B3 check copy use the same value.
- **Harder:** every delete and every update that frees space writes a little more; one more
  synchronous call after a purge and before the support data. Measured on a cloud machine at a
  few milliseconds; the device numbers come with the implementation.
- **Privacy text (#61):** can say that, in the normal case, entries deleted for good no longer
  remain in the app's database file, while backups made before the purge and kept data folders
  still contain them (ADR-0026). It must not promise this without condition: a checkpoint can
  miss until the next one, and FTS5 traces (M5) are not covered yet. The support data's share
  confirmation keeps its remnants sentence without a condition (ADR-0012 §6). A note for #61.
- **Revisit when:** the device measurement shows a purge of 1,000 rows plus the checkpoint above
  100 ms, or a single-row write above 16 ms (one frame), on the spec's reference devices (iPhone 12
  and Pixel 6, release builds, as in ADR-0018); FTS5 arrives (M5: traces in shadow tables,
  possibly the `secure-delete` option of FTS5); sharing with a partner's device (ADR-0022) ships
  database files or pages; a build reaches users before Follow-ups 1, 3 and 4 (one-time `VACUUM`,
  see "Remnants from before").

### Follow-ups once accepted

Each its own small PR, in this order. Follow-ups 1, 3 and 4 block the first build that reaches
users' devices, the beta included (see "Remnants from before").

1. **home-core, setup:** the fifth step with the reason `secure-delete`, its tests, the doc
   comments of `connection.ts` and `errors.ts`, `CONNECTION_PRAGMAS`, and the setup line in
   `docs/architecture.md`. Acceptance: #335 criterion 3.
2. **home-core, checkpoint function:** the function, its outcome type and the error code
   `checkpoint-failed`, exported from `src/index.ts`, the tests of "Tests that prove it" on
   better-sqlite3 (a second connection for `blocked`, the throw cases), the expo double and in
   memory. Depends on 1 only for review order.
3. **Purge (ADR-0026 implementation):** calls the checkpoint once after the last `COMMIT`, catches
   its throw, the field `walCheckpoint`, the counter; the remnant test of #335 criterion 2 and the
   test "checkpoint throws → purge stays committed". Depends on 2 and on the purge PR itself.
4. **heimro, support data (ADR-0012 §6):** the checkpoint before packing, the manifest fields
   `wal_checkpoint` and `wal_checkpoint_misses`. Depends on 2; must land before support data
   ships (#335 criterion 1).
5. **Start-up checkpoint:** in the housekeeping round (#241). Depends on 2 and 3; may land with
   the housekeeping PR.
6. **Device measurement and release-build check** on iOS and Android with the spec's reference
   devices (iPhone 12, Pixel 6, release builds): `secure_delete` reads back as 1 and the
   checkpoint returns `truncated` on both platforms (acceptance, before a release); single-row
   update and delete, purge of 1,000 rows, checkpoint, each repeated with median and p95; numbers
   in the PR of 3 or 4 (#335 criterion 4).
7. **Privacy text (#61):** the sentence above, with its condition.

## Sources

Read on 2026-12-06.

[sqlite-secure-delete]: https://www.sqlite.org/pragma.html#pragma_secure_delete
[sqlite-wal-checkpoint]: https://www.sqlite.org/pragma.html#pragma_wal_checkpoint
[sqlite-journal-size-limit]: https://www.sqlite.org/pragma.html#pragma_journal_size_limit
[sqlite-checkpoint-v2]: https://www.sqlite.org/c3ref/wal_checkpoint_v2.html
[sqlite-wal]: https://www.sqlite.org/wal.html
[sqlite-fts5]: https://www.sqlite.org/fts5.html
