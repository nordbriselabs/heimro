# ADR-0014: Storage and tooling failures in the pre-restore backup check are not corruption

- **Status:** Accepted
- **Date:** 2026-11-27
- **Scope:** home-core (the failure mapping of R4–R7 and its error data), with the messages in
  wallory
- **Decided by:** architect (agent), 2026-11-27, after review by pr-reviewer, security-reviewer
- **Amends:** ADR-0012 R4, R6, R7 and §9 (section 7 below)
- **Complements:** ADR-0013, whose "Not changed" point leaves the staged copy to #57
- **Related:** #57 (plan of 26.11., founder decision F1, option b); #150; #151 (R4); #156 (R5,
  R6); #157 (R7, `checkStagedBackup`); #59 (restore in wallory)

## Context

- ADR-0012 R4 (l. 185–186) says: "In this order, any failure being `backup-corrupted`". R6 and R7
  inherit that by default. `backup-corrupted` tells the user to "use another copy of the backup"
  (§9, l. 397).
- The pre-restore check uses more than the backup file:
  - the reference schema of R4 (c) and the second reference at the latest schema for R6 are built
    on in-memory scratch databases the app opens;
  - it calls the app's ports (open and close of the staged copy, the header bytes);
  - it writes to the staged copy: the WAL switch of the connection setup, R5's migration, R7's
    `device_local` rows. So storage can run out.
- As written, a full disk, a bug in home-core or the app's adapter, or a device or SQLite build
  problem would tell the user their backup is broken. A user may then delete the only good copy of
  their data, and the one step that helps with a full disk, freeing storage, is not offered.
