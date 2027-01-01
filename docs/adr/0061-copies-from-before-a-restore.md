# ADR-0061: Recognise, share and delete the copies from before a restore

- **Status:** Proposed
- **Date:** 2027-01-01
- **Scope:** heimro (backup screen, support data, texts), home-core (one read-only function)
- **Decided by:** planner (agent), 2027-01-01, review by reviewer and security-reviewer in the PR
- **Founder gate:** no
- **Amends** (none of them is edited for it; marking them is a founder edit):
  - [ADR-0012](0012-backup-format-and-restore.md) §6: support data is offered outside the dead ends too, and then holds only
    these copies, no data folder (section 3 here)
  - [ADR-0051](0051-ways-out-when-the-data-folder-looks-unexpected.md) §2: support data holds copies from `snapshots/`
    in one more state, and in that state nothing else (section 3 here)
  - [ADR-0055](0055-mark-a-restored-database-before-it-is-used.md) §7: the app now reads the number in a copy
  - [ADR-0057](0057-restore-a-backup-without-existing-data.md) §5, "Consequences" and remaining risk 1: the user can get at
    the copies after the restore
- **Not changed:** [ADR-0029](0029-keep-old-data-when-the-safety-backup-is-missing.md) (it moves data folders and touches no
  copy), [ADR-0044](0044-document-picker-and-sharing-for-the-backup-screen.md) (only a finished support data ZIP is shared,
  never a database), the retention of [ADR-0012](0012-backup-format-and-restore.md), amendment 3
- **Related:** #452, #360, #515, #518, [ADR-0054](0054-keep-a-backup-made-from-other-data.md)

## Context

Before a migration the app copies `home.db` to `snapshots/pre-migration-<from>-<to>-<ms>.db`. After a restore the folder can
still hold copies of the data from before it. If `data/` was missing (ADR-0057), they may be all that is left of that data. They
are unencrypted and can hold entries the user has deleted for good. Only the retention deletes them, after a later migration.

The same folder also gets the copies of the restored data, and those are the only way back from a broken migration. The names
of both look alike. #452 asks how to tell them apart before the user may delete any.

**The sign is already there.** A passed restore writes its number (a time in ms) into the header of the restored database, before
the app uses it, and nothing changes it afterwards (ADR-0055 §1). `VACUUM INTO` copies the header. So every copy says which data
it was made from: the number of the restore that data came from, or none.

## Decision

**No new marker, file name or database field. A copy is from before the restore if the restore number in its header is lower than
the number of the open database, where no number counts as lower than any. A copy with a number is held back as long as another
data folder on the device has the same number.** Sharing adds one value to the support data manifest.

### 1. Which copies are offered

A copy is offered only if all of this holds:

1. The database slot is `ready`, and its open connection has a restore number (`readStoredRestoreNumber`: `number`).
2. Its name is one `parseSnapshotName` accepts, and it is a regular file at its own path (`lstat`, `realpath`).
3. Its first 100 bytes are a whole SQLite header. Both fields are 0 (no number), or they hold a valid number that is **lower** than
   the one of step 1.
4. If it has a number, no other data folder has the same one in `home.db`. That means every `data.damaged-*` and every rest of a
   restore under its first name (`data.previous/`, `data.failed/`, `data.discard/`, `restore-staging/`), never `data/` itself. If
   that is not certain, no copy with a number is offered: the document directory cannot be listed; the header of a `home.db`
   cannot be read, is cut short, is no SQLite header or holds field values no restore writes; or a `home.db` shows no number but has
   a log with content (ADR-0055, remaining risk 2).

Everything else counts as the app's own copy or as unclear, and is neither shown nor deleted: the same or a higher number, field
values no restore writes, a header that cannot be read or is cut short, a link, another name, a `.partial`.

**Why step 4.** A restore number is the time of the device (`Date.now()`), and nothing makes it grow. Restore A gets 2000 with a clock
that is fast, the clock is corrected, restore B gets 1000. The user adds entries, and an update makes a copy with 1000. Then a power
loss undoes the rename of B (ADR-0055 §6, case E), and the data with 2000 is open again. The copy with 1000 is lower, but holds newer
entries than the open data. In case E the restored data itself, with 1000 in its `home.db`, stays on the device: first as
`restore-staging/`, then as `data.damaged-<ms>/`, which only the user deletes. So the folder shows that the copy may be the newer one.

The step cannot tell this from a normal second restore, which also sets a folder with the earlier number aside. It then holds
that copy back too. That folder holds the same data, so nothing is out of reach: once the user has deleted it, the screen offers the
copy.

