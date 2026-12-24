# ADR-0054: Keep a manual backup that was made from other data

- **Status:** Proposed
- **Date:** 2026-12-23
- **Scope:** heimro (manual backup steps, manual-backup folders)
- **Decided by:** pending – written by implementer (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends** (none of them is edited for it; marking them is a founder edit):
  - [ADR-0012](0012-backup-format-and-restore.md) §3 B8, §6 and §12 (one more marker)
  - [ADR-0034](0034-safe-mode-backup-keeps-the-last-normal-mode-backup.md) §2: B8 also keeps the
    backups of section 2; an unfinished `<ms>/` may also hold the marker of section 1
  - [ADR-0048](0048-keep-a-backup-that-holds-missing-files.md) §1 to §3: a second reason for
    `keep.mark`, so a complete backup protects too
  - With the addendum of #402: ADR-0012 §4 R8 and §5 (leftover cleanup), ADR-0034 §1 to §5 (which folders go, a folder
    that cannot be listed, `*.partial` files, "at most two intact"), ADR-0048 §2 (`*.partial`) and §3 (failures), and
    [ADR-0020](0020-archive-failed-for-read-back-b8.md) §1 to §3 (one more warning, a final name without a read-back)
- **Related:** #400, #402, #290, #314, #156,
  [ADR-0055](0055-mark-a-restored-database-before-it-is-used.md) (the number of a restore),
  [ADR-0053](0053-an-empty-database-next-to-earlier-data-is-no-first-start.md) (its remaining gap
  "only `backups/` is left")

## Context

A manual backup deletes the earlier ones once it is verified. If the app started empty although there
was earlier data, the next backup deletes what may be the last copy of it. That also happens after the
user entered something, so "the database is empty" is not the right question. The question is whether
the earlier backup was made from the current database.

- A new database gets a new `device_id` in `device_local` at its first start. A restore keeps the
  `device_id` of the device (ADR-0012 R7). So it names the database on this device across restarts,
  updates and restores. One exception: if the rows of `device_local` cannot be read during a restore,
  or the restored database does not take them, R7 inserts none, and a new `device_id` is created.
- The ZIP holds `device_id` only inside its database. The manifest may hold no device identifier
  (ADR-0012 §1), and opening the database of each old backup would be slow and could fail.

## Decision

**1. Each manual backup marks its origin.** Right after `<ms>/` is created, and after
`normal-mode.mark` in normal mode, the app writes the empty regular file
`backups/manual/<ms>/origin-<device_id>.mark`. The name is the whole signal, so a power loss cannot
leave half a value. Safe mode writes it too. If the ID cannot be read or the file cannot be written,
the backup goes on without it. The marker is never part of the ZIP and never shared.

**2. A backup whose origin is not confirmed is protected like in ADR-0048.** Before the rename of
every manual backup, complete or not, each earlier folder that may hold a finished backup gets a
`keep.mark`, unless it has the marker of the current `device_id` as a regular file. "May hold a
finished backup" means: an intact ZIP, a ZIP whose end cannot be read, or an unjudged folder with a
`*.zip`. So these stay as well:

- a backup without an origin marker, such as one of an older app version;
- a backup whose marker cannot be checked;
- every backup, if the current `device_id` is unknown.

A ZIP cut short and an unfinished folder are handled as before; the app cannot restore them. Order,
failures and crashes are those of ADR-0048 §3: if a folder cannot be judged or protected, the backup
fails before the rename and nothing is deleted. This now holds for a complete backup too, which before
ended with a warning. The safety backup of a restore (R8) replaces no manual backup and does not check
origins.

**3. The result names these backups.** `CreatedBackup.otherDataBackups` holds how many stay for this
reason, the date of the newest and its ZIP to share. The screen does not show it yet: until then the
user sees the normal message of a finished backup, the general sentence that a backup with data
missing on the device is not replaced, and, if a backup fails, every intact one to share. The message
for "could not protect" no longer claims that photos are missing.

## Alternatives

- **Compare whether the database is empty or new** – fails as soon as the user entered one room.
- **An optional field in the manifest** – ADR-0012 §1 rules out a device identifier there, and the
  manifest travels with every shared ZIP.
- **Ask before deleting** – needs texts and a decision the user can get wrong; keeping needs none.
- **Treat a backup without a marker as before** – the last good backup of today's users has none.

