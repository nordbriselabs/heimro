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
    that cannot be listed, `*.partial` files, "at most two intact"; §4: what the screen shows and may delete), ADR-0048 §2 (`*.partial`) and §3 (failures), and
    [ADR-0020](0020-archive-failed-for-read-back-b8.md) §1 to §3 (one more warning, a final name without a read-back)
  - With the addendum of #425: ADR-0012 §3 B3 (a full sync), ADR-0020 §3 (one more warning)
  - With the addendum of #438: [ADR-0011](0011-data-access-migrations-and-storage.md) point 5 and
    [ADR-0028](0028-secure-delete-and-wal-checkpoint.md) §1 (one more setup step, the only one that never refuses) and §2
    (every checkpoint syncs fully)
- **Related:** #400, #402, #425, #438, #290, #314, #156,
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

- a folder that, after point 5, has neither a `*.zip` nor a `*.partial` that may be restorable, such as an
  interrupted attempt;
- a folder whose ZIPs are all provably cut short, only if an intact backup of its kind is newer.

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

**Unjudged folders** (ADR-0034 §1) are never on the list in safe mode, as ADR-0034 §5 demands. In normal mode they can be, as
before, if the first three conditions hold. For one with a `*.zip` the third holds only if no file is missing at all, since
nothing shows what it holds (ADR-0048 §1).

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

**6. Every copy that stays can be seen and deleted.** Backups are unencrypted, so no copy may stay without the user knowing.
This changes ADR-0034 §4, which never shows a `*.partial` alone:

- **A folder kept only because of a `*.partial`** (point 5) is on the backup screen as a further copy the app cannot check,
  with its date (from `<ms>`), its size including the `*.partial` files, and a delete of its own with its own confirmation. It
  has no share and no restore. "Only" means that the screen does not show it as a backup or a further copy for another
  reason. An unjudged folder with such a file and no `*.zip` counts too.
- **Its delete** judges the folder again under the data lock. Until now it goes on only if the folder is unjudged
  (`deleteFurtherCopy`); now also if the folder is still kept only because of a `*.partial`. In any other state, such as a
  finished backup after a rename, it deletes nothing and the screen reloads. It erases only this folder, by
  `removeOrClearFolder`, which also removes `*.partial` files next to a link.
- **Next to a backup that is shown,** a `*.partial` counts for its size, and goes with its folder.
- **If the judgement skips a folder** that cannot be listed or an `<ms>` entry whose type cannot be read, the screen says that
  there may be copies on the device that it cannot show, and offers "Erneut versuchen". Only if that fails again does it name the
  last way out of ADR-0034 §4, with the same warning: uninstalling removes them and also all data in the app, so the user first
  shares a backup or exports the data. A link is not meant: the app wrote none, and it holds no copy.

### Every delete, and why nothing is lost

"The run" is one backup, start to end. A power loss ends it, so names that a power loss changed are met by the
next cleanup or the next plan, never by the same run.

1. **Cleanup, a `*.partial` that is provably cut short, or a folder whose ZIPs all are, next to a newer intact backup of its
   kind.** Nothing can be restored from it, whichever change was undone. The proof is the file's own end, not a marker or a
   name.
2. **Cleanup, a folder with neither a `*.zip` nor a `*.partial` that may be restorable.** Judged after point 5, by what is in
   it. If the storage brings a deleted ZIP back without its markers, its origin is unknown and it stays.
