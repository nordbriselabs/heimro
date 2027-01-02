# ADR-0012: Backup file format and restore procedure

- **Status:** Accepted
- **Date:** 2026-11-22
- **Scope:** home-core (format and checks), with the procedure in wallory
- **Decided by:** architect (agent), 2026-11-23, after review by pr-reviewer, security-reviewer
- **Builds on:** ADR-0003, ADR-0004, ADR-0007, ADR-0010, ADR-0011
- **Amends:** ADR-0011 points 2, 4, 5, 6, 7 and 8, its decision summary and three of its
  consequences (see section 10, amendments 1–9)

## Summary

| Decision                                                                                         | Permanent     | Issue                             |
| ------------------------------------------------------------------------------------------------ | ------------- | --------------------------------- |
| Format v1: stored-only ZIP, `manifest.json` first, SHA-256 per entry, fixed caps (§1)            | yes           | #49, #58                          |
| Newer format or schema rejected before extraction; older schema migrated when staged (§2)        | yes           | #49, #57                          |
| One path rule for stored file paths, one naming rule for file path columns (§1)                  | yes           | #49, M2                           |
| Backup B1–B9, with the restore's database checks and a read-back (§3)                            | no            | #56, #58                          |
| Restore R0–R12: stage, check, migrate, safety backup, one commit point, swap by renames (§4)     | names, marker | #57, #59                          |
| Start-up recovery of an interrupted swap, and the leftover cleanup (§5)                          | names, marker | #59                               |
| One safety and one manual backup on the device; folder fallback; support data for dead ends (§6) | names         | #58, #59, #61                     |
| 200 MB stay free, checked before anything is written (§7)                                        | no            | #56, #58, #59                     |
| Own ZIP code in home-core, no ZIP library; @noble/hashes in the app (§8)                         | no            | #58                               |
| Typed errors with their data and a next step (§9)                                                | no            | #49, #57–#61                      |
| Amendments 1–9 to ADR-0011 (§10)                                                                 | path rule     | #45, #49, #50, #56, #57, #59, #60 |
| A personal backup, unencrypted in v1; encryption gets its own ADR (§11)                          | no            | #61                               |

## Context

- The data exists only on the device (ADR-0003). Until sync (v1.1) the ZIP backup is the only way
  across platforms, and on Android the only restore path (ADR-0010). A backup that cannot be
  restored, or a restore that damages the existing data, loses data nobody can bring back.
- The spec (`docs/specs/wallory/spec.md`) asks for a ZIP backup, A-Q-1, NFR "Data safety" and the
  backup, restore and migration rows of "Edge cases and error handling". ADR-0011 provides the
  runner, safe mode, `data/` (`home.db`, `files/`) and `device_local`.
- A backup file comes from outside the app and may be damaged, newer or crafted. Format v1 becomes
  permanent with the first build that writes a backup outside development.

## Decision

We back up a `VACUUM INTO` snapshot of the database plus every file it references into a ZIP of
stored entries whose first entry is `manifest.json` (format v1). A restore stages and verifies
everything, migrates the staged copy with the ADR-0011 runner, makes a verified safety backup and
then replaces the data folder by renames behind a single commit point.

### 1. Format v1

**Container**, a strict subset of ZIP ([APPNOTE]) that standard tools read:

- Entries in this order and nothing else: `manifest.json`, `database.sqlite`, then
  `files/<stored path>` per referenced file. No directory entries, no other names (such as
  `home.db-wal`).
- Every entry stored (method 0), unencrypted, without a data descriptor; size and CRC-32 in the
  local header; ZIP64 fields and records where a size, offset or count needs them. Fixed DOS time,
  external attributes 0, no comments, no extra fields except ZIP64.
- The central directory lists the same entries, sizes and offsets in the same order; the file ends
  with the end record.
- So a reader takes each size from the local header and never scans content for signatures, and
  there is nothing to inflate (no zip bomb). JPEG and PDF do not shrink anyway.

**Manifest**, `manifest.json`, UTF-8 JSON, at most 16 MiB:

```json
{
  "format": "nordbrise-home-backup",
  "format_version": 1,
  "schema_version": 3,
  "app": { "id": "de.nordbriselabs.wallory", "version": "1.0.0" },
  "created_at": 1798761600000,
  "entries": [
    { "path": "database.sqlite", "size": 1048576, "sha256": "<64 lowercase hex>" },
    { "path": "files/photo/0194….jpg", "size": 1834201, "sha256": "<64 lowercase hex>" }
  ],
  "missing_files": []
}
```

- `schema_version`: highest version in the snapshot's `schema_migration`.
- `app` is informational; no decision uses it. No field holds a device or user identifier.
- `created_at`: time of the snapshot, ms UTC (ADR-0007).
- `entries`: every entry except the manifest, in archive order, at most 100,000. `size` is a
  non-negative safe integer, `sha256` matches `^[0-9a-f]{64}$`, paths are unique.
- `missing_files`: referenced stored paths whose file was already missing at backup time (B4);
  unique, none in `entries`.
- Parsed with Zod as untrusted input, with a length cap on every string and array; unknown fields
  are stripped. A change an older reader would get wrong by ignoring it, or a higher cap, needs a
  new `format_version`.

**Path rule**, one home-core function:

