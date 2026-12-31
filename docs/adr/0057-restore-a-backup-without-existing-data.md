# ADR-0057: Restore a backup when `snapshots/` is there but `data/` is missing

- **Status:** Proposed
- **Date:** 2026-12-25
- **Scope:** heimro (a restore without existing data, start repair)
- **Decided by:** pending – written by implementer (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends** (none of them is edited for it; marking them is a founder edit), each for this state only:
  - [ADR-0012](0012-backup-format-and-restore.md) §4 (R0, R1 and R8 to R12) and §5 (one more row of the start)
  - [ADR-0051](0051-ways-out-when-the-data-folder-looks-unexpected.md) §6: no marker and no new marker format;
    `data.damaged-*` folders do not refuse the restore
  - [ADR-0055](0055-mark-a-restored-database-before-it-is-used.md) §1 (where the number is written) and §3 (a
    `restore-staging/` that is the only data set; the message)
  - [ADR-0046](0046-native-file-checks-in-the-start-repair.md) §2 step 6 (section 5 here) and §5 (one more row for
    the latch, in section 2 here)
  - [ADR-0039](0039-exclude-backup-folders-from-the-ios-device-backup.md) §3 (when the attribute is cleared)
  - [ADR-0053](0053-an-empty-database-next-to-earlier-data-is-no-first-start.md), addendum of #419: the start gives
    the name `-unused`, too; addendum of #421, point 1: a staging can keep a log with content, if the app ends while
    the number is written (section 2 here)
- **Not changed:** [ADR-0029](0029-keep-old-data-when-the-safety-backup-is-missing.md). Its steps P1 and P2 never run
  here. [ADR-0056](0056-stay-closed-when-the-data-cannot-get-to-its-place.md) holds as it is (case 3a, 3d)
- **Related:** #360, #2, #287, #342; implementation: #370, #371; #289, #290;
  [ADR-0049](0049-snapshots-without-data-is-no-first-start.md)

## Context

If the start finds `snapshots/` without `data/`, it ends as `data-folder-unexpected` and touches nothing (ADR-0049).
The last copy of the data may lie in `snapshots/` or `backups/`. The user can share both, but not restore a backup.
ADR-0051 §6 lists what a restore needs here and asks for a marker that says "there was no data".

Since then ADR-0055 has changed what a start goes by: **the number in the restored database decides, not the marker.**
That matters here, because a marker cannot do this job:

- It is not synced. After a power loss it can be there but unreadable.
- Then `data/` without a number is either old data that was never replaced, which must open, or restored data that never
  passed its check, which must not. Only the content of the marker would tell the two apart, and it cannot be read.

The marker and the double rename exist to exchange two data sets. Here there is only one.

## Decision

**In this state the restored data is checked and gets its number while it is still in `restore-staging/`. Then one rename
makes it `data/`. No marker is written, and the marker format does not change.** `data/` never exists without a number of
a passed check.

### 1. When this restore may run

All of this is confirmed with the native `list`, which throws on every error, and with `lstat` for each fixed name:

- `snapshots/` is a folder at its own path;
- nothing sits at `data/`, `data.previous/`, `data.failed/`, `data.discard/`, `restore.json` or
  `restore-rollback.json`;
- at `restore-staging/` there is nothing at the first look, and only the folder this run made at the second.

The first look is before R1, the second right before the number is written. If a look fails or shows anything else, the
restore ends as in section 2: it deletes at most its own `restore-staging/`. The other checks before a restore stay: open
saves, the data lock with writes blocked, the database slot (it holds `data-folder-unexpected` and no connection), an earlier runtime, the latch.

**`data.damaged-*` folders are allowed,** with every suffix. ADR-0051 §6 refused them. But a restore that ended early can
leave one (section 3), and the user could then never try again. One next to a new `data/` is normal after any restore.
The confirmation says that older data may be on the device.

No step of a restore or a start changes or deletes what is in such a folder, and none renames one, with one exception:
**`data.damaged-<ms>-unread/`** (ADR-0055, addendum on #441). A repair that sets a `restore-staging/` without a number
aside also finds such a folder of an earlier run. It then says that newer entries may be in the older data, and renames the
folder to `data.damaged-<now>/` as its last step (`takeUnreadNamesAway`). That is right here as well: the user was not told
yet. A repair that finishes a restore leaves the name.

### 2. The steps

| Step            | In this state                                                                                                                                                                                                                                                                                |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R0              | Only the look of section 1. **No leftover cleanup.**                                                                                                                                                                                                                                         |
| R1 to R7        | As always. The estimate of the safety backup is 0, as the code already has it for a missing `data/`. R7 has no live rows, so the database gets a new `device_id`.                                                                                                                            |
| R8              | Left out. There is nothing to back up.                                                                                                                                                                                                                                                       |
| R9: preparation | Clear the iOS attribute on `restore-staging/` and read it back (ADR-0039 §3). Take the latch. Then the second look of section 1. **No `restore.json`.**                                                                                                                                      |
| R10             | Left out. No connection is open.                                                                                                                                                                                                                                                             |
| R12: check      | On `restore-staging/`: a new connection with the normal setup; the schema is the app's latest (R5 has migrated it; anything else fails the check, and nothing is migrated here); `quick_check`; every file with its size. Without `restore-check.started`, since no start repeats the check. |
| **Number**      | On the same connection, by ADR-0055 §1: `checkpoint_fullfsync`, one transaction, `wal_checkpoint(TRUNCATE)`. The value is the current time. **This is the commit point.** The user can cancel until right before it.                                                                         |
| Close           | Close the connection and show it closed. Then `restore-staging/home.db` must have this number in its header, and `home.db-wal` must be missing or empty.                                                                                                                                     |
| R11: one rename | `restore-staging/` → `data/`, which never overwrites. The fixed names of section 1 are looked up once more right before it.                                                                                                                                                                  |
| End             | The normal database start runs once on `data/` and fills the slot. The latch is released by the rule of ADR-0046 §5. P1 to P3 do not exist here.                                                                                                                                             |

**No `data/` before the number.** This is ADR-0051's rule "no `data/` before the marker", but stronger: the app never
creates an empty or unchecked `data/`. An empty one after a crash would look like a first start and hide the loss.

**If something fails in the running restore:**

- **Before the number, or a cancel:** close the connection, show it closed, delete this run's own `restore-staging/`. The
  state is exactly the one from before. If the folder cannot be deleted, it stays, and the next start sets it aside.
- **While the number is written:** as in ADR-0055 §1. Close first, then read. No number in the header and no log with
  content: as above. Anything else: ask for a restart, and the start decides.
- **The connection cannot be shown closed:** delete and rename nothing, keep the latch, ask for a restart.
- **After the number** (the look after the close, or the rename, fails): ask for a restart. The start finishes it.
- **The database does not open in `data/` afterwards:** the normal safe mode. The data has passed its check, so nothing is
  undone. A further restore is then a normal one, with a safety backup.

Where the app asks for a restart, the slot must keep everything else from running, as after every restore.

**The latch after a reload.** Without a marker, another name has to lead the next runtime to the latch. This row is added to
the table of ADR-0046 §5:

| Where the connection may stay open                                                                    | Name left on the device            |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------- |
| The connection on `restore-staging/` is not shown closed, or the runtime is reloaded while it is open | `restore-staging/` without `data/` |

That name calls for the repair (ADR-0046 §1), which asks for the latch before it touches anything.

**A log in the staging.** Up to the end of R7 the staging has no log with content (ADR-0053, addendum of #421). The connection
of the check uses WAL, so the number is in the log until its checkpoint is done. If the app ends in between, the log stays.
The folder then counts as possibly used and gets the name without `-unused` (section 3, risk 5). That is the safe direction.
The comment at `stagingWasNeverUsed`, which says that no restore leaves such a log, changes with #371.

### 3. The start

The trigger does not change: `restore-staging/` without `data/` already needs the repair (ADR-0046 §1). ADR-0055 §3 has
replaced the table of ADR-0012 §5, so these rows are added to its steps. All of them have `snapshots/`, no `data/` and no
marker:

| State at the start                                                            | How it comes about                                                        | What the start does                                                                                                                                      |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| no `restore-staging/`                                                         | ended before R2, or after an undo                                         | nothing; `data-folder-unexpected`, as today                                                                                                              |
| `restore-staging/` without a number; also empty or with a `home.db` cut short | ended between R2 and the number, also if the number is only in the log    | **new:** set it aside. The state is the one from before                                                                                                  |
| `restore-staging/` with a number                                              | ended between the number and the rename, or a power loss undid the rename | `restore-staging/` → `data/`, as today (ADR-0055 §3 step 1), then the normal database start                                                              |
| `restore-staging/` whose header cannot be read                                | a read fault                                                              | touch nothing, also after "Erneut versuchen", as today (ADR-0055, addendum on #441): it may be the only data. If it can be read again, a row above holds |
| `data/` with a number, no `restore-staging/`                                  | ended after the rename                                                    | a normal start                                                                                                                                           |

**Setting it aside** happens only if `restore-staging/` is the only thing to repair: `snapshots/` is a folder, and there is
no `data/`, `data.previous/`, `data.failed/`, `data.discard/` and no marker. In every other state without a data set to open,
the repair still touches nothing (`no-data`).

`restore-check.started` does not count as something else to repair. It is no data and no marker, and it says nothing about
which data to open. An earlier restore can have left it, or a power loss can bring it back. The repair deletes it as its last
step, as after every repair (ADR-0055 §3 step 5), whether the folder was set aside or became `data/`. If something other than a
file sits at that name, nothing is touched.

- **The name** follows the rule of the cleanup (`stagingWasNeverUsed`): `data.damaged-<ms>-unused/` if the app surely never
  used it, else `data.damaged-<ms>/`. Nothing is deleted. A start cannot know whose folder it is, and after a power loss it
  could be used data that lost its number (ADR-0055, remaining risks 2 and 3).
- **If the rename fails,** the repair ends in `restore-recovery-failed`, and the next start tries again. The same holds for a
  numbered `restore-staging/` that cannot become `data/` (ADR-0056, case 3a).
- **After it** the normal database start runs once, as after every repair. It finds no `data/`, creates none and ends as
  `data-folder-unexpected`, with the ways out of ADR-0051 and the restore.

**What the user is told:**

- **Undone:** a text of its own. "The earlier data is back" would be wrong, since there was none. It says that the restore was
  not finished, that no other data on the device was changed, and that it can be started again. If the folder is not surely
  unused, or if the repair found a `data.damaged-<ms>-unread/` (section 1), it also says that newer entries may be in the
  data set aside.
- **Restored:** also without a marker, if the repair made `data/` from a `restore-staging/` that was the only data set. After a
  power loss this can come a second time. It is still true.

### 4. Unreadable markers, old markers and app versions

- **This restore writes no marker, so none of its own can be unreadable.** Its one sign is the number. That is as durable as the
  entries (ADR-0055 §1).
- **Markers of a normal restore** keep their format, `marker_version` 1, their reader and every rule, readable or not. One that
  is found with a lone `restore-staging/` without a number is not from this restore: nothing is touched, as today.
- **An app version without this ADR** (the code on `main` today) has no unknown format to meet. It finishes the row with a number
  the same way. In the row without a number it ends in `restore-recovery-failed` and touches nothing. So it deletes nothing and
  renames only finished data to its place. No version has been released.

### 5. The copies in `snapshots/`

- **This restore takes no copy and deletes none.** R5 migrates the staged copy without one (ADR-0012, amendment 2), and the normal
  start after the rename runs in the same app version, so it has nothing to migrate. So after an undo there is no copy to remove,
  also not after a crash. `removeUndoneSnapshot` is not called and does not change.
- **`pruneSnapshots` is not reached,** since it runs only after a migration that took a copy.
- **One exception:** the app was updated between the number and the start that finishes the restore. That start migrates with a
  copy, and the retention would delete old ones. So **if the repair finds neither `data/` nor `data.previous/`, then from
  right before it renames `restore-staging/` to `data/` no database start of this runtime deletes a copy, up to and including the
  first one that ends as `ready`.**
  - It holds also next to a marker of an earlier restore (section 7), `data.failed/` or `data.discard/`: none of them says that the
    missing data is still there.
  - It holds for "Erneut versuchen", too. If that migration fails, for example on full storage, the retry starts the database
    without a repair (`retry-database-start.ts`, `live-database.ts`) and would otherwise prune.
  - It is set before the rename, because a rename can land and still report a failure. The next run then finds nothing to repair.
  - It is kept in memory, but not in the database slot like `toleratedMarkers`: a retry replaces what the slot holds. Nothing is
    stored, so the end of the app, or a reload, ends it (risk 1).
  - The comment at `pruneSnapshots` names this.
- **After that the normal retention applies** (three copies, 180 days). A later update can delete the copies of the lost data. See
  "Remaining risks".
- **The user cannot get at these copies after the restore.** No screen shows them, and support data packs `snapshots/` only in
  `data-folder-unexpected` (ADR-0051 §2). Only the retention deletes them, and only after a migration that took a copy. See
  "Consequences".

### 6. `backups/`

The running restore, its undo and the repair touch nothing in `backups/`. `safety.zip`, `pending.zip` and `pending.zip.partial`
stay under their names, whatever the outcome. If the user picks `safety.zip`, it is only read.

After a passed restore the app has data again, and the next leftover cleanup runs as always. It gives `pending.zip` its kept
name and keeps every backup that may be restorable (ADR-0055 §4, ADR-0054). In `backups/` it deletes only:

- `pending.zip.partial` and each `*.partial` in a folder of `backups/manual/`, if provably cut short;
- a folder in `backups/manual/` without a restorable backup: one with neither a ZIP nor a `*.partial` that may be one, or one whose
  ZIPs are all cut short while a newer backup of its kind is intact.

The next manual backup replaces none of the earlier ones, because the database has a new `device_id` (ADR-0054).

### 7. Power loss

The run has one commit (the number, synced) and one rename (not synced).

- **The rename is undone,** also weeks later: `restore-staging/` has the number and all entries. The start renames it again.
- **The setting aside is undone:** the start does it again.
- **The deletion of an undone run's `restore-staging/` is undone,** in full or in part: it has no number and is set aside.
- **The missing `data/` comes back,** and the rename is undone, so a numbered `restore-staging/` lies next to it. Without a marker,
  `data.previous/`, `data.failed/` and `restore-check.started` nothing calls for the repair (`restoreRecoveryNeed` and
  `findEntries`), and step 1 of ADR-0055 §3 does not run. **The old `data/` opens.** The next leftover cleanup sets
  `restore-staging/`, with every entry since the restore, aside as `data.damaged-<ms>/`. This is case E of ADR-0055 §6: nothing
  is deleted, but those entries are not in the app (risk 7). If the start does not accept what came back, for example without a
  `home.db`, it ends as `data-folder-unexpected`, and both folders stay as they are.
- **Only an empty `data/` comes back,** or one with an empty `home.db`, again next to a numbered `restore-staging/`. What is in
  `snapshots/` then decides (`showsEarlierData`, ADR-0053), since `restore-staging/` is no sign of earlier data there:
  - with a copy in it, the start ends as `data-folder-unexpected` and touches nothing;
  - if `snapshots/` is empty as well, and nothing else shows earlier data, this looks like a first start that ended early. **The app
    opens an empty database,** and the cleanup sets the restored data with every entry since aside as `data.damaged-<ms>/`. Nothing is
    deleted, and the notice says that entries may be missing, but they are not in the app (risk 7). It takes a `data/` that
    comes back without its content, no copy in `snapshots/`, and two changes undone at once. Not counting it as a first start would
    need a read of the header in `restore-staging/` at every start with such a folder (see "Alternatives").
- **A marker of an earlier restore comes back:** next to a numbered data set it decides nothing. Next to a `restore-staging/`
  without a number the app stays closed, and nothing is touched.

## Alternatives

- **A marker with `marker_version` 2 or a field "no data before",** as the issue asks. Rejected:
  - Unreadable, it leaves the two meanings of `data/` without a number (Context). The start would open data that did not pass, or
    set old data aside.
  - `restore-rollback.json` is never read for a step (only for the message: ADR-0055, addendum on #500), so it would need the
    information as well.
  - A field in version 1 would be ignored by an app that does not know it, which then opens the unchecked `data/`. Version 2 makes
    it refuse, but only while the marker can be read.
- **The information in a file name,** as in ADR-0054 §1. Cannot be half written, but a power loss can take the file and leave
  `data/`. Then the unchecked data opens as well.
- **A marker as well, only for the message.** One more file to write, delete and find stuck (ADR-0012, addenda on #430), for a
  message the start can give without it.
- **Rename first, check in `data/`,** as in a normal restore. Saves reopening the database, but needs a sign for "not checked yet",
  a rollback, and a migration with a copy in `snapshots/`.
- **Create an empty `data/` and run the normal restore.** A crash then looks like a first start.
- **The start deletes a `restore-staging/` without a number.** Saves storage, but goes against ADR-0055 rule 2.
- **A numbered `restore-staging/` next to `data/` calls for the repair,** also without a marker. Would open the restored data if the
  missing `data/` comes back (section 7). But the start would have to read a header on every start with a leftover staging, before
  the first screen, and the rule would change case E of every restore (ADR-0055 §6). It takes two undone changes at once, and
  nothing is deleted. Not here.
- **Leave it as `no-data`,** as today. Then one crash in R2 turns a state in which a restore is possible into one that stays closed
  for good.
- **The retention never deletes a copy that is older than the number of the live database.** Would keep the copies of the lost data
  for good. But it would do so after every restore, nothing in the app shows or deletes them, and they can hold entries deleted for
  good. Not here.

## Consequences

- A user whose `data/` is gone gets back to a backup without reinstalling, and nothing found on the device is deleted for it.
- Fewer states than with a marker: no rollback, no `data.failed/`, no second marker format. The start needs one new rule.
- **No new stored name or format.** The number keeps its meaning: "the restore with this time passed its check".
- **It costs** a second flow next to R8 to R12, whose check must run on another folder than `data/`, and one more open of the
  database.
- **Storage and privacy, the folders:** each restore that is cut short leaves a folder up to the size of the backup, unencrypted. On
  iOS it normally stays out of the device backup: R2 excludes `restore-staging/`, and the attribute moves with the rename
  (ADR-0039). It is in the device backup if R2 could not set the attribute, or if the restore ended after the preparation (R9)
  had cleared it. Only the user deletes such a folder.
- **Condition for the button:** in this state "Backup wiederherstellen" appears only once the backup screen lists and deletes
  `data.damaged-*` under `data-folder-unexpected` as well, also with `-unused` and `-unread` (#290). Otherwise each failed attempt
  would take storage that nobody can free. ADR-0055 asks the same for the normal restore. The delete must not run the leftover
  cleanup, which touches `backups/` (ADR-0051 §4).
- **Storage and privacy, the copies in `snapshots/`:** after a restore that passed, the copies of the lost data stay. They are
  unencrypted and can hold entries the user has deleted for good. The user can neither see, share nor delete them in the app
  (section 5), and without a later migration they stay for good. On iOS they are out of the device backup (ADR-0039).
  **Follow-up work, as an issue of its own:** the backup screen shows the copies in `snapshots/` and lets the user delete them, and
  offers a way to share them after a restore. A later "Delete all data" has to include them.
- **Not included:** the button, the confirmation and its texts (#289). The confirmation offers the ways out of ADR-0051 §1 first.
- Hard limits: no network, no cost, no dependency, no native code.

### Remaining risks

1. **The copies of the lost data can go with a later update.** Also with the first one, if the app ends or is reloaded in the exception
   of section 5, after the rename and before a start is `ready`, or if they are older than 180 days. The user can share them
   as support data only before the restore, and after it neither see nor delete them (section 5, "Consequences"). The confirmation
   has to say that they can be shared only now.
2. **The number, or the folder itself, is lost** (ADR-0055, remaining risks 2 to 4). As after a normal restore. The folder with the
   entries is then set aside, and the app ends as `data-folder-unexpected`, not in older data.
3. **Files of the backup can be missing after a power loss,** although the app says "restored" (ADR-0055, remaining risk 5).
4. **The app stays closed** if the rename never works or the header can never be read (ADR-0056), or if a power loss brings an old
   marker back next to a `restore-staging/` without a number (section 7): nothing is touched then (`no-data`). The ways out remain,
   but not the restore.
5. **The number is in the log only** when the app ends. The folder then counts as possibly used, and the message is more careful than
   needed.
6. **The user goes on in the backup although newer data is in a `data.damaged-*` folder.** The confirmation says so before. The
   folder stays.
7. **On the device, but not in the app:** the missing `data/` comes back and the rename is undone (section 7). The app opens the old
   data, or an empty database if that `data/` and `snapshots/` are empty, and the restored data with every entry since goes to
   `data.damaged-<ms>/`. As in ADR-0055, remaining risk 1: v1 cannot open that folder, the backup screen lists it (#290), support data includes it, and the notice about an interrupted restore must
   not say that nothing changed.

### Checked and not checked

Read in the code on `main`: the trigger and steps of the repair, the check before the open, the running restore, the retention, the
cleanup, and the estimate of the safety backup. Everything about power loss is derived. Nothing was tried on a device, such as
closing SQLite, renaming its folder and opening it again in the same process.

### Tests

For #370 (start):

- Each row of section 3, with and without `data.damaged-*` folders: `snapshots/` and `backups/` are byte for byte as before, and no
  `data/` exists after an undo.
- The name for each content of `restore-staging/`: empty, only `home.db`, cut short, with and without a log with content.
- Without `snapshots/`, or next to a marker, `data.previous/`, `data.failed/` or `data.discard/`: the same as before this ADR. All
  existing tests of version 1 markers, readable and not, stay unchanged. Of the tests of the repair, at most those change that
  expect `no-data` for exactly the new row.
- The rename fails, and lands although it reported a failure. The header cannot be read, in both modes, then can be again.
- The app ends before and after every step, over several starts. A power loss takes the rename back, with new entries in the data.
- A power loss takes the rename back and brings the missing `data/` back, with new entries in the restored data and no marker: no
  repair runs, the old `data/` opens, and the cleanup sets the numbered `restore-staging/` aside as `data.damaged-<ms>/` with its
  entries and log. Nothing is deleted, and the notice says that entries may be missing.
- An old marker next to a `restore-staging/` without a number and without `data/`: closed, nothing touched, in both modes.
- A `data.damaged-<ms>-unread/` next to a `restore-staging/` without a number: the message says that newer entries may be there, and
  the folder is `data.damaged-<now>/` afterwards, with the same content. If that rename fails, it is only reported. Next to a
  numbered `restore-staging/` the name stays. Other `data.damaged-*` folders keep their names in both cases.
- The start finishes the restore and has a pending migration: no copy is deleted. The next migration after it prunes as always.
- The same, but the migration fails on full storage, once and several times, and then "Erneut versuchen" reaches `ready`: no copy that
  was there before is deleted. Also if the rename landed although it reported a failure.
- The latch is held after a reload with only `restore-staging/` there: nothing is opened or renamed, and the app asks for a restart.
- The messages: undone with its own text, restored without a marker.

For #371 (running restore):

- Section 1: each fixed name, a link, a file at `snapshots/`, a failing `list` or `lstat`, at both looks. `data.damaged-*` is allowed.
- The app ends, a step fails and the user cancels at every step. After the next start `backups/` and `snapshots/` are as before, and
  there is either no `data/` or the complete restored one. Never an empty one or one without a number.
- No cleanup, no write to `backups/`, no copy in `snapshots/`, no marker, no `restore-check.started`, in every outcome.
- The order: attribute, latch, second look, check, number, close, rename. No rename while the connection may be open.
- The number fails, with the commit landed and not. The rename fails after it: restart, and the next start finishes it.
- After an undone restore the user can start another one, at once and after a restart.
- After success: the older manual backups survive the next backup, and `pending.zip` survives the next cleanup under its kept name.
- On a device (#59): the whole flow, and the end of the app right before the rename.

**Revisit** when files and folders can be synced (#156), or if support sees copies of lost data that a user missed later.

## Addendum 2026-12-28: when `restore-check.started` is created after all (#371)

The tests ask for "no `restore-check.started`, in every outcome". The check never creates it (section 2, R12). But a latch
that stays held works after a JavaScript reload only if a name on the device leads to it (ADR-0046 §5), and section 2 names
only `restore-staging/` without `data/`. If the running restore keeps its latch and that name is not there, the next runtime
would open `data/home.db` next to a connection that may still be open. So the restore then creates `restore-check.started`,
as the normal restore does:

- The database start after the rename left a connection that could not be closed, or the slot was taken by another start.
- A connection may be open, or an error came that no contract names, and `restore-staging/` is gone, something sits at `data/`,
  or that cannot be looked up.

In every other outcome the file is not created. It is empty and says nothing about the data: after a real restart the latch
is free, the start goes by the number as in section 3, and the file is deleted.

**Two limits of that last sentence** (added 2026-12-31, #525):

- **`data/` lies next to `restore-staging/`,** and there is no marker, `data.previous/` or `data.failed/`. The file starts a run of
  the repair, but the run finds nothing to repair and reads no number. The start opens `data/`, as section 7 describes.
- **The start then ends as `data-folder-unexpected`,** for example because that `data/` is empty and `snapshots/` holds copies, or
  because neither `data/` nor `restore-staging/` is there. Then no leftover cleanup runs, and `restore-check.started` stays. That
  costs one run of the repair at each start and puts no data at risk.
