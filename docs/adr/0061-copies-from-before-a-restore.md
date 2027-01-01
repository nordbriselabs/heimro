# ADR-0061: Recognise, share and delete the copies from before a restore

- **Status:** Proposed
- **Date:** 2027-01-01
- **Scope:** heimro (backup screen, support data, texts), home-core (one read-only function)
- **Decided by:** planner (agent), 2027-01-01, review by reviewer and security-reviewer in the PR
- **Founder gate:** no
- **Amends** (none of them is edited for it; marking them is a founder edit):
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
the number of the open database, where no number counts as lower than any.** Sharing adds one value to the support data
manifest.

### 1. Which copies are offered

A copy is offered only if all of this holds:

1. The database slot is `ready`, and its open connection has a restore number (`readStoredRestoreNumber`: `number`).
2. Its name is one `parseSnapshotName` accepts, and it is a regular file at its own path (`lstat`, `realpath`).
3. Its first 100 bytes are a whole SQLite header. Both fields are 0 (no number), or they hold a valid number that is **lower** than
   the one of step 1.

Everything else counts as the app's own copy or as unclear, and is neither shown nor deleted: the same or a higher number, field
values no restore writes, a header that cannot be read or is cut short, a link, another name, a `.partial`.

`restoreNumberOf` returns null both for "no number" and for values no restore writes, so it is not enough here. home-core gets a
pure, read-only function that returns `StoredRestoreNumber` for 100 header bytes, and null for bytes that are no header.

**Why the app's own copies are never offered:**

| Copy                                                                         | Its number | Offered |
| ---------------------------------------------------------------------------- | ---------- | ------- |
| of the open data, made by any update since the restore                       | the same   | never   |
| of the open data, kept after a failed migration                              | the same   | never   |
| made by the start that finishes a restore after an update (ADR-0057 §5)      | the same   | never   |
| of the open data, if it was never restored                                   | none       | never   |
| of the data from before the restore, never restored itself                   | none       | yes     |
| of the data from before the restore, itself from an earlier restore          | lower      | yes     |
| of restored data that a power loss took out of the app (ADR-0055 §6, case E) | higher     | never   |

- **The third row holds** because that start opens the data only once the number is in it.
- **The check of a normal restore (R12)** could take a copy before the number is written. But it migrates only if the app was
  updated after R5, and R5 and R12 run in the same process with the same bundle. So there is no such copy. A change that lets R12
  migrate has to look at this table again.
- **The clock does not matter for the app's own copies:** equal is equal, whatever time the name says.

**It holds after every restore,** not only after one without `data/`. The number does not say which kind it was, and the answer is the
same: such a copy is of other data than the app has open, so it is no way back for it. After a normal restore that data is also in
the folder set aside or the safety backup, as long as the user keeps them. What the screen says is true in both cases.

### 2. Showing and deleting

- The backup screen shows each such copy with its size and the date from its name. It says that the copies are from before a
  restore, unencrypted, without photos and documents, may hold entries deleted for good, and may be all that is left of that data.
- If `snapshots/` cannot be listed, it says so. No copy means no section.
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
- A copy of section 1 that cannot be read counts in `missing.database_files`, and so does one whose header cannot be read: it may
  belong there. A copy that surely is the app's own is not counted. Nothing to pack is `nothing-found`.
- Everything else stays: a new random folder in `<cache>/support/` for each ZIP, the space check, the deletion when the user leaves
  the screen and at every start. This is the one-time copy #452 asks for.
- In `data-folder-unexpected` support data packs every copy, as today.

The text before sharing says that the file is unencrypted and no backup, and that Heimro cannot restore it: it is for support.

### 4. Texts that become wrong

Two texts say that these copies cannot be shared after the restore (`restoreWithoutData.confirmation.copies`) or cannot be deleted
in Heimro (`backup.privacy.updateCopies`). They change in the same PR as the part of the screen that makes them wrong. The
confirmation still advises to share first: a later update can delete the copies.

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
- **Any other number, not only a lower one.** Also finds the copies of the limits below. But in case E of ADR-0055 it would call the
  newest entries "from before the restore" and offer to delete them.
- **The `device_id`.** A normal restore keeps it (R7), and reading it means opening the copy with SQLite.
- **Offer them only after a restore without `data/`.** Needs a stored sign for the kind of restore, and would leave the same
  unencrypted copies out of reach after every other one.
- **Delete them automatically.** They may be the last copy of the lost data.
- **Pack them in support data in every state.** ADR-0051 rejected that for its size, and the user would share today's data to
  hand over the old.

## Consequences

- The user can see, share and delete what is left of the data from before a restore. This closes the privacy gap of ADR-0057.
- The rule needs a read of 100 bytes per copy, only on the backup screen and under the data lock. The start reads nothing new.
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

### Checked and not checked

- **On real SQLite** (throwaway test with home-core's `writeSnapshot` and `writeRestoreNumber`, on better-sqlite3 and on the stand-in
  for expo-sqlite, not in the repo): a copy made before the number has none, one made after it has the number in its first 100
  bytes, also if the number of the live database is only in the log.
- **Read in the code on `main`:** every writer of `snapshots/` (only the migration runner), every delete there (the runner, the
  retention, the undo of R12, the cleanup of `.partial` files), the order of number and start in both restores and in the repair.
- **Not checked:** anything on a device. The cases after a power loss are derived.

### Tests

- Each row of the table in section 1, with copies made by the real runner; also with a clock set back and with two restores in a row.
- Nothing is offered without a number, with invalid fields in the open database, in safe mode and in `data-folder-unexpected`.
- A cut, unreadable or foreign header, a link, a folder, a `.partial`: not offered, and still there after the delete.
- The delete: a copy changed, added or gone since it was shown; another start took the slot; one `unlink` fails; the app ends after
  each one. The app's own copies and every other entry are byte for byte as before, and `snapshots/` is still there.
- After the delete an update migrates, takes its copy and prunes as always.
- The ZIP: exactly the copies of section 1, no data folder; its manifest; an unreadable copy is counted; the other states are
  unchanged.

**Revisit** if a restore ever migrates before it writes its number, or if the copy before a migration is made in another way than
`VACUUM INTO`.