- A stored file path is relative to `files/`: 1–8 segments joined by `/`, each 1–100 bytes of
  `a-z`, `0-9`, `.`, `_`, `-` starting with a letter or digit, at most 200 bytes in total. So no
  `.` or `..` segment, no `\`, no upper case, no non-ASCII or control character, and no two paths
  that differ only in case or Unicode normalisation.
- Checked on every write of a file path column, in B3, on every manifest path (R1), every ZIP
  entry name (R2) and every file path column of every staged row, trashed ones included (R6).
- Second line of defence (M2): the file service refuses any path that resolves outside
  `data/files/`, on every read, share, export and delete.

**Database and files:**

- `database.sqlite` is a `VACUUM INTO` snapshot: every table and row, trashed rows, `change_log`,
  `setting`, `schema_migration` and `device_local` included; query statistics are dropped (B3).
- Files: the non-null value of every column named `file_path` or ending in `_file_path`, in every
  table, trashed rows included (restorable for 30 days; A-Q-1). Orphan files are left out. The
  columns are found in the snapshot's own schema, so a safe-mode backup at an older schema is
  complete without a code list.
- Naming rule: a column that stores a path relative to `files/` has such a name, and no other
  column does.

### 2. Version rules

Checked on the manifest before anything is extracted:

| Manifest                                                             | Result                                                 |
| -------------------------------------------------------------------- | ------------------------------------------------------ |
| not a ZIP, or the first entry is not a stored `manifest.json`        | `backup-not-recognized`, no change                     |
| `format` is not `nordbrise-home-backup`                              | `backup-not-recognized`, no change                     |
| `format_version` or `schema_version` newer than the app knows        | `backup-newer` ("Please update the app"), no change    |
| manifest larger than 16 MiB, not JSON, or fails its version's schema | `backup-corrupted`, no change                          |
| `schema_version` older than the app's latest                         | staged copy migrated by the ADR-0011 runner (R5)       |
| `format_version` older                                               | read with that version's rules (readers never removed) |

- `format` and `format_version` are parsed first and on their own, so a newer manifest with other
  fields reads as newer, not corrupted.
- Format and schema versions are independent: migrations and new file columns keep the format.
- Every future format is a ZIP whose first entry is a stored `manifest.json` of at most 16 MiB with
  readable `format` and `format_version`, plus what is needed to decrypt. Older apps rely on
  nothing else, so everything else may be encrypted.
- SHA-256 detects corruption, not tampering: a file and its manifest can be changed together. The
  checks R1–R6 are the security boundary.

### 3. Creating a backup (manual or safety backup)

- **B1** Take the app-wide data lock and run the leftover cleanup (section 5). Until B9, no
  restore, housekeeping or purge runs; emptying the trash or deleting permanently waits. While
  `restore.json` or `restore-rollback.json` exists, a backup does not start and the app asks for a
  restart (section 5), so start-up recovery finishes that restore first.
- **B2** Space check with `page_count × page_size` as the snapshot's upper bound (section 7), then
  `VACUUM INTO backup-work/database.sqlite`. Failure: ADR-0011's `snapshot-failed`, which ends the
  backup and never causes safe mode. If the app runs `VACUUM INTO` asynchronously, a cancel
  interrupts it and waits until the call has settled, as in R4 (a), before B9 deletes anything.
- **B3** Open the copy as in R4 (a), including its timeout handling, drop `sqlite_stat1` and
  `sqlite_stat4` if present (query statistics only), and run the restore's checks: at the app's
  latest schema, R4 (b)–(e) and R6's row checks; in safe mode, whose schema this app may not know,
  `integrity_check`, `foreign_key_check` and the path rule. A timeout ends the backup with
  `snapshot-failed` (reason `timeout`) and a retry; it never leads to the folder fallback. Any other
  failure is `snapshot-damaged`. Read `schema_version`, list the referenced files, close the
  connection.
- **B4** Missing referenced files go to `missing_files`, and the user is told how many. One lost
  photo must not block backing up everything else.
- **B5** Exact space check and the caps of section 1 (`backup-too-large`), before anything is
  written.
- **B6** Hash pass: size, SHA-256 and CRC-32 of every entry, needed before the manifest and headers
  are written.
- **B7** Write `<name>.zip.partial`.
- **B8** Read it back with the restore reader (R1–R3): every name, size and SHA-256 matches, nothing
  extra. Only then rename it to its final name, so a final name always means complete and
  verified. A manual backup then deletes the previous manual backup's folder and, outside safe
  mode, sets the `device_local` key `last_backup_at` (ms UTC as decimal text), which only feeds
  the 30-day backup reminder. In safe mode the live database is never written (ADR-0011 points 4
  and 7).
- **B9** Delete `backup-work/`. Any failure or cancel deletes the partial outputs; the data folder
  is only read.

### 4. Restoring

- **R0** Data lock and leftover cleanup; if the cleanup fails, the restore does not start. While
  `restore.json` or `restore-rollback.json` exists, it does not start either, and the app asks for
  a restart (section 5). It also does not start while a second handle on `data/home.db` is open
  (amendment 1); with no handle at all, because opening failed, it does start, since a restore is
  the way out. From here until R12 ends, every write is blocked (repositories and file service
  refuse) behind a full-screen progress screen that asks to keep the app open. Offered in normal
  and in safe mode, not after `restore-recovery-failed`.
- **R1** The first local header is a stored `manifest.json` at byte 0, its size within the cap
  before it is read. Version rules, manifest schema and path rule; the sizes must fit in the picked
  file. Then the space check with the manifest's sizes (section 7).
- **R2** Stage into a new, empty `restore-staging/`. For each manifest entry in order, the next
  local header names exactly that entry, stored, without a data descriptor, with the manifest's
  size. The target is created new as a regular file (`database.sqlite` → `home.db`, `files/<p>` →
  `files/<p>`, ZIP attributes ignored) and exactly `size` bytes are copied while hashing. Then the
  central directory and end record must match and the file must end. The first deviation stops
  the restore; no byte of an unlisted entry is ever written.
- **R3** Every SHA-256 matches. SQLite never opens an unverified file.
- **R4** Open `restore-staging/home.db` on its own connection, never `ATTACH`ed and with no
  extension loaded. In this order, any failure being `backup-corrupted`:
  - (a) Open with `useNewConnection: true`, since expo-sqlite otherwise returns a cached handle
    for the same path. Set `PRAGMA trusted_schema = OFF` and `PRAGMA cell_size_check = ON` first, as
    [sqlite.org recommends][sqlite-security]; these flags do not load the schema. Then load the
    schema with `SELECT count(*) FROM sqlite_schema` through `getFirstAsync`, off the JS thread and
    with a timeout, never through `prepareSync` or Drizzle, which prepare on the JS thread. Only
    then the ADR-0011 connection setup (amendment 8).
  - On a timeout (`backup-corrupted`), `interruptSync()` is repeated (e.g. every 100 ms) until the
    call settles, because one interrupt can be lost between SQLite's internal statements. No other
    call is made on that connection, and it is closed only after the call has settled; the restore
    (or backup) keeps the data lock and its screen until then. If the call has not settled after a
    grace period (e.g. 30 s), the app asks the user to close the app, and the next normal start's
    cleanup removes the copy.
  - (b) `encoding` is `UTF-8`; `application_id` and `user_version` are 0; `default_cache_size`
    equals the reference's.
  - (c) `SELECT type, name, tbl_name, sql FROM sqlite_schema`, ordered by type and name, equals the
    same query on an in-memory database built by the app's migrations up to the backup's
    `schema_version`. Automatic indexes, `sqlite_sequence` and FTS shadow tables come from the same
    statements, so they match; nothing else may be extra, since B3 drops the statistics. So no
    unknown table, column, index, trigger, view, CHECK, default or generated column reaches (d).
  - (d) `PRAGMA integrity_check` returns `ok`. It evaluates CHECK constraints and expression
    indexes, so it runs only on a known schema.
  - (e) `schema_migration` equals the app's bundled history up to `schema_version`.
  - Table and column names in later SQL come from the reference schema, quoted, never from the
    file.
  - Residual risk: a crafted schema or `sqlite_stat1` is parsed and read when (a) loads the
    schema, before (c) can reject it. It can use CPU until the interrupt takes effect and memory
    until the system ends the app; the data folder stays untouched, and the next normal start
    removes the staging.
- **R5** If older: the runner migrates the staged copy without a pre-migration copy (the backup
  file is the copy). `migration-failed` becomes `backup-migration-failed`, or
  `insufficient-storage` for reason `storage-full`. A staged copy never causes safe mode.
- **R6** On the migrated copy, over every row including trashed ones:
  - storage types, for every column of the reference schema: `typeof` is the declared type, or
    `null` where the column is nullable; integers lie within ±(2^53−1) and ms timestamps (ADR-0007)
    within ±8.64e15, so JavaScript reads them exactly; every TEXT value is at most 1 MiB in UTF-8;
  - `PRAGMA foreign_key_check` returns nothing; every enum column holds a value of its current list
    (ADR-0011 point 10); every JSON column passes its Zod schema; every file path column passes the
    path rule;
  - every referenced path is staged with its manifest size or listed in `missing_files`, and every
    `missing_files` path is referenced. Unreferenced staged files are deleted.
  - Errors name table, column and count, never a value. The storage-type rules describe the stored
    format, not input: home-core never writes a value that breaks them, and the 1 MiB ceiling is
    never lowered (raising it needs a new schema version, like an enum value).
- **R7** In one transaction on the staged connection: delete every `device_local` row, insert the
  live database's rows (read on the live connection, bound parameters). If they cannot be read,
  none are inserted and the start path creates a new `device_id`. Close the staged connection.
- **R8** Safety backup: B2–B9 of the live data into `backups/safety/pending.zip`. Lack of space or
  a B3 timeout stops the restore with a retry. If B2 or B3 fail otherwise, the app asks a second
  time and, if confirmed, uses the folder fallback (section 6).
- **R9** Commit point: write `restore.json` (as `.partial`, then rename). Before it, any failure or
  cancel first waits until every check connection (R4 (a), B3) is closed, then deletes
  `restore-staging/`, `pending.zip` and the picked file's copy; `data/` stays untouched. After it
  there is no cancel; the restore ends with complete new or complete old data.
- **R10** Close the live connection with `closeSync()` (if there is one); afterwards
  `isInTransactionSync()` on it must throw, which shows that the native connection is closed. If it
  does not throw (a second handle kept it open, since closing then only lowers expo-sqlite's count)
  or closing fails, the app asks for a restart (section 5), and start-up recovery continues at R11
  (since 2026-12-23 it undoes the restore: addendum on #396).
- **R11** Rename `data/` → `data.previous/`, then `restore-staging/` → `data/`.
- **R12** Create `restore-check.started`; if it already exists, the previous check crashed and the
  check fails. Open `data/home.db` with `useNewConnection: true` through ADR-0011 points 5 and 4,
  so no cached handle on the old file can answer; `PRAGMA quick_check` returns `ok`; every
  `files/` entry of the marker exists with its size. Any error in this check is a failure. R12's
  connection becomes the app's one handle, at start-up as in a running app.
  - Pass, without rollback once its first rename has succeeded; a step that fails is finished at
    the next start: (P1) rename `data.previous/` → `data.discard/` (folder fallback:
    `data.damaged-<ms>/`); (P2) if `pending.zip` exists, delete `safety.zip` and rename
    `pending.zip` → `safety.zip`; (P3) delete the marker, then `restore-check.started`. The app
    rebuilds its state and says the restore is done. The next leftover cleanup removes
    `data.discard/`.
  - Fail: rename the marker to `restore-rollback.json`; close the connection; rename `data/` →
    `data.failed/`, `data.previous/` → `data/`; delete `data.failed/`, `pending.zip` and
    `restore-check.started`, then the marker. The app says the restore was undone and the data is
    unchanged, and offers to restore again.

`restore.json` holds `marker_version` (1), `created_at` (the `<ms>` above), `safety` (`zip` or
`folder`), `files` (path and size of every staged file under `files/`) and `missing_files`. The
phase follows from which folders exist, so the marker is never rewritten, only renamed once.

### 5. Start-up recovery

Before the database is opened:

| Marker                  | `data/` | `data.previous/` | `restore-staging/` | Action                                                                  |
| ----------------------- | ------- | ---------------- | ------------------ | ----------------------------------------------------------------------- |
| none                    | yes     | no               | any                | normal start with the leftover cleanup                                  |
| none                    | no      | no               | no                 | first start, if no `data.*` folder exists: create `data/` (only here)   |
| `restore.json`          | yes     | no               | yes                | R11 (since 2026-12-23 undone: addendum on #396, with one more row)      |
| `restore.json`          | no      | yes              | yes                | second rename of R11, then R12                                          |
| `restore.json`          | yes     | yes              | no                 | R12                                                                     |
| `restore.json`          | yes     | no               | no                 | finish the pass (P2, P3)                                                |
| `restore-rollback.json` | yes     | yes              | no                 | rollback from its first rename                                          |
| `restore-rollback.json` | no      | yes              | no                 | rename `data.previous/` → `data/`, finish the rollback                  |
| `restore-rollback.json` | yes     | no               | no                 | finish the rollback                                                     |
| anything else           |         |                  |                    | rename and delete nothing, create no `data/`; `restore-recovery-failed` |

- An unreadable `restore.json` (no fsync, see below) follows the same rows, except that before or
  between R11's renames the restore is undone: rename `data.previous/` back if needed, then delete
  the marker, and the normal start's cleanup removes `restore-staging/` and `pending.zip`. Deleting
  the marker before them means an interrupted undo can never look like the "finish the pass" row.
  The R12 row rolls back, because the file list is missing. `restore-rollback.json` is never read;
  its name is enough (since 2026-12-26 it is read if its time decides the message, never for a step:
  addendum on #500 in [ADR-0055](0055-mark-a-restored-database-before-it-is-used.md)).
- "Anything else" includes `data.failed/` without a marker, both markers and an unknown
  `marker_version`. A recovery step that fails also ends in `restore-recovery-failed` instead of
  failing silently on every start. Its screen offers the ways out of section 9.
- Where the app asks for a restart (B1, R0, R10), the user closes the app completely. A JavaScript
  reload (`Updates.reloadAsync`, a development reload) keeps the process and any native call still
  running (Fast Refresh also keeps expo-sqlite's connection cache), so it does not count, and the
  app never triggers one for this.
- **Leftover cleanup** (normal start, B1, R0; never with a marker): delete `restore-staging/`,
  `backup-work/`, `*.partial`, `backups/safety/pending.zip`, `restore-check.started`, manual-backup
  folders without a finished ZIP and all but the newest finished one. Delete `data.discard/` only
  if `safety.zip`'s end record is intact; otherwise rename it to `data.damaged-<ms>/`. Renames and
  `VACUUM INTO` never overwrite, so no leftover may block the next run. Exception (2026-12-23, #390):
  `restore-staging/` without a `data/` folder may hold the only data, so the cleanup then deletes
  nothing and fails, and no backup or restore starts. The addendum on #393 extends this.
  `restore-check.started` stays while a connection may be open (ADR-0046 §5).
- If the normal start found `restore-staging/`, the app says the restore was interrupted and the
  data is unchanged. The picked file's copy in the cache is deleted when a restore ends and on
  every normal start. Every start, with or without a marker, empties `<cache>/support/`.
- Renames use `rename`, which renames or fails: iOS `FileManager.moveItem`, Android `Files.move`
  from API 26; below API 26 expo-file-system 58.0.14 copies a directory as an empty one and reports
  success, so Wallory raises `minSdkVersion` from Expo's default 24 to 26.
- expo-file-system has no `fsync`, so a power loss (not an app kill) can truncate a just-written
  file. R12's size check, the rule for an unreadable marker, the `safety.zip` check before
  `data.discard/` goes and offering a ZIP for sharing or restoring only if its end record is
  intact cover it; residual risk, accepted.

### 6. Backups kept on the device

```text
<document directory>/
  data/                       live data (ADR-0011)
  snapshots/                  copies before migrations (ADR-0011)
  backups/manual/<ms>/        the last verified manual backup, one folder per backup
  backups/safety/             safety.zip, and pending.zip during a restore
  backup-work/                the snapshot while a backup runs
  restore-staging/            the backup being restored
  data.previous/ data.failed/ data.discard/    during a swap only
  data.damaged-<ms>/          old data kept by the folder fallback
  restore.json  restore-rollback.json  restore-check.started    markers