## Consequences

- An app that started empty no longer deletes the last good backup, whatever led to it: an empty
  `home.db`, a missing `data/` or an empty `data/`.
- **Storage:** each kept backup is a full copy and can be deleted in the app only with #290, which
  must ship before the first build for users (ADR-0048 §5). It grows once per lost database, once for
  the backups without a marker, once per restore that could not carry over `device_local`, and with
  each backup only while the `device_id` cannot be read or the origin marker cannot be written.
- After the kept backup is restored it stays, since the restored data keeps the new `device_id`.
- After a restore that could not carry over `device_local`, the database has a new `device_id`. The backups
  made before it then count as made from other data and stay. That is the safe direction.
- **Not covered** (decided in the addendum below): a restore normally replaces the data but not the `device_id`. Backups made before
  it still count as the same origin and are replaced; `safety.zip` holds that data (ADR-0034 §2).
  `safety.zip` itself is still replaced by the next restore.
- An empty `data/` next to earlier data no longer starts as a first start (ADR-0053 point 1a). If only
  `backups/` is left, the app still starts empty, and this ADR keeps the backups.
- **Residual risk:** as in ADR-0048 §3, nothing guarantees that a `keep.mark` survives a power loss
  right after the rename. Decided in the addendum below: the cleanup then no longer relies on it.
- **Compatibility:** ZIP, manifest and schema do not change. An app version without this ADR ignores
  the origin marker. The name `origin-<device_id>.mark` and its meaning are permanent.

## Addendum 2026-12-24: restores, power loss and backups that cannot be protected (#402)

Where this addendum and the text above differ, the addendum holds. It is implemented in later PRs. "May be
restorable" means here: a ZIP whose end record is intact, or whose end or type cannot be read. "Provably cut
short" means: the end was read, and it is not intact. The app can restore nothing from such a file.

### Why

Without `fsync`, a power loss can undo each rename, delete and new file on its own, in any order. Read in the code
on `main`:

- **Origin:** a restore keeps the `device_id` (R7), so the next manual backup replaces the backups of the data
  before it. After case E of ADR-0055 it is the other way round: the old data opens again, and its next backup
  replaces the one that holds the newer entries.
- **Cleanup:** `cleanManualBackups` keeps the newest intact backup of each kind and what has a `keep.mark`. If the
  mark is lost, the next start deletes that backup. It knows neither the origin nor the missing files.
- **`*.partial`:** the cleanup deletes each one in a kept folder, and every folder that holds nothing else. If B8's
  rename is undone but its delete of the older backup is not, that file is the only backup left.
- **Failure:** `planProtection` and `writeKeepMarks` throw if one folder cannot be judged or marked. The backup then
  ends as `archive-failed`, every time.

### Decision

**1. The origin is the `device_id` and the number of the last passed restore.** ADR-0055 §1 already writes that number
into the header of the restored database. It changes with each restore, and it is synced before the app gets the data.
So no new ID is stored. The marker of section 1 is named:

- `origin-<device_id>.mark` if the database has no number, as today;
- `origin-<device_id>-<number>.mark` otherwise, with the number in decimal.

The number alone is not enough: every database that was never restored has none. Both parts are read under the data
lock, on the connection the backup reads. If one cannot be read, or the two header fields hold a value that no restore
writes, the origin is unknown, and every earlier backup stays (section 2). A new read-only function of home-core returns
the number; it tells "both fields 0" from "not valid". The number goes neither into the ZIP nor into the
manifest, and B3 still clears it in the working copy (ADR-0055 §5).

So a backup counts as made from the current database only if the same `device_id` **and** number are in its marker. The
number belongs to the data and moves with its folder. That also covers data that was set aside:

- **After a restore,** the backups of the data before it have no number or another one. They stay.
- **Case E:** the backup with the newer entries has the number, the old data has none or an earlier one. It stays.
- **Two restores, one of them undone:** each data set has its own number, whichever opens.
- **A restore that did not pass** has no number, but the app never handed out its data, so no backup was made from it.
- **An empty start** gets a new `device_id`, as before.

So no `keep.mark` is written when a start or the cleanup sets data aside. Such a mark could be lost, and every
place that sets data aside would have to remember it.

