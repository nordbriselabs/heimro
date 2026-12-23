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
- **Related:** #395, #388; [ADR-0046](0046-native-file-checks-in-the-start-repair.md) §1,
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
