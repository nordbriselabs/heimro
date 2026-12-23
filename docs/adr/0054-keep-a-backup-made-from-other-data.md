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
- **Related:** #400, #290, #314,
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
- **Not covered:** a restore normally replaces the data but not the `device_id`. Backups made before
  it still count as the same origin and are replaced; `safety.zip` holds that data (ADR-0034 §2).
  `safety.zip` itself is still replaced by the next restore.
- An empty `data/` next to earlier data no longer starts as a first start (ADR-0053 point 1a). If only
  `backups/` is left, the app still starts empty, and this ADR keeps the backups.
- **Residual risk:** as in ADR-0048 §3, nothing guarantees that a `keep.mark` survives a power loss
  right after the rename.
- **Compatibility:** ZIP, manifest and schema do not change. An app version without this ADR ignores
  the origin marker. The name `origin-<device_id>.mark` and its meaning are permanent.