3. **B8, a backup on the list.** It was made from the database that is open now: same `device_id`, same number. That
   database is a later state of the same data in `data/`, and B4 found every file of the old backup that it still
   refers to. What only the old backup had is what the user has changed or deleted since. So if the new ZIP is lost
   afterwards, the data is still in `data/`. That holds **only if** the storage has kept two things: the renames of
   the last restore (else risk 1, case E) and the entries SQLite has committed (else risk 8, see the addendum of
   #425). As before, a file that is there but damaged counts as present (ADR-0048, "Not covered").
4. **B9, the `*.partial` and the folder of its own run.** The run ends before the rename, so it deleted no older backup,
   and `data/` was only read.
5. **The user's delete.** The chosen backup, after the confirmation, and leftovers as in 1 and 2. Or a further copy
   (point 6), after its own confirmation: only its own folder, and only while it is still unjudged or kept only because
   of a `*.partial`.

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
- **The new ZIP is cut short or gone, and the delete stayed.** Then there is no earlier manual backup of this origin. The
  data is in `data/`, under the two conditions of 3 above. Risk 1.
- **The same, and the renames of the last restore are undone too** (case E). The entries made since that restore are then in
  no backup, and not in the app. Risk 1.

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

### Privacy

Each backup that stays is a full unencrypted copy. **After every restore the earlier backups stay, with entries the user later
deletes for good,** until the user deletes these backups too. Restoring one brings the entries back (ADR-0026, "Residual
risk – older copies"). "Endgültig löschen" and later backups do not change them. The privacy text (#292) and the delete
confirmation (#290) say so, and how many further backups and copies stay on the device, as ADR-0048 §5 and ADR-0055
("Privacy") ask for theirs. The copies are part of `backups/`, so they are in no iOS device backup (ADR-0039). A later "Delete
all data" has to include them, with the folders of point 6.

### Remaining risks

1. **A power loss after B8 can leave no manual backup of the current data,** if the storage has the delete but not the new ZIP.
   - Usually the data is still in `data/`. Only what the user deleted or changed since the old backup is in no manual
     backup any more.
   - **Not in case E of ADR-0055.** A restore passes, the user adds entries, a first backup has them, and a second one replaces
     it. One single power loss can then undo the restore's renames, lose the second ZIP and keep the delete of the first.
     `data/` holds the old data. The new entries are only in `data.damaged-<ms>/`, which v1 cannot open. If the entry
     `restore-staging/` is lost as well (ADR-0055, remaining risk 4), they are gone.
   - Only syncing closes this: the ZIP and its folder before the delete, and the renames of a restore (#156).
2. **Safe mode without `normal-mode.mark`:** if a power loss took only that file, a safe-mode backup can replace the last one
   this app version can restore. The data itself is in `data/` and in the new backup.
3. **The number is lost from `home.db`** (ADR-0055, remaining risks 2 and 3). If the restored data stays open without it, a
   backup from before the restore looks like one of the current data, and the next backup replaces it. That data is then only
   in `safety.zip` and in the folder set aside, unless the user deleted them. The backups made since the restore stay.
4. **A `keep.mark` for a missing file that was lost, or never written** because point 4 let the backup go on: if the user
   deletes the entry of that file before the next backup, the file is no longer missing, and the backup that holds it is
   replaced. With the mark it would have stayed.
5. **A ZIP renamed by point 5 may never have been read back.** If it is damaged, a restore refuses it before it changes
   anything. But it can have `normal-mode.mark`, so by ADR-0034 §4 it would be labelled "lässt sich sicher wiederherstellen",
   and with full storage the app could offer to delete the verified backup instead. The mark says how the database was
   opened, not that the ZIP was checked. So neither the label nor the offer may rest on it alone (#290, #291).
6. **A copy the app cannot show.** A folder that cannot be listed, or an `<ms>` entry whose type cannot be read, can hold
   a full unencrypted copy that the user cannot delete in the app. Point 6 makes the screen say so and name the last way out.
7. **Two restores with the same `created_at`,** to the millisecond, with the clock set back in between, would have the same
   origin. Accepted.
8. **iOS: `data/` can be older than a backup of the same origin.** The addendum of #425 below closes this only up to the
   end of the backup, and except for its own remaining risks. SQLite syncs a commit with plain `fsync` there. The drive
   may still hold it in its cache and lose it in a power loss (ADR-0035, "Context"). Then the latest entries are only in the last
   backup. Its `device_id` and number are the same, so the next backup replaces it. See "Alternatives" for why
   `last_backup_at` does not close this.

### Compatibility

- **Stored:** one more form of the marker's name, permanent with its meaning. No new file, no change to database, schema, ZIP or
  manifest. The number keeps the one meaning of ADR-0055 §1 and is only read here.
- **Backups already on a device** keep `origin-<device_id>.mark`. It goes on to mean "from this database, before any restore". One
  that an app without this addendum made after a restore has that name too, and stays once. In case E it would not: the old
  data without a number would match it. No such app has been released, and nothing on `main` starts a restore yet.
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
- **In normal mode, keep a backup with `normal-mode.mark` whose `<ms>` is greater than `last_backup_at`** (against risk 8) – the
  sign is right at first: B8 writes `last_backup_at` = `<ms>` as the last commit of a backup, so a smaller value shows that the
  database is older, or that this write failed or was never reached. But it does not last. The next backup writes its own,
  larger `<ms>` there, and the one after it deletes the old backup as before. So it only delays the loss by one backup,
  without a word to the user. With a `keep.mark` it would last. But a `*.zip.partial` renamed by point 5 never reached that
  write either, so each time the system ends the app during the read-back, a full copy would stay for good. A clock set back
  also makes older backups look newer. **Better, but a change of its own:** a full sync of the live database
  (`checkpoint_fullfsync`, as in ADR-0055 §1) before a backup ends. `data/` could then not fall behind that backup.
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
- **Case E together with B8** (risk 1): restore, new entries, backup, second backup, then a power loss that undoes the restore's
  renames, loses the second ZIP and keeps the delete of the first. Expected is the named risk, not a kept backup: the old data
  is in the app, and the entries are in `data.damaged-<ms>/`. With the second ZIP still there, that backup stays.
- **User's delete:** leftovers never include a folder that may be restorable and was not shown.
- **Copies in view (point 6):** a folder kept for a `*.partial` whose rename fails, whose final name is taken, and whose name does
  not end in `.zip.partial`, judged and unjudged: shown with date and size, without share and restore. Its delete removes only that
  folder, also next to a link. If the folder is a finished backup under the lock, or the judgement throws, nothing is deleted and
  the screen reloads. A skipped folder: the note, "Erneut versuchen", then the last way out. A link alone: no note.
- **Unjudged folders in B8:** never deleted in safe mode; in normal mode only with the current origin, no `keep.mark` and no missing file.
- **Label and offer:** a ZIP renamed by point 5 is not called safe to restore because of `normal-mode.mark` alone, and is not
  preferred to a verified backup.
- **Golden layouts:** the changed expectations are listed in the PR, each from "deleted" to "kept" or to the final name.

## Addendum 2026-12-24: a full sync before earlier backups go (#425)

This closes remaining risk 8 above up to the end of the backup, and except for the remaining risks named below. What can
happen after the backup is decided in the addendum of #438 below, which also moves the pragma of point 1 into the
connection setup. The addendum changes ADR-0012 §3 B3 (one more pragma on the working copy) and
point 3 above (one more condition).

### Decision

**1. B3 asks the drive to flush, through the working copy.** Right after the connection setup of the copy and before its
first write, home-core runs `PRAGMA checkpoint_fullfsync = ON` and reads it back. It stays on until the copy is closed.
The checkpoint that B3 needs anyway (ADR-0055 §5) then ends with `F_FULLFSYNC` on iOS. This holds in normal and in safe
mode. The live database is not written.

**Why a sync of another file helps:** `F_FULLFSYNC` does what `fsync` does and then asks the drive to flush all it has
buffered, not only this file [apple-fcntl]. ADR-0035 §2 rests on the same for a photo and its folders. The entries are at
the drive before that: with `synchronous` FULL, SQLite syncs the log with `fsync` before a commit returns, and each
checkpoint syncs the log before it writes the database file, and that file before the log is used again. B2 reads only
what is committed. So all entries that the backup holds have left the drive's cache before B4 starts, long before B8
deletes anything. They are then in `data/home.db` or only in its log, `home.db-wal` (remaining risk 1).

**The checkpoint has something to sync.** That matters: a checkpoint with nothing left to bring over ends as `truncated`
without any sync. B3 sets both header fields before it, and SQLite then writes page 1 even if the value stays the same.
If SQLite has checkpointed by itself since the pragma, nothing may be left, but then that checkpoint has synced fully.

**2. Without it, B8 deletes nothing.** If the pragma fails or does not read back as on, the snapshot says so
(`BackupSnapshot.liveDataSynced`). The copy is as good as before, so the backup goes on and ends `done` with a warning,
as in point 4 above. The list of point 3 is then empty, also for folders with nothing to restore. `keep.mark` files and
`last_backup_at` are written as usual. If the checkpoint itself fails or is `blocked`, B3 fails as before, and no earlier
backup is touched.

**3. What the user sees:** the finished backup, and that Heimro could not make sure that the latest entries are stored
for good on this device, that the new backup holds them and that it replaced no earlier one. Then the steps of the case
in which no earlier backup could be checked: restart, at most one more backup, then the support. While the failure lasts,
each backup adds a full copy.

**The safety backup of a restore** runs the same B3. It replaces no manual backup, so it neither warns nor stops.

### What SQLite and expo-sqlite do

Read in the installed expo-sqlite 58.0.19 (`vendor/sqlite3/sqlite3.c`, SQLite 3.53.3):

- **iOS:** SQLite uses `F_FULLFSYNC` if the system headers define it (l. 43944). The pragma sets it for checkpoints only
  (l. 63331), for the log before the copying (l. 69795) and for the database file after it (l. 69851). The default is
  off, and `ExpoSQLite.podspec` sets neither `SQLITE_DEFAULT_CKPTFULLFSYNC` nor `SQLITE_NO_SYNC`.
- **Android:** the system has no `F_FULLFSYNC`. The pragma reads back as on and changes nothing. SQLite calls `fsync`
  there (l. 43935), which on Linux also flushes the disk cache [linux-fsync], for every commit (l. 71730). So risk 8 is
  one of iOS only.
- **Busy:** a checkpoint that cannot finish answers with `busy` 1 (l. 71950), which `checkpointWal` returns as `blocked`.
  B3 accepts only `truncated`.
- **Nothing to do:** the syncs are skipped if every frame is in the database file already (l. 69741). `busy` is 0 all the
  same.
- **The header fields:** `sqlite3BtreeUpdateMeta` marks page 1 as written without comparing the value (l. 83706).
- **A refused `F_FULLFSYNC`** is not reported: SQLite falls back to `fsync` (l. 44012–44026).
- **After a checkpoint** the log is emptied (`TRUNCATE`, l. 69902), overwritten from its start by the next commit
  (l. 71393) or deleted when the connection closes (l. 70081). Nothing makes the drive store the copied pages first,
  unless the checkpoint synced fully.

### Remaining risks

1. **A checkpoint after the backup** (closed by the addendum of #438). The latest entries of the backup may be stored for good only in
   `home.db-wal`. Later checkpoints of the open database (after a purge, at the start, before support data, by SQLite
   itself, when it closes) run without `checkpoint_fullfsync`. On iOS they copy these entries to `home.db` with a plain
   `fsync` and then give up the log. A power loss can keep the emptied log and lose the copied pages. The entries are
   then missing in `home.db`, the origin is the same, and the next backup deletes the only copy.
2. **A backup without the sync is not recognised later** (closed by the addendum of #438). The sync of backup N fails, a power loss takes entries
   out of `home.db`, the sync of backup N+1 works: B8 deletes N, the only copy. Nothing in the folder of N says that its
   sync failed. The same holds once for a backup made by an app version without this addendum.
3. **The storage breaks its promise,** or iOS refuses `F_FULLFSYNC`: the app cannot see it, and risk 8 is back. The same
   holds for ADR-0055, remaining risk 3.
4. **An entry whose commit was never synced.** The app ends after SQLite wrote a commit and before its `fsync` returned,
   the next start reads the commit from the memory of the system, and a backup takes it. The checkpoint after a start in
   normal mode (ADR-0028 §2) and every later commit sync the log. In safe mode neither runs, so the entry can be lost if
   the power fails before the system has written it.
5. **Not covered, as before:** the ZIP, its folder and the renames of a restore (risk 1 of the addendum of #402), and the
   stored files. Photos are synced when they are saved (ADR-0035), the ones a restore brings are not (ADR-0055, remaining
   risk 5).

### Alternatives

- **A checkpoint with the pragma on the live database,** as proposed above. In normal mode it would bring the entries of
  the backup into `home.db` itself for good. A later checkpoint could then not lose them, so it would close remaining risk 1
  for these entries, and risk 4 too. Still not chosen here:
  - Alone it proves nothing: SQLite may have checkpointed the latest entries by itself with plain `fsync`. Then it syncs
    nothing and still ends as `truncated`. So it needs a write before it, such as `last_backup_at`, which today comes
    after B8's delete.
  - Safe mode never writes the live database. There every backup would have to stay, or the gap would.
  - #438 decides about the pragma on the open connection for good. That covers every later checkpoint, in safe mode too,
    without a write. It does not replace the sync of B3, since a commit alone stays a plain `fsync`.
- **`PRAGMA fullfsync = ON` for every commit** – closes the gap at its source, but each entry then waits for a flush of
  the drive.
- **`syncToStorage` of ADR-0035 on `home.db` and its log** – native code that is not merged yet (#156). It would report a
  refused `F_FULLFSYNC`, so it can replace this later.
- **Fail the backup if the sync fails** – takes the user's way to a copy just when the device has a problem.
- **Do nothing** – a power loss right after a backup can take the latest entries out of `home.db`, and the next backup
  then deletes their only copy.

### Checked and not checked

- **Tested** (home-core on real SQLite, both modes and both drivers): the pragma is on before the first write of B3 and
  at the checkpoint, the log is not empty then, and the file of the live database does not change. Each failure gives a
  complete snapshot that says so. In the app: nothing is deleted then, the warning, the text, and the next synced backup
  replaces the earlier ones that were synced themselves (addendum of #438).
- **The power-loss tests** (`manual-backup-power-loss.test.ts`) do not model the sync. Their fake `home.db` never loses a
  committed entry, so they show neither the sync nor risks 1 and 2. Each more step around B8 would double their time.
- **Only derived** from the sources: risks 1, 2 and 4.
- **Not checked:** anything on a device, a real power loss, and the time of the flush. On Android the app uses the
  library that expo ships compiled (`local-maven-repo`); only its sources were read.

## Addendum 2026-12-24: full syncs after the backup, and backups without one (#438)

This closes remaining risks 1 and 2 of the addendum of #425. Where it differs from the text above, it holds.

### Decision

**1. `checkpoint_fullfsync` is on for every connection, for good.** `setUpConnection` turns it on and reads it back, right
after the check of the SQLite version. So it holds for every checkpoint of the open database: after a purge, at the start,
before support data, by SQLite itself and when the connection closes, also if a later setup step fails. On iOS the drive
then stores the copied pages before the log is given up. The setting belongs to the connection, not to the file.
`writeRestoreNumber` no longer turns it off (ADR-0055 §1); R12's connection becomes the app's.

**It is the only setup step that never refuses the connection.** The other ones fail closed (ADR-0011 point 5, ADR-0028
§1). Here a refusal would lock the user out of data that is still there, and would end each backup with an error instead
of the warning of #425. A backup notices instead: B3 reads the pragma on its working copy **and on the live connection**. If
either is not on, `BackupSnapshot.liveDataSynced` is false. The number of a restore still needs the pragma:
`writeRestoreNumber` asks for it again and fails without it.

**2. The origin marker says whether the backup was synced.** It is now written right after B4, when that is known:

- `origin-<device_id>-synced.mark` or `origin-<device_id>-<number>-synced.mark` if `liveDataSynced` is true;
- the names used until now, without `-synced`, if it is false.

Only the first kind confirms a backup for point 3 of the addendum of #402. So a backup whose sync failed is never replaced:
the next one gives it a `keep.mark`, like a backup of other data, and `fromOtherData` names it too. The marker is there
before the archive is written, so a ZIP whose rename a power loss undoes has it as well.

**The sign is on the backups that may go, not on those that must stay.** A `keep.mark` in the own folder, as the issue
proposes, is an unsynced file. The power loss that takes entries out of `home.db` can take it as well, and exactly then it is
needed. If a power loss takes a `-synced` marker, the backup only stays longer than needed.

**Existing installs:** backups made before this addendum have a marker without `-synced`, and they were made while later
checkpoints did not sync fully. So each of them stays, once. Nothing on the device is renamed or rewritten.

**3. What the user sees:** the message of #425 now also says that later backups do not replace the new one, and that all of
them take up storage.

### Cost

- **iOS:** two flushes of the drive for each checkpoint that has something to copy, for the log and for the database, and
  one at the first commit after the log was given up (l. 71640). All other commits stay as fast as before. SQLite starts a
  checkpoint by itself about every 1,000 pages of changes, 4 MB. The app adds one at the start, after a purge and before
  support data. Photos are files and do not go through the log.
- **Android:** none. The pragma changes nothing there.
- The time of a flush was not measured. It counts towards the limits in ADR-0028, "Revisit when" (a purge of 1,000 rows plus the
  checkpoint above 100 ms), so its device measurement has to run with the pragma on. If it is too slow, the time of the
  checkpoint can move, not its sync.

### Storage

- **Per backup without the sync:** one full copy until the user deletes it (#290). Until now it went with the next synced
  backup. The setter and the read-back of the pragma do not touch the storage, so a failure points to the build or the
  driver, not to a full or worn device. The message asks for at most one more backup. If the user goes on all the same, the
  storage fills up, a new backup fails, and nothing is deleted.
- **Not limited to the newest of them:** a later backup of the same data need not hold what an earlier one holds. The
  entries may have been lost in between.
- **Once per device with an earlier version:** the backups that are there, normally one.

### Remaining risks

Risks 3 to 5 of the addendum of #425 stay, and:

- **A connection that is closed before its setup** still checkpoints with plain `fsync`. The app does that only if the
  database cannot be opened, or if SQLite is too old, which a release build rules out.
- **The pragma works in one session and fails in a later one.** The backup made in between has the `-synced` marker, but its
  entries could be lost in the later session. The same build answers the same, so this is accepted.

### Compatibility

- **Stored:** one more form of the marker's name, permanent with its meaning. No change to database, schema, ZIP or manifest.
- **An app version without this addendum** does not know the new name, so it keeps these backups. Its B9 and its cleanup
  handle it as an origin marker or an unknown file next to a ZIP. No version has been released.
- **Public API of home-core:** `RestoreNumberStep` loses `full-sync-off`. The app has no case of its own for it.

### Alternatives

- **The pragma fails closed, like the other steps** – see point 1.
- **The pragma only on the app's connection** – R12's connection becomes the app's, and a connection that forgets it would go
  unnoticed. In the setup no caller can forget it.
- **`PRAGMA fullfsync = ON`** – a flush for every commit, see the addendum of #425.
- **A `keep.mark` for the backup without a sync** – see point 2.
- **A file of its own, `synced.mark`** – the same meaning, but one more unsynced step per backup and two files that a power
  loss can separate.
- **Leave the residual risk** – it is a silent loss of the only copy, and closing it costs one name and a rare extra copy.

### Checked and not checked

- **Tested** (home-core on real SQLite): the pragma on every new connection with both drivers, also after a later step fails
  and after the number of a restore is written; a pragma that throws or does not read back refuses no connection; a live
  connection without it gives `liveDataSynced` false. In the app: which marker is written; backups without the sync stay
  after synced ones, also if a power loss takes their marks; one from before this addendum stays once; the number of backups
  does not grow once the sync works.
- **Read in the sources** (as above): the pragma sets the flags of the log for checkpoints, for the close and for the header
  of a restarted log (l. 63331, 70055, 71640). After the app ended in a checkpoint, the next open sets the count of copied
  frames to 0 (l. 69097), so the next checkpoint copies and syncs all of them again.
- **Not checked:** anything on a device, a real power loss, and the time of a flush. No test shows that a sync reaches the
  drive.

## Addendum 2026-12-29: the screen names these backups (#499)

- **Section 3:** after a backup, the screen now shows `otherDataBackups`: how many stay and the date of the newest. It offers
  no share or delete there; that belongs to the list of kept backups. Such a backup can be named for another reason as well,
  so a sentence says that one backup can be named more than once.
- **Point 4 of the addendum of #402** also covers an unjudged folder without a `*.zip` whose origin marker cannot be read:
  the result names it, unless it has a `keep.mark`. Until now it stayed without a word. A link in place of the marker still
  counts as another origin. What B8 may delete does not change.

[apple-fcntl]: https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/fcntl.2.html
[linux-fsync]: https://man7.org/linux/man-pages/man2/fsync.2.html
