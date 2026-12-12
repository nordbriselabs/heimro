# ADR-0013: Storage and tooling failures in a backup snapshot are not damage

- **Status:** Accepted
- **Date:** 2026-11-25
- **Scope:** home-core (the failure mapping of B2 and B3 and its error data), with R8 in wallory
- **Decided by:** architect (agent), 2026-11-25, after review by pr-reviewer, security-reviewer
- **Amends:** ADR-0012 B2, B3, R8, §6, §9 and §13 (section 7 below)
- **Related:** #116; #56 (round-4 comment); #123 (B2, part 4); #124 (B3, part 5); #126
  (`sqliteErrorCode` on expo); #57, #58, #59; #127

## Context

- ADR-0012 B3 (l. 146–148) says: "A timeout ends the backup with `snapshot-failed` (reason
  `timeout`) and a retry; it never leads to the folder fallback. Any other failure is
  `snapshot-damaged`." B2 (l. 140–141) reports every failure as `snapshot-failed`.
- A restore first makes a safety backup of the current data (R8). If B2 or B3 fail for a reason
  other than storage or a timeout, the app asks a second time and then uses the folder fallback:
  the current data is kept as `data.damaged-<ms>/`, which v1 cannot restore, and the backup
  replaces it (§6). The timeout was kept out of that path, because a busy device must not set
  intact data aside as damaged (#56, round-4 comment).
- B2 and B3 use more than the data they copy and check:
  - B3 builds the reference schema of R4 (c) on an in-memory scratch database that the app opens;
  - both call the app's ports;
  - both write: B2 the copy, B3 to the copy (the WAL switch of the connection setup, dropping the
    statistics). So storage can run out in either step.
- As written, a full disk, a bug in that tooling, or a device or SQLite build problem would report
  the user's intact data as damaged, and a restore would offer to set it aside. The one step that
  helps with a full disk, freeing storage, would not be offered.
- On 25.11. the founder decided live. This ADR records the decisions and says how home-core tells
  the sources of a failure apart.
  - On the plan for #56 (#116): `SQLITE_FULL` and failures that do not come from the copy are
    `snapshot-failed`.
  - In the review of this ADR:
    - a fixed list of SQLite result codes describes the device or our code, not the file;
    - B2 gets the same split, but there only `SQLITE_CORRUPT` and `SQLITE_NOTADB` lead to the
      folder fallback and everything else to "Erneut versuchen";
    - R8 retries once on a fresh copy before it offers the folder fallback.
- In expo-sqlite 58.0.18, every SQLite error reaches JavaScript with `code`
  `ERR_INTERNAL_SQLITE_ERROR`. For a prepared statement, which is how Drizzle runs every query,
  the result code appears only in the message, as `Error code <n>: <SQLite's text>` (iOS
  `SQLiteResult.swift`, Android `SQLiteError.h`). home-core's `sqliteErrorCode`
  (`src/database/driver-error.ts`) reads only `code`, so on a device it does not recognise
  `SQLITE_FULL` today.

## Decision

Only evidence that the data itself is damaged makes B2 or B3 end with `snapshot-damaged`. That
evidence is a violation a check reports, or a SQLite result code that is not on a fixed list of
device and tooling codes; in B2, only `SQLITE_CORRUPT` or `SQLITE_NOTADB`. `SQLITE_FULL` is
`snapshot-failed` with reason `storage-full`. Every other failure is `snapshot-failed` with reason
`error`. home-core decides by the call that failed and by the result code, and reads nothing else
from an error. A restore offers the folder fallback only in two cases: the damage comes back on a
fresh copy, or there is no handle on the database even after a second try.

### 1. The mapping

Applies to B2 and B3. "The data" is the live database in B2 and the working copy in B3. The first
row that matches applies:

| Failure                                               | Result                                                 |
| ----------------------------------------------------- | ------------------------------------------------------ |
| The open of the copy times out (R4 (a))               | `snapshot-failed`, `timeout` (ADR-0012, unchanged)     |
| SQLite reports `SQLITE_FULL`, from any source         | `snapshot-failed`, `storage-full`, B2's `bytesNeeded`  |
| A source other than the data fails (section 2)        | `snapshot-failed`, `error`                             |
| A throw without a SQLite result code                  | `snapshot-failed`, `error`                             |
| A result code on the list of section 3                | `snapshot-failed`, `error`                             |
| A check reports a violation in the copy (B3)          | `snapshot-damaged`, with `check`, table, column, count |
| Any other code (`SQLITE_CORRUPT`, `SQLITE_NOTADB`, …) | `snapshot-damaged`, with the step as `check`           |

- Every `snapshot-failed` from a backup carries the step it failed in (B2, B3 or B4), whatever
  its reason. With reason `error`, it also carries:
  - the name of the primary result code, if there is one (for example `SQLITE_IOERR`). It is a
    code, not user data, and lets the app give a hint;
  - the original error as hidden `cause`.
- Implementations may use a more specific `snapshot-failed` reason than `error`, such as
  `target-exists` (B2) or one for a copy that did not close. It stays `snapshot-failed`.
- **B2 and B3 differ in the last row.** In B2, only `SQLITE_CORRUPT` and `SQLITE_NOTADB` are
  damage. Every other code in B2, listed or not (such as `SQLITE_CONSTRAINT` or `SQLITE_TOOBIG`),
  is `snapshot-failed` with `error`. The reason: B2 only copies the live database, so only a file
  SQLite cannot read says that the data is damaged. B3 checks the content, so an unexpected code
  during a check is evidence about the copy.
- In B2, damage is `snapshot-damaged` with `check` `snapshot`, and table, column and count are
  null. Like `snapshot-failed`, it ends the backup and never causes safe mode.
- Error data never holds a stored value or the text of an error (ADR-0012 §11).

### 2. Who failed: the data, or something else

home-core makes every call of B2 and B3 itself, so it knows which call failed. It decides in two
steps.

**First, the call site.** These sources are never the data, whatever they throw. Only
`SQLITE_FULL` from them becomes `storage-full`; everything else is `error`.

- the scratch database: the app's port that opens it, every statement while the reference schema
  is built, and closing it;
- the app's ports:
  - the open of the copy when it rejects (other than a timeout);
  - closing the copy (`SQLITE_FULL` gives `storage-full`, any other rejection a reason such as
    `not-closed`);
  - the file and storage ports of B2 and B4;
  - the clock;
- the header bytes the adapter read: fewer than 100 bytes, or the wrong magic. The encoding,
  `user_version`, `application_id` and default cache size stay the copy's (R4 (b)).

**Then, inside a step on the data**, a failure is the data's only in two cases:

- (a) a check reports a violation (B3);
- (b) a throw carries a SQLite result code that is neither `SQLITE_FULL` nor on the list of
  section 3; in B2, `SQLITE_CORRUPT` or `SQLITE_NOTADB` only (section 1). The code may sit on the
  error itself or on its cause chain, for example `DatabaseError` → `DrizzleError` → the
  driver's error.

Any other throw belongs to home-core or the adapter and is `error`, never `snapshot-damaged`.
Examples:

- a `TypeError` in a check;
- expo's closed-resource error, which carries no SQLite result code;
- an internal programmer or wiring error class;
- a read-back that returned another value: `connection-setup-failed` with reason `sqlite-version`,
  `foreign-keys`, `journal-mode` or `synchronous` (ADR-0011, point 5), or `trusted_schema`,
  `cell_size_check` or `secure_delete` reading back wrong.

Two rules keep this exact:

- The reference schema is built, read into frozen plain data and its database closed before the
  first check of the copy runs. So a failure during a check can only come from the copy's
  connection or from home-core itself.
- Each source has its own `try`/`catch` at its call site. The shared check functions (also used
  by the restore, #57) let a driver error propagate unchanged, and B3 maps it around the step that
  called them.

**Why the open of the copy is not the copy.** The copy is a new file that `VACUUM INTO` wrote a
moment earlier. Its header was set by SQLite, and its schema is the live database's, which the same
SQLite parsed when it opened the live database. Opening the copy and loading its schema read only
these. Damage in the user's data does not reach them:

- a table page of the live database that cannot be read fails B2;
- wrong values in readable rows are carried into the copy, where the checks find them.

A copy that cannot be opened points to storage, the file system or the app's adapter, whose code
home-core cannot look into.

### 3. Which result codes are damage

- **The list.** These codes describe the device or our code, not the file. They are `error`:
  - `SQLITE_ERROR`, `SQLITE_PERM`, `SQLITE_BUSY`, `SQLITE_LOCKED`, `SQLITE_NOMEM`;
  - `SQLITE_READONLY`, `SQLITE_INTERRUPT`, `SQLITE_IOERR`, `SQLITE_CANTOPEN`;
  - `SQLITE_MISUSE`, `SQLITE_RANGE`.
- **In B3, every other code is damage**, `SQLITE_CORRUPT` and `SQLITE_NOTADB` among them. In B2,
  only these two are (section 1).
- **Matched by primary code.** An extended code counts as its primary one: `SQLITE_IOERR_READ` is
  `SQLITE_IOERR`, `SQLITE_CORRUPT_INDEX` is `SQLITE_CORRUPT`.
- **A listed code ends the step.** No listed code is retried or skipped inside a step, and none
  counts as a passed check. `SQLITE_BUSY` and `SQLITE_LOCKED` especially never mean "nothing found".
- **Limits of the premise.** The codes are a strong hint, not proof. Both limits below are accepted
  residual risks (see "Consequences"). In SQLite 3.53.3 as expo-sqlite 58.0.18 ships it
  (`vendor/sqlite3/sqlite3.c`):
  - A read that fails with `EIO` reaches SQLite as `SQLITE_IOERR_CORRUPTFS` (l. 43753–43767), and
    SQLite reports it as `SQLITE_CORRUPT` (l. 105896). Failing storage during B2 or B3 can therefore
    look like damage. The rerun on a fresh copy (section 6) catches a passing fault.
  - Some listed codes can come from the file: `SQLITE_NOMEM` from a damaged record header, and
    `SQLITE_READONLY` from header byte 18 above 2 (l. 76551). Such damage reads as `error`. A
    restore over it stops with a retry instead of offering the folder fallback.

### 4. How the result code is read

- If home-core already classified a failure as `storage-full` (a `StorageFailure`, for example
  from `writeSnapshot` in B2), that stands. Otherwise `sqliteErrorCode` reads the cause chain, up
  to a fixed depth, so a cycle cannot loop.
- **better-sqlite3:**
  - `code` counts only if it matches `^SQLITE_[A-Z]+`, so `ERR_INTERNAL_SQLITE_ERROR` is never read
    as a code;
  - the primary code is the first two `_` segments, for example `SQLITE_CONSTRAINT_FOREIGNKEY` →
    `SQLITE_CONSTRAINT`.
- **expo-sqlite:**
  - The rule applies only to an error whose `code` is `ERR_INTERNAL_SQLITE_ERROR`.
  - It reads `Error code (\d{1,5}): ` only at the start of that error's message, or right after
    its first `\n→ Caused by: `. expo writes this before SQLite's own text, so that text cannot
    imitate it.
  - It applies `& 0xff` and maps the number to the primary code's name (13 → `SQLITE_FULL`). Five
    digits fit every extended code, so one still reads as its primary code if expo ever reports
    them.
- **Never the message of a wrapper.**
  - On expo's sync API and better-sqlite3, Drizzle's `session.run` wraps the driver's error in a
    `DrizzleError` whose message is "Failed to run the query '<sql>'". In safe mode that SQL holds
    table names from the copy's own schema.
  - Drizzle's `DrizzleQueryError` holds the query's parameters.
  - Neither message is read; only the error under them is.
- **No code from `exec`.** home-core never runs SQL through `exec`. expo's `execSync` and
  `execAsync` pass SQLite's text without a code, and only the app's adapter uses them, so a
  failure there reads as no code and is `error`.
- **When it lands.** Teaching `sqliteErrorCode` expo's form is #126, its own home-core PR, merged
  before the first build that writes backups (#58). #58 confirms the shape on iOS and Android. A
  database with a low `PRAGMA max_page_count` gives a real `SQLITE_FULL` without filling the disk
  (checked with better-sqlite3 13.2.0, SQLite 3.54.1).

### 5. What `createBackupSnapshot` rejects with

- `createBackupSnapshot` (B2 → B3 → B4) rejects only with a `DatabaseError` whose code is
  `snapshot-failed` or `snapshot-damaged`.
- Every other error that reaches it is mapped by sections 1–4. That includes a `DatabaseError`
  with another code, an internal error class and a `TypeError`. An error with no SQLite result code
  becomes `snapshot-failed` with reason `error`, its step and the original as hidden `cause`.
- Internal error classes stay unexported (`packages/home-core/CLAUDE.md`).
- So R8 and the manual backup decide by the code alone. Every `snapshot-failed` other than
  `storage-full` or `timeout` gets the ways out of §9.

### 6. The safety backup in a restore (R8)

0. **No handle on `data/home.db`.** ADR-0012 R0 (l. 170–171) lets a restore start without a
   handle, when opening the database failed. Then R8 first opens `data/home.db` once more. It
   uses the connection setup of ADR-0011 point 5 and runs no migration, since nothing may change
   `data/` before a safety backup exists.
   - If that gives a handle, R8 goes on with point 1 on it.
   - If there is still no handle, nothing can be backed up. The app asks a second time and, if
     confirmed, uses the folder fallback (§6). The folder is kept as `data.damaged-<ms>/`, which
     the app never deletes (only the user can, §6), and the support data still packs it.
1. R8 makes the safety backup (B2–B9).
2. If it ends with `snapshot-damaged`, from B2 or B3, the app does not ask yet. First:
   - it waits until `createBackupSnapshot` has settled, so the copy's connection is closed;
   - it deletes `backup-work/` (B9);
   - it calls `createBackupSnapshot` once more (B2–B4), on a fresh copy.
3. The result of the rerun decides:
   - **It passes:** the safety backup continues with B5–B9 on that copy, and the restore goes on.
   - **It ends with `snapshot-damaged` again**, with any check: the app asks a second time and,
     if confirmed, uses the folder fallback (§6).
   - **It ends otherwise:** it stops as in point 4.
4. Every other failure of the safety backup (B2–B9) stops the restore with a retry. That covers
   every `snapshot-failed`, whatever its reason or step (B4's `not-closed` included), and also
   `insufficient-storage`, `backup-too-large` and the failures of B6–B8.
   - The screen also offers the ways out of §9 for every failure except `storage-full`,
     `insufficient-storage` and `timeout`. That includes `backup-too-large` and the failures of
     B6–B8.
   - `backup-too-large` also gets its own next step from §9: empty the trash, or contact support.

R8 needs only the code. The step goes into the details of the message and into the support email
draft.

### 7. Amendments to ADR-0012

Each replaces the quoted text of ADR-0012 (line numbers of the accepted file). The rest stays.

1. **B2** (l. 140–141), "Failure: ADR-0011's `snapshot-failed`, which ends the backup and never
   causes safe mode.": Failure: `snapshot-failed`, or `snapshot-damaged` for `SQLITE_CORRUPT` and
   `SQLITE_NOTADB` only (ADR-0013 sections 1–4). Every other code is `snapshot-failed`. Either
   ends the backup and never causes safe mode. ADR-0011's copy before a migration keeps its own
   mapping.
2. **B3** (l. 147–148), "Any other failure is `snapshot-damaged`.": Any other failure is mapped as
   ADR-0013 sections 1–4 say.
3. **R8** (l. 233–235), "Lack of space or a B3 timeout stops the restore with a retry. If B2 or B3
   fail otherwise, the app asks a second time and, if confirmed, uses the folder fallback (section
   6).": replaced by ADR-0013 section 6.
4. **§6, Folder fallback** (l. 337–338), "if the current data fails B2 or B3 for a reason other
   than storage or a B3 timeout" becomes: in two cases. Either the safety backup of the current
   data ends with `snapshot-damaged` on the first copy and again on a fresh one, or the restore
   has no handle on `data/home.db`, even after a second attempt to open it (R8, ADR-0013 section
   6).
5. **§9, `snapshot-failed`** (l. 401):
   - data "reason (`storage-full` with bytes needed, `timeout`), cause" becomes: reason
     (`storage-full` with bytes needed, `timeout`, `error`, or a more specific one); from a
     backup, the step (B2, B3 or B4), whatever the reason; for `error` the name of the primary
     result code if there is one; and the cause;
   - the next step "any other cause: the ways out below" becomes "any other cause: retry, and the
     ways out below".
6. **§9, `snapshot-damaged`** (l. 402):
   - data "check, table, count" becomes: check (B3's checks, or `snapshot` for B2), table, column,
     count;
   - the next step "the ways out below; a restore offers the folder fallback" becomes "retry, and
     the ways out below; a restore offers the folder fallback once the damage came back on a fresh
     copy". The retry is there because a passing `EIO` reads as `SQLITE_CORRUPT` (ADR-0013
     section 3).
7. **§13, "Free limit reached"** (l. 520), "damaged data (`snapshot-failed`, `snapshot-damaged`)":
   damaged data (`snapshot-damaged`), a failure of the device or of our code (`snapshot-failed`).

### 8. Tests that prove it

- **#124, B3 and `createBackupSnapshot`:**
  - `SQLITE_FULL` gives `storage-full` with B2's `bytesNeeded`, whether it comes from the setup
    on the copy, the statistics drop, a check, the scratch database or the copy's close.
  - Every listed code, also as an extended code (`SQLITE_IOERR_READ`, `SQLITE_READONLY_DBMOVED`),
    gives `error` with its primary name. `SQLITE_CORRUPT`, `SQLITE_CORRUPT_INDEX`, `SQLITE_NOTADB`
    and an unlisted code such as `SQLITE_CONSTRAINT` give `snapshot-damaged`.
  - A `TypeError` thrown inside a check gives `error`, never `snapshot-damaged`. So does a
    closed-resource error that carries no SQLite result code.
  - A `DatabaseError` → `DrizzleError` → driver chain with `SQLITE_CORRUPT` gives
    `snapshot-damaged`.
  - `SQLITE_BUSY` or `SQLITE_LOCKED` from a check ends the step with `error`. The check is not
    retried and does not count as passed.
  - The scratch database failing to open, or a migration failing on it, gives `error`, and no
    check runs on the copy.
  - The open of the copy rejecting gives `error`, even with `SQLITE_NOTADB`.
  - Header bytes: 99 bytes or the wrong magic give `error`. A UTF-16 encoding or an
    `application_id` of 5 gives `snapshot-damaged` with `header`.
  - The setup refusing for `journal-mode`, and `secure_delete` reading back 0, give `error`. A
    driver error with `SQLITE_CORRUPT` during the setup gives `snapshot-damaged` with `setup`.
  - An unhardened copy, an internal error and a `TypeError` from a port reject as
    `snapshot-failed` with `error`, their step and a hidden `cause`. No other error leaves
    `createBackupSnapshot`.
  - No error data holds the text of an error.
- **#123, B2:**
  - `SQLITE_CORRUPT` from `VACUUM INTO` or from reading the live database gives
    `snapshot-damaged` with `snapshot`.
  - `SQLITE_NOTADB` gives `snapshot-damaged` with `snapshot` too.
  - `SQLITE_IOERR` or `SQLITE_ERROR` ("cannot VACUUM - SQL statements in progress") gives `error`.
  - An unlisted code other than these two, such as `SQLITE_CONSTRAINT` or `SQLITE_TOOBIG`, gives
    `error` in B2.
  - A port that throws gives `error`.
  - The live connection stays usable after each of them.
- **home-core, `sqliteErrorCode`:**
  - It reads the primary code from better-sqlite3's shape, also from an extended name.
  - It reads the primary code from expo's shape: at the start of the message, after the first
    `\n→ Caused by: `, and inside `DatabaseError` → `DrizzleError`.
  - These read as no code:
    - an `ERR_INTERNAL_SQLITE_ERROR` whose message contains `Error code 13:` only elsewhere;
    - a `DrizzleError` whose SQL contains `Error code 13:`, over an error without a code;
    - a `DrizzleQueryError` whose parameters contain it;
    - the string `ERR_INTERNAL_SQLITE_ERROR` as a code.
  - A cycle in the cause chain ends.
- **#59, R8:**
  - `snapshot-damaged` leads to a second call of `createBackupSnapshot` on a fresh copy. It
    happens after the first copy's connection closed and `backup-work/` was deleted.
  - A rerun that passes continues with B5–B9 and the restore, with no second confirmation.
  - Damage on both runs leads to the second confirmation and the folder fallback.
  - `snapshot-failed` with any reason and step, on either run, never leads to the fallback.
  - `error`, `not-closed`, `backup-too-large` and a B6–B8 failure show the ways out.
    `storage-full`, `insufficient-storage` and `timeout` do not.
  - **No handle:**
    - A restore that started without a handle opens `data/home.db` once more, without a
      migration.
    - If that opens, R8 runs as usual.
    - If it does not, the second confirmation and the folder fallback follow. `data.damaged-<ms>/`
      is kept and appears in the support data.
- **#58, manual backup:** `snapshot-failed` with `error`, and `snapshot-damaged`, offer "Erneut
  versuchen" and the ways out.

## Alternatives

- **Keep ADR-0012's text.** A full disk, a bug in our code or the app's adapter, or a device
  problem would set intact data aside, and freeing storage would not be offered.
- **Map only `SQLITE_FULL`.** This would leave tooling and device failures `snapshot-damaged`, with
  the same harm.
- **Attribute by the error alone**, without the call site. The copy and the scratch database are
  both SQLite and throw the same codes, and a port may pass SQLite's error on.
- **In B3, count only `SQLITE_CORRUPT` and `SQLITE_NOTADB` as damage**, every other code `error`
  (B2 does this, section 1). For B3 the founder chose the opposite default: a fixed list of
  device and tooling codes is `error`, and every other code is damage. Damage that arrives with a
  code counted as `error` fails every retry the same way and never reaches the folder fallback.
  With the founder's list, that happens only for the known cases of section 3 (`SQLITE_NOMEM`,
  `SQLITE_READONLY`). A two-code list would extend it to every code nobody listed.
- **Read the text of an error** (for example "database disk image is malformed"). The text varies
  by build, can quote stored values, and in a wrapper holds SQL or parameters.
- **Offer the folder fallback after the first damage**, without a rerun. `EIO` reads as
  `SQLITE_CORRUPT` (section 3), so a passing storage fault would set intact data aside.
- **Rerun B3 on the same copy, or rerun more than once.** The same copy has the same bytes, while a
  fresh copy reads the live database again. Each rerun adds a `VACUUM INTO` and all checks to the
  time on the progress screen; one is the founder's choice.
- **Count the open of the copy as the copy** (`snapshot-damaged` with step `open`, as the plan for
  #56 had it). It is the app's code, and a fresh `VACUUM INTO` output that cannot be opened points
  to storage or tooling (section 2).
- **Infer lack of space from free storage after a failure** (the file port's `availableBytes`). Free
  storage changes between the failure and the question, and on a nearly full device a real damage
  would read as lack of space.
- **A new reason instead of `error`**, such as `tooling`. In `StorageFailure`, `error` already
  means "not storage, see the cause", and the next step is the same.
- **Keep B2 as `snapshot-failed` and let R8 tell B2's `error` from B3's by the step** (the first
  draft of this ADR). B2's tooling and device failures would still set intact data aside, which
  founder decision 2 rules out.

## Consequences

- **Storage full in B2 or B3.** A manual backup offers "free storage and retry". A restore stops
  with a retry instead of offering to set the data aside.
- **Tooling or device failure.**
  - A manual backup offers "Erneut versuchen" and the ways out.
  - A restore stops with a retry and the ways out, and never sets the data aside.
- **Damage in a manual backup.** `snapshot-damaged` offers "Erneut versuchen" too, since a
  passing `EIO` reads as `SQLITE_CORRUPT`.
- **No handle.** A restore that started because opening the database failed (R0) is no longer a
  dead end. Before this ADR, R8 would stop with a retry every time, and reinstalling, the only exit
  left, deletes `data/`. Now the folder fallback keeps the data as `data.damaged-<ms>/`.
- **Deterministic `error`.** If such a failure is deterministic (a bug, an unsuitable build), every
  retry fails the same way until an app update fixes it:
  - In normal mode, the user cannot restore, because a restore needs the safety backup.
  - In safe mode, the user can neither back up nor restore.
  - On a new phone or after a reinstall (spec "New phone or reinstall"), the safety backup is of
    the new, nearly empty data. A deterministic `error` there blocks the only way to get the
    data back.
  - The ways out stay open: share finished backups, support data, support. The data folder stays
    untouched.
- **Damage now has to show twice before the folder fallback.** Only then does a restore take
  longer, by a second `VACUUM INTO` and all checks.
- **Residual risks, accepted:**
  - Storage that fails with `EIO` on both runs reads as damage, and a restore can then set the
    data aside, after the second confirmation. The storage is failing then anyway.
  - Damage that SQLite reports with a listed code (`SQLITE_NOMEM` from a damaged record header,
    `SQLITE_READONLY` from header byte 18) reads as `error`. A restore over it stops instead of
    offering the fallback.
  - A copy that cannot be opened because storage is failing is reported as `error`.
  - Damage that `VACUUM INTO` reports in B2 with a code other than `SQLITE_CORRUPT` or
    `SQLITE_NOTADB` reads as `error`, so every restore over that data stops. This is implausible:
    with `DBFLAG_Vacuum`, the transfer copies each record unchanged (`OPFLAG_PREFORMAT`) and tests
    no uniqueness (expo's `sqlite3.c`, l. 142140–142160 and 142189). It also fails safe, because
    the data stays untouched.
- **Compatibility:** none affected.
  - No stored data, schema, backup format, `change_log` or file layout changes.
  - `snapshot-damaged`, its B2 check `snapshot` and the new data of `snapshot-failed` arrive with
    #123 and #124, so there is no caller yet.
  - The runner's `snapshot-failed` for the copy before a migration (ADR-0011, point 6) is
    unchanged.
  - `sqliteErrorCode` returns primary codes from now on.
    - Expo errors gain a code.
    - better-sqlite3's extended names become their primary ones: `SQLITE_CONSTRAINT_FOREIGNKEY`,
      which `driver-error.test.ts` expects today, becomes `SQLITE_CONSTRAINT`.
    - `sqliteErrorCode` is not exported from `src/index.ts`, and its only callers
      (`isStorageFull`, `storageFailure`) compare with `SQLITE_FULL`, which has no extended codes.
      So nothing changes for them.
- **Work:**
  - #123 implements the B2 mapping, and #124 implements B3 and section 5, each with the tests of
    section 8.
  - #126 teaches `sqliteErrorCode` expo's form before #58. On a device it also fixes
    `storage-full` for the migration runner and `write-failed`.
  - #59 implements section 6. **Precondition:** #59 may turn on the folder fallback after damage
    (section 6, point 3) only once both of these hold:
    - #127 is fixed. On expo, Drizzle's `get()` leaves statements active, so `VACUUM INTO`,
      `COMMIT` and `DROP TABLE` can fail on a device.
    - A device test on iOS and on Android shows that B2 and B3 pass on intact data.
  - **Until then**, damage on both runs stops the restore with the ways out. A restore then never
    replaces data after damage without a safety backup.
  - The fallback without a handle (section 6, point 0) does not depend on B2 or B3, so the
    precondition does not hold it back. Without it, the only exit would be reinstalling.
  - #58 maps the manual backup as section 7, amendments 5 and 6 say. #58 depends on #127 too.
- **Where #123, #124 and #59 follow this ADR, not the plan for #56:**
  - the open of the copy rejecting is `error`, not `snapshot-damaged` with `open`;
  - the read-backs of the setup and of `trusted_schema`, `cell_size_check` and `secure_delete`
    are `error`, not `setup` or `statistics`, and no internal error class leaves
    `createBackupSnapshot`;
  - B2 can end with `snapshot-damaged`, for `SQLITE_CORRUPT` and `SQLITE_NOTADB` only;
  - in R8, the remaining `snapshot-failed` reasons stop the restore instead of leading to the
    folder fallback.
- **Not changed:** R4–R7 of a restore keep their mapping, `backup-corrupted` with the data
  unchanged. On a staged copy, the scratch database, the open adapter and `SQLITE_FULL` also read
  as `backup-corrupted`; that is for #57 to decide.
- **Revisit:**
  - whether a restore onto a data folder without user rows (a new phone, a reinstall) may skip the
    safety backup, so a deterministic `error` cannot block it;
  - expo-sqlite's error form, with every expo-sqlite upgrade;
  - the list of section 3, when a SQLite upgrade adds result codes.

## References

- ADR-0012 §3 (B2, B3), §4 (R0, R4, R8, R9), §6, §9, §13; ADR-0011 points 5 and 6.
- SQLite 3.53.3 in expo-sqlite 58.0.18, `vendor/sqlite3/sqlite3.c`:
  - `unixRead` returns `SQLITE_IOERR_CORRUPTFS` for `EIO` (l. 43753–43767), and `sqlite3VdbeExec`
    turns it into `SQLITE_CORRUPT` (l. 105896);
  - header byte 18 above 2 makes the database read-only (l. 76551);
  - the transfer of `VACUUM` tests no uniqueness (l. 142140–142160) and copies records with
    `OPFLAG_PREFORMAT` (l. 142189).
- expo-sqlite 58.0.18 sources:
  - `ios/Exceptions.swift` and `android/.../SQLExceptions.kt`: `SQLiteErrorException`, code
    `ERR_INTERNAL_SQLITE_ERROR`;
  - `ios/SQLiteResult.swift` and `android/src/main/cpp/SQLiteError.h`: `sqliteErrorMessage`, the
    `Error code <n>:` prefix;
  - `ios/NativeDatabase.swift` and `android/src/main/cpp/NativeDatabaseBinding.cpp`: `exec`,
    without the prefix.
- expo-modules-core 58.1.0: the `\n→ Caused by: ` separator
  (`ios/Core/Exceptions/Exception.swift`, `android/.../CodedException.kt`).
- drizzle-orm 0.45.4:
  - `expo-sqlite/session.js` runs every query through `prepareSync` and `executeSync`;
  - `sqlite-core/session.js` wraps `run` in `DrizzleError` ("Failed to run the query '<sql>'");
  - `errors.js` puts the query and its parameters into the message of `DrizzleQueryError`.
- SQLite [result codes](https://www.sqlite.org/rescode.html) (primary and extended codes; extended
  codes are off by default) and
  [`max_page_count`](https://www.sqlite.org/pragma.html#pragma_max_page_count).