**2. The cleanup deletes no manual backup that may be restorable,** whatever its markers say. Unjudged
folders and those with a `keep.mark` stay as before. It still deletes, each kind on its own as in ADR-0034 §3:

- a folder without anything that may be restorable, such as an interrupted attempt;
- a folder whose ZIPs are all provably cut short, if an intact backup of its kind is newer.

It needs no origin for that, so a lost `keep.mark` or origin marker cannot cost a backup. An older backup that B8 could
not delete any more stays until the next manual backup, which decides anew with point 3. The backup screen's delete uses
the same kept sets for its leftovers (`leftoversOf`), so it does not delete a backup it did not show either.

**3. B8 deletes only what this run has confirmed as replaceable.** Until now it deletes everything but the folders that
are named as protected. The plan before the rename now names the folders that may go. One that may be
restorable is on the list only if all of this was read in this run:

- its marker of the current origin is a regular file;
- it has no `keep.mark`, and that was checked;
- it holds none of the files missing now (ADR-0048 §1);
- in safe mode, it surely has no `normal-mode.mark`. So safe mode keeps every backup from normal mode, not only the
  newest. Safe mode writes none, so they do not grow in number, and the next backup in normal mode replaces them.

Folders with nothing that may be restorable are handled as before. The question in safe mode before the backup follows
the same rule for `normal-mode.mark` and `keep.mark`. It does not know the origin yet, so it can name a backup that then stays.

The second judgement after the rename can only take folders off the list. Order and conditions stay: plan, write each
`keep.mark`, rename, read the end of the new ZIP, then delete.

**4. An earlier backup that cannot be judged or protected no longer fails the new one.** This changes ADR-0048 §3 and
the last rule of section 2. The folder is not on the list of point 3, so it stays. The others are handled as usual, so one
broken folder does not make the storage grow with each backup. The backup ends `done` with a warning, and the result
names the folder. This covers a `<ms>` entry that cannot be checked, a folder that cannot be listed, a `keep.mark` that
cannot be checked, written or confirmed, and full storage while writing one. If `backups/manual/` itself cannot be
listed, nothing is deleted.

A folder that cannot be listed no longer stops the judgement of the others (ADR-0034 §1). It is skipped and reported, like a
`<ms>` entry that cannot be checked. That only makes the cleanup keep more.

**The same for a restore:** R8 and the folder fallback still try to write each `keep.mark`, but a failure is only reported and
no longer stops the restore. Neither deletes a manual backup. After a passed restore the origin differs, and after one that did
not pass the next backup plans anew.

**No marker "earlier backups are not protected"** is written into the new folder. It would need a sync to be worth
anything: a power loss could take it and leave the rename. Points 2 and 3 need no such sign. The cleanup deletes no
such backup in any case, and each B8 decides from what it reads itself.

**5. A finished `*.zip.partial` gets its final name.** Before the judgement, the cleanup looks at every regular
`*.partial` file directly in every `<ms>` folder:

- provably cut short: deleted, as today;
- else, if the name ends in `.zip.partial` and the name without `.partial` is free: renamed to it;
- else, or if the rename fails: it stays and is reported.

A folder with a `*.partial` that is not provably cut short counts as one that may be restorable: neither the cleanup nor
B8 nor the leftovers of the user's delete touch it. A link or a folder under such a name is handled as today.

The rename has no second step a power loss could separate from it. If it is undone, the next cleanup does it again. The file
can also come from an app that ended during B8's read-back, so **a final name no longer proves that the read-back
ran.** A restore checks a backup in full anyway (R1 to R6). It pushes no other backup out: point 2 deletes none, point 3
deletes only next to a new, verified one, and safe mode keeps all from normal mode.

Only B9 deletes a `*.partial` without looking at it: the one its own run wrote, after a failure or a cancel before the rename.

### Every delete, and why nothing is lost

"The run" is one backup, start to end. A power loss ends it, so names that a power loss changed are met by the
next cleanup or the next plan, never by the same run.

1. **Cleanup, a `*.partial` or ZIP that is provably cut short.** Nothing can be restored from it, whichever change was
   undone. The proof is the file's own end, not a marker or a name.
2. **Cleanup, a folder without anything that may be restorable.** Judged after point 5, by what is in it. If the storage
   brings a deleted ZIP back without its markers, its origin is unknown and it stays.