`restoreNumberOf` returns null both for "no number" and for values no restore writes, so it is not enough here. home-core gets a
pure, read-only function that returns `StoredRestoreNumber` for 100 header bytes, and null for bytes that are no header.

**Which copies are offered, and why the app's own never are:**

| Copy                                                                         | Its number | Offered                                 |
| ---------------------------------------------------------------------------- | ---------- | --------------------------------------- |
| of the open data, made by any update since the restore                       | the same   | never                                   |
| of the open data, kept after a failed migration                              | the same   | never                                   |
| made by the start that finishes a restore after an update (ADR-0057 §5)      | the same   | never                                   |
| of the open data, if it was never restored                                   | none       | never                                   |
| of the data from before the restore, never restored itself                   | none       | yes                                     |
| of the data from before the restore, itself from an earlier restore          | lower      | once no folder has its number           |
| the same, with a clock set back between the two restores                     | higher     | never (limit 1)                         |
| of restored data that a power loss took out of the app (ADR-0055 §6, case E) | higher     | never                                   |
| the same, with a clock set back between the two restores (step 4)            | lower      | not while its folder is there (limit 5) |

- **The third row holds** because that start opens the data only once the number is in it.
- **The check of a normal restore (R12)** could take a copy before the number is written. But it migrates only if the app was
  updated after R5, and R5 and R12 run in the same process with the same bundle. So there is no such copy. A change that lets R12
  migrate has to look at this table again.
- **The clock does not matter for the copies of the open data:** equal is equal, whatever time the name says. It matters only for
  which of two restores counts as the earlier one.

**It holds after every restore,** not only after one without `data/`. The number does not say which kind it was, and the answer is the
same: such a copy is of other data than the app has open, so it is no way back for it. After a normal restore that data is also in
the folder set aside or the safety backup, as long as the user keeps them.

### 2. Showing and deleting

- The backup screen shows each such copy with its size and the date from its name. It says that the copies are from before a
  restore, unencrypted, without photos and documents, may hold entries deleted for good, and may be all that is left of that data.
- If `snapshots/` cannot be listed, it says so. No copy means no section.
- After the user deleted a data folder, the screen reads the copies again (section 1, step 4).
- **One delete for all copies shown,** after a question. It goes through `eraseIfConfirmed`, like the delete of a data folder. Under
  the data lock it reads the list again by section 1, with the number of the connection that is open then. If names, sizes or
  modification times differ from what was shown, nothing is deleted and the screen reads again.
- Then, in one synchronous step with the delete: the slot still holds the same start, and `lstat` still shows each file as it was
  classified. Each copy goes with the native `unlink`, one file at a time. Never the folder: without it a lost `data/` would look
  like a first start (ADR-0049).
- **Nothing is deleted by the app itself for this.** The start and the leftover cleanup do not change, and neither does the retention.
  It may delete these copies earlier.

**Crashes and power loss.** There is no state to get wrong, since nothing is written. If the app ends midway, some copies are gone
and the rest is whole; the next list shows the rest. A delete that a power loss undoes brings the copy back to the list. The app's
own copies are in none of these steps.

### 3. Sharing

A database never goes to the share dialog (ADR-0012 §6, ADR-0044). So the copies go out in a support data ZIP:

- The manifest's `state` gets the value **`copies-before-restore`**. `format_version` stays 1, as with the value ADR-0051 added.
- With it the ZIP holds the manifest and the copies of section 1 as `snapshots/<name>`, chosen again under the data lock. **No data
  folder and no copy of the app's own:** the user shares old data here, not today's.
- **`missing.database_files`** counts what may belong in the ZIP but could not be read or judged. Only names `parseSnapshotName`
  accepts count:
  - counted: a copy of section 1 that cannot be read; one whose header cannot be read, is cut short, is no SQLite header or holds
    field values no restore writes; an entry that is no regular file;
  - not counted: a copy with the same or a higher number, and one that step 4 holds back. They were left out on purpose, and the
    screen does not offer them either.
- If `snapshots/` itself cannot be read, it counts in `missing.folders`, as today.
- **`nothing-found`** only if there is nothing to pack and nothing is counted as missing. With no copy to pack but something missing,
  it ends as `error` and writes no ZIP: one with the manifest alone helps nobody. Both are so today.
- Everything else stays: a new random folder in `<cache>/support/` for each ZIP, the space check, the deletion when the user leaves
  the screen and at every start. This is the one-time copy #452 asks for.
- In `data-folder-unexpected` support data packs every copy, as today.

