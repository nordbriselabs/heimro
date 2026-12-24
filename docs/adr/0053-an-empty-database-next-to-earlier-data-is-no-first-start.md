# ADR-0053: An empty `home.db` next to earlier data is no first start

- **Status:** Proposed
- **Date:** 2026-12-23
- **Scope:** heimro (app start, R0 of a restore)
- **Decided by:** pending – written by implementer (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends** (none of them is edited for it; marking them is a founder edit):
  - [ADR-0012](0012-backup-format-and-restore.md) §5 (row "normal start" of the start table)
  - [ADR-0051](0051-ways-out-when-the-data-folder-looks-unexpected.md), Context: one more state ends
    as `data-folder-unexpected`
  - [ADR-0055](0055-mark-a-restored-database-before-it-is-used.md) §4: the name of a `restore-staging/`
    that is set aside (addendum of #419)
- **Related:** #395, #388, #419; [ADR-0046](0046-native-file-checks-in-the-start-repair.md) §1,
  [ADR-0049](0049-snapshots-without-data-is-no-first-start.md),
  [ADR-0052](0052-folder-fallback-only-for-an-unreadable-database.md) (names the bug)

## Context

The start checked only that `data/home.db` is a file. If it has 0 bytes, SQLite makes it a new
database. That is right after a first start that ended before SQLite wrote its first page. Next to
older data it is wrong: the app looks empty, SQLite deletes a `home.db-wal` that can hold the last
changes, and the next manual backup replaces the last good one.

## Decision

**1. An empty `home.db` is opened only if nothing shows earlier data.** Otherwise the start ends as
`data-folder-unexpected` and opens, creates and deletes nothing. Each of these shows earlier data,
since a first start that ended early does not leave it:

- `data/files/`: created with the first stored file, which needs an open database;
- a `data/home.db-wal` with content: SQLite writes to it only once `home.db` has its first page;
- any entry in `snapshots/`: a copy is taken only of a database that was migrated before;
- any `data.*` folder: only a restore leaves one, and it already rules out a first start.

`home.db-journal`, an empty WAL, `home.db-shm` and an empty `snapshots/` are left by a first start that
ended early and do not count. `restore-staging/` does not count either: a restore that ends before R9
can leave it next to any `data/`.

**1a. The same holds for an empty `data/` without `home.db`** (addendum 2026-12-23, #400). The start
creates a new database in it only if none of the signs above is there. A first start that ended between
creating `data/` and creating `home.db` leaves at most an empty `data/` and an empty `snapshots/`, so
it goes on as before. The names in `data/` are looked up although its list is empty, as in point 2.

**2. A size that cannot be read is never 0.** `File.size` of expo-file-system 58 answers 0 for every
error. So the start believes a 0 only if an open handle of the file says the same; if not, it ends as
`unexpected` with "Erneut versuchen". It needs no native module of ours (ADR-0046 §1). `Paths.info`
says "missing" for an entry it may not read, so names in `data/` are listed as well as looked up.

**3. The look before R0 (#390) follows the same rules**, with the size from `lstat`.

**4. The ways out are those of ADR-0051 points 1 to 5. A restore stays refused in this state**, as its
point 6 has it. The safety backup (R8) refuses an empty `home.db`, so the old data could only be kept
as a folder, and the photos and the WAL in it may be all that is left. Offering that needs the
confirmation and rules of ADR-0052, and R0 would have to skip the leftover cleanup. That is a change of
its own.

## Alternatives

- **Refuse every empty `home.db`** – locks out users whose first start ended early.
- **Count `backups/` too** – a finished backup also shows earlier data, but telling it from an empty or
  unfinished folder needs a deeper look before the first screen, and ADR-0012 §5 does not count it for a
  first start either. ADR-0054 keeps the backups that are there instead (#400).
- **Set the empty file aside and start anew** – hides the loss.

## Consequences

- The app no longer hides lost data behind an empty database, and the WAL stays for support.
- **Remaining gap:** if only `backups/` is left next to the empty file or the empty `data/`, the app
  still starts empty. No new backup replaces the ones that are there (ADR-0054).
- **Remaining gap – incomplete lists:** on Android a folder that cannot be read is listed as empty
  (#333), and a list may end early without an error (#335). Names that are not fixed cannot be looked
  up, so a copy in `snapshots/` or a `data.damaged-<ms>/` that the list lacks does not count. It
  matters only if no other sign is there.
- **Assumption:** that the WAL has content only after the first page of `home.db` is stored holds after
  a power loss only if the device honours the sync. If it does not, a first start that ended very early
  may be refused. That is the safe direction: nothing is deleted, and the ways out remain.
- A normal start reads one size more; the other looks happen only if `home.db` or `data/` is
  empty.
- **Residual risk – refused although nothing is left to protect:** a state no known path creates, such
  as an empty `data/files/`. The ways out remain.
- Not verified on a device: what the two platforms answer for a file they cannot read. Read in the
  installed sources of expo-file-system 58.
- Compatibility: no stored data, schema or format changes.

## Addendum 2026-12-24: a staged restore the app never used (#419)

Where this addendum and the text above differ, the addendum holds.

### Why

Point 1 leaves `restore-staging/` out, because an interrupted restore leaves it next to any `data/`. Since
[ADR-0055](0055-mark-a-restored-database-before-it-is-used.md) §4 the cleanup renames that folder to
`data.damaged-<ms>/`, and then it counts as earlier data. On a new device whose `home.db` stayed empty,
for example because storage was full, one interrupted restore was enough: from the second start on the app
ended as `data-folder-unexpected` and refused every restore. Nothing was lost and the picked backup was
untouched, but the user could not get to it any more.

The content of a `data.damaged-<ms>/` cannot settle it later. Old data that was never restored has no
number either, and its log can be empty. Only the cleanup knows that the folder was `restore-staging/`.

### Decision

**1. The cleanup keeps what it knows in the name.** It renames `restore-staging/` to
`data.damaged-<ms>-unused/` if the app surely never used it as its data, and to `data.damaged-<ms>/`
otherwise. "Surely" means all of this, read right before the rename:

- `home.db-wal` is missing or an empty file;
- the first 100 bytes of `home.db` pass the check of R2 (`checkRestoreHeader`), so they are a database
  header without a number, or `home.db` is an empty file and there is no `files/` next to it.

The proof rests on ADR-0055 §1: a restore writes its number and syncs it into `home.db` before the app gets
the data, so entries added later are in the log or in a file that has the number. R2 writes `home.db` whole
before it creates `files/`, so an empty one alone is a restore that had just begun. With `files/` it is not,
and point 1 above takes the same state in `data/` for earlier data.

**2. Everything else counts as used:** a number, a log with content, an empty `home.db` next to `files/`, a
missing `home.db`, one cut short or with another header, and any of these reads that fails, a link included. A failed read is reported and does
not stop the cleanup.

**3. `data.damaged-<ms>-unused/` is no sign of earlier data** for points 1 and 1a. Every other `data.*` name
still is, also one that only resembles it. Without a `data/` folder it still rules out a first start.

**4. Nothing else changes.** ADR-0055 §4 holds: the folder is renamed, never deleted, and only the user
deletes it. The name decides about the start, never about a delete. It keeps the prefix `data.damaged-`.
Support data packs the folder, and the backup screen (#290) has to list it like the others.

**Played through.** The rename is one step, so name and folder cannot come apart. If the app ends before it, or
a power loss undoes it, `restore-staging/` is there again and the next cleanup looks again. No code gives such
a folder another name later. Several interrupted restores leave several of them, and none locks the app.

### Alternatives

- **Look into `data.damaged-<ms>/` at the start** – cannot tell a staged backup from old data, see above.
- **A marker file in the folder** – a second write, which can fail on full storage, the usual way into this
  state, and which a power loss can separate from the rename.
- **Leave `restore-staging/` where it is next to an empty `home.db`** – the next restore needs the name.
- **Allow a restore in `data-folder-unexpected`** – against point 4, and without a restore the app would stay
  closed.
- **Delete the folder** – against ADR-0055 §4.

### Consequences

- An interrupted restore on a new device no longer locks the user out, except in the two gaps below. The
  restore can be started again, and a start that can create the database goes on as a first start.
- **Remaining gap – a log with content:** the check of the staged database writes to it, and only closing its
  connection empties the log. A log that is left looks like one that holds entries, so the folder counts as
  used and the app is locked as before. To tell the two apart, the cleanup would have to look for the number in
  the log. Three ways lead there:
  - the app ends in R5, which migrates a backup of an older schema, or later before the close;
  - the app ends between the commit of R7 and the close. This can happen in every restore: R7 replaces the
    `device_local` rows, and a backup of the app brings some along;
  - the close fails. The restore then keeps the folder on purpose, since the connection may still be open
    (`checkStaging`).
- **Remaining gap – an empty `home.db` next to `files/`:** the price of being careful in point 1. A power loss
  can leave a staging like this that the app never used, if the storage had the files but not yet the
  database. It counts as used, and the app is locked as before.
- **Residual risk – number and log are both gone:** a used folder is then named `-unused`, and next to an empty
  `home.db` the app starts empty. The folder is still there, and the backup screen lists it (#290). Two ways
  lead there:
  - the storage breaks its promise (ADR-0055, remaining risk 3);
  - the app ends in the checkpoint of the number, before it is synced (ADR-0055, remaining risk 2).
    `checkpoint_fullfsync` is on only while the number is written. The next start goes forward, and a later
    checkpoint syncs without it and empties the log. A power loss can then take the number out of `home.db`
    and undo the renames.
- **Compatibility:** the new name and its meaning are permanent. A folder that was set aside before keeps its
  name and counts as earlier data. No app version has been released with either.
- Not verified on a device.
