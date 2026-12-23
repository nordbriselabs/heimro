# ADR-0055: Mark a restored database before the app uses it

- **Status:** Proposed
- **Date:** 2026-12-23
- **Scope:** heimro (restore R12, start repair, leftover cleanup), home-core (the mark, B3)
- **Decided by:** pending – written by planner (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends** (none of them is edited for it; marking them is a founder edit):
  - [ADR-0012](0012-backup-format-and-restore.md) §3 B3, §4 R9 and R12, §5 (start-up table, leftover
    cleanup) and its addendum on #396
  - [ADR-0029](0029-keep-old-data-when-the-safety-backup-is-missing.md) §1: P2 at a start
  - [ADR-0046](0046-native-file-checks-in-the-start-repair.md) §2 step 6: a repair hands over no
    connection any more
- **Related:** #406, #364, #407, #289; #156 and PR #159 (`fsync`);
  [ADR-0028](0028-secure-delete-and-wal-checkpoint.md) (checkpoint),
  [ADR-0035](0035-durable-stored-file-before-its-row.md),
  [ADR-0015](0015-local-native-module-for-file-facts.md),
  [ADR-0054](0054-keep-a-backup-made-from-other-data.md)

## Context

The renames and deletes of a restore are never synced to the storage. A power loss can undo them,
while entries the user added since are durable, because SQLite syncs every commit. The next start then
finds a restore that looks interrupted. Today it can roll back and delete the new entries, or a cleanup
deletes them. #406 lists the cases A to F.

The start decides by the names of folders and markers alone. These names are what the power loss
changes. It needs a sign that is as durable as the entries.

What the code does today, as far as it matters here:

- **R12** opens the restored `data/home.db`, migrates it, runs `quick_check` and checks the files. Then
  P1 to P3 run, and only after them the app gets the connection. So there is a moment after the check
  and before the first new entry.
- **R4 (b)** accepts a backup only if `user_version` and `application_id` in its database header are 0
  (`checkRestoreHeader`). The app already reads the first 100 bytes of a staged file without SQLite.
- **A start** may open neither data set to decide: SQLite would replay the log, and the file could be a
  staged copy nobody has checked yet.

## Decision

After its check has passed and before P1, a restore writes its own `created_at` into the header of the
restored database and brings it into `home.db` itself. A start and the cleanup read it from the first
100 bytes of the file, without SQLite. Restored data with the mark wins. Restored data without it was
never used, so the restore is undone. Where the app cannot tell, it deletes nothing.

### 1. The mark

- **Value:** `created_at` of `restore.json` (ms UTC), split over two header fields: `application_id`
  holds `floor(created_at / 2^32)`, `user_version` the lower 32 bits as a signed number. Both 0 means
  "no mark". A value above 8.64e15 is no mark either, but unclear (section 2).
- **Meaning:** "The restore with this `created_at` passed its check. This database is the app's data since
  then." It is written once per restored database and never changed or removed on the device.
- **The SQL** is in home-core's connection setup (`src/database/connection.ts`), where text SQL is allowed: a
  pragma takes no bound parameter. Both numbers are checked as integers first.
- **R9** takes `max(now, mark of data/ + 1)` as `created_at`, so a later restore always has a higher
  number, even if the clock was set back. If the mark of `data/` cannot be read, it is `now`.

**When it is written.** A new last part of R12, on R12's connection, after the check of the files:

1. one transaction sets both fields; both are read back;
2. `PRAGMA checkpoint_fullfsync = ON`, read back as 1, then `wal_checkpoint(TRUNCATE)`, which must end
   as `truncated` (`checkpointWal`), then the pragma back to `OFF`.

After step 1 the mark is only in the log. Step 2 copies it into `home.db` and syncs that file, on iOS
with `F_FULLFSYNC`, because a plain `fsync` there does not keep the order of writes. Only then P1 runs.
Writes stay blocked until the app gets the connection after P3. So no new entry can be older than the mark
in the file.

**If writing it fails,** no entry was added yet. The commit may have landed all the same, and closing the
connection can still bring it into the file. So the run closes the connection first and then reads the
header:

- no mark: roll back, as after a failed check;
- the mark, or unclear: the app asks for a restart, and the start decides. So a marked database is never
  rolled back;
- connection not shown closed: as today, only a restart goes on (ADR-0046 §5).

**If P1 fails after the mark,** the outcome is "restart needed" with the restored data as final. The next
start finishes. Until now it rolled back.

### 2. Reading it

`readRestoreMark(<folder>)` confirms `<folder>/home.db` with `lstat` and `realpath` as a regular file at its
own path (ADR-0015) and reads its first 100 bytes. It opens no database, creates no file and changes
nothing. Three answers:

- **none** or **the number**;
- **unclear:** no `home.db`, fewer than 100 bytes, no SQLite header, or an impossible number;
- **failed:** the read or the file facts threw.

The file is enough, without the log: the mark reached it before anything else could be written, and
nothing changes the two fields later. An unfinished checkpoint writes the same bytes again.

The cleanup reads the header of `data/home.db` while the app's connection is open. That drops SQLite's
POSIX locks in this process, which is harmless for the reason in ADR-0012, amendment 9: there is one
process and one connection, and the data lock blocks writes.

### 3. The start

"Restored data" is `restore-staging/` if it is there, else `data/` next to `data.previous/`. "Aside" means
renamed to `data.damaged-<now>/`, which only the user deletes. `X` is the `created_at` of a readable
`restore.json`.

| Marker                  | Folders                   | Mark of the restored data | Action                                                                    |
| ----------------------- | ------------------------- | ------------------------- | ------------------------------------------------------------------------- |
| `restore.json`          | `data/`, staging          | equals `X`                | **forward:** `data/` → `data.previous/`, then the next row                |
| `restore.json`          | `data.previous/`, staging | equals `X`                | **forward:** staging → `data/`, then the next row                         |
| `restore.json`          | `data/`, `data.previous/` | any number                | **forward:** `data.previous/` aside, then "only `data/`"                  |
| `restore.json`          | staging, one of the two   | none, or not `X`          | **undo:** `data.previous/` back if needed, marker renamed, `undo-staging` |
| `restore.json`          | `data/`, `data.previous/` | none                      | roll back as today                                                        |
| `restore.json`          | only `data/`              | equals `X`                | P2 (section 4), `data.discard/` aside, P3                                 |
| `restore.json`          | only `data/`              | none, or not `X`          | old marker or undone: `data.discard/` aside, P3; `pending.zip` stays      |
| `restore-rollback.json` | `data/`, `data.previous/` | any number                | old marker: `data.previous/` aside, marker deleted                        |
| `restore-rollback.json` | `data/`, `data.previous/` | none                      | roll back as today                                                        |
| `restore-rollback.json` | `data/`, staging          | none                      | staging → `data.failed/`, then finish the rollback, which deletes it      |
| `restore-rollback.json` | `data/`, staging          | any number                | staging aside, then finish the rollback                                   |
| none                    | `data/`, `data.previous/` | any number                | `data.previous/` aside, then a normal start                               |
| any other state         |                           |                           | as in ADR-0012 §5; what is refused there stays refused                    |

In the rows with only `data/`, the mark is that of `data/`. "One of the two" is `data/` or `data.previous/`.

- **An unreadable `restore.json`** has no `X`, so nothing equals it. Next to `data.previous/`, a mark in
  `data/` still wins.
- **Unclear restored data** is undone or rolled back like data without a mark, but it is set aside instead
  of deleted. For the rollback, `data/` is renamed straight to `data.damaged-<now>/`. If only `data/` is
  there and its header is unclear, the start touches nothing.
- **Failed** touches nothing and ends in `restore-recovery-failed`. "Erneut versuchen" reads again.
- **A start checks no restored data any more.** The rows "second rename of R11" and "R12" without a mark
  were continued before; now they are undone. The reason is the same as in the addendum on #396: the old
  data may hold entries that were added after an undo or a rollback was taken back. A crash in the check
  still leads to a rollback, since the mark comes after the check.
- **Why a number next to staging must equal `X`.** The leftovers of a restore that ended before R4 (b) can
  hold a crafted backup. If an old marker comes back next to them, a number in their header must not
  make them the app's data. `data/` can never hold unchecked data, so any number counts there.
- **A start never leaves old data to the cleanup.** It sets it aside, because it cannot know whether it was
  used. A running restore keeps P1 as it is.
- **`rollback-cleanup` no longer deletes `pending.zip`.** It stays for the cleanup (section 4). Without the
  check of its age it could be the last backup of data that a later restore replaced.

Every step is one rename or one delete, and every state in between is a row of the table. The database then
opens through the normal start.

### 4. `pending.zip` and the cleanup

- **P2 (a) at a start** and the cleanup install `pending.zip` as `safety.zip` only if it is newer: its
  manifest has a higher `created_at`, or there is no intact `safety.zip`. A running restore keeps P2, where
  this always holds.
- **The cleanup without a marker** finds out to which restore `pending.zip` belongs. If `data/` or a
  `data.damaged-*` folder has a mark that is not lower than its `created_at`, that restore had passed: the
  cleanup installs it by the rule above. Otherwise it is the backup of a restore that never took place, and
  it is deleted as today. A `pending.zip` without an intact end record is deleted as today too: the app can
  restore nothing from it.
- **`restore-staging/` without a marker** is deleted only if it has no mark or no `home.db`. With a number,
  or with a `home.db` that is unclear, it is set aside.
- **If a header or manifest cannot be read,** that step fails, and nothing is deleted. As today, no backup
  or restore starts then; the next cleanup tries again.

The rule for `data.discard/` does not change. It runs after `pending.zip` was handled.

### 5. The mark never leaves the device in a backup

`VACUUM INTO` copies both header fields. Format v1 demands 0, and stays as it is. So **B3 sets both fields of
the working copy to 0 and reads them back, in normal and in safe mode**, before its other checks. The check
of the header bytes, which are read before the copy is opened, then ignores only these two fields.

Safe mode matters most: its reduced checks do not look at the header, so without the reset it would write a
backup that no version of the app accepts. Therefore this part has to be merged before anything writes a mark.

R4 (b) stays strict. So every staged copy has no mark, and only R12 can add one.

### 6. The cases, played through

`N` is what the user entered after the restore. "In the app" means that the next start opens it.

- **A – P1 to P3 undone.** Found: `restore.json`, `data/` (mark `X`), `data.previous/`. Kept: restored data
  and `N` in the app; old data aside and as `safety.zip`.
- **B – as A, but `restore-check.started` is gone.** The same as A. The files are not checked again, so a file
  the user deleted for good does no harm.
- **C – R11 undone as well.** Found: `restore.json`, `data/` (old), staging (mark `X`). Kept: as in A.
- **C with an unreadable marker.** `X` is unknown. Kept: old data in the app; restored data and `N` aside, **not
  in the app**.
- **D – P3 and the rename of P2 undone.** Found: `restore.json`, only `data/` (mark `X`), `pending.zip`. Kept:
  restored data and `N` in the app; old data as `safety.zip`. "Restored" is true.
- **E – R11 undone, the marker stays deleted.** Found: no marker, `data/` (old), staging (a number). Kept: old
  data in the app; the cleanup sets restored data and `N` aside, **not in the app**.
- **F – rename of P2 undone, the marker stays deleted.** Found: no marker, `data/` (mark `X`) and a `pending.zip`
  from before `X`. Kept: restored data and `N` in the app; the cleanup installs `pending.zip`.
- **Undone or rolled back, then used.** The restored data has no mark in any row. Kept: old data with the
  new entries in the app. The restored data was never used.
- **Only the marker of an undone restore comes back.** Found: only `data/`, not `X`. Kept: everything. An older
  `safety.zip` is not replaced, and the app does not say "restored".
- **Crash in the check.** Found: `data/` without a mark, `data.previous/`. Rolled back as today.
- **The app ends between two steps of a start.** The next start finds a row that goes the same way.

**Two restores in a row.** Restore 1 left a marker that comes back. Restore 2 passed, and `N` was added. The
power loss also undoes:

- **P1 of restore 2:** `data/` has a number, so it stays, also with `restore-rollback.json`. Its old data is set
  aside.
- **P2 of restore 2:** the end of the rollback leaves `pending.zip` alone, and the cleanup installs it.
- **R11 of restore 2:** the number in staging is not that of the marker. Kept: the data from before restore 2 in
  the app; `N` aside, **not in the app**.
- **Nothing else:** the old marker is deleted, everything else stays.
- **If the markers of both restores are back** under both names, the start refuses, as today. Nothing is touched,
  but the app does not open.

**The mark cannot be read.** Header unclear: the restored data is set aside, the old data opens. Read failed:
nothing is touched, and the user can try again.

### 7. Compatibility

- **Existing databases and backups** have 0 in both fields: "no mark". That is right for a database that was
  never restored, and format v1 already demands it of a backup. There are no golden backups to change.
- **No migration:** no table, column or row changes, so the rules for additive migrations are not touched.
- **Markers:** `restore.json` keeps its format and `marker_version`. `created_at` gets a second use.
- **App versions without this ADR:** none has been released, and nothing in the app starts a restore yet. On a
  marked database such a version would refuse to back up (`header`), or write the unusable safe-mode backup of
  section 5. After the first release, an update back to such a version is not possible in the stores.
- **`device_id` and ADR-0054** do not change. The mark is no identifier and is not in `device_local`.
- **Copies before migrating** in `snapshots/` and support data hold the raw header, so the time of the last
  restore. The app reads neither, and support data holds the whole database anyway.
- **Permanent:** the two fields, their value and meaning. No later code may use them for anything else.

Hard limits: no network, no cost, no dependency, no native code. The mark is a time and stays on the device.

## Alternatives

- **`fsync` of the folders after P3** – would prevent the cases instead of recognising them. It needs the
  native function of #156, whose PR is stuck, and device checks. It also leaves the start with no sign if a
  sync did not work. Worth adding later as a second line; the mark stays valid with it.
- **Let SQLite sync the folder** (a small database next to `data/` with `synchronous = EXTRA`, which syncs
  its folder) – no native code, but it rests on a side effect, and `backups/safety/` needs the same.
- **A row in `device_local`** – the usual place for device values, and never a problem in a backup. But a
  start could read it only through SQLite: on a copy, which needs free storage, or in place, which changes
  files. Both could load the schema of a staged file nobody has checked (ADR-0012 R3, R4).
- **A file next to `home.db`** – not durable with the entries: its name in the folder is not synced by a commit
  in the database.
- **A plain yes or no instead of the number** – cannot tell an old marker from the current one, and would trust
  a number in the header of an unchecked file.
- **A second mark for "undone" in the old data** – not needed once a start never goes forward without a mark.
- **Only set aside, never go forward** – loses nothing, but the user's entries are missing in the app after A to
  C, and v1 cannot open such a folder.

## Consequences

- In A, B, C, D and F the app opens the data the user worked with last.
- The repair gets simpler: it opens no restored database and runs no check.
- **It costs** a second restore if the app ends between R11's renames or right before the check. A start that goes
  forward keeps the old data as a folder besides `safety.zip`, which takes storage until the user deletes it.
- An undo at a start no longer leaves a folder behind each time, unlike the addendum on #396: staging without
  a mark is deleted.

### Remaining risks

1. **On the device, but not in the app:** E, C with an unreadable marker, and R11 of restore 2 undone next to a
   marker of restore 1. v1 cannot open a `data.damaged-*` folder. If the user goes on after E, there are two data
   sets with new entries. The notice about an interrupted restore must not say "nothing changed" then.
2. **The app does not open.** If changes are lost out of order, states can arise that the table refuses. Nothing is
   deleted, and "Erneut versuchen" does not help. In the model below that is 26 of the 64 combinations after one
   passed restore. None of them arises if the storage loses only the latest changes.
3. **The storage breaks its promise.** The mark needs `fsync` and `F_FULLFSYNC` to work as documented. If a synced
   header is lost while later entries survive, the start rolls back and deletes them.
4. **The folder itself is lost.** Nobody syncs the entry `restore-staging/` in the document directory. If a power loss
   takes it back completely, nothing is left that a start could recognise. Only `fsync` closes that.
5. **The old data:** `safety.zip` is not synced either. The cleanup can delete `data.discard/` after it saw an
   intact end record that was not on the storage yet. Unchanged since ADR-0012 §5 and ADR-0029.
6. **Clock set back** between a passed restore and a later one that ends before R9: its `pending.zip` looks older than
   the mark and can replace an older `safety.zip`. `data/` is complete then.
7. **Several power losses over three or more restores,** each undoing changes in any order, can still make the app
   take used data for unused. The model found it in 2 of 200,000 random runs.

### Checked and not checked

- **On real SQLite** (better-sqlite3, throwaway test, not in the repo): both fields change in one transaction and roll
  back together; the file shows the mark only after the checkpoint; later commits, a checkpoint and a copy of file
  and log as after a kill keep it; `VACUUM INTO` copies it; the reset clears it; numbers up to 8.64e15 survive.
- **Read in the installed expo-sqlite** (SQLite 3.53.3, `sqlite3.c`): `VACUUM` keeps both fields (l. 161811), a
  checkpoint syncs the log, writes the pages and then syncs the database file (l. 69795–69851), and
  `checkpoint_fullfsync` leads to `F_FULLFSYNC` where the platform has it (l. 44014).
- **A throwaway model of sections 3 and 4,** not the real code: every combination of undone changes after one and after
  two restores (passed, rolled back or taken back), with a readable and an unreadable marker, 166,684 states. No used
  data and no last backup was deleted. With the mark switched off, the same model reports losses. If only the latest
  changes of the last restore are lost, also twice and with the app ending in between, all 10,848 starts opened the
  same data as before.
- **Only derived:** everything about unclear headers and failed reads, and the clock.
- **Not checked:** anything on a device, such as the order in which iOS and Android lose changes, the time of the
  checkpoint, and `checkpoint_fullfsync` in the app's build.

### Tests for the implementation

- Every row of section 3 and every case of section 6 in `restore-recovery-crashes.test.ts`; its list `gaps` becomes
  empty. `losePower` takes a rename back only for the entry it moved, not for another one that has the name now.
- The mark before P1 and before the handover; each step of writing it fails, with the commit landed and not.
- Crash in the check, and at each step of the new part of R12: rollback or forward, never a loop.
- A staged backup with a number in its header, before R4 (b), next to an old marker: never opened as `data/`.
- B3 on a marked database in normal and in safe mode: the backup passes R1 to R6 and has no mark.
- On a device: the header after a restore, and `checkpoint_fullfsync` reads back as 1 (#115 or its successor).

**Revisit** when the module can sync folders (#156), or if support sees `data.damaged-*` folders after a power loss.