- ADR-0013 fixed this for the snapshot of the live data (B2, B3) and left the staged copy open
  ("Not changed": "On a staged copy, the scratch database, the open adapter and `SQLITE_FULL` also
  read as `backup-corrupted`; that is for #57 to decide").
- On 26.11. the founder decided live, on the plan for #57 (F1, option b):
  - `SQLITE_FULL` gives `insufficient-storage`;
  - failures that do not come from the file (scratch database, adapter, internal) get a code of
    their own with "Erneut versuchen";
  - only findings from the file itself give `backup-corrupted`;
  - the R4 (a) timeout stays `backup-corrupted`.
- This ADR records that decision and says how home-core tells the sources apart. It differs from
  ADR-0013 in one premise: in B3 the copy is a `VACUUM INTO` output that SQLite wrote a moment
  earlier, so its header and schema are SQLite's own. In a restore they are the backup file's
  bytes, which may be damaged or crafted (ADR-0012 §11).
- In every case before the commit point (R9), the data folder is untouched (ADR-0012 R9, §13). So
  the mapping decides only which next step the user sees, never whether data is lost.

## Decision

Only evidence from the backup file makes R4–R7 end with `backup-corrupted`: a finding of a check,
a timeout while R4 (a) loads the schema, or a SQLite result code on the staged copy that is not on
ADR-0013's list of device and tooling codes. `SQLITE_FULL`, from any source, is
`insufficient-storage`. Every other failure is the new code `restore-check-failed` with "Erneut
versuchen". home-core decides by the call that failed and by the result code, and reads nothing
else from an error. In a restore, the header rules run on the bytes read before the staged copy
is opened (section 5). R5 keeps its mapping, R7 keeps ADR-0012's fallback for unreadable live
rows, and R7 never reports `backup-corrupted`.

### 1. The mapping

Applies to R4–R7 on the staged copy (`restore-staging/home.db`). The first row that matches
applies:

| Failure                                                             | Result                                                                 |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Loading the schema in R4 (a) times out                              | `backup-corrupted`, `timeout` (ADR-0012, unchanged)                    |
| SQLite reports `SQLITE_FULL`, from any source                       | `insufficient-storage`, the restore's `bytesNeeded`                    |
| A check reports a finding in the file (R4 (b)–(e), R6)              | `backup-corrupted`, with reason, table, column, count                  |
| R5's runner fails on the staged copy                                | ADR-0012 R5, unchanged (`backup-migration-failed`)                     |
| R7 cannot read the live database's rows, or there is no live handle | no error: no rows inserted, a new `device_id` (ADR-0012 R7, unchanged) |
| R7's insert fails with `SQLITE_CONSTRAINT`                          | rolled back, then as the row above (section 2)                         |
| Closing the staged connection rejects                               | `restore-check-failed`, `not-closed`                                   |
| Any other failure in R7 (delete, insert, commit on the staged copy) | `restore-check-failed`, `error`                                        |
| A source other than the file fails (section 2)                      | `restore-check-failed`, `error`                                        |
| A throw without a SQLite result code                                | `restore-check-failed`, `error`                                        |
| A result code on ADR-0013's list (section 3)                        | `restore-check-failed`, `error`                                        |
| Any other code (`SQLITE_CORRUPT`, `SQLITE_NOTADB`, …) in R4, R6     | `backup-corrupted`, with the step it ran in as reason (section 4)      |

- `SQLITE_FULL` wins over every row below it, also inside R5: the runner's `migration-failed`
  with reason `storage-full` already gives `insufficient-storage` (ADR-0012 R5). A `DatabaseError`
  that home-core already classified as `storage-full`, anywhere on the cause chain, counts the same
  (ADR-0013 §4).
- Every `restore-check-failed` carries the step it failed in (`R4`, `R5`, `R6` or `R7`), the name
  of the primary result code if there is one (for example `SQLITE_IOERR`), and the original error
  as hidden `cause`. `R5` appears only for a throw that is not the runner's `migration-failed`,
  such as a `TypeError` around it.
- Error data never holds a stored value or the text of an error (ADR-0012 §11). This matters more
  here than in a backup: SQLite's messages quote the file. A crafted index with a 60 MiB name gave
  "malformed database schema" followed by the whole name (#57, security review of #140). The
  `cause` is never logged outside dev builds, shown, or put into the support email draft
  (`packages/home-core/CLAUDE.md`).

### 2. Who failed: the file, or something else

home-core makes every call of R4–R7 itself, or passes it to a port it calls, so it knows which
call failed. It decides in two steps, as ADR-0013 §2 does.

**First, the call site.** These sources are never the file, whatever they throw. Only
`SQLITE_FULL` from them becomes `insufficient-storage`; everything else is `restore-check-failed`.

- the scratch databases: the app's port that opens them, every statement while a reference schema
  is built (also a `migration-failed` of the runner there, which is not R5), and closing them;
- the app's ports, as far as they do not read the file: closing the staged connection, and the
  clock;
- the read-backs of the connection's hardening and setup: `trusted_schema` or `cell_size_check`
  reading back wrong, a connection on the live database's file or in memory, and
  `connection-setup-failed` with reason `sqlite-version`, `foreign-keys`, `journal-mode` or
  `synchronous` (ADR-0011, point 5). These describe how the app opened the copy, not the copy;
- everything in R7, which is treated as not the file's. It runs after every check passed, on rows
  read from the live database, so a failure there is most likely the device's, the live data's or
  home-core's. R7 has three parts, mapped apart:
  - Reading the live rows (on the live connection). If it fails in any way but `SQLITE_FULL`
    (which is `insufficient-storage`, section 1), or the restore runs without a live handle
    (ADR-0012 R0), ADR-0012 R7 stays as it is: no rows are inserted, the
    restore goes on, and the start path creates a new `device_id`. This is not an error, since a
    broken or missing live database is the case in which the restore is the way out.
  - The transaction on the staged connection: deleting the `device_local` rows, inserting the live
    rows, the commit. `SQLITE_FULL` is `insufficient-storage`. An insert that fails with
    `SQLITE_CONSTRAINT` means the live rows do not fit the migrated schema, which a retry cannot
    change: the transaction is rolled back and runs again, still deleting the backup's
    `device_local` rows but inserting none, as if the live rows were unreadable (a new
    `device_id`). Every other failure, and a failure of that second
    transaction, is `restore-check-failed` after the rollback.
  - Closing the staged connection: `restore-check-failed` with `not-closed`, or
    `insufficient-storage` for `SQLITE_FULL`.

**Then, inside a step on the file** (R4 and R6), a failure is the file's in three cases:

- (a) a check reports a finding (R4 (b)–(e), R6), including the header bytes (section 5);
- (b) the open of the staged copy times out while it loads the schema (R4 (a), founder decision);
- (c) a throw carries a SQLite result code that is neither `SQLITE_FULL` nor on the list of
  section 3, on the error itself or on its cause chain (`DatabaseError` → `DrizzleError` → the
  driver's error). This includes the open of the staged copy when the adapter's port rejects.

Any other throw belongs to home-core or the adapter and is `restore-check-failed`, never
`backup-corrupted`: a `TypeError` in a check, expo's closed-resource error, an internal error class.

**Why the open of the staged copy is the file here, unlike in B3.** ADR-0013 §2 counts the open of
B3's copy as tooling, because a fresh `VACUUM INTO` output has a header and schema that SQLite
itself wrote. The staged copy's header and schema are bytes from the backup file. The adapter's
port opens it, sets the two pragmas (which do not read the schema) and loads the schema, so a
result code off the list can only come from parsing the file. A code on the list, or a throw
without a code, stays `restore-check-failed`, since the port's own code may fail too.

Two rules keep this exact, as in ADR-0013:

- Each reference schema is built, read into frozen plain data and its database closed before the
  first check that uses it runs: R4's at the manifest's `schema_version` before R4 (c), R6's at the
  latest schema after R5 and before R6.
- Each source has its own `try`/`catch` at its call site. The shared check functions let a driver
  error propagate unchanged, and the restore maps it around the step that called them, through the
  `CheckRunner` the checks already accept.

### 3. Which result codes are damage

The list of ADR-0013 §3 applies unchanged, matched by primary code: `SQLITE_ERROR`, `SQLITE_PERM`,
`SQLITE_BUSY`, `SQLITE_LOCKED`, `SQLITE_NOMEM`, `SQLITE_READONLY`, `SQLITE_INTERRUPT`,
`SQLITE_IOERR`, `SQLITE_CANTOPEN`, `SQLITE_MISUSE` and `SQLITE_RANGE` are `restore-check-failed`.
Every other code in R4 or R6 is `backup-corrupted`. A listed code ends the step; none is retried
inside it or counted as a passed check. The result code is read as ADR-0013 §4 says (cause chain
to a fixed depth, expo's `Error code <n>:` prefix, never a wrapper's message).

One list for the backup and the restore keeps a single rule to test and to revisit with SQLite
upgrades. Its limits apply here too:

- `EIO` reaches SQLite as `SQLITE_IOERR_CORRUPTFS` and is reported as `SQLITE_CORRUPT`, so failing
  storage while R4 or R6 reads the staged copy reads as `backup-corrupted`.
- `SQLITE_NOMEM` from a damaged record header reads as `restore-check-failed`.
- `SQLITE_READONLY` from header byte 18 above 2, and `SQLITE_ERROR` ("unsupported file format")
  from a schema format number above 4 at offset 44, are ruled out in a restore by section 5.
- Any other listed code that the file's content triggers reads as `restore-check-failed` too. A
  listed code at the open is excluded from the file only as far as section 5's header rules reach.
  So the checks of R4 and R6 must not run SQL that can raise a listed code on stored data: no
  `json_*` function over a stored value (JSON is parsed in JavaScript, by its Zod schema), no
  `sum` that can overflow (count rows instead, or use `total`), no bound parameter beyond what
  the statement declares (`SQLITE_RANGE`). A review of #156 and #157 checks this.

### 4. Reasons of `backup-corrupted`

The reason names where the file failed. `BackupCorruptedReason` (`src/backup/errors.ts`) keeps its
values and gains:

- `header` and `storage-type`, as #151 already plans: a finding of R4 (b) or of R6's storage-type
  check;
- `open`: a result code off the list while the adapter's port opened the staged copy and loaded its
  schema (R4 (a));
- `setup`: a result code off the list during the hardening read-back or `setUpConnection` on the
  staged copy.

A result code off the list during a check gives that check's reason (`schema`, `integrity`,
`history`, `storage-type`, `foreign-key`, `enum`, `json`, `path`, `file-reference`), with table,
column and count absent. A version check of the manifest's `schema_version` against the bundled
migrations runs before R4's reference is built: a version at or below the app's latest that the app
does not bundle can only come from the file and is `manifest`. So a `RangeError` of the reference
build never stands for the file and is `restore-check-failed`.

### 5. The header in a restore

**Order.** In a restore, R4 (b) runs before R4 (a), on bytes read from the closed file:

1. The manifest's `schema_version` is a bundled version (section 4), else `manifest`.
2. The adapter's port reads up to 100 header bytes of `restore-staging/home.db` while the file is
   still closed (#57, security review of #140). A read that rejects is the port's:
   `restore-check-failed`.
3. The header rules below run on these bytes. A failure is `backup-corrupted` with `header`, and
   the open port is never called.
4. Only then R4 (a): the open port opens the copy, sets the two pragmas and loads the schema with
   the timeout. Then the hardening read-back and `setUpConnection`, then R4 (c)–(e).

The staged file is written only by R2, under the data lock, and R2 creates `restore-staging/` new
and empty, so no `-wal`, `-shm` or `-journal` file sits next to `home.db` that SQLite could read
in addition. The bytes read in step 2 are therefore the bytes the open reads. Checking after the open is too late: a read version above 2 and a schema
format above 4 already fail the schema load (as `open` and as a listed `SQLITE_ERROR`), a 0-byte
file opens as an empty database, and a write version above 2 lets the WAL switch of the setup
fail with a listed code. All R4 (b) fields can move: the reference's values for the default cache
size, encoding, `user_version` and `application_id` are fixed, since the bundle test refuses
every PRAGMA in a migration but `defer_foreign_keys` (`src/backup/checks/header.ts`). B3 keeps
its order (header after the open), since its header is SQLite's own.

**Rules**, in a restore only; any failure is `header`:

- exactly 100 bytes and the magic. The file passed R3 against the manifest, so these bytes are
  what the backup holds; in B3 the same case stays `error` (ADR-0013 §2);
- the R4 (b) fields of ADR-0012: UTF-8, `user_version` and `application_id` 0, the default cache
  size 0;
- bytes 18 and 19 (the file format write and read versions, [file format]) at most 2. These are
  SQLite's own limits (expo's `sqlite3.c`, l. 76551–76556): a write version above 2 opens the file
  read-only, so the first write fails with `SQLITE_READONLY`, which is on ADR-0013's list; a read
  version above 2 fails the open of page 1 with `SQLITE_NOTADB`. Byte 19 thus only changes the
  reason from `open` to `header`. Byte 18 is the one that prevents a retry loop, so it has to be
  checked before the WAL switch of `setUpConnection` at the latest; the order above does that;
- the schema format number, the 4-byte big-endian value at offset 44, from 1 to 4, compared as a
  whole 32-bit value. SQLite reads only its low byte, treats 0 as 1 and fails the schema load
  above 4 with `SQLITE_ERROR` "unsupported file format" (`sqlite3InitOne`, expo's `sqlite3.c`,
  l. 148237–148245, `SQLITE_MAX_FILE_FORMAT` 4). `SQLITE_ERROR` is on the list, so without the
  rule such a file would read as `restore-check-failed` on every retry.

No file that breaks bytes 18, 19 or offset 44 can be restored today, and no app writes one: B3's
copy is in WAL mode (bytes 18 and 19 are 2) and has a schema of format 4. So these rules reject
no backup that restores now; they only report such a file as the file's.

### 6. The error data

`BackupErrorDetail` (`src/backup/errors.ts`, exported from `src/index.ts`) gains two members:

```ts
| {
    readonly code: 'insufficient-storage';
    /** The free storage the whole restore needs (R1's estimate, ADR-0012 §7), never a gap. */
    readonly bytesNeeded: number;
    /** What the app measured; null when home-core reports it after `SQLITE_FULL`. */
    readonly bytesAvailable: number | null;
  }
| {
    readonly code: 'restore-check-failed';
    readonly step: 'R4' | 'R5' | 'R6' | 'R7';
    readonly reason: 'error' | 'not-closed';
    /** The primary SQLite result code on the cause chain, or null. A hint, never damage. */
    readonly resultCode: SqlitePrimaryCode | null;
  }
```

- The caller passes the restore's `bytesNeeded` (R1's estimate) into the check, as B2's estimate
  is passed into B3. Every `insufficient-storage` of R4–R7 reports it, R5's included, so the
  message says one figure for the whole restore, worded "etwa X müssen frei sein" as for
  `snapshot-failed` (`src/database/errors.ts`). After `SQLITE_FULL` (`bytesAvailable` null), R1
  had already passed with that figure, so the message says that storage ran short during the
  check ("Während der Prüfung wurde der Speicher knapp") and asks for somewhat more than X free.
- `bytesAvailable` is null from home-core, which has no file system. The app's own space checks
  (R1, R8, support data; ADR-0012 §7) fill it. The app may read the free storage for the message,
  never to decide the code (ADR-0013, "Alternatives").
- The original error stays the hidden `cause` of the thrown error; it never enters the detail.
- `checkStagedBackup` (#157) rejects only with these details or the existing ones. No internal
  error class, `DatabaseError` of another code or `TypeError` leaves it unmapped, as
  `createBackupSnapshot` does for its codes (ADR-0013 §5).

### 7. Amendments to ADR-0012

Each replaces the quoted text of ADR-0012 (line numbers of the accepted file). The rest stays.

1. **R4** (l. 185–186), "In this order, any failure being `backup-corrupted`:": In this order; a
   failure is mapped as ADR-0014 sections 1–5 say, and is `backup-corrupted` only for evidence
   from the file.
2. **R4, the order** (l. 185–200), in a restore only: (b) runs before (a), on the header bytes the
   adapter read from the closed staged file, and the file is opened only when they pass
   (section 5). B3 keeps ADR-0012's order.
3. **R4 (a)**, the timeout bullet (l. 193–198), stays as it is: a timeout is `backup-corrupted`.
4. **R4 (b)** (l. 199–200) gains, in a restore only: header bytes 18 and 19 are at most 2, and the
   schema format number at offset 44 is 1 to 4 (section 5).
5. **R6 and R7** (l. 218–232) are mapped by ADR-0014 section 1. R7 never ends with
   `backup-corrupted`. R7's sentence "If they cannot be read, none are inserted and the start path
   creates a new `device_id`" stays, also for a restore without a live handle, and also covers an
   insert rejected with `SQLITE_CONSTRAINT` after its rollback (section 2).
6. **§9, intro** (l. 390–392), "All but the last two come from home-core": All but
   `restore-recovery-failed` can come from home-core; `insufficient-storage` comes from the app's
   space checks and, after `SQLITE_FULL` in R4–R7, from home-core.
7. **§9, `backup-corrupted`** (l. 397), next step "use another copy of the backup; data unchanged"
   becomes, in a restore: data unchanged; "Erneut versuchen"; keep this file; then another copy of
   the backup. The message never suggests deleting the file. For the reasons `timeout`, `open` and
   `setup`, and since any check's reason can come from a result code (section 4), it does not
   claim the file is certainly damaged: storage failing with `EIO` and a stalled device read the
   same (section 3, "Consequences"). The code stays `backup-corrupted` (F1). After a timeout of
   R4 (a), "Erneut versuchen" is offered only once the check connection is closed, never while
   the app asks the user to close the app (ADR-0012 R4, the timeout bullet).
8. **§9, `insufficient-storage`** (l. 403), data "needed, available" becomes: bytes needed, and
   bytes available where the app measured them (null after `SQLITE_FULL`; section 6 for the
   wording). In a restore, "delete the previous backup" never offers the picked file or its
   staged copy, and asks for confirmation before it deletes the only verified backup on the
   device.
9. **§9, new row** after `backup-corrupted`: `restore-check-failed`; data: step (`R4`–`R7`),
   reason (`error`, `not-closed`), primary result code if there is one, cause; next step: data
   and file unchanged, "Erneut versuchen"; if it fails again, another copy of the backup or the
   ways out below. The message never says the backup is damaged; "another copy" comes second.
10. **§9, "Erneut versuchen" in a restore** (new sentence after the table): it starts the restore
    again from R1 with the same picked file, without picking it again, and shows the progress of
    R1–R3 again. Only if the file can no longer be read does the app ask to pick it again. "The
    same picked file" is kept in memory for the current restore screen only: no persisted URI
    permission, no iOS security-scoped bookmark. If the retry fails again with the same code, the
    message puts "Andere Kopie wählen" first.
11. **§9, ways out** (l. 409–410), "Ways out of the three dead ends, `restore-recovery-failed`,
    `snapshot-damaged` and `snapshot-failed` with any cause other than `storage-full` or
    `timeout`" also covers `restore-check-failed`.

### 8. Tests that prove it

- **#151, R4's checks (PR #170, as it stands):** a 0-byte copy, a wrong magic and each R4 (b)
  field other than the reference's give `backup-corrupted` with `header` before any statement on
  the copy; a manifest `schema_version` that is not bundled gives `manifest`; driver errors, the
  setup's `DatabaseError` and scratch database errors propagate unmapped. #151 does not carry the
  rest of section 5 or the reasons `open` and `setup`; #157 does.
- **#157, R4 in the restore's sequence:**
  - No `-wal`, `-shm` or `-journal` file exists next to `restore-staging/home.db` when the header
    is read and when the open port is called.
  - The header rules run before the open port is called: for each failure below, the open port
    is never called and no statement runs. A 0-byte `database.sqlite` and a wrong magic give
    `backup-corrupted` with `header`; so do a write version 3 and a read version 3 in bytes 18
    and 19, and a schema format number at offset 44 of 0, 5, 256 (low byte 0) and 261 (low byte
    5). Bytes 18 and 19 of 1 and of 2, and offset 44 of 1 and of 4, pass.
  - The header of a real B3 output (WAL mode, a migrated schema) passes the restore's rules, at
    every bundled version.
  - The header port rejecting gives `restore-check-failed` with step `R4`.
  - The open port rejecting with `SQLITE_CORRUPT` or `SQLITE_NOTADB` gives `backup-corrupted` with
    `open`; with `SQLITE_IOERR`, `SQLITE_CANTOPEN` or no code, `restore-check-failed`.
  - The scratch database failing to open, a statement failing on it, and a `migration-failed`
    while the reference is built (other than `storage-full`) give `restore-check-failed`, and no
    check runs on the staged copy.
  - A manifest `schema_version` at or below the latest that is not bundled gives `manifest`, before
    the header is read and the reference is built.
  - `trusted_schema` reading back 1, a connection on the live database's file or in memory (the
    `SharedCheckConnectionError` check of `check-copy.ts`, which #157 runs on the staged
    connection), and `connection-setup-failed` with `journal-mode` give `restore-check-failed`. A
    driver error with `SQLITE_CORRUPT` during the setup gives `backup-corrupted` with `setup`.
  - The mapping tells the scratch database from the copy by the call site: #157 wraps each step in
    a step runner (a `CheckRunner` around each check on the copy, its own `try`/`catch` around
    the reference build), so the same `SQLITE_CORRUPT` gives `restore-check-failed` from the
    scratch database and `backup-corrupted` from the copy.
  - A `DatabaseError` → `DrizzleError` → driver chain with `SQLITE_CORRUPT` during (d) gives
    `backup-corrupted` with `integrity`. `SQLITE_BUSY` there gives `restore-check-failed`, and the
    check does not count as passed.
  - A `TypeError` thrown inside a check gives `restore-check-failed`, never `backup-corrupted`.
  - A timeout of the schema load gives `backup-corrupted` with `timeout`.
- **#156, R5 and R6:**
  - `SQLITE_FULL` from the runner on the staged copy, from R6's reference build or from an R6
    check gives `insufficient-storage` with the caller's `bytesNeeded` and `bytesAvailable` null.
    A low `PRAGMA max_page_count` on the staged copy produces a real `SQLITE_FULL`.
  - R5's other failures give `backup-migration-failed`, unchanged. A failure of R6's reference
    build that is not `storage-full` gives `restore-check-failed` with step `R6`, not
    `backup-migration-failed`.
  - An unlisted code during an R6 check gives `backup-corrupted` with that check's reason.
- **#157, R7 and `checkStagedBackup`:**
  - The live rows failing to read (a driver error on the live connection), and a restore without
    a live handle, give no error: the restore goes on, the staged copy has no `device_local` rows,
    and the start path creates a new `device_id`.
  - `SQLITE_FULL` in R7 gives `insufficient-storage`. `SQLITE_CORRUPT` and `SQLITE_IOERR` in the
    delete, the insert or the commit give `restore-check-failed` with step `R7`, and the
    transaction is rolled back. An insert rejected with `SQLITE_CONSTRAINT` is rolled back and
    the restore goes on with no rows inserted; afterwards the staged copy holds no `device_local`
    rows (the backup's are deleted too). If that second transaction fails too, it is
    `restore-check-failed`.
  - Closing the staged connection rejecting gives `restore-check-failed` with `not-closed`, not
    `error`.
  - Every error that leaves `checkStagedBackup` is one of the `BackupErrorDetail` codes; an
    internal error class and a `TypeError` from a port come out as `restore-check-failed`.
  - No error data, and no message of a thrown error, holds text of the file: a crafted index with a
    very long name, failing the schema load, gives `backup-corrupted` with `open` and no name.
  - The live database is unchanged after each of these failures.
- **#59, wallory:**
  - `restore-check-failed` offers "Erneut versuchen" and the ways out, and its text says data and
    file are unchanged and never that the backup is damaged.
  - `backup-corrupted` offers "Erneut versuchen", keeping the file, and another copy of the
    backup; no message suggests deleting the file.
  - "Erneut versuchen" restarts the restore with the same file, without a new pick; a file that
    can no longer be read leads to picking it again. The file is held in memory for the current
    restore screen only, with no persisted URI permission or iOS bookmark.
  - When "Erneut versuchen" fails again with the same code, "Andere Kopie wählen" comes first.
  - After an R4 (a) timeout, "Erneut versuchen" appears only once the check connection is
    closed, never in the state that asks the user to close the app.
  - `insufficient-storage` offers "Speicher verwalten" and deleting the previous backup; in a
    restore that choice never lists the picked file or its staged copy, and asks before deleting
    the only verified backup. After `SQLITE_FULL` it uses the wording of section 6.

## Alternatives

- **Keep ADR-0012's text** (every failure `backup-corrupted`). A full disk or our own bug would
  tell the user to throw away a good backup, which may be the only copy of their data. The founder
  ruled it out (F1).
- **Map only `SQLITE_FULL`** (F1, option a). Tooling and device failures would still read as a
  broken backup, with the same harm.
- **Reuse `snapshot-failed`** for the tooling failures of the restore check. Its meaning is a
  failure on the user's own data, with a step from B2–B4, and R8 decides the folder fallback by
  it. Mixing the staged copy into it would make R8's rules ambiguous.
- **Count the open of the staged copy as tooling, as B3 does.** The staged copy's header and
  schema are bytes of the backup file, so a crafted or damaged schema that SQLite refuses to parse
  would read as "Erneut versuchen" forever instead of "use another copy".
- **Count only `SQLITE_CORRUPT` and `SQLITE_NOTADB` as damage, as B2 does.** B2 only copies; R4 and
  R6 check the content of an untrusted file. An unexpected code while checking it is evidence about
  the file, as in B3.
- **A list of its own for the restore.** Two lists drift apart and both need revisiting with each
  SQLite upgrade; the device and tooling codes are the same.
- **Make the R4 (a) timeout `restore-check-failed` too.** A crafted schema or statistics table is
  exactly what makes the load slow (ADR-0012 R4, residual risk), and a backup the app wrote has no
  statistics and a small schema. The founder kept it `backup-corrupted`.
- **Infer lack of space from free storage after a failure.** Rejected for the same reasons as in
  ADR-0013: free storage changes between the failure and the question.
- **Leave bytes 18 and 19 and offset 44 unchecked** and accept `SQLITE_READONLY` and
  `SQLITE_ERROR` as `restore-check-failed`. Such a file can never be restored, so "Erneut
  versuchen" would fail every time; the checks cost three comparisons and reject nothing that
  restores today.
- **Check the header after the open, as B3 does** (and as #151 first did, before any statement
  but after the adapter's schema load). A read version above 2 and a schema format above 4 fail
  the schema load first, the second with a listed code, and a 0-byte file opens as an empty
  database. Only a check on the bytes before the open reaches them.
- **Map a failure to read the live rows in R7 as `restore-check-failed`.** It would turn the case
  the restore exists for, a broken or missing live database, into a dead end. ADR-0012 already
  accepts a new `device_id` there.

## Consequences

- **Storage full during the check.** The user sees "Speicher verwalten" and the figure needed, not
  "the backup is broken". The data is unchanged and the backup can be restored after freeing
  storage.
- **Tooling or device failure.** The user sees "Erneut versuchen" and is not told to discard a good
  backup. If it fails again, the message points to another copy and to the ways out.
- **Deterministic `restore-check-failed`.** A bug or an unsuitable build fails every retry until an
  app update fixes it. On a new phone that blocks the only way to get the data back; the ways out
  (support data, "Support kontaktieren") stay open, and the backup file is untouched.
- **Residual risks, accepted.** Each ends with the data folder untouched, so only the hint can be
  wrong:
  - Storage that fails with `EIO` reads as `backup-corrupted` (section 3). The user may set a good
    backup aside; the storage is failing then anyway.
  - Any listed code that the file's content triggers (`SQLITE_NOMEM` from a damaged record
    header, `SQLITE_ERROR` from a crafted schema past section 5's rules, `SQLITE_RANGE`) reads as
    `restore-check-failed`. The retry fails the same way, and the message's "another copy" hint
    covers it. Section 3 keeps the checks' own SQL from adding such cases.
  - Damage that only R7 touches (a page none of R4–R6 read) reads as `restore-check-failed`,
    since R7 is treated as not the file's.
  - An adapter that reads the header bytes of the wrong file would report `header` for a good
    backup. The port's contract and its tests in #59 cover it.
  - A legitimate backup whose schema load times out on a stalled device, or whose read fails with
    `EIO`, reads as `backup-corrupted`. Its message offers "Erneut versuchen" with the same file
    and tells the user to keep it (amendment 7).
  - Live rows that cannot be read, or that the migrated schema rejects, are not carried over: the
    device gets a new `device_id` and loses `last_backup_at`, as ADR-0012 R7 already accepts.
- **Compatibility:**
  - No stored data, schema, `change_log`, file layout or backup format changes. Format v1 is not
    tightened: the only new rejections (bytes 18 and 19, offset 44, section 5) are of files that
    no app version writes, and B3 does not apply them, so every backup an app writes stays
    accepted; a test on real B3 outputs proves it (section 8).
  - `BackupErrorDetail` and `BackupCorruptedReason` are exported types that grow by additive
    members (`insufficient-storage`, `restore-check-failed`; `header`, `storage-type`, `open`,
    `setup`). No caller outside home-core uses them yet; an exhaustive `switch` in the app has to
    add the new cases, which the type checker shows. `checkStagedBackup` arrives with #157, so no
    caller sees a code change.
  - B2–B4, ADR-0013's mapping and R8 are unchanged.
- **Work:**
  - #151 (PR #170) implements R4's checks: the header fields, magic and length on pre-read bytes,
    the reasons `header` and `storage-type`, `manifest` for an unbundled version, and lets driver
    errors propagate to the mapping. It does not change for this ADR.
  - #156 implements R5 and R6, adds `insufficient-storage` with the shape of section 6.
  - #157 implements the mapping of sections 1–4 in `checkStagedBackup`, adds
    `restore-check-failed` and the reasons `open` and `setup`, and the tests of section 8. It
    also owns R4's place in the restore's sequence: the header read and the rules of section 5
    (bytes 18 and 19, offset 44) before the open port is called, the `SharedCheckConnectionError`
    check on the staged connection, and the step runner that tells the scratch database from the
    copy. For the header read it adds a port of its own that runs before the open port, and
    either takes the header check out of `checkStagedCopy` (PR #170) or marks it there as a
    duplicate of the earlier one; it updates the doc comments in `staged-copy.ts` and on
    `CheckCopy.header` to match. If that is too much for one PR, the header order and rules split
    into a follow-up issue, filed once this ADR is accepted, that #157 depends on.
  - #59 implements the header port in the app's adapter and maps the codes to messages
    (ADR-0012 §9 as amended).
- **Not changed:** the mapping of R1–R3; amendment 7 changes only the next step shown for their
  `backup-corrupted`. Their findings are `backup-corrupted` or `backup-not-recognized`, and
  home-core passes a rejection of the app's byte source on unchanged (`zip/byte-source.ts`). How
  the app maps its own file failures there (reading the picked file, writing the staging) is
  #59's.
- **Revisit:**
  - the list of ADR-0013 §3, with every SQLite upgrade, for the backup and the restore together;
  - expo-sqlite's error form, with every expo-sqlite upgrade;
  - whether a deterministic `restore-check-failed` on a new phone needs another way out.

## Addendum 2026-12-26: only a database in WAL mode (#501)

Where this addendum and section 5, amendment 4 of section 7 or section 8 differ, the addendum holds. In section 8 that is
the sentence "Bytes 18 and 19 of 1 and of 2 … pass" (R4 in the restore's sequence): only 2 and 2 pass, and the tests hold that.

**Rule.** In a restore, header bytes 18 and 19 are both exactly 2, no longer "at most 2". Anything else, such as
1/1, 1/2 or 2/1, is `backup-corrupted` with `header`, in R2 (ADR-0055 §2) and in R4, before the file is opened.

**Why.** 1/1 is a database with a rollback journal. `setUpConnection` would switch such a copy to WAL, and SQLite
does that with a `home.db-journal` whose delete it does not sync. After a power loss the file could be back next to
the restored data and roll old pages into it (ADR-0053, addendum of #421, "Why in memory"). Derived from SQLite's
source, not reproduced.

**No backup of the app is refused.** B3 runs `setUpConnection` on its copy in both modes, before any check. It reads
the mode back as `wal`, refuses a copy in memory, and brings the log into the file. So the database of every backup
has 2/2, or there is no backup. Tests hold this for all golden backups (schema versions 3 to 6), for the output of
B3 at every bundled version, and for safe mode with an older and a newer schema. Format v1 does not change.

**What a restore leaves behind is judged apart.** While R5 to R7 write with a journal in memory, the header of
`restore-staging/home.db` says 1/1. If the app ends there, the folder still counts as never used (ADR-0053,
addendum of #419, point 1). So the cleanup and the start repair use `isUnusedStagingHeader`, which keeps "at most 2",
and no longer `checkRestoreHeader`. That function never accepts a backup.

**Consequence.** A backup whose database someone rewrote with another tool, outside WAL mode, was accepted before and
is refused now, with the data unchanged.

## Addendum 2026-12-31: failures for which another copy does not help (#505)

Where this addendum and amendment 10 of section 7 differ, the addendum holds. ADR-0030 §5.4 ("stays for every code
but `restore-staging-failed`") is read with it.

**Rule.** The last sentence of amendment 10, which puts "Andere Kopie wählen" first when a retry fails again with the
same code, does not apply to the failures below. Their message never offers "Andere Kopie wählen":

- every failure of R8, whatever its code: the safety backup of the data that is there now;
- `insufficient-storage`, in R1–R7 as well as in R8;
- `restoreMarkerWriteFailed`: R9 failed before anything was committed, for example because `restore.json` could not
  be written.

**Why.** Amendment 10 is for failures where the picked copy may be at fault. In R8 and R9 that copy has passed every
check, and too little storage is a matter of the device. Another copy would most likely fail the same way, and
offering it would cast doubt on what may be the user's only good backup (ADR-0030 §2.4).

**The next steps of R9,** which no table names: at the first failure only "Erneut versuchen"; from the second in a row
on "Erneut versuchen", then "Support kontaktieren". Support data is not offered, since the code is no `state` of
ADR-0019 §2.

**Unchanged:** the other next steps of R8 and of `insufficient-storage` (ADR-0012 §9, ADR-0013 §6), and the order for
`restore-check-failed`, `backup-corrupted`, `backup-migration-failed` and `restore-staging-failed`. No stored format
changes.

## References

- ADR-0012 §4 (R4–R9), §7, §9, §11, §13; ADR-0013 §2–§5; ADR-0011 point 5.
- #57: architect notes of 26.11. on #140 (header, `RangeError`, a second reference after R5) and
  the security review of #140 (SQLite messages quote the file; header before the setup).
- SQLite 3.53.3 in expo-sqlite 58.0.18, `vendor/sqlite3/sqlite3.c`, l. 76551–76556: a write
  version above 2 sets `BTS_READ_ONLY`, a read version above 2 fails the open of page 1;
  l. 148237–148245 (`sqlite3InitOne`): the low byte of the schema format number, 0 read as 1,
  above `SQLITE_MAX_FILE_FORMAT` (4, l. 15727) fails with `SQLITE_ERROR`.
- SQLite [database file format][file format] (the file format version numbers at offsets 18 and
  19);
  [result codes](https://www.sqlite.org/rescode.html);
  [`max_page_count`](https://www.sqlite.org/pragma.html#pragma_max_page_count).
- home-core: `src/backup/errors.ts`, `src/backup/snapshot-failure.ts`, `src/backup/check-copy.ts`,
  `src/backup/checks/header.ts`, `src/backup/checks/check-failure.ts`,
  `src/database/driver-error.ts`.

[file format]: https://www.sqlite.org/fileformat.html