```

- All outside `data/`, which a swap replaces, and in the document directory, which the system does
  not clear, unlike the cache [expo-fs].
- **Manual backup:** exactly one, in `backups/manual/<ms>/<name>.zip`, kept until the next one is
  verified or the user deletes it; it is also an offline restore source. The name comes from i18n
  plus the date, never a property name or address, and the `<ms>` folder lets two backups of one
  day share it. The backup screen takes its date from `<ms>`, not from `last_backup_at`. Only a
  finished ZIP (a verified backup or the support data below) whose end record is intact is ever
  passed to `shareAsync`, never a database path.
- **Safety backup:** a normal v1 backup, exactly one, replaced when the next restore completes or
  deleted by the user. The backup screen shows it with size, share, restore and delete; the restore
  confirmation names its date, says it will be replaced and offers to share it first.
- **Folder fallback:** if the current data fails B2 or B3 for a reason other than storage or a B3
  timeout, no safety backup can be made; after a second confirmation the old folder is kept as
  `data.damaged-<ms>/` instead. The backup screen lists every such folder with size and delete;
  only the user deletes it. v1 cannot restore it, a later repair might.
- **Support data**, offered only in the dead ends of section 9, so the user can always get photos
  and invoices out. A ZIP written by the same STORE-only writer, after the space check (section 7),
  into `<cache>/support/<random 128-bit name>/`. It walks only the known layout of each data
  folder found (`data/`, `data.previous/`, `data.failed/`, `data.discard/`, `data.damaged-*/`,
  `restore-staging/`): `home.db` and `home.db-wal` as raw bytes (SQLite rebuilds `-shm` from the
  WAL) and `files/` down to the path rule's eight levels, names that pass the path rule only. It
  only reads: nothing is renamed, deleted or opened as a database, and every write stays blocked
  while it is written. Its first entry is a small `manifest.json` (no entry list; the central
  directory has it) with `format` `nordbrise-home-support-data` and `format_version` 1, so v1
  rejects it as `backup-not-recognized`. File name and share confirmation say that it is not a
  backup and cannot be restored, that it is unencrypted, and that it holds everything in the app:
  every photo and invoice, all entries with trash and history, every older data set on the device
  and, as raw bytes, remnants of entries deleted for good. It is not part of format v1. A new one
  replaces the previous; it is deleted when the user leaves the screen and on every start, not when
  `shareAsync` resolves, since on Android that happens as soon as the chooser closes.

### 7. Storage full

- After the operation, 200 MB must stay free (the spec's "storage almost full" threshold).
- Backup: before B2, `page_count × page_size` + referenced file sizes + reserve; at B5 exactly,
  snapshot + archive + reserve.
- Restore: at R1, manifest sizes + the database size again (migration, WAL) + the safety backup
  estimate + reserve. R8 runs the backup checks again.
- Support data: the size of the files it packs + reserve. Too little → `insufficient-storage` with
  "Speicher verwalten" only: the app never offers to delete a backup for support data, since in a
  dead end a backup may be the only restorable copy.
- Checked with `Paths.availableDiskSpace`; too little → `insufficient-storage`.
- A write that fails anyway aborts like any other error: partial outputs deleted, data folder
  untouched. Renames need no space.
- The app never deletes data, trash, snapshots or a backup to make room. For a backup or a restore
  it offers to delete the previous manual or safety backup, never for support data.

### 8. Code and libraries

- **home-core** `packages/home-core/src/backup/` (no file system): format constants and caps,
  manifest, path rule, version checks, the ZIP container as pure functions over bytes (headers,
  central directory, ZIP64, CRC-32), the snapshot, the referenced-file listing, the checks of B3
  and R4–R7, typed errors.
- **Wallory** `apps/wallory/services/backup/`: file access and streaming through expo-file-system
  `FileHandle`, the SHA-256 port, staging, space checks, the backup and restore services, swap,
  leftover cleanup and start-up recovery (before ADR-0011's open), picking and sharing.
- **No ZIP library:** a writer and a strict reader for stored entries are a few hundred lines,
  tested against standard unzip tools. fflate was rejected (Alternatives).
- **SHA-256: @noble/hashes 2.4.0**, exact pin (MIT, no dependencies, audited by Cure53, 2.8 kB
  gzipped). Streaming, so memory stays flat; the same code runs in Node and the app. If it is too
  slow on a device (#58 measures), the port changes implementation, not the format.

### 9. Errors

Codes with data and no text; the app maps each to an i18n message with a next step
(`apps/wallory/CLAUDE.md`). All but the last two come from home-core; the `timeout` cases of
`backup-corrupted` and `snapshot-failed` come from the app, which runs the timed read.

| Code                      | Data                                                        | Next step for the user                                                                |
| ------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `backup-not-recognized`   | –                                                           | pick a Wallory backup file                                                            |
| `backup-corrupted`        | reason code, table, column, count                           | use another copy of the backup; data unchanged                                        |
| `backup-newer`            | `format_version`, `schema_version`, app version             | update the app                                                                        |
| `backup-migration-failed` | version, cause                                              | data unchanged; update the app and retry, or contact support                          |
| `backup-too-large`        | entries, limit                                              | empty the trash, or contact support                                                   |
| `snapshot-failed`         | reason (`storage-full` with bytes needed, `timeout`), cause | free storage and retry, or retry after a timeout; any other cause: the ways out below |
| `snapshot-damaged`        | check, table, count                                         | the ways out below; a restore offers the folder fallback                              |
| `insufficient-storage`    | needed, available                                           | "Speicher verwalten", or delete the previous backup (never for support data)          |
| `restore-recovery-failed` | the state found                                             | retry, or the ways out below; nothing was deleted                                     |

B4 and R6 report how many files are missing, with a way to the affected entries; R12 reports
"restored" or "undone".

Ways out of the three dead ends, `restore-recovery-failed`, `snapshot-damaged` and
`snapshot-failed` with any cause other than `storage-full` or `timeout`: the screen offers to share
every finished, verified backup ZIP on the device whose end record is intact (the manual backup,
`safety.zip`, `pending.zip`), "Daten für den Support teilen" (support data, section 6) and "Support
kontaktieren", an email draft (`mailto:`) with the state, error codes and counts and no content.

### 10. Amendments to ADR-0011

Each replaces the quoted text of ADR-0011 (line numbers of the accepted file); the rest stays.

1. **Point 2** (l. 73), "One connection for the app's lifetime.": Exactly one handle on
   `data/home.db` at a time. The app opens it once and never again while it is open, because
   expo-sqlite returns a cached connection for the same path and closing then only lowers a count;
   it keeps the handle in a `globalThis` slot, which survives Fast Refresh. A restore closes it
   after its commit point (R10 checks that it really closed) and opens a new one with
   `useNewConnection: true` through points 5 and 4 (R12); the app then rebuilds its state without
   a process restart.
2. **Decision** (l. 40–41), "`home-core` applies all pending migrations with its own runner", **and
   point 4, step 3** (l. 116), "Pending migrations on a database with at least one applied → copy
   first (point 6).": The runner applies all pending migrations, or only those up to an optional
   `targetVersion` (default: the highest bundled version), which this ADR uses to build a backup's
   reference schema in memory (R4). Step 3 is skipped for a staged backup copy, because the backup
   file is the copy.
3. **Point 6** (l. 157–158), "After a successful migration the app keeps the newest copy and
   deletes older ones.": After a successful migration of the live database the app keeps the
   newest three copies and deletes older ones, and also any copy older than 180 days except the
   newest. A staged copy gets none, so an import never deletes one. Copies are not restorable from
   the app; a later app version may read them for a targeted repair.
4. **Point 7** (l. 167–168), "On any error from points 4–6, the app shows a notice and offers two
   actions only: create a backup (ADR-0012) and retry (e.g. after freeing storage).", **and
   Consequences** (l. 384–385), "means safe mode: notice, backup, retry, no data screens": On any
   error from points 4–6 on the live database, the app shows a notice and offers create a backup,
   restore a backup and, where it can help, retry; safe mode is "notice, backup, restore, retry, no
   data screens". Errors on a staged copy end that import and never cause safe mode. A photo
   viewer without the database is decided in M2.
5. **Point 8** (l. 187–188), "Stored file paths are relative to `files/`: separated by `/`, no
   leading `/`, no `..`, no `\`, no empty segment.": the path rule and naming rule of section 1,
   checked by one home-core function on every write. Safe to tighten now: no build has stored a
   file yet (M2).
6. **Point 8** (l. 191–192), "never a row pointing to a missing file", **and Consequences**
   (l. 369), "no row points to a missing file": except rows restored from a backup that lists their
   file in `missing_files`. The app shows them as "file missing" and lets the user delete them.
7. **Consequences** (l. 387–389), "keeps the safe-mode backup independent of the schema (e.g. it
   copies all of `files/` instead of querying paths)": it stays independent of the schema by
   finding file columns through the naming rule in the snapshot's own schema, and copies
   referenced files only.
8. **Point 5** (l. 133), "`home-core` runs this on every connection, first, outside a
   transaction:": A backup copy opened for checks (B3, R4) gets a new connection
   (`useNewConnection: true`); `PRAGMA trusted_schema = OFF` and `PRAGMA cell_size_check = ON` come
   first, then `SELECT count(*) FROM sqlite_schema` through `getFirstAsync` with a timeout, and
   only then this setup. A timed-out call is interrupted repeatedly until it settles, and the
   connection is closed only after that (R4 (a)). Every other connection runs this setup first, as
   before.
9. **Point 8** (l. 185–186), "Nothing copies `home.db` as a file: copies use `VACUUM INTO`, moves
   move the whole folder.": except the support data of section 6, which packs the raw bytes of
   `home.db` and `home.db-wal` while no write, checkpoint or close runs on them, and which the app
   never opens as a database. Reading them opens and closes the files in the app's process, which
   drops the live connection's POSIX locks ([sqlite-corrupt]); harmless here, because one process
   holds the only connection (amendment 1) and nothing writes.

### 11. Purpose and privacy

- A personal backup of everything, trash and `change_log` included (A-Q-1). Data for a buyer,
  tenant or contractor goes through the PDF export. Backups from other people are not a supported
  import, which is why R1–R6 assume a crafted file.
- v1 is not encrypted; any unzip tool opens it. Acceptable for the beta with warnings at export and
  restore and in the privacy text, which also names the copies kept in the app (#61).
- Only the user starts a backup; the app never writes to iCloud Drive or Google Drive by itself.
- No table holds secrets or tokens. `device_local` stays in the backup, since `change_log` rows
  carry `device_id` anyway.
- Restored content stays untrusted: error data holds codes and counts only, the file service checks
  file types by their first bytes (M2), the PDF export escapes every value, and M5 rebuilds FTS
  indexes after a restore (there are none: [ADR-0063](0063-search-without-a-stored-index.md)).
- Support data leaves the device only when the user shares it; the app never sends or attaches it,
  and the email draft holds codes and counts only (no values, file names or `device_id`). Sent to
  Nordbrise, it includes other people's contact data; the privacy text (#61) says so and how long
  support keeps it.
- Support asks for support data only case by case, through a channel Nordbrise controls (e.g. an
  upload link), and deletes it when the case closes, at the latest after 30 days. The privacy text
  (#61) says so.
- On Android, expo-sharing grants every share target read access to the shared file until the
  device restarts, so that app can read a backup or support ZIP while it exists. Residual risk,
  accepted; the support data sits under a random folder name and is deleted when the user leaves
  the screen.

### 12. What becomes permanent, and how it stays importable

- Format v1: container rules, entry names and order, manifest fields and meaning, caps, path rule,
  SHA-256, the storage-type rules and 1 MiB ceiling of R6, and the promise for future formats
  (section 2).
- The naming rule for file path columns; the exact SQL of every migration and of the runner's
  `schema_migration` table, which R4 compares.
- Every name in section 6 and the marker format, so a newer app finishes an older app's swap and
  cleans up its leftovers; the `device_local` key `last_backup_at`.
- Every app version keeps the reader for every format version and the migration chain (ADR-0011).
- Schema objects (CHECK, DEFAULT, generated columns, indexes, views, triggers) use only innocuous
  functions and virtual tables, because R5 migrates and B3 and R4 (d) check under
  `trusted_schema = OFF`; in SQLite 3.53.3 that is every built-in function except
  `load_extension`, plus FTS3/4/5, `json_each` and R-tree. The golden backups test it.
- Golden backups: one synthetic backup per released schema version, checked in, never changed,
  restored by CI in every later version (#58 adds the first). They also catch a SQLite upgrade that
  changes stored schema text.

### 13. Spec coverage

| Spec                                                                    | Guaranteed by                                                                                                                                                              |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Restoring a backup while data exists: replace only, safety backup first | R8 before the commit point, checked like a restore; R11 replaces the whole folder; the folder fallback is the only exception                                               |
| Backup from a newer app version rejected; older backups migrated        | Section 2 before extraction; R5 with the start-up runner                                                                                                                   |
| Backup file corrupted: abort without changing data                      | R1–R7 on staging only, before the commit point; the data folder is only read                                                                                               |
| Migration fails on app start: safe mode with export option              | B2–B3 work on a database the app cannot migrate; the manifest keeps its older `schema_version`                                                                             |
| Free limit reached: backup always possible                              | No freemium check; only storage (section 7), the 100,000-entry cap, damaged data (`snapshot-failed`, `snapshot-damaged`) or a check that does not finish can stop a backup |
| New phone or reinstall: data only via backup                            | Relative paths; the new install's `device_id` kept (R7)                                                                                                                    |
| Device storage almost full (< 200 MB)                                   | Section 7                                                                                                                                                                  |
| A-Q-1 (U + E)                                                           | Snapshot incl. trash and `change_log`; files of trashed rows; B8; U in #57, E by hand in #61                                                                               |
| NFR Data safety: backup fully restorable, covered by a test             | B3 and B8 on every backup; A-Q-1; golden backups in CI                                                                                                                     |
| Principle: never a dead end without a next step                         | Section 9: every error has a next step; the three dead ends offer finished backups, the support data and an email draft                                                    |

## Alternatives

- **Logical JSON export** – needs a second migration chain (JSON at every schema version) next to
  the SQL one.
- **The whole `files/` folder** – carries orphans and half-written files into every backup; the
  naming rule closes the gap of a forgotten column.
- **Manifest last** – a newer or foreign file would be rejected only after extracting everything.
- **fflate 0.8.3** – its streaming writer always sets data descriptors, and its streaming reader
  finds the end of such an entry by scanning for ZIP signatures. Reproduced in review: an entry
  containing one is cut short, every time for the same data. On random bytes that hits about 7 %
  of 100 MB photos, so such a user could neither back up nor restore. It also writes no ZIP64, and
  its inflater allocates a whole chunk's output at once.
- **react-native-zip-archive 9.5.3** – native unzip bypasses R1–R3, and it cannot run in Jest.
- **expo-crypto `digest`** – no incremental API, so every file in memory at once.
- **Every input validator in R6** – an input rule tightened later would make older backups
  unrestorable. R6 checks what reading relies on.
- **`PRAGMA hard_heap_limit` for the check connection** – the limit is process-wide, so it would
  also cap the live database, and the pragma can only lower it.
- **`trusted_schema = OFF` on every connection** – SQLite advises it, and our schema objects already
  have to work under it (section 12). The live connection opens only `data/home.db`, whose schema
  comes from our own migrations, so it would add no protection and would change ADR-0011's setup
  for every connection; amendment 8 limits it to the copies that are checked.
- **Stat tables allowed in R4 with SQLite's exact text** – works too, but keeps an exception in the
  permanent comparison; dropping them in B3 costs only query statistics, which SQLite rebuilds.
- **Keep only the newest pre-migration copy** – a migration bug noticed one release later would
  have no clean copy left.
- **Reject backups with missing files** – one lost photo would cost all other data.
- **No restore without a safety backup, or in safe mode** – a dead end whose only exit,
  reinstalling, deletes the data.

## Consequences

- One migration code path for start-up and import; no second data format.
- A restore is all-or-nothing behind one commit point; an interruption leaves complete old or
  complete new data, and the user is told which.
- Every backup passes the restore's database checks (B3) and is read back (B8) before it counts;
  the real ZIP and hashing code run in CI.
- Slow for large data sets: three read passes plus JavaScript hashing and CRC-32. #58 measures.
- The caps (16 MiB manifest, 100,000 entries) can only grow with a new format version.
- During a restore the app accepts no input; it shows only the progress screen.
- Android 7 (API 24–25) is no longer supported.
- **Follow-up work outside M1:**
  - `minSdkVersion` 26 through `expo-build-properties`, before the first build that contains #59;
    until then #59 refuses to restore below API 26.
  - iOS: exclude `backups/`, `backup-work/`, `restore-staging/` and `snapshots/` from the device
    backup, which until then includes them (`NSURLIsExcludedFromBackupKey`; expo-file-system 58
    has no API, so a small native module). `data/` and `data.damaged-*` stay included (ADR-0010).
  - A password-based, authenticated encrypted format in its own ADR before the first public
    release.
  - "Delete all data", when it comes, also removes backups, snapshots, staging, `data.damaged-*`,
    `<cache>/support/` and the picker's copy.
  - Crash-loop detection after a completed restore, offering the safety backup (R12's attempt file
    covers only the check itself).
  - The guard rule for golden backups.
- **Revisit:** hashing speed (#58); sync (v1.1) treats a restored database like a fresh device,
  whose first upload must not bring back items deleted elsewhere, and `device_id` is never a
  credential; the Entitlement table (M6) must not travel through a backup.

## Addendum 2026-12-23: a restore over data that cannot be read (#388, #383)

Decided in the addenda of [ADR-0052](0052-folder-fallback-only-for-an-unreadable-database.md) and
[ADR-0030](0030-restore-staging-failed-code-for-r1-r3.md). They change three things here:

- **R1 and §7:** the safety backup estimate can be a lower bound. B2 and B5 still check the space before
  they write.
- **R8:** if the start failed in the connection setup, R8 may close that connection and open the file
  again.
- **§6, folder fallback:** the old data is also kept as `data.damaged-<ms>/` if something in it cannot be
  read, the same failure came back after a full restart, storage is not short, and the user chose it.

## Addendum 2026-12-23: `data/` cannot be renamed (#396)

Until now a failed first rename of R11 left the marker. If the fault stayed, every start ended in
`restore-recovery-failed`, although the old data was still in `data/`. New rules:

- **The running restore undoes itself at once** if that rename fails. The rename is the first step that
  touches `data/`, so nothing has to be moved back. A passing fault costs the user a second restore.
- **A start never goes forward from the state before R11.** The R11 row of section 5 (`restore.json`,
  `data/`, `restore-staging/`, no `data.previous/`) now always undoes, with a valid marker too. Before, it
  went on with R11. The reason is below.
- **Only in the state before R11.** A failure that was reported can have renamed all the same. So first
  `lstat` and `realpath` must show the marker, `data/` and `restore-staging/` at their own paths, and
  `lstat` nothing at `data.previous/`. Otherwise, or if one of these calls fails, the marker stays and
  the step has failed as before: the app asks for a restart, or the start ends in
  `restore-recovery-failed`, and the next repair goes on from the row it finds.
- **The running restore deletes only the marker.** It staged `restore-staging/` itself a moment ago, so
  the leftover cleanup may delete that folder and `pending.zip`. If the marker cannot be deleted, the step
  has failed as before.
- **A start sets `restore-staging/` aside** and deletes neither data set. In this order: rename
  `restore.json` → `restore-rollback.json`; rename `restore-staging/` → `data.damaged-<now>/`; delete
  `pending.zip` and `restore-check.started`, then the marker. An unreadable marker is treated the same,
  between R11's renames after `data.previous/` is back in `data/`.
- **Every state in between is a row of its own.** New in section 5: `restore-rollback.json`, `data/` and
  `restore-staging/`, no `data.previous/` – go on by setting the folder aside. After that it is the row
  "finish the rollback". So an interrupted undo never looks like a pass.
- **The result is `undone`** ("Wiederherstellung rückgängig gemacht"). The database then starts normally
  once, on the old data, and only after that the data lock and the latch of ADR-0046 are released. In a
  running app that start is needed because R10 closed the connection (#364).

**Why a start undoes, and keeps both folders.** Nothing is synced (no `fsync`), so a power loss can undo
deletes and renames while entries added since are durable. The R11 row can then be one of three things,
and a start cannot tell them apart:

| What happened before the power loss     | Where the new entries are | Going forward                    | Undoing, then the cleanup          |
| --------------------------------------- | ------------------------- | -------------------------------- | ---------------------------------- |
| The restore was interrupted before R11  | there are none            | right                            | costs a second restore             |
| It was undone, and the app was used     | `data/`                   | deletes them with `data.discard` | keeps them                         |
| It had passed, and the app was used (C) | `restore-staging/`        | keeps them                       | would delete them with the staging |

So the start undoes and sets the staging aside. In case C (#406) the new entries are then on the device,
in `data.damaged-<now>/`, but not in the app. #406 decides how they get back into it.

- **It costs** a second restore if the app ends between R9 and the first rename of R11, and storage for
  the folder, which only the user deletes (section 6). It holds data from the backup, and like every
  `data.damaged-*` it is in the iOS device backup.
- **R10 changes with it:** if the connection cannot be shown closed, the app still asks for a restart,
  but the next start undoes the restore instead of going on at R11 (#364).
- **Not chosen:** going forward and keeping the old data as `data.damaged-<ms>/` – R12 can still fail, for
  example after the user deleted a file for good, and the rollback then deletes the restored data with the
  new entries. `fsync` of the folder – no native function for it on `main`. Comparing file times – nobody
  has shown that they are reliable on both platforms.

**Residual risk – the marker comes back without `restore-staging/`.** That is the "finish the pass" row,
also if the restore had been undone. `data/` stays as it is, but:

- the message says "restored" although the old data is open;
- if `pending.zip` came back too, P2 (a) replaces the `safety.zip` of an earlier restore by it. It has to
  stay this way: after a passed restore, `pending.zip` can be the last copy of the old data if the
  rename in P2 was undone but the delete of `data.discard/` was not.

**Not covered, unchanged:**

- A check of the running restore before the rename that fails (no marker, or a taken target of P1 or P2,
  ADR-0029 §2), and every later step. If `restore-staging/` cannot be renamed, at R11 or for the undo at a
  start, the start still ends in `restore-recovery-failed`.
- **Other lost renames after a passed restore (#406).** If the power loss undoes P1, but not both renames
  of R11, the start finds the R12 row or the second R11 row and can roll back. The new entries are then
  lost with `data.failed/`. And if it undoes renames but not the delete of the marker, a normal start
  cleans up: it deletes `restore-staging/` or `pending.zip`, whatever they hold. Both were so before this
  addendum. Case C was not: there a start went forward with a valid marker. The second gap also remains
  after the undo of case C: a second power loss can undo the rename that set the folder aside, but not the
  delete of the marker after it.
- If only `data.failed/` comes back after a rollback, without `restore-rollback.json`, that is "anything
  else" in section 5: the app does not open, and nothing is touched. The marker is deleted last, so this
  needs deletes that reach the disk out of order.

## Addendum 2026-12-24: a rest of a restore that stays in the way (#407)

[ADR-0055](0055-mark-a-restored-database-before-it-is-used.md) §3 replaced the table of section 5: a start
decides by the number in the database and renames what is left. But if one of those renames failed at every
start, every start ended in `restore-recovery-failed`, also with the right data already in `data/`. New rule:
**once `data/` is the data to open, a rest that cannot be moved does not keep the app closed.** Nothing about
which data wins changes, and nothing more is deleted.

- **The running restore undoes itself at once** if the second rename of R11 (`restore-staging/` → `data/`)
  fails. If `lstat` and `realpath` show the marker, `data.previous/` and `restore-staging/`, and nothing at
  `data/`, it renames `data.previous/` → `data/`. Then follows the undo of the addendum on #396: the state
  before R11 confirmed, the marker deleted, then its own `pending.zip` and `restore-staging/`. This run
  staged that folder itself and never opened it, so it holds no entry of the user. In doubt nothing moves,
  the marker stays, and the app asks for a restart.
- **A start goes on after a failed rename of ADR-0055 §3 step 4** (`restore-staging/`, `data.failed/` or
  `data.discard/` aside), if `lstat` and `realpath` then show `data/` in place, nothing at `data.previous/`,
  and the folder at its own path or gone from it. The folder stays where it is, the marker is deleted, and
  `data/` opens. `restore-check.started` that cannot be deleted stops nothing either.
- **Never with a number.** A `restore-staging/` with a number has to become `data/`; if that fails, the app
  stays closed, since the old data must not win. The same holds if its header cannot be read and it cannot be
  set aside: it may have a number.
- **`data.failed/` next to `data/` is a normal start now**, as `restore-staging/` and `data.discard/` are. The
  start repair still runs first and tries the rename at every start. While the folder
  stays, "undone" is told only by the run that still found a marker or `data.previous/`, so not at every
  start. If a later start can set `data.failed/` aside after all, it tells "undone" once more.
- **The cleanup tells a backup from a restore.** The new result `restore-blocked` means that only names a
  restore needs are taken: `restore-staging/`, `data.failed/`, `data.discard/`, `restore-check.started` or
  `restore-interrupted.noticed`. A backup uses none of them and runs. A restore does not start. Without a
  `data/` folder `restore-staging/` and `data.discard/` still stop both.

**Why the next start decides the same.** The data in `data/` has either a number or no `data.previous/` next
to it, and the rest has no number that could win. New entries of the user change none of that. If a power loss
takes back the rename `data.previous/` → `data/`, the next start does it again, with the new entries in it.

**Steps that keep failing, one by one:**

| Step                                                    | What happens now                                                                                               |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| R11 `restore-staging/`                                  | undone at once                                                                                                 |
| `rollback-marker`                                       | restart; the start does not need that rename, it deletes `restore.json`                                        |
| `rollback-cleanup`: `data.failed/`                      | restart; the start sets it aside or leaves it, and the old data opens                                          |
| `rollback-cleanup`: `pending.zip`                       | restart; a start touches no ZIP, and the old data opens                                                        |
| `rollback-cleanup`: `restore-check.started`             | restart; the start leaves it, and the old data opens                                                           |
| `rollback-failed`: `data/`                              | **closed.** Unchecked restored data has the only path the app opens; the old data is whole in `data.previous/` |
| `rollback-previous`, or `undo-previous` and every start | **closed.** The old data is whole in `data.previous/`, but cannot get to `data/`                               |
| P1 `data.previous/`, also aside at a start              | restart; the start opens `data/`, which has the number, since the second addendum on #430                      |
| deleting `restore.json` or `restore-rollback.json`      | opens since the first addendum on #430                                                                         |

The two closed ones are not solved here: they need the app to open data under another name. In both, both data
sets stay whole. [ADR-0056](0056-stay-closed-when-the-data-cannot-get-to-its-place.md) decides that the app
stays closed. The last two needed the check before the open and the cleanup to accept `data.previous/` or a
marker, which were the signs that nothing may be touched. The addenda on #430 below solve them.

- **It costs** storage while the rest stays, and the backup screen does not list a folder under its first
  name. The next start or cleanup that can rename it does so.
- **Only derived:** that such a lasting fault exists on a device. The tests play it on a fake one.

## Addendum 2026-12-24: a marker that cannot be deleted (#430, first part)

Until now, a `restore.json` or `restore-rollback.json` that could not be deleted kept the app closed at every
start, although `data/` was right. New rule: **if no other data set can win any more, the app opens `data/`
next to that marker.** Which data wins does not change (ADR-0055 §3), and nothing more is deleted.

**Not part of this:** `data.previous/` that cannot be renamed. That is the second addendum on #430 below, which
also refines the rules here for a `data.previous/` that this start has checked.

**When the start goes on.** After each failed delete of a marker, the device must show all of this:

- `data/` in place, by `lstat` and `realpath`, and nothing at `data.previous/`;
- the marker as a regular file at its own path, or gone (the delete had landed);
- no `restore-staging/`, or one whose header can be read, just then, and has no number.

Otherwise, or if one of these looks fails, the repair ends in `restore-recovery-failed` as before, and does not
try to delete the second marker. The same holds in the run that set a `restore-staging/` with an unreadable
header aside ("Erneut versuchen"), if the marker is still there.

A `restore.json` with an unknown `marker_version` is still refused before the first step. **Only `restore.json` is
checked for that.** `restore-rollback.json` is never read, as before, so one of a later app version is deleted, or
tolerated if that fails. (Since 2026-12-26 it is read if its time decides the message: addendum on #500 in
[ADR-0055](0055-mark-a-restored-database-before-it-is-used.md). It still refuses nothing.) A marker that cannot be read at
all stops nothing, as before: no step depends on it.

**Only what this start checked.** The repair hands the names of the markers it left to the database start right
after it, and that start keeps them (`StartedDatabase.toleratedMarkers`). Nothing is stored on the device: the
next start repairs and checks again, and tries the delete again. Any other marker stops everything as before,
and so does a tolerated one next to `data.previous/` or without `data/`.

**What runs next to a tolerated marker:**

- **Check before the open** (`data-folder.ts`): lets `data/` through. Never a first start: without `data/`, or
  with an empty `data/` or `home.db`, the start ends as `data-folder-unexpected`. A marker is one more sign of
  earlier data there (ADR-0053), so no new database hides a loss.
- **Leftover cleanup:** runs. It keeps the marker and deletes no ZIP that can be restored; `pending.zip` gets
  its kept name (ADR-0055 §4). Its result is `restore-blocked`.
- **Manual backup:** runs, also in safe mode.
- **New restore:** does not start, and ends before the cleanup, so it changes nothing. That holds until the next
  start, also if the marker is gone by then: a new marker would have a name this start tolerates.
- **Housekeeping and deleting for good** ("Endgültig löschen", "Papierkorb leeren"): run. This refines ADR-0026
  §3. They were stopped because the repair could still exchange `data/`, and it has decided now.
- **Deleting a shown backup or a further copy:** may run, if the caller hands over the tolerated markers. Without
  them it stays blocked. (Since 2026-12-31 the backup screen calls it, and the markers come from the start that the
  database slot holds: #513, `user-deletion-lock.ts`.)
- **Deleting the copy of an undone restore** (`removeUndoneSnapshot`): stays blocked. In doubt the copy stays.
- **"Erneut versuchen" in safe mode:** runs the repair first, as with any marker.

**The message comes once.** The marker would bring "restored" or "undone" at every start. So while one stays,
only a run that renamed a folder or deleted `restore-check.started` or the other marker tells it. Later runs find
that done.

**Why new entries survive every further start.** The marker decides nothing, so each start picks the data by the
number and by `data.previous/`. If a power loss takes back a rename, the entries are in the folder that was
renamed, and the next start picks that folder again, as without a marker.

- **It costs:** every start shows the notice of the repair and loads the native module while the marker stays. No
  backup can be restored in that time, also not in safe mode.
- **The message can be missing** if the app ends between the last change and the message, or if nothing at all can
  be renamed or deleted. It can come once more for each marker that a later start can delete after all.
- **Residual risk:** after "Erneut versuchen" with an unreadable header, `restore-staging/` is set aside as "no
  number" (ADR-0055 §3). If a power loss takes that rename back and the header can then be read and has a number,
  the staging wins, and entries made since are set aside with `data/`. A marker that comes back has the same
  effect today. Nothing is deleted. That the run itself does not open next to the marker only makes this less
  likely: the next run, after one more "Erneut versuchen" or a new start, opens, and nothing shows whether the
  rename has reached the storage by then.
- **Only derived,** as in the addendum on #407: that this fault exists on a device.

## Addendum 2026-12-24: `data.previous/` that cannot be set aside (#430, second part)

Until now, a `data.previous/` that could not be renamed kept the app closed at every start, although `data/` had
the number of a passed restore. New rule: **next to a `data/` with a number, the app opens `data/` and leaves
`data.previous/` where it is, unchanged.** Which data wins does not change (ADR-0055 §3), and nothing more is
deleted. It uses the mechanism of the first addendum: `data.previous` is one more name in `toleratedMarkers`.

**When the start goes on.** After the failed rename of `data.previous/`, the device must show all of this:

- `data/` in place, by `lstat` and `realpath`, and a number in its header, read again just then;
- `data.previous/` as a folder at its own path, or gone (the rename had landed).

Then step 4 of the start runs. Before the first delete, and again after each failed delete of a marker, both must
still hold, and there must be no `restore-staging/`, or one whose header can be read and has no number. Otherwise
the repair ends in `restore-recovery-failed` and deletes nothing more. The same holds for the run that set a
`restore-staging/` with an unreadable header aside. The next start tries the rename again, whatever this one found.

**Without a number nothing changes.** Then the old data in `data.previous/` wins. If it cannot get to `data/`, the
app stays closed, as the table of the addendum on #407 says.

**An unreadable header of `data/` next to `data.previous/`.** "Erneut versuchen" counted it as "no number" and set
`data/` aside (ADR-0055 §3). Now `data/` can hold entries made while `data.previous/` was stuck. They would be out of
the app, and if `data.previous/` is still stuck there would be no `data/` at all. **So this run touches nothing
either and ends in `restore-recovery-failed`.** Only a `restore-staging/` with a number still goes first, since the
header of `data/` does not matter then.

- That also holds if `data.previous/` could be moved now: nothing on the device shows that it never was stuck.
- **It costs** a way out: if that header can never be read, the app stays closed, also after a restore whose check
  crashed. Both data sets stay whole, and support data includes them.
- **Not chosen:** trying the rename of `data.previous/` first, to see whether it is stuck. If the app ended right
  after it, the next start would take unchecked restored data for the user's data. A stored note that `data/` was
  opened would need a new permanent file name, and a power loss can take it back.

**Only what this start checked.** `data.previous/` now stops everything that a marker stops, also without a marker
next to it, unless this start has checked and named it. Before, only the check before the open did that. A checked
`data.previous/` next to a marker that was not checked stops everything too, and so does the reverse.

**What runs next to a checked `data.previous/`,** with or without checked markers:

| Place                                                             | Next to the checked rest                                                                                           | Any other find |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------- |
| Check before the open (`data-folder.ts`)                          | opens `data/`; without `data/`, or with an empty `data/` or `home.db`, `data-folder-unexpected`                    | closed         |
| Leftover cleanup                                                  | runs, result `restore-blocked`; touches neither `data.previous/` nor a marker, deletes no ZIP that can be restored | nothing runs   |
| Manual backup, also in safe mode                                  | runs                                                                                                               | does not start |
| New restore                                                       | does not start and changes nothing, until the next start, also if the rest is gone by then                         | does not start |
| Housekeeping                                                      | runs                                                                                                               | does not run   |
| Deleting for good ("Endgültig löschen", "Papierkorb leeren")      | runs                                                                                                               | does not run   |
| Deleting a shown backup or a further copy                         | runs if the caller hands over `toleratedMarkers` (#290), else blocked                                              | blocked        |
| Old copies before migrating (`pruneSnapshots`), after a migration | runs, as at every start that opens                                                                                 | not reached    |
| Deleting the copy of an undone restore (`removeUndoneSnapshot`)   | stays blocked: in doubt the copy stays                                                                             | blocked        |
| "Erneut versuchen" in safe mode                                   | runs the repair first                                                                                              | the same       |

**The message comes once.** While a rest stays, only a run that renamed a folder or deleted `restore-check.started`
or a marker tells it, as in the first addendum.

**Why new entries survive every further start.** They are in `data/`, next to a number that is as durable as they
are (ADR-0055 §1). While that header can be read, each start finds the number and leaves `data/` in place. A power
loss that takes back the rename `restore-staging/` → `data/` leaves the number, with the entries, in
`restore-staging/`, and the next start puts it back. One that takes back the delete of a marker changes nothing,
since no marker decides.

- **It costs** storage for the old data, the notice of the repair at every start, and no new restore in that time.
  (Since 2026-12-31 the backup screen lists such a `data.previous/`, but offers no delete for it: #515,
  `data-folders-aside.ts`.)
- **Entries deleted for good** stay readable in `data.previous/` as long as the folder is stuck, as in every older copy
  ([ADR-0026](0026-purge-and-orphaned-files.md), "Residual risk – older copies").
- **Residual risk 1:** the number itself is lost (ADR-0055, remaining risks 2 and 3), or a power loss takes back both
  renames of the swap and the marker is gone (its case E). The entries are then set aside with their folder, as
  without a stuck `data.previous/`. New is only: if the number is lost and `data.previous/` is still stuck, the app
  stays closed until it can be moved, since `data/` is set aside first. Nothing is deleted.
- **Residual risk 2:** that of the first addendum, for an unreadable header of `restore-staging/`. It is still
  counted as "no number" in "Erneut versuchen".
- **Only derived,** as above: that this fault exists on a device.

## Addendum 2026-12-25: the cleanup protects the only data itself (#393)

Until now the leftover cleanup stopped only for `restore-staging/` without a `data/` folder (#390). For the rest it
relied on its callers, which run it only after a start that accepted `data/`. But files can disappear while the app
runs. New rule: **if `restore-staging/`, `data.discard/` or `data.failed/` is there and the start would not open `data/`
as it is now, the cleanup deletes and renames nothing at all.** It fails, and no backup or restore starts.

- **"Would open"** is the check before the open itself (`prepareDataFolder` in `data-folder.ts`), only read. So the row
  "none, yes, no, any" of section 5 keeps its meaning for both: `data/` has a `home.db` with content, or `home.db` or
  `data/` is empty and nothing shows earlier data (ADR-0053).
- **An empty `data/` stays allowed** next to `restore-staging/`: a first start that ended early, then a restore that did.
  The staging is set aside as before. Next to `data.discard/` or `data.failed/` an empty `data/` is not allowed, since
  both are signs of earlier data. The start refuses that state as well.
- **`data/` with other entries but no `home.db`** has lost its database. The staging can then be the only data, and
  `pending.zip` or an older manual backup the only other copy.
- **The three folders are looked up by path,** not in the list of the document directory. One that cannot be looked up
  counts as there. If `data/` is fine, it only blocks a restore, as before.
- **Nothing changes after a normal start.** `data/` then has its database, and the check passes at once.
- **It costs** a backup or restore in a state where files have disappeared. After a restart the start repair takes over if
  `data/` is missing. Otherwise the start ends as `data-folder-unexpected`, with the ways out of
  [ADR-0051](0051-ways-out-when-the-data-folder-looks-unexpected.md). While the cleanup stops, `backup-work/` (an
  unencrypted copy of the database), every `*.partial` and `pending.zip` stay too, and entries deleted for good can stay
  readable in them for that time ([ADR-0026](0026-purge-and-orphaned-files.md), "Residual risk – older copies").
- **Only derived:** no way of the app is known that leads there after a normal start.

## Addendum 2026-12-26: when the user may delete a backup (#494)

This replaces what both addenda on #430 say about deleting a shown backup or a further copy: the caller no longer
hands over `toleratedMarkers`. The delete reads the database slot itself, under the data lock and in one synchronous
step with the delete (`user-deletion-lock.ts`), and takes the tolerated names from there. **After a repair that did not
finish or never ran, a manual backup can be the last good copy, so nothing is deleted if:**

- the slot holds `restore-recovery-failed`, also without a marker, for example next to only `data.failed/`;
- the slot is empty;
- a marker or `data.previous/` is there that the held start does not tolerate, as before;
- the start could not check the data folder (`dataFolder: null`), and the names there now call for the start repair
  (ADR-0046 §1).

If the document directory cannot be listed, nothing is deleted either. `data.failed/` next to a `data/` that the start
has checked blocks nothing, since it may stay there (addendum on #407). `data-folder-unexpected` alone does not block.

- **It costs** a restart, or "Erneut versuchen", before a backup can be deleted in these states.

## References

- [APPNOTE], sections 4.3–4.5: local header, data descriptor, ZIP64.
- SQLite [security guidance][sqlite-security] (`trusted_schema=OFF` "as soon as it is opened",
  `cell_size_check`, a timer with `sqlite3_interrupt()`); the 3.53.3 API text on
  `SQLITE_DBCONFIG_TRUSTED_SCHEMA`: "all applications are advised to turn it off if possible".
- SQLite [`VACUUM INTO`](https://www.sqlite.org/lang_vacuum.html#vacuuminto) and
  [pragmas](https://www.sqlite.org/pragma.html): `integrity_check` checks CHECK constraints but not
  foreign keys, nor storage types outside STRICT tables; `trusted_schema`; `cell_size_check`.
  SQLite 3.53.3 in expo-sqlite 58.0.18, whose `interruptSync()` interrupts running async
  statements.
- [expo-file-system](https://docs.expo.dev/versions/latest/sdk/filesystem/) 58.0.14 (`Paths`,
  `FileHandle`, `rename` in the native source);
  [expo-sharing](https://docs.expo.dev/versions/latest/sdk/sharing/) 58.0.23;
  [expo-document-picker](https://docs.expo.dev/versions/latest/sdk/document-picker/) 58.0.5.
- [fflate](https://github.com/101arrowz/fflate) 0.8.3 `lib/index.cjs`;
  [@noble/hashes](https://github.com/paulmillr/noble-hashes) 2.4.0;
  [react-native-zip-archive](https://github.com/mockingbot/react-native-zip-archive) 9.5.3;
  [`Files.move`](https://developer.android.com/reference/java/nio/file/Files#move).

[APPNOTE]: https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT
[sqlite-security]: https://www.sqlite.org/security.html
[sqlite-corrupt]: https://www.sqlite.org/howtocorrupt.html#_posix_advisory_locks_canceled_by_a_separate_thread_doing_close_
[expo-fs]: https://docs.expo.dev/versions/latest/sdk/filesystem/#paths
