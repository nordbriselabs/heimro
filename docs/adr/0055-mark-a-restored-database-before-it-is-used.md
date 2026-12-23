# ADR-0055: Mark a restored database before the app uses it

- **Status:** Proposed
- **Date:** 2026-12-23
- **Scope:** heimro (restore R2 and R12, start repair, leftover cleanup), home-core (the mark, B3)
- **Decided by:** pending – written by planner (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends** (none of them is edited for it; marking them is a founder edit):
  - [ADR-0012](0012-backup-format-and-restore.md) §3 B3, §4 R2 and R12, §5 (start-up table, leftover
    cleanup), §6 (one more file name), §9 (ways out) and its addendum on #396
  - [ADR-0029](0029-keep-old-data-when-the-safety-backup-is-missing.md) §1 and §3: P2 at a start
  - [ADR-0046](0046-native-file-checks-in-the-start-repair.md) §2 step 5 (the steps and the table
    of the repair) and step 6 (a repair hands over no connection any more)
- **Related:** #406, #364, #407, #289, #290; #156 and PR #159 (`fsync`);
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

After its check has passed and before P1, a restore writes its number into the header of the restored
database. A start reads it without SQLite and opens the data that has it. Three rules go with it:

1. **Restored data with a number wins; without one, the old data wins.**
2. **A start deletes no data and no backup.** What does not win is renamed.
3. **Only the running restore that wrote `pending.zip` may install or delete it.** Everyone else renames
   it. So no code has to guess which restore a ZIP belongs to, or which of two is newer.

### 1. The number

- **Value:** `created_at` of `restore.json` (ms UTC), split over two header fields: `application_id`
  holds `floor(created_at / 2^32)`, `user_version` the lower 32 bits as a signed number. Both 0 means
  "no number".
- **Meaning:** "The restore with this `created_at` passed its check." It is written once per restored
  database and never changed or removed on the device.
- **The SQL** is in home-core's connection setup (`src/database/connection.ts`), where text SQL is
  allowed: a pragma takes no bound parameter. Both parts are checked as integers first.

**When it is written.** A new last part of R12, on R12's connection, after the check of the files:

1. `PRAGMA checkpoint_fullfsync = ON`, read back as 1. It comes first, because the commit can start a
   checkpoint by itself, and step 3 would then have nothing left to sync;
2. one transaction sets both fields; both are read back;
3. `wal_checkpoint(TRUNCATE)`, which must end as `truncated` (`checkpointWal`), then the pragma `OFF`.

Only then P1 runs. Writes stay blocked until the app gets the connection after P3.

**If this fails,** no entry was added yet. The commit may have landed all the same, and closing the
connection can still bring it into the file. So the run closes the connection first, then reads the
header:

- no number, and `home.db-wal` is missing or empty: roll back, as after a failed check;
- anything else: the app asks for a restart, and the start decides;
- connection not shown closed: as today, only a restart goes on (ADR-0046 §5).

**If P1 fails after it,** the outcome is "restart needed" with the restored data as final. Until now the
next start rolled back.

### 2. Reading it

`readRestoreNumber(<folder>)` confirms `<folder>/home.db` with `lstat` and `realpath` as a regular file at
its own path (ADR-0015) and reads its first 100 bytes. It opens no database and changes nothing. A missing
or short file, another header and a number above 8.64e15 count as "no number".

**Staging never holds a foreign number.** R2 checks the first 100 bytes of `database.sqlite` with
`checkRestoreHeader` before it creates `home.db`. A backup with another value in the two fields ends as
`backup-corrupted`, as in R4 (b), and no file of it is written. R4 (b) stays as a second check. So only R12
can write a number, and a crafted backup cannot use an old marker to become the app's data.

### 3. The start

The repair runs when it runs today (ADR-0046 §1). If there is no marker, no `data.previous/` and no
`data.failed/` next to `data/`, it changes nothing. Otherwise it takes these steps in this order. "Aside"
means renamed to `data.damaged-<now>/`, with the next free number if the name is taken. Only the user
deletes such a folder.

1. **`restore-staging/` has a number:** `data/` aside, if it is there; then `restore-staging/` → `data/`.
2. **`data.previous/` is there:**
   - `data/` has a number: `data.previous/` aside;
   - `data/` has none: `data/` aside, then `data.previous/` → `data/`;
   - no `data/`: `data.previous/` → `data/`.
3. **Still no `data/`, but `data.discard/`:** `data.discard/` → `data/`.
4. **What is left of `restore-staging/`, `data.failed/` and `data.discard/`:** aside.
5. Delete `restore-check.started`, then `restore-rollback.json` and `restore.json`.

Then the database opens through the normal start. The rules behind it:

- **The name of the marker does not matter,** nor whether it can be read, nor whether both are there. The
  numbers decide. Every state between two steps leads the next start the same way.
- **A start checks no restored data any more.** A restore that has not passed is undone. That is needed,
  because the old data may hold entries that were added after an undo was itself undone. A crash in the
  check is still undone at the next start, since the number comes after the check.
- **`pending.zip` stays** for the cleanup (section 4). `safety.zip` is not touched.
- **Still refused, with nothing touched:** no data set to open, an entry of another type at one of the names,
  an unknown `marker_version`.
- **A header that cannot be read** (an error, not its content): the automatic run touches nothing and ends in
  `restore-recovery-failed`. "Erneut versuchen" then counts it as "no number". So a passing fault does not
  set the user's data aside, and a lasting one does not lock them out.
- **The message:** "restored" if `data/` has the number of a readable `restore.json`; "undone" if the start
  set restored data without a number aside; else none.

### 4. The cleanup, and ZIPs that are kept

These steps run without a marker, as today:

- **`restore-staging/`** is deleted only if it has no number and `home.db-wal` is missing or empty, or if it
  has no `home.db`. Otherwise, also if a read fails, it is set aside. The log matters because a number can be
  in it although a power loss took it out of `home.db` (risk 2).
- **`data.discard/`** is deleted only if `safety.zip` ends intact, as today, and there is no `pending.zip`, no
  `pending.zip.partial` and no kept ZIP. Otherwise it is set aside. This step now runs before the next two.
- **`backups/safety/pending.zip.partial`** can be a finished backup whose rename in B8 was undone. If its end is
  intact or cannot be read, it is kept like `pending.zip`. Only one that is provably cut short is deleted, as today:
  the app can restore nothing from it.
- **`pending.zip`** is renamed to `backups/safety/kept-<now>.zip`, with the next free number if the name is
  taken. It is not opened, checked or compared. If the rename fails, that is only reported: a backup still
  runs, and a restore ends in R8 (`target-exists`) before it changes anything, as today.

**The running restore** knows whose ZIP it is. It installs its `pending.zip` in P2 as today, and deletes it when
it ends before R9, rolls back, or takes the marker back. New is only the last: `takeBackMarker` deletes it after
the marker, instead of leaving it to the cleanup. So a kept ZIP appears only if the app or the device stopped in
between. "Its own" is decided by what the run did, not by a file at that name: P2 (a), the rollback and
`takeBackMarker` touch `pending.zip` only if the marker says `safety: 'zip'`, and the undo before R9 only if this R8
wrote it. After `target-exists` it stays.

**What the user does with a kept ZIP.** #290 lists it on the backup screen like the safety backup: with date and
size, to share, restore or delete. The date comes from its manifest, else from its name. One without an intact end
can only be deleted. The screens of ADR-0012 §9 offer to share it, too. Nothing in the app deletes it by itself,
and nothing waits for it. It is part of `backups/`, so it is in no iOS device backup (ADR-0039).

### 5. The number never leaves the device in a backup

`VACUUM INTO` copies both header fields. Format v1 demands 0, and stays as it is. So **B3 sets both fields of
the working copy to 0 and reads them back, in normal and in safe mode**, before its other checks. The check
of the header bytes, which are read before the copy is opened, then ignores only these two fields.

Safe mode matters most: its reduced checks do not look at the header, so without the reset it would write a
backup that no version of the app accepts. Therefore this part has to be merged before anything writes a number.

### 6. The cases, played through

`N` is what the user entered after the restore. "In the app" means that the next start opens it.

- **A – P1 to P3 undone.** `data/` has the number, so `data.previous/` goes aside. Restored data and `N` in the
  app; old data as a folder and as a kept ZIP or `safety.zip`.
- **B – as A, but `restore-check.started` is gone.** The same. No file is checked again, so a file the user deleted
  for good does no harm.
- **C – R11 undone as well.** Staging has the number and becomes `data/` again; the old data goes aside. As in A,
  also with an unreadable marker.
- **D – P3 and the rename of P2 undone.** `data/` has the number and stays. `pending.zip` becomes a kept ZIP. An
  older `safety.zip` stays as well.
- **E – R11 undone, the marker stays deleted.** `data/` holds the old data, and nothing calls for a repair. Old data
  in the app; the cleanup sets restored data and `N` aside, **not in the app**.
- **F – rename of P2 undone, the marker stays deleted.** Restored data and `N` in the app; `pending.zip` becomes a
  kept ZIP.
- **Undone or rolled back, then used, and the undo is undone.** The restored data has no number. Old data with the new
  entries in the app; restored data aside.
- **Two restores in a row,** the marker of the first comes back, the second passed: the numbers decide, not the marker.
  If P1, P2 or R11 of the second are undone too, `N` is in the app as in A, C and D. If both markers are back, that
  changes nothing.
- **The number cannot be read,** see section 3. Nothing is deleted in any case.

### 7. Compatibility

- **Existing databases and backups** have 0 in both fields: "no number". That is right for a database that was
  never restored, and format v1 already demands it of a backup. No golden backup changes.
- **No migration:** no table, column or row changes, so the rules for additive migrations are not touched.
- **Markers:** `restore.json` keeps its format and `marker_version`.
- **App versions without this ADR:** none has been released, and nothing in the app starts a restore yet. On a
  database with a number such a version would refuse to back up (`header`), or write the unusable safe-mode backup
  of section 5. It ignores a kept ZIP.
- **`device_id` and ADR-0054** do not change. The number is no identifier and is not in `device_local`.
- **Copies before migrating** in `snapshots/` and support data hold the raw header, so the time of the last
  restore. The app reads neither, and support data holds the whole database anyway.
- **Permanent:** the two fields, their value and meaning, and the name `backups/safety/kept-<ms>.zip`. No later code
  may use the fields for anything else.

Hard limits: no network, no cost, no dependency, no native code. The number is a time and stays on the device.

## Alternatives

- **`fsync` of the folders after P3** – would prevent the cases instead of recognising them. It needs the
  native function of #156, whose PR is stuck, and device checks. Worth adding later as a second line.
- **Let SQLite sync the folder** (a small database next to `data/` with `synchronous = EXTRA`, which syncs
  its folder) – no native code, but it rests on a side effect, and `backups/safety/` needs the same.
- **A row in `device_local`** – the usual place for device values, and never a problem in a backup. But a
  start could read it only through SQLite: on a copy, which needs free storage, or in place, which changes
  files.
- **A file next to `home.db`** – not durable with the entries: its name in the folder is not synced by a commit
  in the database.
- **Compare the ages of `pending.zip` and `safety.zip`,** and find the restore a ZIP belongs to by the numbers on the
  device. The first version of this ADR did that. It needs rules for a clock that was set back, a ZIP cut short, a
  forged number and a folder that cannot be read, and each of them could delete the last backup.
- **Write the number again at a start that goes forward,** before the app takes entries. It would close risk 2 further,
  but the repair would have to open the restored database, with its own failures. Risk 2 loses no data without it.
- **Undo at a start by deleting the restored data,** if it has no number – saves storage, but relies on that sign alone
  for a delete. In a model, such a delete hit used data after several power losses.
- **Check the photos of the marker when going forward** – the list is outdated as soon as the user deletes a photo, so
  the app could not tell loss from use.

## Consequences

- In A, B, C, D and F the app opens the data the user worked with last.
- The start gets simpler: five steps instead of a table with the content of the marker, and no check.
- More states open: both markers, or `data.failed/` alone next to `data/`, are no longer refused (case 2 of #407).
- **It costs** a second restore if the app ends between R11 and the number.
- **It costs storage:** if the app ends or the power is lost, a full data set can stay as a folder and the safety backup as
  a kept ZIP. The ZIP can stay from the end of R8 on. The folder can stay from R9 on, and already from R4 to R7 if the
  staged database has a log that is not empty. While a kept ZIP is there, the old data of every later restore also stays
  as a folder. The user frees it on the backup screen, so **#290 has to be in the first build for users that can start a restore (#289)**, as ADR-0048 §5
  already asks.
- **Privacy:** folders set aside and kept ZIPs can hold entries the user has deleted for good, until the user deletes them
  too (ADR-0029 §4, ADR-0026). `data.damaged-*` is in the iOS device backup, a kept ZIP is not. A later "Delete all data"
  has to include `kept-*.zip`.

### Remaining risks

1. **On the device, but not in the app:** case E. The old data opens, and the user may go on with it. v1 cannot open the
   folder with `N`. The backup screen shows it with its date and size (#290), and support data includes it. The notice
   about an interrupted restore must not say "nothing changed" then. A manual backup with `N` in it does not help for
   long: both data sets have the same `device_id`, so the next manual backup, made from the old data, replaces it
   (ADR-0054). #402 is to protect it. This holds for risk 2 as well.
2. **The same, if the app ends while R12 writes the number.** The checkpoint writes the page before it syncs it. If the app
   ends in between, the next start reads the number from memory and goes forward. If a power loss later takes the page out
   of `home.db` and also undoes the renames, the start finds no number and sets the restored data with `N` aside, with its
   log. Nothing is deleted. If the folder set aside has a log that is not empty, the message must not say that nothing
   changed. It says that newer entries may be in the older data on the backup screen, and that this version cannot open it.
3. **The storage breaks its promise.** The number needs `fsync` and `F_FULLFSYNC` to work as documented. SQLite falls back
   to `fsync` without an error if `F_FULLFSYNC` fails, so reading the pragma back only shows that it was asked for. The
   result is mostly that of risk 2. **In case E it can be a loss:** later checkpoints run without `F_FULLFSYNC` and empty the
   log. If an iOS device then loses the page with the number, `restore-staging/` has neither number nor log, and the cleanup
   deletes it with `N`. That needs writes that reach the storage out of order twice, in `home.db` and in the folder.
4. **The folder itself is lost.** Nobody syncs the entry `restore-staging/` in the document directory. If a power loss
   takes it back completely, nothing is left that a start could recognise. Only `fsync` closes that.
5. **Photos:** restored files are not synced either. After a power loss some can be missing or cut short, although the
   app says "restored". The start does not check that. The picked backup, and the old data set aside, are not affected.
   This is so today after P3 as well.
6. **The old data:** `safety.zip` is not synced. The cleanup can delete `data.discard/` after it saw an intact end that
   was not on the storage yet. Unchanged since ADR-0012 §5 and ADR-0029.
7. **The app does not open** if no data set is left to open, or if one of the refusals in section 3 stays. Nothing was
   deleted. The user can try again, share every finished ZIP including kept ones, share support data and contact support
   (ADR-0012 §9).
8. **Several power losses over several restores,** each undoing changes in any order, can still make the cleanup delete the
   last copy of a data set. The model found it in 24 of 1,000,000 random runs.

### Checked and not checked

- **On real SQLite** (better-sqlite3, throwaway test, not in the repo): both fields change in one transaction and roll
  back together; the file shows the number only after the checkpoint; later commits, a checkpoint and a copy of file
  and log as after a kill keep it; `VACUUM INTO` copies it; the reset clears it; numbers up to 8.64e15 survive. A check that
  only reads leaves the log empty. A file from before the number, with the log that has the number and an entry, reads as
  "no number" with a log that is not empty.
- **Read in the installed expo-sqlite** (SQLite 3.53.3, `sqlite3.c`): `VACUUM` keeps both fields (l. 161811); a checkpoint
  writes the pages and then syncs (l. 69822–69851), and does neither if nothing is left to copy (l. 69740); a commit can
  start a checkpoint (l. 189846); the silent fallback of risk 3 (l. 44012–44026).
- **A throwaway model of sections 3 and 4,** not the real code. It has numbers that are not synced yet, a clock that is set
  back, ZIPs cut short, a rename in B8 that is undone, and an app that ends at any step.
  - Every combination of undone changes after one and after two restores (passed, rolled back or taken back), 894,752
    states: no used data and no last backup that can be restored was deleted, and no start was refused. In 6,504 states the
    last entries were set aside instead of open in the app.
  - 1,000,000 random runs with several restores and power losses: the 24 of risk 8, and 1,711 that ended in a refused start.
  - If only the latest changes are lost, all 35,504 starts opened the same data as before.
  - With one rule switched off (the number, the kept ZIP, the partial ZIP, the look at the log), the same model reports
    losses.
- **Only derived:** a header that cannot be read, the check in R2, the photos of risk 5 and the storage of risk 3.
- **Not checked:** anything on a device, such as the order in which iOS and Android lose changes, the time of the
  checkpoint, and `checkpoint_fullfsync` in the app's build.

### Tests for the implementation

- Every step of section 3 and every case of section 6 in `restore-recovery-crashes.test.ts`, with either marker, both and
  none, readable or not; its list `gaps` becomes empty. The app ends between all steps.
- `losePower` takes a rename back only for the entry it moved, not for another one that has the name now. It can also take
  a number out of `home.db` that was not synced, cut `pending.zip` short, and undo the rename of B8.
- The number before P1 and before the handover; the pragma before the transaction; each step of writing it fails, with the
  commit landed and not.
- The sequence of risk 2: the app ends in the checkpoint, forward, new entry, power loss. The entry is still there.
- A backup with a value in the two fields: R2 refuses it before `home.db` exists, also if its first bytes come in several
  parts. Next to an old marker it never becomes `data/`.
- `pending.zip` found by a start and by a cleanup: intact, cut short, unreadable, older or newer than `safety.zip`, with the
  clock set back. It is kept, `safety.zip` is unchanged, and a backup and a restore run after it.
- After a passed restore, both renames in `backups/safety/` are undone, next to `data.discard/` and an older `safety.zip`: the
  old data is still there afterwards. `pending.zip.partial` intact, unreadable and cut short.
- A `pending.zip` the run did not write stays: with `safety: 'folder'`, and after `target-exists`.
- An unreadable `data.damaged-*` folder stops no backup and no restore.
- B3 on a database with a number in normal and in safe mode: the backup passes R1 to R6 and has no number.
- On a device: the header after a restore (#115 or its successor).

**Revisit** when the module can sync folders (#156), or if support sees `data.damaged-*` folders or kept ZIPs after a power
loss.