The text before sharing says all of this:

- The file is no backup, and Heimro cannot restore it: it is for support.
- It is not encrypted. Everyone who gets the file can read everything in it.
- It can hold entries the user has deleted for good, and other people's contact data.

### 4. Texts that become wrong

They change in the same PR as the part of the screen that makes them wrong:

- `restoreWithoutData.confirmation.copies` says that these copies cannot be shared after the restore. It still advises to share
  first: a later update can delete the copies.
- `backup.privacy.updateCopies` says that the copies cannot be deleted in Heimro. That stays true only for those not offered.
- `backup.privacy.support` says that support data is offered if no backup can be made, and that it holds everything Heimro finds of
  the data. Sharing these copies is offered with a working app, and that ZIP holds only them.

## Data already on devices

- Nothing is migrated, and existing copies need no change. They have carried the raw header from the start, so copies made before
  this ADR are told apart as well, also after a restore that has already passed.
- A database that was never restored has no number: nothing is shown, as today.
- An app version without this ADR shows nothing. It never reads support data, so the new `state` is only for support.
- **Permanent** from the first release on: the value `copies-before-restore` and its meaning. The header fields already are
  (ADR-0055 §7). A change to the copy before a migration must keep both fields.

## Alternatives

- **A marker file or a list of names, written by the restore.** A power loss can lose it or bring it back apart from the data, and it
  would miss every restore before it. It says nothing the header does not.
- **Move or rename the old copies when a restore passes.** One more step that can end midway, a second name for the retention, the
  cleanup, support data and ADR-0053 to know, and wrong if the restore is undone by a power loss.
- **Compare the time in the name with the restore number.** Needs no read of the file, but a clock that was set back after the restore
  would put the app's own newest copy among the old ones. That is the one mistake this must not make.
- **Any other number, not only a lower one.** Also finds the copies with a higher number of limit 1. But in case E of ADR-0055 it would
  call the newest entries "from before the restore" and offer to delete them as soon as their folder is gone. If the clock
  was not set back, "lower" prevents that also without the folder. Step 4 alone only holds while the folder is there.
- **Only "lower", without step 4.** Wrong in case E if the clock was set back between the two restores.
- **Make the numbers grow:** a restore takes at least the number of the open data plus one. That would close the case of step 4 also
  without the folder, but only for restores made from then on, not for the numbers already on devices. The number is also the
  `created_at` of the marker and names `data.damaged-<ms>/`, so it changes ADR-0055. Possible later as a second line.
- **The `device_id`.** A normal restore keeps it (R7), and reading it means opening the copy with SQLite.
- **Offer them only after a restore without `data/`.** Needs a stored sign for the kind of restore, and would leave the same
  unencrypted copies out of reach after every other one.
- **Delete them automatically.** They may be the last copy of the lost data.
- **Pack them in support data in every state.** ADR-0051 rejected that for its size, and the user would share today's data to
  hand over the old.

## Consequences

- The user can see, share and delete what is left of the data from before a restore. This closes the privacy gap of ADR-0057.
- The rule needs a read of 100 bytes per copy and per data folder set aside, only for the backup screen and for the delete and the
  ZIP. The start reads nothing new.
- Once these copies are deleted, `snapshots/` can be empty. Then it is no sign of earlier data any more if only an empty `data/`
  comes back (ADR-0057 §7, last case but one). No data is deleted in that case either.
- A later "Delete all data" still has to include all of `snapshots/`.
- Hard limits: no network, no cost, no dependency, no native code. Data leaves the device only when the user shares the ZIP.

### Limits

1. **A copy that is unclear, or has a higher number, cannot be deleted by the user.** It takes a damaged header, a clock that was set
   back between two restores, or a restore undone by a power loss. The retention deletes such a copy after later updates. In doubt a
   copy may be the app's own.
2. **If the open database has lost its number** (ADR-0055, remaining risks 2 and 3), nothing is offered.
3. **While the app is in safe mode** nothing is offered, also if the connection is open: a failed migration is when the app needs its
   copies.
4. **The retention can delete these copies before the user shared them** (ADR-0057 §5). That does not change.
5. **Step 4 needs the folder.** In the case it is for, the copy with the newer entries is offered as "from before a restore" once the folder
   is gone. That takes a clock set back between two restores, a power loss that undoes the second, and one of these:
   - The user deleted the folder. It held all that the copy holds, except what the user deleted since, and the
     question before that delete says that it can be the only copy.
   - The storage lost the whole folder (ADR-0055, remaining risk 4). Then the copy may be all that is left of the entries.

   Accepted: nothing left on the device tells this copy from an old one, and to hold back every copy with a number would keep the
   unencrypted copies of each earlier restore out of reach. Nothing is deleted without the question, which says that the copies may
   be all that is left of that data, and they can be shared first.