3. **B8, a backup on the list.** It was made from the database that is open now: same `device_id`, same number. That
   database is a later state of the same data in `data/`, and B4 found every file of the old backup that it still
   refers to. So this delete never takes the last copy of data the app still has, even if the new ZIP
   is lost afterwards. What only the old backup had is what the user has changed or deleted since (risk 1). As before, a
   file that is there but damaged counts as present (ADR-0048, "Not covered").
4. **B9, the `*.partial` and the folder of its own run.** The run ends before the rename, so it deleted no older backup,
   and `data/` was only read.
5. **The user's delete.** The chosen backup, after the confirmation, and leftovers as in 1 and 2.

**The orders of a power loss around B8,** where each line can also happen together with the others:

- **The rename is undone.** The new backup is a `*.zip.partial` with an intact end: point 5 names it again. This holds also if
  the delete of the older backup stayed.
- **A `keep.mark` is lost.** The cleanup keeps the backup all the same. The next plan finds the other origin, or the file
  that is still missing, and marks it again.
- **The origin marker of either backup is lost.** Its origin is unknown: it stays and gets a `keep.mark`.
- **`normal-mode.mark` is lost.** A later safe-mode backup may then replace that backup, but only with the same origin and no
  missing file. Risk 2.
- **The delete is undone,** in full or in part. The backup is back, or a folder with only markers is. The first is judged
  by the next plan, the second is deleted.
- **The new ZIP is cut short or gone, and the delete stayed.** Then there is no earlier manual backup, but the data is
  in `data/` (3 above). Risk 1.

### Storage

- **Per restore:** every manual backup from before it stays until the user deletes it, normally one full copy, two after safe
  mode. It comes on top of `safety.zip` and the folder with the old data (ADR-0055), so the old data can be on the device three
  times.
- **Per interrupted backup** that had its ZIP finished: one full copy, until the next backup succeeds. With little free
  storage that backup can now fail as `insufficient-storage`, where the cleanup freed the space before. The finished copy can
  be shared, and the user can delete it.
- **Per lost origin marker or lost database:** one copy, as in "Consequences".
- **Permanent failures:** one folder that cannot be judged or marked costs its own size, once. If the origin cannot be read or
  `backups/manual/` cannot be listed, each backup adds a copy until storage is full. A new backup then fails, and nothing is
  deleted.

All of this can be freed only on the backup screen, so **#290 has to be in the first build for users**, as before. It has
to list more than one backup of a kind.

### Remaining risks

