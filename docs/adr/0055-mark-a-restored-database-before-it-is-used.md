# ADR-0055: Mark a restored database before the app uses it

- **Status:** Proposed
- **Date:** 2026-12-23
- **Scope:** heimro (restore R2 and R12, start repair, leftover cleanup), home-core (the mark, B3)
- **Decided by:** pending – written by planner (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends** (none of them is edited for it; marking them is a founder edit):
  - [ADR-0012](0012-backup-format-and-restore.md) §3 B3, §4 R2, R8 and R12, §5 (start-up table, leftover
    cleanup), §6 (one more file name, the old data after a passed restore), §9 (ways out) and its addendum
    on #396
  - [ADR-0029](0029-keep-old-data-when-the-safety-backup-is-missing.md) §1 and §3: P2 at a start, the
    cleanup of `data.discard/`, and its accepted residual risk, which is closed here
  - [ADR-0046](0046-native-file-checks-in-the-start-repair.md) §2 step 5 (the steps and the table
    of the repair) and step 6 (a repair hands over no connection any more)
  - [ADR-0025](0025-lazy-file-stat-in-the-start-cleanup.md) §4: the notice also looks at the log and the
    header in `restore-staging/`, without `FileStat`, and says "unchanged" only if neither shows entries.
    If one does and `restore-interrupted.noticed` is there, the notice comes once the folder is set aside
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
2. **The start and the cleanup delete no data folder with content and no ZIP in `backups/safety/` that can be
   restored.** They rename it. Only the user deletes it. For older manual backups see the addendum of
   [ADR-0054](0054-keep-a-backup-made-from-other-data.md).
3. **Only the running restore deletes, and only what it made itself in the same run** (with one confirmed
   exception, the earlier `safety.zip`). So no code has to guess what an entry it finds holds, which restore
   it belongs to, or which of two is newer.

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
   checkpoint by itself, and step 3 would then have nothing left to sync. The connection setup turns it on
   too, but goes on without it (ADR-0054, addendum of #438);
2. one transaction sets both fields; both are read back;
3. `wal_checkpoint(TRUNCATE)`, which must end as `truncated` (`checkpointWal`). The pragma stays on for the
   later checkpoints of the connection, which becomes the app's.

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
   - `data/` has a number: `data.previous/` aside. If that fails, `data/` still opens; the rules are in the second
     addendum of ADR-0012 on #430;
   - `data/` has none: `data/` aside, then `data.previous/` → `data/`;
   - no `data/`: `data.previous/` → `data/`.
3. **Still no `data/`, but `data.discard/`:** `data.discard/` → `data/`.
4. **What is left of `restore-staging/`, `data.failed/` and `data.discard/`:** aside. A `restore-staging/` whose header
   cannot be read goes aside before step 2 (addendum on #441, at the end).
5. Delete `restore-check.started`, then `restore-rollback.json` and `restore.json`. What happens if a marker cannot
   be deleted is in the first addendum of ADR-0012 on #430.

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
  set the user's data aside, and a lasting one does not lock them out. Except the header of `data/` next to
  `data.previous/`, unless `restore-staging/` has a number: this run touches nothing either, because `data/` can hold
  new entries (second addendum of ADR-0012 on #430).
- **The message:** "restored" if `data/` has the number of a readable `restore.json`; "undone" if the start
  set restored data without a number aside and data from before that restore is open (addendum on #500, at the
  end); else none.

### 4. The cleanup, and ZIPs that are kept

These steps run without a marker, as today:

- **`restore-staging/`** is always set aside. Only an empty one is deleted. R2 writes `home.db` first, so one
  without content is a restore that had just begun. The number and the log are not asked: they decide what opens,
  never what is deleted.
- **`data.discard/`** is always set aside, whatever `safety.zip` looks like. Without a `data/` folder it stays where
  it is, because step 3 of the start needs it.
- **`backups/safety/pending.zip.partial`** can be a finished backup whose rename in B8 was undone. If its end is
  intact or cannot be read, it is kept like `pending.zip`. Only one that is provably cut short is deleted, as today:
  the app can restore nothing from it.
- **`pending.zip`** is renamed to `backups/safety/kept-<now>.zip`, with the next free number if the name is
  taken. It is not opened, checked or compared.
- If one of the last two cannot be renamed or deleted, that is only reported: a backup still runs, and a restore
  ends in R8 before it changes anything.

**The running restore** knows what is its own: R2 creates `restore-staging/` and fails if the name is taken, and
**R8 refuses with `target-exists`, before it writes or deletes anything, if `pending.zip` or `pending.zip.partial` is
there.** Without the second name, B9's `deletePartialOutputs` could delete a backup this run did not write. It decides
by what the run did, not by a file at that name:

- P2 (a), the rollback and `takeBackMarker` touch `pending.zip` only if the run's marker says `safety: 'zip'`, and the
  undo before R9 only if this R8 wrote it. After `target-exists` both files stay.
- `takeBackMarker` deletes, after the marker, its `pending.zip` and now also its `restore-staging/`. Otherwise every
  retry would leave a folder as large as the backup.
- If the picked backup is `safety.zip` itself (#290), P2 renames the old `safety.zip` to a kept ZIP instead of deleting
  it. The run knows its source, so nothing is stored for it.

**These rules about the marker's `safety` are for the running restore only.** A start touches no ZIP at all once
section 3 is in place, and decides as before until then.

**Every delete, and why nothing is lost by it.** A power loss ends the process. So a run only sees names it gave
itself: it begins with a cleanup (R0) and creates its entries only where nothing sits. Names that a power loss
changed are met by a start or a cleanup.

| Who, when                       | Deletes                                         | Why nothing is lost                                                                                                                            |
| ------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Start                           | the markers, `restore-check.started`            | They hold no user data.                                                                                                                        |
| Cleanup                         | an empty `restore-staging/`                     | It holds nothing.                                                                                                                              |
| Cleanup                         | a `pending.zip.partial` that is cut short       | Nothing can be restored from it. R8 only read the folder it was made from, and no row of this table deletes that folder.                       |
| Cleanup                         | `*.partial` files in the document directory     | Only a file, never a folder. The one the app writes there is `restore.json.partial`, a marker that was never finished: no user data.           |
| Run, R6                         | files in its `restore-staging/` without a row   | Its own staging, never opened as the app's data. The picked backup, which is only read, still has them.                                        |
| Run, end before R9              | its `restore-staging/`, `pending.zip(.partial)` | `data/` keeps its rows and files (ADR-0046, addendum on #525). The app never opened the staging as its data. The picked backup is only read.   |
| Run, R12 not passed             | its `data.failed/` and `pending.zip`            | The run has just moved the old data back to `data/`. `data.failed/` was never handed to the app, so it has no entry of the user.               |
| Run, `data/` cannot be renamed  | its `restore-staging/` and `pending.zip`        | `lstat` and `realpath` show the old data in `data/`; nothing was moved.                                                                        |
| Run, P2, after the check passed | the `safety.zip` of an earlier restore          | The one exception: the user confirmed it before the start (ADR-0012 §6). Its data also stays as a folder, unless the user deleted that folder. |

It follows, once all steps of #406 are merged: **no code deletes a folder the app has ever used as its data.** The only folders with content that code
deletes are `restore-staging/` and `data.failed/`, both by the run that has just created them and before the app
got their connection. If a power loss later gives a used folder one of these names again, only a start or a cleanup
sees it, and both rename it. So the argument needs neither the number, nor `safety.zip`, nor the order in which the
storage loses changes. The other deletes of a backup (`backup-work/`, older manual backups) are not touched here;
for the latter, also for their `*.partial` files, see the addendum of ADR-0054 (#402).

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

- **Nothing is undone.** Restored data and `N` in the app; old data in `safety.zip` and, after the next cleanup, as a
  folder.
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
- **The safety backup is lost, with an older `safety.zip` next to it.** After a passed restore the power loss takes
  `pending.zip` back under every name, but not P1 and P3. `data.discard/` is then the only copy of the old data next to an
  intact `safety.zip` of other data. Until now the cleanup deleted it (ADR-0029 accepted that). Now it goes aside.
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
- **`device_id`** does not change, and the number is not in `device_local`. It identifies no device. The addendum of
  ADR-0054 only reads it, as the second part of the origin of a manual backup.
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
- **Write the number again at every normal start** that finds one, before the app takes entries. The repair would not
  have to open anything, and risk 2 would shrink to an entry that opens in the app. It was a serious option while the
  cleanup trusted the number for a delete. Now no delete depends on it. What is left is a small gain for a rare case,
  against a transaction and a full sync at every start of a restored database, with failures of their own. Can be added
  later without changing anything stored.
- **Let the cleanup delete the old data and the staging by a check.** Earlier versions of this ADR did: `data.discard/`
  if `safety.zip` ends intact and no other ZIP is there, `restore-staging/` if it has neither number nor log. Both checks
  look at signs, not at the data. An intact `safety.zip` can belong to an earlier restore (section 6, "The safety backup is
  lost"), and an entry can be younger than the ZIP. A real proof needs an identity in the folder and the ZIP that changes
  with each entry. It would save storage only.
- **Let the running restore delete the old data after P3.** It knows that its ZIP holds this data, but not that the ZIP has
  reached the storage. Possible once files can be synced (#156).
- **Undo at a start by deleting the restored data,** if it has no number – saves storage, but relies on that sign alone
  for a delete.
- **Check the photos of the marker when going forward** – the list is outdated as soon as the user deletes a photo, so
  the app could not tell loss from use.

## Consequences

- In A, B, C, D and F the app opens the data the user worked with last.
- The start gets simpler: five steps instead of a table with the content of the marker, and no check.
- More states open: both markers, or `data.failed/` alone next to `data/`, are no longer refused (case 2 of #407).
- **It costs** a second restore if the app ends between R11 and the number.
- The cleanup gets simpler: it reads no header, no log and no `safety.zip` to decide about a folder.
- **It costs storage, now after every restore:** the old data stays as a folder until the user deletes it, next to
  `safety.zip`, which holds the same. On a new phone, the usual case for a restore, that folder is almost empty. If the app
  ends or the power is lost during a restore, the staged data stays as well (from R2 on, as far as it was written), and the
  safety backup as a kept ZIP (from the end of R8 on). Several broken attempts add up.
- **The user has to be told and able to free it.** The message after a restore says that the older data is still on the
  device and where to delete it (#289). The backup screen lists and deletes the folders and ZIPs, so **#290 has to be in
  the first build for users that can start a restore (#289)**, as ADR-0048 §5 already asks.
- **Privacy:** folders set aside and kept ZIPs can hold entries the user has deleted for good, until the user deletes them
  too (ADR-0029 §4, ADR-0026). `data.damaged-*` is in the iOS device backup and makes it larger, a kept ZIP is not. A
  later "Delete all data" has to include `kept-*.zip`.

### Remaining risks

1. **On the device, but not in the app:** case E. The old data opens, and the user may go on with it. v1 cannot open the
   folder with `N`. The backup screen shows it with its date and size (#290), and support data includes it. The notice
   about an interrupted restore must not say "nothing changed" then. A manual backup with `N` in it
   stays, although both data sets have the same `device_id`: its marker has the number of the restore, and the old data
   does not (addendum of ADR-0054, #402). This holds for risk 2 as well.
2. **The same, if the app ends while R12 writes the number.** The checkpoint writes the page before it syncs it. If the app
   ends in between, the next start reads the number from memory and goes forward. If a power loss later takes the page out
   of `home.db` and also undoes the renames, the start finds no number and sets the restored data with `N` aside, with its
   log. Nothing is deleted. If the folder set aside has a log that is not empty, the message must not say that nothing
   changed. It says that newer entries may be in the older data on the backup screen, and that this version cannot open it.
   This ends with the next checkpoint, normally the one at that start: it copies the page again and syncs it fully (ADR-0054,
   addendum of #438).
3. **The storage breaks its promise.** The number needs `fsync` and `F_FULLFSYNC` to work as documented. SQLite falls back
   to `fsync` without an error if `F_FULLFSYNC` fails, so reading the pragma back only shows that it was asked for. The
   result is that of risk 2: the folder with `N` is set aside, also if number and log are both gone. The message can then
   wrongly say that nothing changed. Entries SQLite could not sync at all are lost, with or without a restore.
4. **The folder itself is lost.** Nobody syncs the entry `restore-staging/` in the document directory. If a power loss
   takes it back completely, nothing is left that a start could recognise, and `N` is gone. No code deletes it; only `fsync`
   closes that. The old data is still there.
5. **Photos:** restored files are not synced either. After a power loss some can be missing or cut short, although the
   app says "restored". The start does not check that. The picked backup, and the old data set aside, are not affected.
   This is so today after P3 as well.
6. **The user deletes the older folder too early.** `safety.zip` is not synced. If the user deletes the folder right after a
   restore and the power fails before the storage has the ZIP, the old data is lost. Until now the cleanup could do that
   by itself. #290 asks before the delete and says that it may be the only copy.
7. **The app does not open** if no data set is left to open, or if one of the refusals in section 3 stays. Nothing was
   deleted. The user can try again, share every finished ZIP including kept ones, share support data and contact support
   (ADR-0012 §9).
8. **P2 deletes the `safety.zip` of an earlier restore.** Shortest way to a loss: a first restore replaces data X, the user
   deletes the folder with X on the backup screen, a second restore passes. X is then on the device no more. That is what
   the user confirmed twice, for the folder and for the ZIP, and not an effect of a power loss.

9. **The notice in case E can be missing or come twice.** A power loss can also bring `restore-interrupted.noticed` back
   from an earlier restore. The start therefore speaks all the same once it has set aside a staging that may hold entries.
   It stays silent if the app ends between that rename and the notice, or if the start could not rename the folder and the
   cleanup before a backup or restore does it later. The user reads it twice if the app ends before
   the rename, or if the first rename fails and a later start succeeds. The file is empty, so it cannot say which folder it belongs to; an identity in it would be a new stored format.
   Nothing is deleted, and the backup screen lists the folder (#290).
10. **A native crash in the look for the notice.** It lists `restore-staging/` and reads at most 100 bytes of `home.db`
    through expo-file-system, before the crash guard of ADR-0025 §5, because a run the guard skips still owes the notice. A
    crash there, or a call that blocks the JavaScript thread, is counted by no guard and would come back at every start. A
    read that only never answers is waited for at most 2 s, and the notice then says that entries may be missing. The
    listing of the document directory before it has the same exposure already.

The cleanup is not in this list: by section 4 it deletes no data set and no ZIP in `backups/safety/` that can be restored,
after any number of restores and power losses. Since the addendum of ADR-0054 (#402) that holds for older manual backups
too. An earlier version of this ADR let it delete by a check, and its model found losses.

### Checked and not checked

- **On real SQLite** (better-sqlite3, throwaway test, not in the repo): both fields change in one transaction and roll
  back together; the file shows the number only after the checkpoint; later commits, a checkpoint and a copy of file
  and log as after a kill keep it; `VACUUM INTO` copies it; the reset clears it; numbers up to 8.64e15 survive. A check that
  only reads leaves the log empty. A file from before the number, with the log that has the number and an entry, reads as
  "no number" with a log that is not empty.
- **Read in the installed expo-sqlite** (SQLite 3.53.3, `sqlite3.c`): `VACUUM` keeps both fields (l. 161811); a checkpoint
  writes the pages and then syncs (l. 69822–69851), and does neither if nothing is left to copy (l. 69740); a commit can
  start a checkpoint (l. 189846); the silent fallback of risk 3 (l. 44012–44026).
- **Read in the app's code on `main`:** all places that delete a data folder or a ZIP of `backups/safety/`
  (`leftover-cleanup.ts`, `restore-swap.ts`, `restore-staging.ts`, `restore-preparation.ts`, `backup-service.ts`), that R2
  creates its folder only if the name is free, and that the database is the first entry R2 writes. The table in section 4
  is this list with the new rules.
- **No model of the rules as they are now.** A throwaway model of an earlier version ran with the former cleanup rules and is
  gone, so its figures are not repeated here. Section 4 rests on the argument from the rules, sections 3 and 6 on
  derivation. The tests below have to show both on the real code.
- **Only derived, too:** a header that cannot be read, the check in R2, the photos of risk 5 and the storage of risk 3.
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
- **The rule of section 4 as an invariant:** in every sequence of restores, ends of the app and power losses the tests
  play, each folder the app has used is still there, under some name. The fake device records every delete of a folder.
- After a passed restore, both renames in `backups/safety/` are undone, or `pending.zip` is gone under every name, next to
  `data.discard/` and an older intact `safety.zip`: the folder with the old data is still there afterwards.
  `pending.zip.partial` intact, unreadable and cut short.
- `restore-staging/` in the cleanup: empty, with a cut `home.db`, without a number and log, with a number. Only the empty one
  is deleted.
- A `pending.zip` and a `pending.zip.partial` the run did not write stay: with `safety: 'folder'`, and after `target-exists`,
  also through `deletePartialOutputs`.
- `takeBackMarker` leaves no `restore-staging/`; the app ends between its deletes.
- A restore from `safety.zip` itself: the old `safety.zip` is still there as a kept ZIP.
- An unreadable `data.damaged-*` folder stops no backup and no restore.
- B3 on a database with a number in normal and in safe mode: the backup passes R1 to R6 and has no number.
- On a device: the header after a restore (#133).

**Revisit** when the module can sync folders (#156), or if support sees `data.damaged-*` folders or kept ZIPs after a power
loss.

## Addendum 2026-12-24: a `restore-staging/` that cannot be read goes aside first (#441)

Section 3 lets "Erneut versuchen" count an unreadable header as "no number". The old data went to `data/` first and the
staging aside last. If that last rename failed without a marker, nothing asked for a repair any more, and the next
start opened the old data, although the staging can have a number and newer entries
([ADR-0056](0056-stay-closed-when-the-data-cannot-get-to-its-place.md), case 3d).

**The order.** If the header of `restore-staging/` cannot be read and there is other data to open, "Erneut versuchen" sets
the staging aside before every other rename. The rest of section 3 stays as it is.

- **The rename fails:** nothing else is moved. `data.previous/`, a missing `data/`, `data.failed/` or the marker keeps
  asking for the repair, so the app stays closed at every start. If the header can be read again, the number decides.
- **No other data:** nothing is touched (`no-data`), as before.
- **A header that can be read and has no number** keeps its place in step 4. That staging may stay where it is (addendum of
  ADR-0012 on #407), but only once `data/` is in place.

**The message.** If the app ends after that rename, the next start opens the old data and has no staging to speak of. So the
new name says it: **`data.damaged-<ms>-unread/`** means "set aside with an unreadable header, and the user was not told yet".

- A repair that opens other data and finds such a folder says that newer entries may be in the older data. Then, as its
  last step, it renames the folder to `data.damaged-<now>/`. If that fails, the next repair says it once more.
- The name and the rename are one step, so no end of the app can separate them. It also covers a rename that reports an
  error but landed, and a run that ended closed at a later step.
- If the restored data wins (a staging with a number, or `data/` with the number of the marker), nothing is said and the
  name stays.
- **The names cannot be read.** The repair lists the document directory to find such a folder. One entry that the native
  `list` cannot classify, or whose name is no UTF-8, hides all names, and that can last for good.
  - The automatic run touches nothing (`read-state`). It cannot know that there is no such folder: only "Erneut versuchen"
    makes one, but nothing else that is left shows it. A passing fault would lose the message for good, or show it without
    a reason.
  - "Erneut versuchen" goes on and says the same as if such a folder were there, unless the restored data wins. So a lasting
    fault costs one tap and does not keep the app closed. The order above stays, since no rename depends on the names. A
    folder set aside in the same run loses its suffix; one of an earlier run keeps it, and a later repair that can read
    the names says it once more.
- **Permanent:** the suffix and its meaning. Everything else treats the folder like `data.damaged-<ms>/`: only the user
  deletes it, support data packs it, and next to an empty `home.db` it counts as earlier data (ADR-0053). A list of these
  folders (#290) has to accept the name.

**Not chosen:** a separate file for "not told yet", which a power loss could keep or lose apart from the rename; telling it
for every `data.damaged-*` with a number or a log, since such folders stay for other reasons too; keeping the suffix for
good, since every later repair would tell it again.

**Limits:**

- **A power loss takes back only the setting aside.** `data/` and `restore-staging/` are there without a sign, and `data/`
  opens. That is like case E. The cleanup sets the staging aside, and the notice says that entries may be missing.
- **The app ends after the old data is in `data/` and before the message is shown.** Without a marker the next start is a
  normal one and says nothing, though the folder may keep its suffix for a later repair. That is accepted (addendum on
  #500). The same holds if a power loss keeps the last rename but takes back an earlier one.
- **The old data then cannot get to `data/`.** The staging is aside already, so it does not win any more, even if its header
  can be read later. Both data sets are whole, and the app says where the entries may be once it opens.
- **A suffix that is left over is told late.** A later restore succeeds, and a power loss brings `data.previous/` back
  without a marker. The repair then only sets that folder aside and keeps the restored data. It finds the old suffix and
  says that newer entries may be in the older data, but no longer that the restore was undone (addendum on #500).
- **Names that cannot be read cause the same message** after "Erneut versuchen", also if there never was such a folder.
  If a marker or `data.previous/` cannot be moved or deleted either, every start needs that tap and says it again.

Nothing is deleted in any of them. As in section 3, all this is derived from the code and tested on a fake device only.

## Addendum 2026-12-26: "undone" is said only over data from before the restore (#500)

Changes the message of section 3 and settles what the addendum on #441 left to #289. No step changes: the start opens,
renames and deletes the same as before. Nothing new is stored.

**The fault.** A first restore was rolled back, a second passed. A power loss brings only `data.failed/` of the first back.
The start kept the right data and set `data.failed/` aside, but said "undone". A left-over `-unread` folder, and names that
cannot be read, did the same.

**The rule.** The start first judges the data that opens:

1. It was `data.previous/` or `data.discard/`, or it has no number: earlier data, "undone".
2. It has a number, and a marker that is there has a later `created_at`: earlier data, "undone".
3. It has a number, and no marker is there or each has the same `created_at` or an earlier one: restored data,
   "entries aside" if entries may be in a folder that was set aside, else no message.
4. Its header cannot be read, or it has a number and a marker cannot be read (and rule 2 does not hold): unclear,
   "entries aside".

- A number alone is no proof: the data from before a restore can have the number of one before that. So the times decide.
- "Restored" keeps its rule and goes before all of them. A message comes only when it came before: if something of a restore
  went aside.
- **"Entries aside"** says that an earlier restore was interrupted and that newer entries may be in the older data. It says
  nothing about the data that is open. It is the notice `earlier-entries-aside`, which exists already.
- **`restore-rollback.json` is read for this,** only if its time decides the message. That changes ADR-0012 (§5 and the first
  addendum on #430: "never read"). It is the same file as `restore.json`, renamed. If it cannot be read or is of a later app
  version, the case is "unclear"; it still refuses nothing.

**Does a message outlive a restart? No.** The folder that was set aside is the lasting note, and the backup screen lists it
(#290, as for #488). A stored message could itself be lost or brought back by a power loss. The two cases that were open:

- **The app ends after `data/` went aside and before `data.previous/` is back.** The next start says "undone" and that newer
  entries may be in the older data. It needs no note for that: only a repair leaves `data.previous/` without `data/`,
  `restore-staging/` and `data.failed/`. It did not look at the log of the folder itself, so it does not say that nothing
  changed.
- **The app ends after the old data is back and before the message is shown.** Nothing is said. Without a marker the start is
  a normal one. That is accepted: it is a short moment, the data in the app is right, and the folder stays on the backup
  screen until the user deletes it.

**"Restored" names no number of missing files.** `missing_files` in `restore.json` counts what was missing when the backup
was made. The start checks no file, and after a power loss restored ones can be missing too (remaining risk 5). So the number
could be too low and would look like a complete check. The marker can also be unreadable. The app shows a missing file
where it is used.

**Limits:**

- **A clock that was set back** between two restores can make the times wrong: "undone" over restored data, or silence or
  "entries aside" where "undone" was right. What opens does not depend on it.
- **A power loss that takes `restore-staging/` away completely** (remaining risk 4) also leaves `data.previous/` alone. "Undone"
  is right then, but the older data the message points to does not exist.
- **Something else lies next to `data.previous/`** (added 2026-12-31, #525). The app ends after `data/` went aside, as in the first
  case above, but `data.failed/`, or a `restore-staging/` whose header was read and has no number, is still there. The next start
  says "undone". It says that newer entries may be in the older data only for what it sets aside itself (a log with content), or if
  it finds an `-unread` folder or cannot rule one out, not for the `data/` that went aside before. Those names are also what a restore leaves that ended
  between two renames, so they do not show that a `data/` went aside. Rare, and nothing is deleted: the backup screen lists the folder.
- **Unclear cases** get "entries aside" also if the folder has none: rather that than no word after an interrupted restore.

## Addendum 2026-12-26: the notice of the start cleanup asks the open data too (#524)

The same fault as in the addendum on #500, in the notice of ADR-0025 §4. Restored data is open, and a `restore-staging/` without
number and log cannot be moved. The repair has nothing to tell, and the cleanup of that start, or of a later one, said that
the state from before the restore is shown.

**The rule.** "Unchanged", and the text that says the same and that entries may be missing, are shown only if the open
data surely has no number. Otherwise the notice is the text of `earlier-entries-aside`, which says nothing about the open
data. That also holds if the header cannot be read or no usable connection is open.

- **No comparison.** Without a marker nothing says when the restore that left the folder began. Its own number, if it has one,
  would, but the neutral text is true then as well.
- **The number is read through the open connection,** as for a manual backup (ADR-0054), not from the file: closing the
  file would drop the locks of the connection.
- **Shown once per folder:** unlike the notice of the repair, it creates `restore-interrupted.noticed`.
- What is opened, renamed or deleted does not change, and nothing new is stored.

**Limit:** once data was restored, a later restore that ends before its marker is told by the neutral text too, although
the data is unchanged then. It says that entries may be in older data, not that the restore can be started again.

**Since 2026-12-31 this case has a text of its own** (`unclear`, #527) in place of that of `earlier-entries-aside`:

- That text says that data was set aside. The notice mostly comes before the cleanup, which can fail, so the folder may
  still be `restore-staging/`. The new text says only that Heimro cannot tell whether the backup was taken over, that the
  restore can be started again if its data is missing, and that newer entries may still be on the device.
- If the notice still waits when a new restore replaced the data, it becomes `earlier-entries-aside`. The advice to start
  again would be wrong then, and a restore begins only once `restore-staging/` is out of the way. In two cases the older data
  the notice speaks of does not exist: that folder was empty, and the cleanup deleted it, or the app never used it. Then it is
  `data.damaged-<ms>-unused/` and holds no entry that is not also in the picked backup. That is accepted: rather that than no
  word.
- When the notice comes and that it comes once per folder stay the same.
