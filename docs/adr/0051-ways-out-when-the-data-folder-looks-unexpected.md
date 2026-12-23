# ADR-0051: Ways out when the data folder looks unexpected at the start

- **Status:** Proposed
- **Date:** 2026-12-23
- **Scope:** heimro (Home, backup screen, support data)
- **Decided by:** pending – written by implementer (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends** (none of them is edited for it; marking them is a founder edit):
  - [ADR-0012](0012-backup-format-and-restore.md) §6 "Support data" (what it packs and when it is
    offered) and §9 (one more dead end with ways out)
  - [ADR-0049](0049-snapshots-without-data-is-no-first-start.md), Consequences: the message now has
    a button, and the copies in `snapshots/` can be reached
  - [ADR-0050](0050-support-data-with-missing-entries.md) §1 and §2: what `database_files` counts
- **Related:** #342, #305, #287, #289; [ADR-0044](0044-document-picker-and-sharing-for-the-backup-screen.md)
  (sharing), [ADR-0025](0025-lazy-file-stat-in-the-start-cleanup.md) (start cleanup)

## Context

The start ends as `data-folder-unexpected` for a restore marker, a leftover of a swap, a `data/`
without `home.db`, or `snapshots/` without `data/` (ADR-0049). The app cannot tell whether the old
data is still there. If it is not, restarting and updating do not help, and the last copy may lie in
`backups/` or `snapshots/`. No button led to either, and support data did not pack `snapshots/`.

It also ends that way if a file sits at `snapshots/` while `data/` itself is fine or empty. For this
case the start still recorded its data-folder check as `ready`. So the start cleanup ran its leftover
cleanup, as after a normal start, and could delete older manual backups and `pending.zip`. With an
empty `data/`, `pending.zip` may be the last copy.

## Decision

**1. Ways out.** In this state Home shows the message with a button to the backup screen. That screen
offers at once, without a failed backup first: every finished manual backup, a one-time copy of
`safety.zip` and `pending.zip`, support data, and the support draft with the code
`data-folder-unexpected`. It offers no new backup. If it finds no backup, it says so. #305 uses the
same view of the screen for `restore-recovery-failed`.

**2. Support data packs `snapshots/`, in this state only.** The manifest's `state` gets the value
`data-folder-unexpected`. With it, the ZIP also holds every finished copy before a migration as
`snapshots/pre-migration-<from>-<to>-<ms>.db`, after the data folders. A `.partial` or a side file of
SQLite is not packed and not counted. Links, unreadable entries and wrong sizes are treated as in
ADR-0050; a copy that is there but not in the ZIP counts in `database_files`. A copy never changes
once written, so a wrong size leaves it out instead of ending the write. `format_version` stays 1, as
for the fields ADR-0050 added.

**3. Nothing to pack** ends the write with the reason `nothing-found`, in every state, instead of a
ZIP with the manifest alone. The message names the support as the next step. The note before sharing
has its own text for `data-folder-unexpected`: it says that photos and documents may be missing,
since without `data/` the ZIP holds copies of the database only and `missing` stays 0.

**4. Nothing is deleted.** Sharing only reads `data/`, `data.*`, `snapshots/` and `backups/`, and
writes only to `<cache>/support/` and `<cache>/shared-backup/`. It takes the data lock directly, never
through `runDataOperation`, whose leftover cleanup would delete older backups and `pending.zip`. A
test runs the real start, the start cleanup and all ways out over real files and compares the document
directory before and after.

The start cleanup deletes no backup either: the start records its check as `ready` only if `snapshots/`
passed as well. A file there is `unexpected`, and a check that threw leaves no result. In both cases the
leftover cleanup does not run (ADR-0025 §1). Tests run the start and the start cleanup with a file at
`snapshots/`, an older manual backup and `pending.zip`, with `home.db` and with an empty `data/`.

**5. No text advises deleting the app or its data.** The message advises against it, because the last
copy may lie on the device. If nothing is left, the support is the next step.

**6. Restoring a backup in this state** is safe only for `snapshots/` without `data/`, any `data.*`
folder, `restore-staging/` or a marker. It is not offered before #287 and #289 meet these conditions:

- The state is confirmed with the native listing, which throws on every error, and by looking up the
  fixed names, right before the restore and again before the marker. Any other `data-folder-unexpected`
  state refuses the restore.
- R0 does not run the leftover cleanup: it would delete older backups and `pending.zip`.
- There is no data for a safety backup (R8), so none is made and `safety.zip` stays as it is.
- `data/` is not created before the marker is written. An empty `data/` after a crash would look like
  a first start and hide the loss.
- R11 has no `data/` to move aside. The marker says so, and the start table of ADR-0012 §5 gets rows
  for it. A rollback or an undo ends in the state from before: no `data/`, `snapshots/` untouched. This
  changes the marker format, so it needs its own ADR.
- The copies in `snapshots/` that were there before stay after the restore, also when R12 migrates.
  The retention would otherwise delete the oldest of them.
- The confirmation says that older data may still be on the device, and offers the ways out of point 1
  first.

## Alternatives

- **Pack `snapshots/` in every support data file** – up to three more copies of the database and more
  free storage needed, although `home.db` is there in the other states.
- **A field of its own for missing copies** – `state` and the ZIP's entries already tell support
  whether a copy or `home.db` is missing.
- **Share the copies as single files** – a database is never passed to the share dialog (ADR-0012 §6).
- **Block the whole app with one full-screen message** – the tabs show nothing in this state, but a
  screen of its own would need a second wiring of the same ways out.
- **Offer "Backup wiederherstellen" now** – the restore does not exist yet, and point 6 is not solved.

## Consequences

- The copies in `snapshots/` can reach support. They are as sensitive as `home.db` and can hold
  entries deleted for good since; the note before sharing already says both.
- Support data in this state needs free storage for the copies as well.
- The trash and the screens below Home still show the general message "Daten nicht geladen", without a
  button to the backups. They are only reached past Home or through a link.
- Revisit the entry on Home when safe mode gets its own screen (#3).
