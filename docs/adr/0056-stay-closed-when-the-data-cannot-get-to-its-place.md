# ADR-0056: Stay closed when the complete data cannot get to `data/`

- **Status:** Proposed
- **Date:** 2026-12-24
- **Scope:** heimro (start repair, running restore, ways out)
- **Decided by:** pending – written by implementer (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends:** nothing. It decides what the addendum of
  [ADR-0012](0012-backup-format-and-restore.md) on #407 left open, and keeps
  [ADR-0055](0055-mark-a-restored-database-before-it-is-used.md) §3 and §4 as they are
- **Related:** #431, #407, #430, #289, #290, #156;
  [ADR-0029](0029-keep-old-data-when-the-safety-backup-is-missing.md),
  [ADR-0046](0046-native-file-checks-in-the-start-repair.md),
  [ADR-0051](0051-ways-out-when-the-data-folder-looks-unexpected.md),
  [ADR-0052](0052-folder-fallback-only-for-an-unreadable-database.md)

## Context

The app opens only `data/`. A restore and the start repair bring the data that wins to that name by a rename.
If one of these renames fails at every start, the right data is complete on the device under another name, and
every start ends in `restore-recovery-failed`.

"Wins" is the rule of ADR-0055 §3: restored data with a number wins; without a number, the old data wins.

| Case | What cannot be renamed, and when                                                                                                                                         | The data that wins is in               |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| 1    | `data/` with unchecked data, away from its name. Running restore: `rollback-failed`; start: `data-aside`                                                                 | `data.previous/`                       |
| 2    | `data.previous/` to `data/`. Running restore: `rollback-previous`, `undo-previous`; start: `previous-to-data`                                                            | `data.previous/`                       |
| 3a   | `restore-staging/` with a number to `data/`. Start: `staging-to-data`                                                                                                    | `restore-staging/`                     |
| 3b   | `data/`, which has to make room for that staging. Start: `data-aside`                                                                                                    | `restore-staging/`                     |
| 3c   | `data.discard/` to `data/`, as the last data set. Start: `discard-to-data`                                                                                               | `data.discard/`                        |
| 3d   | `restore-staging/` with an unreadable header, next to a sign of a restore. The automatic run ends in `read-number`, "Erneut versuchen" in `staging-aside` if it is stuck | unknown: the staging may have a number |

What matters for the decision:

- **All this is derived from the code.** Nobody has seen it on a device, and no user can start a restore yet
  (#289).
- **The fault has to begin between two renames.** In cases 1 and 2 the same run has renamed the same folder
  shortly before. In case 3 a restore had passed, and a power loss then took its renames back.
- **Many causes would stop the open, too.** If the file system is read-only, SQLite cannot write in any folder.
  A full disk can also stop a rename (`ENOSPC` in the manual of `rename`), but goes away once storage is free.
  Only a fault of this one folder that still allows writing in it would leave the app closed without need.
- **Closing loses nothing.** No start deletes a data folder, and the next start tries the rename again.

## Decision

**The app stays closed in all these cases. It opens data only in `data/`, copies no data set, and stores no note
about another folder.** The start repair keeps trying the rename at every start and at "Erneut versuchen". The
ways out stay those of ADR-0012 §9, with two gaps to close (below).

The reason is the balance of risks. Staying closed costs the user time in a very rare case, and a later version can
still open the data, because all of it is kept. Opening another folder changes almost every file access of the app
(table below). A mistake there would hit data that is healthy today, and entries in the wrong folder cannot be
taken back.

### The cases one by one

| Case                                    | Decision                                                                                                                                                                                                                                              |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1: `data/` is stuck                     | Closed. `data/` holds data that did not pass its check, so it must not open. A copy has no place, since the name is taken.                                                                                                                            |
| 2: `data.previous/` is stuck            | Closed. A copy in `data/` would lose against `data.previous/` at the next start, unless it has a number from an earlier restore.                                                                                                                      |
| 3a: numbered `restore-staging/` stuck   | Closed. The old data must not open, also if it is still in `data/`. A numbered staging wins over any `data/`, so also over a copy of itself that already has new entries.                                                                             |
| 3b: `data/` makes no room for it        | Closed, as case 1.                                                                                                                                                                                                                                    |
| 3c: `data.discard/` stuck               | Closed. Here a copy would win at the next start, but the other reasons against a copy hold, and one more way for one rare name is not worth it.                                                                                                       |
| 3d: unreadable `restore-staging/` stuck | Closed while a marker, `data.previous/` or `data.failed/` is there, or `data/` is missing: nobody knows which data wins. Without these signs and with a `data/`, nothing asks for a repair, and `data/` opens. That is case E of ADR-0055, unchanged. |

### Why nothing can go wrong while it is closed

- **No second data set with new entries.** The database slot holds `restore-recovery-failed`. No database is
  opened, repositories refuse, and no backup, restore, leftover cleanup or housekeeping runs. So no folder gets a new
  entry, and every sign the next start decides by stays as it is.
- **No half-copied folder is opened,** because no code copies a data set to a folder it could open.
- **The app ends, or the power fails, at any step.** The repair only renames whole folders and deletes the markers
  last. Every state between two steps leads the next run to the same data (ADR-0055 §3). A rename that a power loss
  takes back is done again, or fails again and the app stays closed.
- **Earlier entries survive the start at which the rename works again.** The folder that wins can hold entries from
  before, if a power loss brought back an old state. The rename moves the folder as a whole, so they come with it. There are no entries from the closed time.
- **Limits, unchanged:** the number itself is lost, or both renames are taken back without a marker (ADR-0055,
  remaining risks 1 to 4). The entries are then set aside, not deleted.

### Storage

- **Staying closed needs none.** Renames copy nothing, and the folders are on the device already.
- **The ways out need it.** Support data needs the size of all data folders it packs, the copy of a safety backup the
  size of that ZIP, each plus the reserve of 200 MB. If there is less, the app reports `insufficient-storage` and writes
  nothing. The data stays as it is, and the app never offers to delete a backup for it (ADR-0012 §7).

## Ways out while the app is closed

1. **"Erneut versuchen"**, closing the app completely, restarting the phone, freeing storage. If the fault is gone,
   the start opens the data that wins.
2. **Updating the app.** All data is kept, so a later version can open it.
3. **Sharing a backup.** The backup screen offers the finished manual backups, `safety.zip` and `pending.zip`. Once
   #289 is there, a new installation, for example on another phone, can restore such a file.
4. **Sharing support data.** It includes `data/`, `data.previous/`, `data.failed/`, `data.discard/`,
   `data.damaged-*/` and `restore-staging/`: each database, its log and the files. Photos and documents can be opened
   with any unzip tool. The app cannot restore it.
5. **Contacting support.** The mail names the failed step, for example `staging-to-data`.

The screens tell the user not to delete or reinstall the app. That stays right: only the device surely has everything.

**What each backup holds:**

| Case                        | Old data                                                                                         | Restored data                               |
| --------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| 1 and 2, safety backup made | `pending.zip`, complete as of the restore: writes are blocked from R0 on                         | not wanted; the picked file is unchanged    |
| 1 and 2, folder fallback    | **no backup of this state**; earlier manual backups or an earlier `safety.zip`, if there are any | not wanted; the picked file is unchanged    |
| 3a, 3b, 3d                  | `pending.zip` or `safety.zip`; after the folder fallback as in the row above                     | the picked file, without entries made since |
| 3c                          | `pending.zip` or `safety.zip`                                                                    | the picked file, without entries made since |

A power loss can take back more than one step. Then a ZIP can be missing or an older one can be back, and **entries
made after the restore or its undo are in no ZIP**. They are only in the folder and in support data.

**After the folder fallback** (`safety: 'folder'`) there is no safety backup, because the old data could not be read
or checked in full (ADR-0052). The old data is then complete only in the sense that it is as the user left it. What is
left:

- steps 1 and 2 above;
- the picked backup, and earlier backups on the device or elsewhere;
- support data for the photos, documents and the raw database.

Opening the folder would help less here than elsewhere: the fallback is only offered for data that the app could not
read or back up in full before. No backup of it can be made in the app.

**Two gaps today:**

- **The text** for a failed repair on Home does not name freeing storage or restarting the phone, although both can end
  the fault.
- **`kept-<ms>.zip`** is not offered (`SafetyBackupKind` knows only `pending` and `safety`), although ADR-0055 §4 asks
  for it. An earlier cleanup can have given the last backup of the old data that name.

**iOS device backup:** `data.previous/`, `data.discard/` and `restore-staging/` after R9 are not excluded, so the closed
data is in it. Android: `allowBackup` is `false`, so there is none.

## Every place with the fixed path `data/`

**Nothing changes in any of them.** The table shows what opening another folder would touch.

| Area                  | Where                                                                                                                                                                     | What it would need for another folder                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Database              | `paths.ts` (`databaseLayout`), `data-folder.ts`, `start-database.ts`, `live-database.ts`, `retry-database-start.ts`, `restore-recovery-need.ts`, `expo-database-files.ts` | the check before the open and the first-start rule for each folder name; the retry has to keep the folder    |
| Restore               | `restore-steps.ts`, `restore-swap.ts`, `restore-recovery.ts`, `restore-number.ts`, `restore-start.ts`, `expo-restored-database.ts`, `start-after-restore.ts`              | no new restore, since it needs the same renames; a rule for a folder that is open and could be renamed again |
| Photos and documents  | `stored-file-uri.ts` and every screen that shows a photo; `stored-files.ts`, which gets the folder from its caller                                                        | the open folder at every read and write; an address kept over a change of folder points to nothing           |
| Backup                | `snapshot-files.ts`, `backup-archive.ts`, `stored-file-failures.ts`, `safety-backup-estimate.ts`, `expo-restore-safety-backup.ts`                                         | files and database from the same folder, or the backup lacks photos                                          |
| Support data          | `support-data-sources.ts` packs all data folders by name already                                                                                                          | nothing, but the checkpoint before it has to belong to the open folder                                       |
| Leftover cleanup      | `leftover-cleanup.ts` renames `restore-staging/` and `data.discard/`; `expo-leftover-files.ts` refuses only paths in `data/`                                              | never touch the open folder; today it would rename it under an open database                                 |
| Purge and copies      | `expo-purged-files-step.ts`, `stored-file-delete.ts`, `snapshot-retention.ts`                                                                                             | delete files in the open folder only                                                                         |
| iOS device backup     | `backup-exclusion.ts` clears the exclusion of `data/` at every start, and excludes `restore-staging/` by name                                                             | clear it on the open folder; never exclude an open `restore-staging/`                                        |
| Android device backup | `allowBackup: false` in `app.json`, for the whole app                                                                                                                     | nothing                                                                                                      |

## Alternatives

- **Copy to `data/`, check, then switch over.** Not chosen:
  - Cases 1 and 3b have no free `data/`.
  - In case 2 the copy needs a number, or its new entries are set aside at the next start. That changes the
    meaning of the number, which is permanent (ADR-0055 §1, §7).
  - In case 3a the staging wins over the copy at every start, also with a number in both. A rule for which number is
    newer would trust a clock.
  - It needs free storage for all photos and documents once more, plus the database and 200 MB. With less it could not
    start, and the app would stay closed all the same.
  - A copied photo would have to be synced before the switch. The app has no live `FileSync` yet (#156). Without it, a
    power loss can leave a checked copy with cut files.
- **Store which folder is open.** Not chosen: a small file is less durable than the entries. If a power loss takes it
  back, the next start opens the other data set, and both get new entries. If it stays but a rename lands, it names a
  folder that is gone. ADR-0055 decided against such a sign.
- **Open the folder that wins under its own name, without a note.** The best of the options that open. The start finds
  the same winner by number and names each time, and new entries move with their folder once the rename works. Not
  chosen now because of the table above. It also needs a stricter rule for "Erneut versuchen": an unreadable header of a
  staging that was open must not count as "no number".
- **Make a real backup of the closed folder,** without opening the app's data. It adds something only where entries are
  newer than every ZIP, so after a power loss and a stuck folder together. After the folder fallback it fails like the
  safety backup before it. Not now; support data has the same content.
- **Move `home.db` and `files/` one by one into a new `data/`.** Not chosen: an end in between leaves the data set split
  over two folders, and neither is complete.
- **Open the other data set, since it is whole.** Not chosen: the user would go on in data without their last entries,
  which is the second live data set this ADR rules out.

## Consequences

- No stored format, name, schema or path changes. The number keeps its meaning.
- **It costs** the user the use of the app until the fault is gone or an update comes. After the folder fallback there
  may be no backup that can be restored.
- The rule stays short: one name for live data. Every later feature can rely on it.
- **Revisit before #289 reaches users** if a device check shows that such a rename can fail for good while the folder
  can still be written to. **Revisit at once** if support gets one of the steps `data-aside`, `previous-to-data`,
  `staging-to-data`, `discard-to-data` or `staging-aside` from a user for whom free storage and a restart of the phone
  did not help. Then "open the folder that wins under its own name" is the option to work out, in an ADR of its own.

### Checked and not checked

- **Read in the code** (including PR #439): the steps and refusals of the repair and the running restore, the places in
  the table, and what the ways out offer.
- **Not checked:** anything on a device, such as which faults make a rename fail, and a rename on a full disk.

### Work that follows

The decision itself needs no code, so there are no issues for opening data. Three small steps make the closed state
safer, in this order. None depends on another; all three should be done before #289 reaches users.

1. **Tests** that hold the closed state, over several starts (below).
2. **Text:** Home and the backup screen name free storage and a restart of the phone for a failed repair, and say that a
   backup can lack the newest entries, which support data has.
3. **Offer `kept-<ms>.zip`** in the ways out, like `safety.zip` (part of what ADR-0055 §4 asks of #290).

A check on a device joins the manual checks of the restore: every rename of the swap with full storage, on iOS and
Android.

### Tests

There already, in `restore-recovery.test.ts` and `restore-recovery-crashes.test.ts`:

- every stuck rename stops the repair and names its step;
- a numbered staging that is stuck (3a), over several starts, and the restored data opens once the fault is gone;
- a stuck `data.previous/` without a number in `data/` (2), over every end of a restore, with #439;
- a stuck staging with an unreadable header (3d), for one run.

Missing, for step 1:

- cases 1, 3b and 3c over several starts with "Erneut versuchen", from every end of a restore that leads there; 3d the
  same, with each of its signs;
- in each of them: nothing opens, `toleratedMarkers` is empty, and after the first start no folder, marker or ZIP
  changes;
- once the fault is gone, the data that wins opens, with an entry that was in its folder before;
- the app ends at each step of such a start, and a power loss takes back any selection of its renames: the same winner;
- after `safety: 'folder'`: the backup screen offers earlier backups and support data, and support data has the folder
  that wins.