6. **A folder that leaves step 4 uncertain holds back every copy with a number,** until the user deletes that folder or it can be read
   again. Copies without a number are still offered.

### Checked and not checked

- **On real SQLite** (throwaway test with home-core's `writeSnapshot` and `writeRestoreNumber`, on better-sqlite3 and on the stand-in
  for expo-sqlite, not in the repo): a copy made before the number has none, one made after it has the number in its first 100
  bytes, also if the number of the live database is only in the log.
- **Read in the code on `main`:** every writer of `snapshots/` (only the migration runner), every delete there (the runner, the
  retention, the undo of R12, the cleanup of `.partial` files), the order of number and start in both restores and in the repair; that the
  number is `Date.now()` in both restores and is compared with no earlier one; when support data ends as `nothing-found`.
- **Not checked:** anything on a device. The cases after a power loss, also that of step 4, are derived.

### Tests

- Each row of the table in section 1, with copies made by the real runner; also with a clock set back and with two restores in a row.
- The sequence of step 4: restore A (2000), clock set back, restore B (1000), new entries, an update with its copy, case E. The copy with
  1000 is not offered, not deleted and not in the ZIP, both while the folder is `restore-staging/` and once it is `data.damaged-<ms>/`.
  After the user deleted the folder it is offered (limit 5).
- Step 4 otherwise: a normal second restore, before and after its folder is deleted; the document directory cannot be listed; a folder
  with an unreadable header, and one without a number but with a log with content. Copies without a number are offered in all of them.
- Nothing is offered without a number, with invalid fields in the open database, in safe mode and in `data-folder-unexpected`.
- A cut, unreadable or foreign header, a link, a folder, a `.partial`: not offered, and still there after the delete.
- The delete: a copy changed, added or gone since it was shown; another start took the slot; one `unlink` fails; the app ends after
  each one. The app's own copies and every other entry are byte for byte as before, and `snapshots/` is still there.
- After the delete an update migrates, takes its copy and prunes as always.
- The ZIP: exactly the copies of section 1, no data folder; its manifest; each kind of copy that is counted and that is not
  (section 3); `nothing-found` only with nothing missing; the other states are unchanged.

**Revisit** if a restore ever migrates before it writes its number, or if the copy before a migration is made in another way than
`VACUUM INTO`.

## Addendum 2027-01-01: two limits of step 4, and what counts as a data folder (#732)

**Limit 5, one more way to it.** The folder can also be there and no longer show its number: the storage broke its promise, and
the number is gone from `home.db` and from the log (ADR-0055, remaining risk 3). The folder then looks like data that was never
restored, and the copy with the newer entries is offered although its folder is there. Accepted for the reasons of limit 5: nothing
on the device shows the number any more, and nothing is deleted without the question.

**Limit 7: a copy that step 4 holds back stays out of reach while its folder is there.** Section 1 says that the folder holds the
same data, "so nothing is out of reach". That is too strong:

- While the app has its data open, the user can only delete a folder set aside, not share it. So neither the folder nor the copy can
  be shared. The copy can be once the user has deleted the folder.
- Until then the copy stays hidden. It is unencrypted, and it can hold entries the user has deleted for good since. The
  screen does not name it.

Accepted: the other way, to offer the copy while the folder is there, could delete the newest entries (section 1, "Why step 4").

**What step 4 looks at,** as it is built:

- **Every name that starts with `data.damaged-`** counts, also one the app does not write, and each of the four first names.
- **Uncertain, besides the cases of section 1:** a log with content without a `home.db`; a link, a file or another entry at one of
  these names or instead of `home.db` or its log; a folder that is renamed during the read.
- **`readRestoreNumber` is not used for it.** It reports a foreign header and values no restore writes as "no number".
- **No `snapshots/` at all** means that there is no copy, not that the folder cannot be listed.

## Addendum 2027-01-01: entries the app does not show, and a copy without a time (#733)

**Limits 6 and 7 also hold for entries the app does not show:** a name that starts with `data.damaged-` but is none the app writes,
and a link or a file under the name of a data folder. The user cannot delete them in the app. While such an entry holds them
back, the copies with a number stay hidden until the retention deletes them.

**The delete of section 2 needs a known modification time for every copy.** If one is unknown, nothing is deleted: a file swapped for
one of the same size would look the same.
