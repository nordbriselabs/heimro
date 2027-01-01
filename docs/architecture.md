# Architecture overview

```
┌───────────────────────────── apps/heimro (Expo) ───────────────────────────────┐
│  Screens (Expo Router) · Components · i18n · Photo annotation · PDF export     │
│                                  │                                             │
│    opens data/home.db, injects the Drizzle database, clock and UUID            │
│                                  ▼                                             │
│  ┌──────────────────── @nordbrise/home-core ────────────────────┐              │
│  │  Data model (property → floor → room → wall, device, …)      │              │
│  │  Drizzle schema · migrations · repositories · sync fields    │              │
│  └──────────────────────────────────────────────────────────────┘              │
│                                  │                                             │
│                                  ▼                                             │
│    SQLite (expo-sqlite): data/home.db   +   files: data/files/                 │
└────────────────────────────────────────────────────────────────────────────────┘
        (sharing with a partner directly between devices nearby, no server – ADR-0022)
```

## Principles

1. **Offline-first, no account, no server** – ADR-0003, ADR-0022
2. **Sync-ready from the start** – ADR-0004, field formats in ADR-0007
3. **One data model for the product family** – `home-core`, ADR-0001
4. **One codebase for iOS and Android** – Expo/EAS, ADR-0002
5. **German first, i18n from the start** – ADR-0005
6. **Consumer apps only, no servers** – apps for private households only; no contractor tool, no
   account, no cloud sync – ADR-0022 (supersedes ADR-0008)

## Data access and storage

Decided in ADR-0011, amended by ADR-0012; the file facts entry is decided in ADR-0015:

- **Data folder:** `<document directory>/data/` holds `home.db` and `files/`. Stored file paths
  are relative to `files/`. Copies taken before migrations go to `snapshots/`, outside the folder.
  A restore that is rolled back deletes the one it took of the backup's data, and only that one.
  A stored file is written, size-checked and synced to storage with its folders (`syncToStorage`
  of the `stored-file-stat` module) before the row that names it is created (ADR-0035).
  The file service (`apps/heimro/services/files/stored-files.ts`, #34) is the only writer of
  new stored files and finds stored files for reading (exceptions: `storedFileUri` reads a file
  for display, and backup and restore under `services/backup/` read `files/`, restore also writes
  it): it builds the path `<kind>/<uuidv7>.<ext>` from the row's ID with permanent
  kind and extension lists (`stored-file-path.ts`), creates files exclusively, checks every stored
  value with `isStoredFilePath` on each call, resolves only against `files/`, accepts no link
  below it and only regular files, and returns failure kinds without paths. A write needs an open
  save of the open-save guard (`file-save-guard.ts`), which keeps a restore away while a save is
  open or a step of an ended save still runs, and while a photo is on its way or waits for its first
  "Speichern" (`use-photo-capture.ts`, #516). Deleting one stored file is `deleteStoredFile`
  (`stored-file-delete.ts`, #185, ADR-0026 §4): the same path rules, a `realpath` containment and
  an `lstat` re-check of every folder and the file right before the `unlink` of the stored path;
  never a folder, a link or recursively, and a result code without a path.
- **Database:** the app opens `home.db` with expo-sqlite, wraps it with `drizzle-orm/expo-sqlite`
  and injects it. `home-core` is typed against Drizzle's synchronous SQLite type and never imports
  Expo code. Tests use better-sqlite3; a stand-in on `node:sqlite` keeps statements active the
  way expo-sqlite does (#127).
- **Start:** `home-core` sets up the connection (`foreign_keys` on, WAL, `synchronous` FULL,
  `secure_delete` ON – ADR-0028 §1; each read back, on every connection; `checkpoint_fullfsync` on, the
  only one that does not refuse the connection – ADR-0054, addendum of #438), then
  its own runner applies all pending migrations in one transaction, after a `VACUUM INTO` copy.
  Repositories only get a database that is fully migrated; otherwise safe mode offers only backup,
  restore and, where it can help, retry.
- **Schema changes:** merged tables change only additively. Enum values are checked in
  `home-core`, not by CHECK constraints (D1, option (b)).
- **Backup and restore (ADR-0012):** format v1 is a ZIP of stored entries – `manifest.json` first,
  a `VACUUM INTO` snapshot, every referenced file. The snapshot never carries the number of a passed
  restore, which home-core writes into the database header (ADR-0055 §1, §5): B3 resets it in the
  working copy and requires a complete checkpoint, since SQLite reports no error of the one at the
  close. That checkpoint runs with `checkpoint_fullfsync`, so on iOS the drive flushes all entries the
  backup holds before B8 deletes an earlier one. Later checkpoints of the open database do the same. If
  the pragma is off on the copy or on the open database, B8 deletes none, the backup ends `done` with a
  warning, and no later one replaces it (ADR-0054, addenda of #425 and #438).
  Format, ZIP container, path rule and the checks of a staged backup live in
  `packages/home-core/src/backup`; file access, hashing, staging, the folder swap and start-up
  recovery (`restore-recovery.ts`) in `apps/heimro/services/backup`. `run-restore-recovery.ts` runs
  that recovery once under the data lock, behind the crash guard and the restart latch (ADR-0046 §2),
  and again when the user asks for it (§4), one run at a time (`restore-recovery-slot.ts`). `restore-preparation.ts` runs R1–R7: it
  leaves the checked backup in `restore-staging/`, only reads `data/`, and returns what the marker
  lists (not wired to a screen yet). What it cannot measure in `data/` makes its estimate of the
  safety backup a lower bound and does not stop the restore (ADR-0030, addendum). A restore replaces
  `data/` by renames behind one commit point, after a verified safety backup
  (`restore-safety-backup.ts`, which reads the app's one connection, or opens and closes its own if
  the start could not; if the start failed in the connection setup and the backup fails on its
  connection, it closes that one and opens its own, ADR-0052). `stored-file-failures.ts` notes for it
  which failures come from reading `data/files/`, and `unreadable-database.ts` tells which failures to
  open `data/home.db` mean that it cannot be read. R8 writes such a failure to
  `<cache>/restore-blocked.json` (`restore-blocked-note.ts`), so that the next R8 can tell whether it
  outlived a restart. Every R8 first deletes the note of the last one; a manual backup that read
  everything, a start that opened the database and a restore that finished end it, too. If the same
  failure outlived a restart, R8 offers to keep the old data as a folder and to restore without a safety
  backup; at the first failure it asks for a restart. `restore-folder-fallback.ts` takes that offer, and
  the one because SQLite cannot read the database, to the marker (nothing calls it yet): each has its own
  question, and after an explicit yes every manual backup that may be restorable gets a `keep.mark`
  first (ADR-0048 §1). For unreadable data `restore-chosen-folder.ts` then writes the marker, only once
  the note is shown to be gone and no pending safety backup is in the way. Only the schema load of a staged copy runs off
  the JS thread with a timeout; the checks after it run synchronously, a residual risk with a
  device threshold of 5 s that applies only to that block (R4 (b)–R7) and to B3, not to other
  synchronous calls (ADR-0018). `restore-commit.ts` is the commit point (R9): the staging back in the device backup, then the restart latch, then `restore.json`. Its
  outcome says what the caller may delete and whether only a restart helps (nothing calls it yet).
- **Number of a passed restore (ADR-0055):** R2 checks the database header of the backup before it
  creates `home.db` (`staged-header-gate.ts`), so no backup brings a number along. The running restore
  writes its `created_at` into `data/home.db` after its check and before P1 (`restore-swap.ts`).
  `restore-number.ts` reads it without SQLite.
- **What an interrupted restore leaves (ADR-0055 §3):** `restore-recovery.ts` decides at the next start
  by that number alone, not by the marker: restored data with a number becomes `data/`, without one the
  old data does. Every other data folder is renamed to `data.damaged-<ms>/`. It opens no database,
  deletes only the markers and `restore-check.started`, and touches no ZIP. A marker it cannot delete,
  or a `data.previous/` it cannot set aside next to a `data/` with a number, stays and is named to the
  database start (`toleratedMarkers`; ADR-0012, addenda on #430). A `restore-staging/` whose header
  cannot be read goes aside first, as `data.damaged-<ms>-unread/`, until the user is told about it
  (addendum on #441). `restore-steps.ts` holds the
  names and link checks it shares with the running restore.
- **No code deletes a folder the app has used as its data (ADR-0055 §4).** Without a marker the leftover
  cleanup (`leftover-cleanup.ts`) renames `restore-staging/` and `data.discard/` to
  `data.damaged-<ms>/`, whatever they hold; it deletes only an empty staging. If one of them or
  `data.failed/` is there but the start would not open `data/` as it is, the cleanup touches nothing,
  whoever calls it (ADR-0012, addendum on #393). Only the running restore
  deletes folders with content, its own and before the app used them. `staging-entries.ts` looks at the
  number and the log only for the text of the notice about an interrupted restore. A staging that surely
  was never the app's data becomes `data.damaged-<ms>-unused/`: the start (`data-folder.ts`) does not take
  it for earlier data next to an empty `home.db` (ADR-0053, addendum). So that a log always means use,
  `checkStagedBackup` writes to the staged copy without one, with its rollback journal in memory.
- **The user's delete of a folder with links in it (#495):** `removeDirectory` refuses a folder that holds
  a link. `folder-with-links-removal.ts` is a function of its own for a delete the user chose: it removes
  the link itself with the native `unlink`, never its target, and leaves special entries where they are.
  The cleanup and manual backups do not use it; the delete of a folder set aside does (below).
- **List of the folders set aside (#498):** `data-folders-aside.ts` only reads and gives every
  `data.damaged-*` with date, size and whether newer entries may be in it, in every state of the app. A
  folder of a restore still under its first name is listed too, but never as deletable. An unreadable
  document directory is a state of its own, never an empty list.
- **The user's delete of a folder set aside (#508):** `data-folder-aside-deletion.ts` deletes only the one
  shown, never a folder under its first name, and starts no cleanup. The folder may be the only copy, so
  under the data lock it asks `user-deletion-lock.ts` and compares name, size and the time of the newest
  file with what was shown. If it sees no `data/` with a database, it deletes only after a second
  confirmation. A rest stays under its name and can be deleted again.
- **Folders set aside on the backup screen (#515):** `features/backup/data-folders-section.tsx` lists them
  in every state of the app and never starts the leftover cleanup. Next to every folder without `-unused` it
  says that newer entries may be in it: that replaces a message that is not stored (#488). The first
  question before a delete always says that the folder can be the only copy, and counts what stays in all
  three lists of the screen; under the data lock that is checked again (`data-folder-deletion-facts.ts`).
  The second question comes only after `confirm-without-data` (`use-data-folder-deletion.ts`).
- **Copies from before a restore (ADR-0061 §1, #732):** `copies-before-restore.ts` only reads and lists the
  copies in `snapshots/` whose header has a lower restore number than the open data, or none. Everything
  unclear counts as the app's own copy and is left out. A copy with a number is held back while another data
  folder has the same one, or while that is not certain.
- **The user's delete of these copies (ADR-0061 §2, #733):** `copies-before-restore-deletion.ts` is one delete for
  all the copies shown. Under the data lock it reads the list again and compares name, size and time of
  change. Up to the first `unlink` nothing goes if anything is in doubt. Right before each further one it
  checks the database slot and the file once more. So after an error, a change in between or the end of the
  app some copies can be gone and the others are left whole (`remains: 'copies'`); the next list shows them.
  `snapshots/` itself always stays.
- **These copies on the backup screen (ADR-0061 §2 and §3, #735, #736):**
  `features/backup/copies-before-restore-section.tsx` shows them with date and size, one button that shares them
  as support data and one that deletes them, only if there are any, and says so if `snapshots/` cannot be read.
  The question before sharing has a text of its own, and a file is shared again only while the list is the same.
  The question before the delete names each copy and says that it can be the last one. The screen reads the list again
  after the delete of a data folder, which can have held a copy back, and if another start took the database
  slot during a read (`listLiveCopiesBeforeRestore`). Only one list of the screen asks or deletes at a time
  (`use-confirmed-deletion.ts`).
- **Privacy text on the backup screen (#292):** `features/backup/privacy-section.tsx` says what is in a
  backup, what the device backup of iOS and Android holds (ADR-0010, ADR-0039), how many copies the three
  lists of backups and data folders show now and how long they stay, and what holds for support data
  (ADR-0012 §11). It names `pending.zip` and the copies in `snapshots/` without a number: no list shows all
  of them. Of the latter the user can delete only those from before a restore.
- **Live data is only ever in `data/` (ADR-0056).** If the data that wins cannot be renamed to `data/`, the
  app stays closed with `restore-recovery-failed` and tries the rename again at every start. It never opens
  or copies another data folder; the backup screen shares what is on the device.
- **Restore without existing data (ADR-0057):** with `snapshots/` but no `data/`, the backup is checked
  and gets its number while it is still in `restore-staging/`. Then one rename makes it `data/`. There is
  no marker, no safety backup, no leftover cleanup and no copy in `snapshots/`. `run-restore-without-data.ts`
  runs it, over a start of its own (`beginRestoreWithoutData`) that accepts only this state
  (`missing-data-look.ts`); `expo-restore-without-data.ts` wires the device. Only the
  backup screen starts it (#518, below). The start repair knows that state (`restore-recovery.ts`): a staging
  with a number becomes `data/`, and the user is told "restored" without a marker. One without a number
  goes aside as `data.damaged-<ms>-unused/` or `data.damaged-<ms>/`, so the state is the one from before,
  and the user is told so with a text of its own, over `data-folder-unexpected`. From right
  before the rename to `data/`, if neither `data/` nor `data.previous/` was found, no database start of
  this runtime deletes a copy in `snapshots/`, up to and including the first one that ends as `ready`
  (`snapshot-keeping.ts`, §5). The button for the restore needs a backup screen that
  lists and deletes `data.damaged-*` in this state, as it does since #515.
- **Start repair on the device (ADR-0046):** `expo-restore-recovery.ts` wires that run:
  `runLiveRestoreRecovery` for the app start, `retryLiveRestoreRecovery` for "Erneut versuchen"
  (both called by the app start below). The guard file `restore-recovery.started` in the document
  directory counts the unfinished runs per build. It is written before the first native call; at
  three no automatic run starts, and nothing is loaded or opened. The run ends with one connection in
  the database slot, that of one normal start after the repair (`createHomeDatabaseStart` in
  `live-database.ts`). Development builds log only fixed names, codes and steps
  (`restore-recovery-log.ts`). `restore-recovery-crashes.test.ts` ends the app at every step of a
  restore and of the repair, over any number of starts, and takes unsynced changes back.
- **Order of the app start (#304):** `services/app-start/app-start.ts` decides it, `live-app-start.ts`
  wires it, and the root layout calls `startLiveApp` at module scope, once per runtime. The names in
  the document directory say first whether a restore was interrupted (`restore-recovery-need.ts`). If
  not: database, start cleanup, housekeeping, all before the first drawing. If so, the root layout
  draws only `restore-repair-notice.tsx` and no screen, and `app/+native-intent.ts` drops every link, also
  the one the app was started with (#487); the repair runs, and in one synchronous step
  after it come the renewed data access, the start cleanup (not if the crash guard stopped the
  repair), the housekeeping (only with an open database) and the screens. If the names cannot be
  read, the database slot holds a failed start and nothing opens `home.db` until "Erneut versuchen"
  (`retryLiveStart`), which asks again and repairs first if needed. After a failed repair (#305)
  `repairProblem` tells the screens, through a context above the data access, to show
  `repair-failed-notice.tsx` instead of their data: with a retry behind a new notice
  (`retryLiveRepair`), or asking for a full restart once a repair or the database slot requires one.
  It leads to the backup screen, which offers the ways out below for `restore-recovery-failed` too.
  After a repair that ended well, `showRepairResult` says once, over the open data, whether the backup
  was restored or the restore undone. It takes the place of the start cleanup's notice about an
  interrupted restore (ADR-0046 §6). Only an undone restore that had no data to replace is told without
  an open database, over `data-folder-unexpected` (ADR-0057 §3).
- **Backup screen (#284, ADR-0044):** `features/backup/` creates and shares a manual backup. The flow
  is `services/backup/manual-backup.ts`, its device wiring `expo-manual-backup.ts`; the steps B2–B8
  on the device are `expo-backup-steps.ts`, which the safety backup of a restore reuses. Only
  `expo-share-zip.ts` imports `expo-sharing`, and it takes only a `ShareableZip`, which nothing but
  the end-record check in `shareable-zip.ts` can create, or the `DocumentCopy` of one document
  (ADR-0060 §6). After a failure with ways out (ADR-0012 §9) the screen also shares support data
  (`use-support-data.ts`, `expo-share-support-data.ts`); its list has every manual backup (below).
  Support data leaves out what it cannot read and counts it for the manifest (`missing`) and the
  screen (`support-data-gaps.ts`, ADR-0050). With the state `copies-before-restore` it holds only the
  copies from before a restore, chosen again under the data lock (ADR-0061 §3, #734), and is
  shared from their section, also with a working app (#736). Only one file is there at a time. It is deleted when the
  screen loses the focus, also for another tab, and at every start. The files in
  `backups/safety/` (`safety.zip`, `pending.zip` and every `kept-<ms>.zip`, ADR-0055 §4) are never
  shared themselves: `safety-backup-copy.ts` makes a verified copy at a new random
  path in `<cache>/shared-backup/` for each share, directly under the data lock, and it is deleted
  like the support data (start cleanup step 1b). `cache-copies.ts` holds the one
  link-safe removal rule for these two folders and `<cache>/document-out/` (document copies, below).
  `safety-backup-list.ts` (#497) only reads and lists `safety.zip` and every `kept-<ms>.zip` with date,
  size and the fingerprint by which a delete or a share recognises the shown ZIP.
  `safety-backup-deletion.ts` (#507) deletes only the one shown, never `pending.zip` or a `*.partial`, and
  only if size and fingerprint still match. A ZIP that cannot be read has no fingerprint: it goes only
  after a second confirmation, bound to its size and modification time.
  The backup screen lists them in every state, also without an open database
  (`safety-backups-section.tsx`, #514), to share and to delete; `pending.zip` is only shared, with the ways
  out and in every other state in which no backup can be made or the last one could not begin, except while
  an operation hangs (#702): it can be the only copy there too. The question before a delete counts what
  stays in both lists; if that is no longer true once the delete has the data lock
  (`safety-deletion-facts.ts`), nothing is deleted. Asking, waiting and calling off is the same for every
  list of the screen (`use-confirmed-deletion.ts`), and no two lists ask or delete at the same time.
  If the start ended as `data-folder-unexpected`, Home leads
  to this screen (`start-failed-notice.tsx`), which offers the same ways out at once and no backup;
  support data then also packs the copies in `snapshots/` (ADR-0051).
- **Manual-backup folders (ADR-0034):** every path that erases folders in `backups/manual/` judges
  them first with `manual-backup-folders.ts` (marked, unmarked, unjudged; the kept sets) and erases
  each one on its own with `removeOrClearFolder` (`manual-backup-folder-removal.ts`), which clears
  a refused folder by its regular `*.zip` and `*.partial` files. A `*.partial` can be a finished backup
  whose rename a power loss undid, so only one that is provably cut short is deleted. The cleanup gives
  every other `*.zip.partial` its final name, and a folder with one it cannot rename is deleted by the
  user only (kept set `keepForPartial`, ADR-0054 addendum points 5 and 6). B8
  (`previous-backup-deletion.ts`) and the leftover cleanup use both, and so does the backup screen's
  delete (`shown-backup-deletion.ts`): it takes the data lock without the leftover cleanup (that would
  judge without knowing what the screen showed) and acts only on the `<ms>` the screen showed. A
  new path ("Delete all data") uses both too.
  - **Before the user deletes a copy:** under the data lock, `user-deletion-lock.ts` is the one check for
    it (manual backups, safety backups and data folders set aside). Nothing is deleted while the
    database slot is empty or holds `restore-recovery-failed`, next to a rest of a restore that the
    start does not tolerate, or if the start could not check the data folder and a repair may be due
    (ADR-0012, addendum on #494).
  - **Deleting from the list (#513):** `use-deletion.ts` asks first, with every warning that applies
    (`deletion-texts.ts`), then `expo-shown-backup-deletion.ts` waits for the data lock. Under it the list is
    read once more: if what the question said is no longer true (`deletion-facts.ts`), such as a new
    `keep.mark`, a copy that was to stay and is gone, or a chosen folder that cannot be read right now,
    nothing is deleted. Leaving the screen before the delete began calls it off, and so does a backup or
    restore that hangs (`stuck-check.ts`).
  - **Proposal after too little storage (#291):** if a backup or a restore fails for it, the
    message on the backup screen proposes one backup at a time to delete (`use-deletion-offer.ts`). The order
    is in `deletion-offers.ts`: manual ones without protection, safety backups, protected ones last; among
    manual ones first those without `normal-mode.mark`, but that mark never counts before what was found in
    the backup. What cannot be read right now is never proposed, and neither is `pending.zip` nor any
    ZIP next to a `*.partial` that may be a finished backup. The list and the question before the delete name
    such a file next to any ZIP, since a delete takes both (#719, #741). The proposal is no delete of its own:
    the button asks and deletes as the lists do (`ask-to-delete.ts`). From the result of a
    restore a button leads there, and the next try uses the same file if its copy is still held. After a
    restore from the lists (#517) the backup it was reading is never proposed (ADR-0014 §7.8), also on screens
    built anew. If that one is gone or unreadable, the message leads to the lists and proposes nothing (#741).
    Support data and shared copies never propose a delete.
  - **What the screen shows (#496):** `kept-manual-backups.ts` only reads and gives every kept backup and
    every further copy with date, size, the reasons why a protected one stays, and the lists the delete
    needs. It works without an open database. If `backups/manual/` as a whole cannot be read, that is a
    state of its own, never an empty list. A single unreadable folder only sets `mayHideCopies`, so the
    lists can be empty although a copy may be there. A backup whose ZIP was read and does not end intact is
    told apart from one that cannot be read right now (`isNotIntact`, #684). If the next backup may
    delete such a damaged one, the list says so, by the rule of that deletion itself (`replacedFolders`,
    #716). The backup screen's list
    (`kept-backups-section.tsx`, #509) shows this in every state of the screen and reads it again on focus
    and after each backup (`use-kept-backups.ts`); `expo-kept-manual-backups.ts` wires it. The app remembers
    a share only while the screen is open, so while a new backup may delete a copy, the list says to wait
    for the transfer if one was just shared (#693).
  - **Missing files (#692):** the list also says of each unprotected copy whether it may hold a file missing
    now, only for the question before its delete; that protects nothing. For this every stored file is
    checked at each read, in short slices with pauses, so the screen stays responsive (`missing-files.ts`).
    If the missing files cannot be told, every copy that may hold a backup counts, and it stays deletable.
    That is also so for a search that was called off (#698): leaving the screen, a newer read and a backup
    call off that of the list, and calling off a delete calls off its own, which frees the data lock. Under
    the lock nothing is searched if the question already warned of missing files or does not depend on them.
  - **Origin (ADR-0054, addendum point 1):** each backup has an empty file that names the data it was made
    from: `origin-<device_id>-synced.mark` for data that was never restored, else
    `origin-<device_id>-<number>-synced.mark` with the number of the last passed restore (ADR-0055) in
    decimal. Without `-synced` nothing shows that the data was fully synced, so the backup stays (addendum
    of #438). A restore keeps the `device_id` but not the number, so a backup from before it, or of data a
    power loss took out of `data/`, counts as made from other data. If one part is unknown or invalid, the backup
    gets no marker, and every earlier one stays.
  - **Protected (ADR-0048):** a folder with a `keep.mark` may hold the last copy of a file missing on the
    device, or it lacks the `-synced` origin marker of the current database. `manual-backup-protection.ts` writes
    the mark before a new manual backup gets its final name, and the judgement puts the folder into the
    kept set `keepProtected`. No path deletes or clears it on its own; only the user does.
  - **Cleanup (addendum point 2):** it deletes no folder that may be restorable, whatever its markers say.
    So a mark that a power loss took costs no backup. Only folders without anything to restore go, and
    those whose ZIPs are all cut short next to a newer intact backup of their kind.
  - **B8 (addendum point 3):** the plan that writes the marks also names the folders B8 may delete, and B8
    deletes no other. One that may hold a backup or cannot be judged is on that list only if this run
    confirmed the current origin, no `keep.mark` and no missing file, and in safe mode never one from
    normal mode or one that cannot be judged.
  - **Failures (addendum point 4):** a folder that cannot be listed, judged or marked stops neither the
    cleanup nor the backup. It is not on that list, so it stays, and the new backup ends `done` with a
    warning. The screen names the newest protected backup and the newest one that could not be protected,
    and offers to share each (`findShareableManualBackups`).
  - **New backup in doubt (ADR-0020, addendum of #665):** if the end of the new ZIP does not read back intact
    after the rename, nothing is replaced, and `CreatedBackup.endIntact` is false. The message
    about it then never calls it checked or complete, asks for a new one and does not offer to share it. The
    list offers that once the ZIP reads back intact.
  - `manual-backup-power-loss.test.ts` runs restores, starts and backups on one fake device and takes back
    every subset of the steps around B8 and of a restore.
- **Housekeeping round (ADR-0026 points 3–5, ADR-0028 §2):** `runHousekeeping`
  (`apps/heimro/services/housekeeping/housekeeping-run.ts`) is a round of its own next to the
  start cleanup run of ADR-0025, never a step of it. Inside the data lock (without blocking
  writes) it checks normal mode and that neither `restore.json` nor `restore-rollback.json`
  exists, runs home-core's `runAutomaticPurge` (clock guard, due groups, `change_log`
  truncation, then the WAL checkpoint of ADR-0028 §2 if a group was purged, reported as
  `walCheckpoint`) with an in-memory skip counter, then the fixed slots in this order: purged files
  (#51, only after a purge that ran; which candidates may go decides home-core's
  `selectPurgedFilesToDelete` under D1's conditions, #184; `createPurgedFilesStep` in
  `services/housekeeping/purged-files-step.ts` deletes each freed path with `deleteStoredFile`,
  #185, and returns counts only; if a purged row named a document, it first empties
  `<cache>/document-out/`, ADR-0060 §8; the same step serves "Endgültig löschen", #188), checkpoint
  retry (#114), orphan cleanup (#50). New steps
  fill these slots instead of adding their own lock or checks. A failing step stops no other; a
  `rollback-failed` closes the connection and skips every later step. The checkpoint retry
  (`createCheckpointRetry`) runs only when the purge ran no checkpoint of its own (clock guard
  skip, nothing purged, purge threw), so a round checkpoints once. Every checkpoint of the round
  that is not `truncated` counts in `sessionWalCheckpointMisses`
  (`services/housekeeping/wal-checkpoint-misses.ts`: per outcome, time of the last one), which the
  support data writes as `wal_checkpoint_misses`. Counters stay in memory.
  At app start (#192) `services/app-start/` calls `requestStartHousekeeping`
  (`services/housekeeping/expo-start-housekeeping.ts`) right after `requestStartCleanup`: once
  per runtime, in the background, queued in the data lock behind the start cleanup, and only on a
  normal start (`start-housekeeping.ts`: database `ready`, no restore marker, no owed notice about
  an interrupted restore). It wires the file step of #188, `createCheckpointRetry` and a no-op
  orphan cleanup until #50; the files the step leaves go to `sessionKeptPurgedFiles` for #167.
  The database start writes no synced row and no `change_log` entry before the request reads the
  newest stored time (home-core `start-writes-no-synced-row.test.ts`). That read
  (`readNewestStoredTime`) happens synchronously at the request, before the first screen, since
  the round itself waits for the start cleanup without blocking writes; the purge's clock guard
  checks against the earlier of it and the value read under the lock (`newestStoredTimeAtStart`),
  so a user edit under a clock jumped forward cannot lift the guard.
- **Moving to the trash (#37, #481):** every delete action runs `confirmAndDelete`
  (`apps/heimro/features/trash/cascade-delete.ts`): count, ask, move in one transaction. The dialog
  of a place names what goes along. Nothing goes along with a contact or a device, so theirs name
  what stays. The pages of contact, device and document share `delete-record-button.tsx`, which leads
  back to the lists of the Documents tab.
- **"Endgültig löschen" (ADR-0026 point 3, #178):** each row of the trash screen
  (`apps/heimro/features/trash/trash-screen.tsx`) shows the "frühestens" date and the button; the
  flow is `confirmAndPurge` (`features/trash/purge-group.ts`), the purge `purgeTrashGroupLive`
  (`services/trash/live-manual-purge.ts`): `purgeTrashGroupUnderLock` under the app's data lock
  with the same checks as the housekeeping round, the same checkpoint miss counter and the file
  step of #188. Opening a blocking item shows a trashed one at its group in the trash and an active
  one on its screen (`features/trash/blocking-target.ts`).
- **"Papierkorb leeren" (ADR-0026 point 3, #166):** a trash that is not empty offers the button
  above its rows; the flow is `confirmAndEmptyTrash` (`features/trash/empty-trash.ts`), the run
  `emptyTrashLive` (`services/trash/live-manual-purge.ts`): `emptyTrashUnderLock` calls
  home-core's `emptyTrash` under the data lock with the same checks, one transaction per group, and
  draws the progress between groups. It purges only the groups the confirmation counted, each only
  as it was then (checked in its transaction): a group trashed or changed while the run waited for
  the lock stays in the trash. At the end only the groups still blocked get the dialog of
  ADR-0026 §2; the purged rows' files go to the file step of #188.
- **Never in replaced data (#354):** both operations get the data access their confirmation read
  through, and under the lock they run only if the held database is still the one it was built over
  (`isDatabaseOfHeldAccess` in `services/data-access/data-access-slot.ts`). Otherwise they end as
  `data-replaced` and delete nothing: restored data can hold the same group unchanged, so the check
  of the group in its transaction is not enough.
- **Files that stay for now (ADR-0026 point 4, #167):** the purged rows' files the file step
  left (`kept + failed`; every distinct candidate if it threw) count in `sessionKeptPurgedFiles`
  (`services/housekeeping/kept-purged-files.ts`, in memory only, counts only): per manual and
  automatic purge for the support data (`purge_files_kept`), and the automatic purge's also as a
  pending count. "Endgültig löschen" and "Papierkorb leeren" (#285) show the calm note
  (`features/trash/kept-files-note.tsx`) at once; the trash and the More tab take the pending count
  on each visit and show it once. If the user left the trash while it was emptied, the note goes
  into the pending count. A run that breaks off (`stopped`, `failed`) names and counts no files:
  they are left to the orphan cleanup.
- **File facts (ADR-0015):** `lstat` without following links and `realpath` come from the local
  Expo module `apps/heimro/modules/stored-file-stat/`, because expo-file-system follows links and
  reports errors as "missing". Adapters get it injected as the `FileStat` interface
  (`apps/heimro/services/files/file-stat.ts`). At app start it is loaded in two places
  only, each behind its own guard file against a native crash: lazily inside the start cleanup run,
  which nothing waits for (ADR-0025), and in the start repair of an interrupted restore, before the
  database is opened (ADR-0046). A start that needs no repair loads it only in the cleanup run.
  ADR-0026 point 5 adds `mtimeMs` on `file` entries, `list` (never follows a link), `unlink`
  (never removes a folder) and `removeEmptyDirectory` (the only way the app deletes a folder: never
  recursive, never through a link, #572); they sit in `FileTree`, which extends `FileStat`, so
  adapters that only read file facts keep taking a `FileStat`.
  Its asynchronous `syncToStorage` (`fsync` of a stored file and its folders up to `data/`) is
  injected as the separate `FileSync` interface (`apps/heimro/services/files/file-sync.ts`); the
  save path loads the module on its first save, and a load failure fails that save (ADR-0035).
- **Restart latch (ADR-0046 §5):** the same module holds one boolean in process memory, which
  survives a JavaScript reload and ends with the process. It is injected as the `RestoreLatch` port
  (`apps/heimro/services/backup/restore-latch.ts`), loaded by `loadRestoreLatch`. The run of the
  start repair takes it before the repair, and releases it only if it took it itself and no
  connection can still be open. The menu entry of development builds releases any latch, also one
  that is still needed.
- **Earlier runtime (#351):** the same module counts the JavaScript runtimes of the process, in
  process memory. Expo creates the module for every runtime before that runtime's JavaScript can use
  a native module, so the start loads nothing for it. A count above 1 means that an earlier runtime
  may still have the database open. `earlierRuntime`
  (`apps/heimro/services/backup/earlier-runtime.ts`) answers that; the dev menu and the start of a
  restore ask it.
- **Start of a restore (#361):** `beginRestore` (`apps/heimro/services/backup/restore-start.ts`) runs
  a restore only if nothing speaks against it, and names a fixed reason otherwise. First the open-save
  guard, then the data lock; under it, before the cleanup of R0 changes anything, the database slot,
  the data folder if the start could not check it (#390), the earlier runtime and the restart latch.
  A restart is asked for only where one can help: a native module that does not answer has its own
  reason.
- **A restore up to its marker (#363):** `runRestoreToMarker`
  (`apps/heimro/services/backup/restore-to-marker.ts`) runs R0 to R9 in the order of ADR-0012 §4
  under one data lock: `beginRestore`, R1–R7, R8, the second confirmation of the folder fallback if
  R8 offers it, then R9. An end before the marker takes back only what the run made
  (`restore-staging/`, its own `pending.zip`) and leaves `data/` as it was. A cancel counts until
  right before R9. If a connection cannot be shown closed, or a marker may exist, nothing more is
  deleted than is safe, and the database slot holds `restore-recovery-failed` until the app was
  closed completely.
- **A whole restore (#364):** `runRestore` (`apps/heimro/services/backup/run-restore.ts`) adds R10
  (`close-before-swap.ts`), R11 and R12 (`restore-swap.ts`) and the hand-over
  (`start-after-restore.ts`) under the same data lock, and returns one outcome. After "restored" the
  connection of R12 is the app's; after "undone" the normal start runs once. The restart latch is
  released only once the slot holds the one connection or none can be open. If it stays held after the
  markers are gone, `restore-check.started` is created again, so that a start after a JavaScript reload
  asks the latch before it opens the database. The start repair does the same (`name-for-reload.ts`), and
  the leftover cleanup keeps that file while the database slot names a connection that could not be closed
  (ADR-0046 §5). If a step of the swap fails with no connection open, "Erneut versuchen" of the start
  repair may go on in the same process. After every end from R10 on the screens get a new data access
  over what the slot then holds; an end before R10 renews nothing. If the restored data is final, the
  counters that speak of the replaced data are reset right before
  (`services/housekeeping/replaced-data-counters.ts`, #365), also when the start repair finishes the
  restore or may have finished it.
- **The restore on the device (#366):** `runLiveRestore` (`apps/heimro/services/backup/expo-restore.ts`)
  runs `runRestore` over the device adapters, the app's data lock, open-save guard and restart latch,
  and `createHomeDatabaseStart`. Only the backup screen starts it (below; a test checks that). R2 and R9 get the
  same `BackupExclusion`. Every report, R8's included, is logged in development builds only and only
  through `loggableRecoveryReport`. A check that hangs, or an open or close of a connection that does
  not end within a minute (`stuck-call.ts`), never settles and keeps the data lock. `stuck-check.ts`
  holds that for the backup and the restore together: every open request is told, and later ones are
  refused as `check-stuck` until the app was closed. The copy of a safety backup and the support data,
  which wait for the same lock before they are shared, then end with `CheckStuckError`, and the backup
  screen offers neither; manual backups need no lock to be shared (#709). Both ask `stuck-check.ts` again
  once they have the lock, so a refused one writes nothing even if the lock gets free later (#712).
- **Restoring a file from the backup screen (#516):** `features/backup/use-restore.ts` opens the file
  dialog, asks (`restore-confirmation.ts`) and starts `startLiveRestore`. The button is there whenever a
  restore can start, also without an open database, but not after `restore-recovery-failed`, with
  `data-folder-unexpected` (except as below, #518), once only a restart helps or while an operation hangs (`liveRestoreIsOffered`).
  It and every backup, share, copy and delete of the screen lock each other out. The copy of the file in
  the cache is unencrypted: leaving the screen, "Abbrechen" and a no give it up, and it is deleted once no
  restore reads it (`backup-file-choice.ts`). After a result it stays only while "Erneut versuchen"
  (`offersRetry`) leads to it, there or on the screen after "nicht gestartet" or too little storage. Every
  other way on from the result, a new backup and the next file dialog, also one that is closed, give it up
  (#719). The support email and the storage settings leave the result shown and the copy there. A restore
  that was undone has built the screens anew, so its copy is gone, and the button asks for the file again.
  Buttons of a result that need the backup screen go through `restore-follow-up.ts`, since the screen that
  started the restore may be gone.
- **Restoring a backup of the lists (#517):** every manual and safety backup that ends intact has
  "Wiederherstellen" wherever the button above is there, with the same question, view and messages. The
  question also names the backup as its list does (#723) and says if the lists have a later one (ADR-0034 §4).
  If it could not be read, the result leads back to the lists, not to the file dialog (ADR-0030, addendum of
  #723). `listed-backup.ts` gives the restore the
  ZIP where it lies, read-only and not as a copy, so no clean-up of picked files knows it. Before the question,
  before the start and again when the restore opens it under the data lock, the path is confirmed without
  links and the ZIP recognised by size, start and end. If it is gone or changed, nothing starts and the lists
  are read again. Only `safety.zip` has the source `safety-zip`, so it stays as `kept-<ms>.zip` (ADR-0055 §4).
- **Restoring where the app found no data (#518, ADR-0057):** with `data-folder-unexpected` the same button and
  the same lists start `startLiveRestoreWithoutData`, but only in exactly the state of ADR-0057 §1:
  `liveRestoreWithoutDataIsOffered` asks the device at every drawing and at the tap, and false if it cannot be
  read. The kind is fixed from the tap on, and each of the two restores refuses the state of the other. The
  button stands below everything that can be shared. The question (`restore-without-data-confirmation.ts`) says
  that older data stays, that no safety backup is made and that a later update can delete the copies in
  `snapshots/`, so it advises to share first; "Zuerst teilen" ends it without a restore. The ends have texts of their own
  (`restore-without-data-end-message.ts`), which never speak of data from before. After too little storage the
  app proposes no backup to delete and says to keep them and the data set aside, since each may be the last
  copy (#726).
- **What the user sees of it (#367):** `startLiveRestore` runs it through `shown-restore.ts`, a
  `globalThis` slot with the progress and then the result, until the user confirmed it. The root layout
  draws it over all screens (`features/backup/restore-cover.tsx`), so it survives the renewed screens
  and Fast Refresh. Below it nothing takes touches or is read out, the back button does nothing, and
  `app/+native-intent.ts` drops links. The user can cancel there until the marker, also while the restore
  waits. The result has a message of its own for every outcome (`restore-result-message.ts`, #512); most of
  its buttons get their action from who started the restore. That caller also passes how to make the second
  question (`expo-folder-fallback-questions.ts`), which gets the signal of this cancel, so no further dialog
  comes after it (#516). The slot also counts failures in a row until
  the user leaves the restore (ADR-0030 §2.3). The cover is never drawn together with the
  notice of the start repair: no restore starts while that is shown, and the result of a repair and the
  notice about an interrupted restore wait until the restore was confirmed. An untold "restored" of the
  start repair is dropped when a restore starts; any other result, and "unchanged", once the restored data is final. Entries that were
  set aside are still told then, without a word on the data now shown (`earlier-entries-aside`). The start
  repair says the same if restored data may be open (#500). About a `restore-staging/` it finds then, the
  start cleanup says that it cannot tell which data is shown (`unclear`, #524, #527). If both
  are due, the notice waits until the dialog with the result is closed. Neither is shown or recorded
  while the app is not in the foreground, where Android would lose the dialog. A message still waiting
  when the app ends is not stored (#488): entries set aside stay in `data.damaged-<ms>/`.
- **iOS device backup (ADR-0039):** the iOS-only local Expo module
  `apps/heimro/modules/backup-exclusion/` sets `isExcludedFromBackup` on `backups/`,
  `backup-work/`, `restore-staging/` and `snapshots/` – never on `data/`, a `data.*` folder, a
  parent or a file. Services get it injected as the `BackupExclusion` port
  (`apps/heimro/services/files/backup-exclusion.ts`); a failure to set it never blocks. Because
  R11 renames `restore-staging/` to `data/`, R9 clears the attribute on `restore-staging/` first
  and reads it back: only a read-back of `true` or a failed read ends the restore before the
  marker. R2 and R9 must share one `BackupExclusion` instance per restore
  (`createDeviceBackupExclusion` keeps the result of its first load); the start cleanup run's
  step 3 re-sets the folders and clears `data/` if it was ever excluded.
- **Opening a PDF (ADR-0060 §5):** the local Expo module `apps/heimro/modules/document-viewer/`
  hands a one-time copy in `<cache>/document-out/` to Quick Look (iOS) or to a PDF app through
  `ACTION_VIEW` (Android); Heimro never reads or renders a PDF itself. Its native code accepts only
  the path of such a copy. On Android it has its own `FileProvider`, limited to that folder, and
  `revokeGrants()` ends every read access given so far. Only fixed codes leave the module. One
  adapter, `apps/heimro/services/documents/expo-document-viewer.ts`, uses it and hands over only a
  `DocumentCopy` of a PDF; on Android also only with a confirmation that
  `document-open-confirmation.ts` creates when the user confirms the notice, good for one call and
  one document. The page of a document opens its PDF through `features/documents/use-open-pdf.ts`
  (#478): the notice on Android before every opening, the copy, then the viewer. Nothing opens once
  the user has left the page, and the native code opens nothing while the app is not in front.
- **Picking a file (ADR-0044 "Fallback"):** the local Expo module
  `apps/heimro/modules/document-picker/` opens the file dialog of the system (`ACTION_OPEN_DOCUMENT`,
  `UIDocumentPickerViewController`) for one file of any type and gives back a copy at
  `<cache>/DocumentPicker/<uuid>.bin`. The name, type and size other apps report are not read, no
  lasting read permission is stored, and only fixed codes leave the module. Android refuses a URI of
  Heimro's own providers and stops a copy that would leave less than 200 MB free. On iOS the module
  moves the copy the system made; one can still stay behind in `tmp/` (limits: ADR-0044, "Limits we
  state openly"). Several copies can be in progress, but only one dialog can be open. One adapter,
  `services/files/expo-document-picker.ts`, imports it, for backups and PDFs. It opens
  the dialog only once the start cleanup has ended. `services/files/picked-copies.ts` keeps the copies
  in use as a set in memory; each sweep of the folder spares them, runs before and after every pick
  and at every start (step 1b), and so also takes a copy that was cut off when the system ended the
  app. `services/backup/backup-file-choice.ts` keeps the copy of a chosen backup until its restore has
  ended, or longer while "Erneut versuchen" leads to it (see "Restoring a file from the backup screen").
  Once the copy was given up, no restore starts from it any more. The backup screen uses it (#516).
- **Photos (ADR-0027):** camera (`expo-camera`) and gallery (`expo-image-picker`) images go
  through `expo-image-manipulator` (upright, long edge ≤ 3000 px, JPEG 0.85), then a pure
  TypeScript step in `apps/heimro/domain/photos/` keeps only the JFIF, ICC and Adobe segments,
  allows only 8-bit baseline or progressive JPEGs with 1 or 3 components and verifies that no EXIF
  or GPS is left; only its `VerifiedJpeg` goes to `data/files/`. The path is data of the row, laid
  out by the file service; readers never derive anything from it. Temporary files live in the
  cache folder `photo-pipeline/`; `manipulate` gets only local file URIs there. A capture holds the
  capture lock in two short phases (processing, then saving after the user's confirmation), never
  across user input, and step 1a of the start cleanup run (ADR-0025) empties the folder with
  `FileStat` under that lock, and in the same way the libraries' own cache folders `ImagePicker/`,
  `Camera/` and `ImageManipulator/`; so the picker opens and the camera shoots only once that run
  has ended. A camera shot that could not be moved into `photo-pipeline/` stays in `Camera/` for
  "Erneut versuchen" while the user stays in the capture, and is deleted when the capture goes on
  without it (ADR-0027, addendum on #542). The save (`services/photos/save-photo.ts`, #293, over
  `services/files/stored-file-save.ts`, which a new document shares) is
  open with the open-save guard from before its first step until its row exists or it is given up;
  each attempt writes the file, then creates the row, and never deletes a file. On the wall page,
  "Foto aus der Galerie" (#294) and "Foto aufnehmen" (#295) pick or take the photo
  (`features/photos/use-photo-capture.ts`), process it and then show the save step in the same
  route, so the photo stays in that screen's memory. The overview's camera button (#297) opens the
  same steps without a wall in a route of its own (`features/photos/new-photo-screen.tsx`). On Android
  a photo picked before the system ended the app opens there once, after the start cleanup
  (`use-pending-photo.ts`, #537); from the question to the library until that screen has taken the photo
  over or the request is dropped, no restore can start (#719). In the save step
  (`features/photos/save-photo-step.tsx`, #296) the user chooses the wall, the stage and a note; it
  starts with the wall of the page, or without one with the last used wall
  (`WallRepository.findLastUsed`); after the first room of the onboarding (#298) it offers the walls
  of that room instead. A new wall is stored at once with one tap, whatever becomes of the
  photo. Input changed after an attempt that certainly stored nothing goes to a new save; after an
  unclear one it is locked (ADR-0058). The camera is on only while its screen
  (`features/photos/camera-step.tsx`) is the one the user sees. The camera is the only permission,
  asked for when that screen first opens, with the same German purpose text in both config plugins;
  microphone and photo library stay off on
  iOS and Android. The original is not kept in v1.0. `expo-camera` is built from source
  (`expo.autolinking` in `apps/heimro/package.json`, Android and iOS) with its barcode and document
  scanners off, and the Play services download requests of both modules (ML Kit scanner, backported
  photo picker) are removed from the manifest, so no Google ML Kit or Play
  services module is in the app or fetched for it, and the `ACCESS_NETWORK_STATE` permission that
  CameraX's `media3-common` brings is blocked in release builds, not in the development build, whose
  dev launcher needs it (ADR-0045); the app uses only the camera's preview,
  permission and `takePictureAsync`, and Android 8–10, and Android Go 11–12, fall back to the
  system document picker (ADR-0037).
- **New documents (ADR-0060 §1):** `apps/heimro/services/documents/save-new-document.ts` stores a
  processed photo as `document/<id>.jpg` and then its row, by the same steps, guard, lock and retry
  table (ADR-0058) as a wall photo. Its details may change between attempts, except while an unclear
  attempt may have stored them. "+ Dokument" opens `features/documents/new-document-screen.tsx` with
  the home's ID alone in its route. Camera, gallery and processing are those of the wall page
  (`features/photos/device-photo-capture.ts`, `photo-capture-view.tsx`); the form then shows the
  processed photo from memory, as a `data:` URI, so it is in no file before "Speichern". The save is
  open from the moment the form shows, so no restore replaces the data under photo and input.
- **PDFs (ADR-0060 §2):** `apps/heimro/services/documents/verified-pdf.ts` decides by the bytes of
  the picked copy alone whether it is a PDF of up to 50 MiB; only it creates a `VerifiedPdf`. It
  does not parse the PDF, and nothing the file dialog reports about the file counts.
  `picked-pdf.ts` joins the file dialog and this check, and keeps the copy in the cache until its owner
  releases it; the copy is never deleted while it is read and never read once released.
  `save-new-document.ts` stores such a PDF as `document/<id>.pdf` (ADR-0060 §3): the picked copy is
  looked at again, its size plus 200 MB must be free, native code copies it (`copyNewFile`), and the
  SHA-256 of the stored file must be that of the check before the sync and the row. "PDF auswählen"
  on the page of "+ Dokument" picks one, and the form is the one of a photo.
  `features/documents/use-picked-pdf.ts` owns the copy there: it goes when the document is stored or
  given up, with the lost screen, when another file takes its place, and at once when nothing can
  store it any more, such as while a restore runs. If the copy is gone or its bytes changed, the user
  picks the file again in the form. The same save goes on with it, so the input stays, no restore
  starts in between, and an earlier attempt that may have stored the document is not forgotten.
- **Copies of documents (ADR-0060 §6, §8):** the stored file of a document never leaves the app.
  `apps/heimro/services/documents/make-document-copy.ts` makes, under the data lock, a one-time copy
  in `<cache>/document-out/<random name>/`, compares it with the stored file and checks its content
  against the file type (a photo with more than `MAX_JPEG_SEGMENTS` segments counts as crafted and is
  refused); only it creates a `DocumentCopy`. `document-copies.ts` holds the fixed file names, which
  say only the kind of document, and empties the folder; each new copy does that first.
  Only a file under `document/` is copied, so a crafted row cannot let a wall photo out.
  Four more places empty the folder, all through `expo-document-copies.ts` and under the data lock:
  leaving the page of a document, also for a page on top of it or another tab; step 1b of the start
  cleanup at every start, with or without a restore marker; the purge's file step if a purged row
  named a document; and the swap of a restore after its last step. On Android each of them first
  takes back the read access of other apps (`revokeGrants()`); if that fails
  (`documentGrantsRevokeFailed`), the folder is emptied all the same. A failure is only reported
  (`documentCopiesCleanupFailed`) and stops neither the purge nor the restore.
  The page shares a photo or a PDF through `features/documents/use-share-document.ts`: the notice
  before every share, the copy, then the system's dialog; "Teilen" is also the way out when nothing on
  the device shows a PDF. Opening and sharing run one at a time (`use-file-handover.ts`). While
  another operation holds the data lock the page says so, and leaving it calls the waiting copy off.
- **The photo of a document (ADR-0060 §5):** its page shows the stored file itself, only read, as a
  preview (`features/documents/document-photo.tsx`) and a tap opens it with the zoom of a wall photo
  (`document-photo-screen.tsx`). No copy is made and the content is not checked first. Only a path
  under `document/` is shown (`expo-document-photo-uri.ts`). If the file is missing or cannot be
  decoded, a message takes its place; the details stay and nothing is deleted.

## Tooling

- **No tool telemetry:** turbo sends usage telemetry to `telemetry.vercel.com` unless told not
  to, which breaks hard limit 2 (no telemetry). The root scripts that run turbo (`build`,
  `typecheck`, `test`) therefore set `TURBO_TELEMETRY_DISABLED=1` and `DO_NOT_TRACK=1` in front
  of it, and `.npmrc` turns on `shell-emulator` so this also works on Windows;
  `scripts/root-scripts.test.mjs` checks both. Call turbo through these scripts, not directly.
  `turbo telemetry disable` is not enough, it only changes one machine's user config.

## Where things belong

| I want to …                     | Location                      |
| ------------------------------- | ----------------------------- |
| add a new entity or table       | `packages/home-core`          |
| build a screen or a component   | `apps/heimro`                 |
| record an architecture decision | `docs/adr/` (template `0000`) |
| describe what the app is        | `LEITLINIE.md` (founder only) |
| change TS or Prettier settings  | `packages/config`             |
