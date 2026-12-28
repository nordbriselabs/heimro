# ADR-0056: Stay closed when the complete data cannot get to `data/`

- **Status:** Proposed
- **Date:** 2026-12-24
- **Scope:** heimro (start repair, running restore, ways out)
- **Decided by:** pending – written by implementer (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends:** nothing. It decides what the addendum of
  [ADR-0012](0012-backup-format-and-restore.md) on #407 left open, and keeps
  [ADR-0055](0055-mark-a-restored-database-before-it-is-used.md) §3 and §4 as they are. #441 changes the order of
  the steps for case 3d and adds that to ADR-0055 §3
- **Related:** #431, #407, #430, #289, #290, #156; follow-up: #441, #442, #443, #444, #59;
  [ADR-0029](0029-keep-old-data-when-the-safety-backup-is-missing.md),
  [ADR-0046](0046-native-file-checks-in-the-start-repair.md),
  [ADR-0051](0051-ways-out-when-the-data-folder-looks-unexpected.md),
  [ADR-0052](0052-folder-fallback-only-for-an-unreadable-database.md)

## Context

The app opens only `data/`. A restore and the start repair bring the data that wins to that name by a rename.
If one of these renames fails at every start, the right data is complete on the device under another name, and
every start ends in `restore-recovery-failed`.

"Wins" is the rule of ADR-0055 §3: restored data with a number wins; without a number, the old data wins.

| Case | What cannot be renamed, and when                                                                                                                                                                                        | The data that wins is in               |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| 1    | `data/` with unchecked data, away from its name. Running restore: `rollback-failed`; start: `data-aside`                                                                                                                | `data.previous/`                       |
| 2    | `data.previous/` to `data/`. Running restore: `rollback-previous`, `undo-previous`; start: `previous-to-data`                                                                                                           | `data.previous/`                       |
| 3a   | `restore-staging/` with a number to `data/`. Start: `staging-to-data`                                                                                                                                                   | `restore-staging/`                     |
| 3b   | `data/`, which has to make room for that staging. Start: `data-aside`                                                                                                                                                   | `restore-staging/`                     |
| 3c   | `data.discard/` to `data/`, as the last data set. Start: `discard-to-data`                                                                                                                                              | `data.discard/`                        |
| 3d   | `restore-staging/` with an unreadable header, next to a sign of a restore. The automatic run ends in `read-number`, "Erneut versuchen" in `staging-aside` if it is stuck, or in `no-data` if there is no other data set | unknown: the staging may have a number |

There is one more state that can stay closed for good, and it is not about a rename: the header of `data/` next to
`data.previous/` can never be read. Then nobody knows which of the two wins, and nothing is touched. ADR-0012 decides
it (second addendum on #430), and this ADR does not change it.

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
ways out stay those of ADR-0012 §9, with two gaps that are closed since (below).

**In case 3d the code did not do this when this ADR was written.** It could end closed once and open the old data at the
next start. #441 has changed that (addendum of ADR-0055). Below, "today" for case 3d means the code before #441.

The reason is the balance of risks. Staying closed costs the user time in a very rare case, and a later version can
still open the data, because all of it is kept. Opening another folder changes almost every file access of the app
(table below). A mistake there would hit data that is healthy today, and entries in the wrong folder cannot be
taken back.

### The cases one by one

| Case                                    | Decision                                                                                                                                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1: `data/` is stuck                     | Closed. `data/` holds data that did not pass its check, so it must not open. A copy has no place, since the name is taken.                                                                        |
| 2: `data.previous/` is stuck            | Closed. A copy in `data/` would lose against `data.previous/` at the next start, unless it has a number from an earlier restore.                                                                  |
| 3a: numbered `restore-staging/` stuck   | Closed. The old data must not open, also if it is still in `data/`. A numbered staging wins over any `data/`, so also over a copy of itself that already has new entries.                         |
| 3b: `data/` makes no room for it        | Closed, as case 1.                                                                                                                                                                                |
| 3c: `data.discard/` stuck               | Closed. Here a copy would win at the next start, but the other reasons against a copy hold, and one more way for one rare name is not worth it.                                                   |
| 3d: unreadable `restore-staging/` stuck | Closed, and it has to stay closed at every start and every "Erneut versuchen": nobody knows which data wins. The repair must not take away the last sign of that. Today it can, see below (#441). |

### Case 3d: what the code does today, and what it has to do

The app stays closed as long as a sign asks for a repair: a marker, `data.previous/`, `data.failed/`, or no `data/`.
"Erneut versuchen" counts an unreadable header as "no number" and plans the old data first, then the staging:

| Without a marker, next to the staging      | Renames that land                     | Then `staging-aside` fails, and what is left |
| ------------------------------------------ | ------------------------------------- | -------------------------------------------- |
| `data.previous/`, no `data/`               | `previous-to-data`                    | `data/` and the staging: no sign             |
| `data.discard/`, no `data/`                | `discard-to-data`                     | the same                                     |
| `data.previous/`, `data/` without a number | `data-aside`, then `previous-to-data` | the same                                     |
| `data.previous/`, `data/` with a number    | `previous-aside`                      | the same                                     |

That run ends closed. But the next start, or a second "Erneut versuchen", finds nothing to repair and opens `data/`,
although the staging can have a number and newer entries. No folder is deleted, but the user goes on in older data.
With a marker or `data.failed/` the sign stays, and so does the closed state.

**Required:** if the unreadable staging cannot be set aside, nothing else is moved, and the app stays closed. #441 does
that by setting it aside first.

### Why nothing can go wrong while it is closed

This holds for cases 1 to 3c today, and for 3d once #441 is done.

- **No second data set with new entries.** The database slot holds `restore-recovery-failed`. No database is
  opened, repositories refuse, and no backup, restore, leftover cleanup or housekeeping runs. So no folder gets a new
  entry, and a sign that asks for a repair stays.
- **No half-copied folder is opened,** because no code copies a data set to a folder it could open.
- **The app ends, or the power fails, at any step.** The repair only renames whole folders and deletes the markers
  last. As long as the headers can be read, every state between two steps leads the next run to the same data (ADR-0055
  §3). A rename that a power loss takes back is done again, or fails again and the app stays closed. The exceptions are
  under "Limits".
- **Earlier entries survive the start at which the rename works again.** The folder that wins can hold entries from
  before, if a power loss brought back an old state. The rename moves the folder as a whole, so they come with it.
  There are no entries from the closed time.

**Limits.** In each of them the old data opens although the restored data can have newer entries. No start or cleanup
deletes those; they are in a folder set aside:

- **The number itself is lost,** or both renames of the swap are taken back without a marker (ADR-0055, remaining risks
  1 to 3).
- **The header stays unreadable, but the staging can be renamed again.** Then "Erneut versuchen" counts it as "no
  number", sets it aside and opens the old data (ADR-0055 §3). The message says that entries may be in the older data.
  This is meant: a lasting read fault must not lock the user out. #441 keeps it.
- **A power loss takes back only that setting aside.** Then `data/` and `restore-staging/` are there without a sign, and
  `data/` opens. That is like case E of ADR-0055. It is possible today, and stays possible after #441. The cleanup sets
  the staging aside, and the notice says that it may hold entries.

If the storage loses the folder itself, its entries are gone (ADR-0055, remaining risk 4). No code can prevent that
without a sync.

### Storage

- **Staying closed needs none.** Renames copy nothing, and the folders are on the device already.
- **The ways out need it.** Support data needs the size of all data folders it packs, the copy of a safety backup the
  size of that ZIP, each plus the reserve of 200 MB. If there is less, the app reports `insufficient-storage` and writes
  nothing. The data stays as it is, and the app never offers to delete a backup for it (ADR-0012 §7).

## Ways out while the app is closed

1. **"Erneut versuchen"**, closing the app completely, restarting the phone, freeing storage. If the fault is gone,
   the start opens the data that wins.
2. **Updating the app.** All data is kept, so a later version can open it.
3. **Sharing a backup.** The backup screen offers the finished manual backups, `safety.zip`, `pending.zip` and
   `kept-<ms>.zip`. Once #289 is there, a new installation, for example on another phone, can restore such a file.
   Backups are not encrypted (ADR-0012 §11).
4. **Sharing support data.** It packs `data/`, `data.previous/`, `data.failed/`, `data.discard/`,
   `data.damaged-*/` and `restore-staging/`: each database, its log and the files. Photos and documents can be opened
   with any unzip tool. The app cannot restore it.
   - It is not encrypted, and holds the trash, the history, older data sets and remnants of entries deleted for good
     (ADR-0012 §6, §11).
   - What cannot be read is left out and counted, so parts can be missing
     ([ADR-0050](0050-support-data-with-missing-entries.md)).
   - The confirmation before sharing says all this, and stays.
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
made after the restore or its undo are in no ZIP**. They are only in the folder, and in support data as far as it could be read.

**After the folder fallback** (`safety: 'folder'`) there is no safety backup, because the old data could not be read
or checked in full (ADR-0052). The old data is then complete only in the sense that it is as the user left it. What is
left:

- steps 1 and 2 above;
- the picked backup, and earlier backups on the device or elsewhere;
- support data for the photos, documents and the raw database.

How much opening the folder would help depends on why the fallback was offered:

- **The database is damaged or could not be read:** little. The app could not open or back up that data before.
- **Only something in `data/files/` could not be read** (kind `stored-files`, addendum of ADR-0052, §2 and §3): a lot. The
  database is fine, and the app worked with that data until the restore. Here staying closed costs the user the most,
  because no backup of this state exists.

The decision holds for the second case, too. It needs an unreadable file, a restore the user chose without a safety
backup, and then a rename that fails for good. That is rarer than every other way into the closed state, while opening
another folder puts the data of all users at risk. The folder stays complete as it was, and a later version can open it.

**Two gaps when this ADR was written, both closed since:**

- **The text** for a failed repair on Home names freeing storage and restarting the phone, since both can end the
  fault (#442).
- **`kept-<ms>.zip`** is offered like `safety.zip`, as ADR-0055 §4 asks (#443). An earlier cleanup can have given the
  last backup of the old data that name.

**iOS device backup:** `data.previous/`, `data.discard/` and `restore-staging/` after R9 are not excluded, so the closed
data is in it. **Android:** `allowBackup` is `false`, so there is no system backup. From Android 12 on, the phones of some
makers can still copy the app's data in a device transfer (ADR-0010, ADR-0049). It then brings the closed state along.
The app does not offer that as a way out.

## Every place with the fixed path `data/`

**The path changes in none of them.** The table shows what opening another folder would touch.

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
| Android device backup | `allowBackup: false` in `app.json`, for the whole app; a device transfer by some makers copies everything all the same (ADR-0010)                                         | nothing                                                                                                      |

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
  safety backup before it. Not now; support data packs the same folder.
- **Move `home.db` and `files/` one by one into a new `data/`.** Not chosen: an end in between leaves the data set split
  over two folders, and neither is complete.
- **Open the other data set, since it is whole.** Not chosen: the user would go on in data without their last entries,
  which is the second live data set this ADR rules out.

## Consequences

- No stored format, name, schema or path changes. The number keeps its meaning.
- **It costs** the user the use of the app until the fault is gone or an update comes. After the folder fallback there
  may be no backup that can be restored.
- The rule stays short: one name for live data. Every later feature can rely on it.
- **Privacy:** while the app is closed, neither the purge nor the leftover cleanup runs, and the user cannot delete
  anything for good. The trash stays beyond its 30 days. The data folders and the ZIPs can hold entries that were
  deleted for good before (ADR-0026, "older copies"; ADR-0029 §4). On iOS the folders can be in the iCloud backup, the
  ZIPs in `backups/` are not (ADR-0010, ADR-0039). This lasts until the app opens again; the folders set aside and the
  ZIPs stay until the user deletes them (#290).
- **Revisit before #289 reaches users** if a device check shows that such a rename can fail for good while the folder
  can still be written to. **Revisit at once** if support gets one of the steps `data-aside`, `previous-to-data`,
  `staging-to-data`, `discard-to-data` or `staging-aside` from a user for whom free storage and a restart of the phone
  did not help. Then "open the folder that wins under its own name" is the option to work out, in an ADR of its own.

### Checked and not checked

- **Read in the code** (including PR #439): the steps and refusals of the repair and the running restore, the places in
  the table, and what the ways out offer.
- **Not checked:** anything on a device, such as which faults make a rename fail, and a rename on a full disk.

### Work that follows

There is no issue for opening data in another folder, because the app does not do it. In cases 1 to 3c the code already
does what this ADR decides; case 3d needs a change. All of the following has to be done before #289 reaches users. The
order is by priority; none needs another one first.

1. **#441, code:** case 3d stays closed after "Erneut versuchen", too.
2. **#444, tests:** the closed state of cases 1, 3b and 3c over several starts (below).
3. **#442, text:** a failed repair names free storage and a restart of the phone, and says that a backup can lack the
   newest entries, which support data can have.
4. **#443, code:** the ways out offer `kept-<ms>.zip`, like `safety.zip`, as ADR-0055 §4 asks.
5. **#59, check on a device:** every rename of the restore with full storage, on iOS and Android.

### Tests

There already, in `restore-recovery.test.ts` and `restore-recovery-crashes.test.ts`:

- every stuck rename stops the repair and names its step;
- a numbered staging that is stuck (3a), over several starts, and the restored data opens once the fault is gone;
- a stuck `data.previous/` without a number in `data/` (2), over every end of a restore (#439);
- a stuck staging with an unreadable header (3d) next to a marker, for one run. Without a marker, the test "a repair
  without a marker that does not get to restore-staging/" expects today's wrong result: the old data opens.

Missing, for #441 (3d):

- without a marker, each row of the table above, over several starts and tries: closed, and nothing is moved. The test
  named above then expects that;
- the header can be read again: a staging with a number wins with its entries, without one the old data opens;
- the staging can be renamed again: the old data opens, the staging is set aside whole, and the message says that entries
  may be in it, also if the app ended in between;
- a power loss takes back any selection of the renames: no folder is lost, and the limit above is held as it is.

Added by #444, in `restore-recovery-closed.test.ts` (for cases 2 and 3a too) and `backup-screen.test.tsx`:

- cases 1, 3b and 3c over several starts with "Erneut versuchen", from every end of a restore that leads there;
- in each of them: nothing opens, `toleratedMarkers` is empty, and after the first start no folder, marker or ZIP
  changes;
- once the fault is gone, the data that wins opens, with an entry that was in its folder before;
- the app ends at each step of such a start, and a power loss takes back any selection of its renames: the same winner;
- after `safety: 'folder'`: the backup screen offers earlier backups and support data, and support data has the folder
  that wins.