1. **A power loss right after B8 can leave no manual backup,** if the storage has the delete but not the new ZIP. The data is
   in `data/`, so it takes a second fault to lose it. An entry the user deleted or changed since the old backup is then
   in no manual backup any more. Only syncing the ZIP and its folder before the delete closes this (#156).
2. **Safe mode without `normal-mode.mark`:** if a power loss took only that file, a safe-mode backup can replace the last one
   this app version can restore. The data itself is in `data/` and in the new backup.
3. **The number is lost from `home.db`** (ADR-0055, remaining risks 2 and 3). If the restored data stays open without it, a
   backup from before the restore looks like one of the current data, and the next backup replaces it. That data is then only
   in `safety.zip` and in the folder set aside, unless the user deleted them. The backups made since the restore stay.
4. **A lost `keep.mark` for a missing file:** if the user deletes the entry of that file before the next backup, the
   file is no longer missing, and the backup that holds it is replaced. With the mark it would have stayed.
5. **A ZIP renamed by point 5 may never have been read back.** The screen offers it like the others. If it is damaged, a restore
   refuses it before it changes anything.
6. **A folder that cannot be listed or checked is not on the backup screen.** The user is told that it exists, but cannot delete
   it in the app (ADR-0034 §4).
7. **Two restores with the same `created_at`,** to the millisecond, with the clock set back in between, would have the same
   origin. Accepted.

### Compatibility

- **Stored:** one more form of the marker's name, permanent with its meaning. No new file, no change to database, schema, ZIP or
  manifest. The number keeps the one meaning of ADR-0055 §1 and is only read here.
- **Backups already on a device** keep `origin-<device_id>.mark`. It goes on to mean "from this database, before any restore". One
  that an app without this addendum made after a restore has that name too, and stays once.
- **An app version without this addendum** looks for its own name only, so it keeps every backup with a number in its
  marker. Its B9 knows the new name as a marker (`isOriginMarkerFile`). No version has been released.
- **ADR-0034 §5** binds later versions to keep more, never less. This does. The golden layouts whose expected result changes
  do so only from "deleted" to "kept", or, for a finished `*.partial`, to the final name. The sequence there (restore of the
  marked backup in safe mode, then a normal backup) changes too: the unmarked backup stays (#288).
- **ADR-0055:** its rule 2, the end of its "Remaining risks" and its notes on ADR-0054 are worded for the ZIPs in
  `backups/safety/` only, corrected there with this addendum. Older manual backups follow this ADR.

Hard limits: no network, no cost, no dependency, no native code. The number is a time, and it stays on the device.

### Alternatives

- **A new random ID for each restore in `device_local`** – a second value with the same meaning as the number. It would need its own
  rule for a failed write and for a restore that is undone.
- **`keep.mark` for all backups when a restore passes or data is set aside** – a mark that is not synced, at each of these places.
  Point 1 needs no write.
- **The cleanup compares the origin with that of the newest backup** (as the issue proposes) – it would still delete a backup kept
  for a missing file, and it trusts that the newest one is there. Deleting nothing restorable needs neither.
- **The marker "earlier backups are not protected",** or deleting nothing at all after one failure – see point 4.
- **Keep the finished `*.partial` under its name** – safe, but the user could neither see, share nor restore it.
- **A finished `*.partial` also gets a `keep.mark`** – a full copy for good each time the system ends the app during the read-back.
- **Delete older backups only at a later start** – always costs a second copy, and a start does not prove that the new ZIP has
  reached the storage. **Revisit** all of this once files and folders can be synced (#156).

### Checked and not checked

- **Read in the code on `main`:** `leftover-cleanup.ts`, `manual-backup-folders.ts`, `manual-backup-protection.ts`,
  `previous-backup-deletion.ts`, `backup-service.ts`, `shown-backup-deletion.ts`, `safety-backup.ts`, `restore-recovery.ts` and
  home-core's `restore-number.ts`.
- **Only derived:** the orders of a power loss, the sequences of point 1 and the risks. No model, no test and no device check was
  run for this addendum. The tests below have to show it on the real code.

### Tests for the implementation

Each file with changed logic reaches at least 80 % line and branch coverage.

- **Origin:** a database without a number, with one, with invalid header fields, with a failed read; the number only in the log. The
  marker's name for each. A backup made before a restore stays after it, in normal and in safe mode; one made after it is replaced
  by the next. No ZIP and no manifest holds the number.
- **Sequences on the fake device:** new entries, manual backup, power loss with case E, new backup: the first is still there. Two
  restores with a backup between them, the second undone. A restore that does not pass: the next backup replaces as usual.
- **Cleanup:** several intact backups with the same, another and no origin, with and without `keep.mark`: all stay. ZIPs cut short,
  older and newer than an intact one. An interrupted attempt goes. A folder that cannot be listed stays, the others are handled.
- **`*.zip.partial`:** intact, unreadable, cut short, empty; alone, with markers, next to a ZIP with the same final name; a failed read
  and a failed rename; a link and a folder under that name; another `*.partial`. The rename undone and the older backup gone: a backup
  can still be restored. After the app ended in the read-back, the next backup replaces it, and safe mode deletes no older marked one.
- **B8:** only folders on the list go. One that the plan could not judge but the second judgement can stays. Each failure of point 4,
  with a second, replaceable backup: the new one is `done` with a warning, the affected folder stays, the other goes. Three backups in
  a row with the same failure: the number of folders does not grow.
- **Restore:** the same failures in R8 and in the folder fallback do not stop the restore, and the next backup keeps the folder.
- **Power loss:** in a run with every kind of folder, each subset of rename, marks and deletes is undone on its own and together,
  followed by the cleanup and another backup. After each: no backup that may be restorable was deleted unless B8 had confirmed it. The
  app also ends between all steps.
- **User's delete:** leftovers never include a folder that may be restorable and was not shown.
- **Golden layouts:** the changed expectations are listed in the PR, each from "deleted" to "kept" or to the final name.
