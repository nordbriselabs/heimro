# ADR-0025: Load `FileStat` lazily in the start cleanup

- **Status:** Accepted
- **Date:** 2026-12-05
- **Scope:** heimro (app start, leftover cleanup, support data at start)
- **Decided by:** architect (agent), 2026-12-05, after review by pr-reviewer and security-reviewer
- **Founder gate:** yes – it narrows the decided ADR-0015 §4 (the native module may now be loaded
  during a run the app starts by itself at app start, not only on the backup path) and amends the
  decided ADR-0012 §5 and §6 (two new leftover files, `<cache>/support/` no longer emptied on a
  start that cannot use the module). It also decides more than option (a) on #241 named: a crash
  guard with a bounded skip (section 5) and a notice about an interrupted restore that is shown
  once (section 4)
- **Amends:** [ADR-0015](0015-local-native-module-for-file-facts.md) §4 (l. 163–165);
  [ADR-0012](0012-backup-format-and-restore.md) §5 (l. 295–299, the list of the leftover cleanup;
  l. 300–301, the notice about an interrupted restore; l. 302, "Every start … empties
  `<cache>/support/`") and §6 (l. 313–324, the folder layout) – see section 7 below. Neither ADR is
  edited.
- **Related:** #241 (question of 2026-12-03, option (a), recorded on #241 on 2026-12-05 under the
  founder's delegation in the live session of that day); #250 (support data at start); #175 and
  PR #249 (link-safe leftover adapter); #158 and PR #172 (leftover cleanup, security finding N1);
  #162 and PR #214 (support data); #59 (start-up recovery); nordbriselabs/heimro#59
  and #205 (device checks of the module); [ADR-0023](0023-rename-app-to-heimro.md) (paths under `apps/heimro/`)

## Context

ADR-0012 §5 runs the leftover cleanup at three places: the normal start, before a backup (B1) and
before a restore (R0). It also empties `<cache>/support/` on every start. Both delete files.

expo-file-system 58 follows symbolic links when it deletes and when it reports an entry's kind
(ADR-0015, context; PR #172, finding N1): on Android a link from `data.discard/` into `data/` would
delete live data. PR #249 (#175) therefore made the cleanup adapter
`apps/heimro/services/backup/expo-leftover-files.ts` decide every step with `FileStat` (`lstat`,
`realpath`; ADR-0015), loaded on first use through an injected loader. The support data removal
under the data lock (`removeSupportData` in `apps/heimro/services/backup/support-data.ts`) does the
same.

ADR-0015 §4 says the module "is loaded when a backup starts, not at app start" and "app start never
depends on the module". So the wiring passes the loader only on the backup and restore path, and
two start paths still decide with expo-file-system and follow links:

- #241 cannot call the link-safe cleanup at the normal start, as its acceptance criterion 3 asks.
- `removeSupportDataAtStart` (#250), called from `apps/heimro/app/_layout.tsx` through
  `discardSupportDataAtStart`, could delete a file named like support data, or an empty folder,
  through a link placed in `<cache>/support/`.

The reason behind ADR-0015 §4 is that the app must always start: the start is the way to the
user's data, to safe mode and to the export, even when something native is broken. That reason
holds. What changes is how it is kept. Instead of never touching the module during start, the app
makes sure no outcome of the module can stop the start.

Two outcomes need covering. A load or call that **throws** is caught in JavaScript. A **native
crash** (a fault in Swift or Kotlin that no `catch` sees) is not: if it happened at every start,
the app could never be opened again, and the user could no longer reach their only copy of the
data. The module catches every error natively (ADR-0015 §3), so a crash would take a bug, but the
consequence is severe enough to need a guard.

## Decision

The app may load `StoredFileStat` at start, **lazily and only inside the start cleanup run**
described here. The two start paths that delete today – the support data removal and the leftover
cleanup – decide with `FileStat`, never with expo-file-system's link-following `kind`; the only
exception is the two single files of sections 4 and 5. Nothing the module does – a failed load, a thrown error or a native crash – can make a start
fail or keep later starts from reaching the first screen.

### 1. The start cleanup run

- **Where it is requested:** at module scope in `apps/heimro/app/_layout.tsx`, directly after
  `startLiveDatabase()`, the app calls `appDataLock().runExclusive(…)` once. The lock is therefore
  requested before any screen exists, so every backup, restore and support data write queues
  behind the run, and the run never overlaps one (#241, acceptance criterion 2).
- **Once per runtime:** the request goes through a `globalThis` slot, like `startDatabaseOnce`
  (`apps/heimro/services/database/live-database-slot.ts`), so a Fast Refresh re-run of
  `_layout.tsx` does not start a second run.
- **It does not block the first screen:** inside the locked operation, the run first awaits the
  signal "first screen shown", which the root layout `RootLayout` in `_layout.tsx` gives from its
  mount effect. Only then does it do any work. `startLiveDatabase()` and the first screen never
  wait for the run and never read its outcome.
- **The wait is bounded:** the run holds the data lock while it waits, so it starts after the
  signal or, at the latest, **5 seconds** after the lock was granted, whichever comes first. If
  the signal never comes (for example because the root layout fails to render), backup, restore
  and the support data write – the way out of ADR-0012 §9 – still get the lock once the run ends.

After that signal or timeout, the run does, in this order:

1. **Support data, on every start:** `<cache>/support/` is emptied with `removeSupportData`,
   which decides with `lstat` and confirms `realpath(<cache>)/support` (#250). It runs with or
   without a restore marker and whatever the state of the document directory, as ADR-0012 §5
   requires.
2. **Leftover cleanup, only on a normal start:** `runLeftoverCleanup` with
   `createExpoLeftoverFiles(loadStoredFileStat)`, the link-safe adapter of #175. It runs only if
   this start's data-folder check (`prepareDataFolder` in
   `apps/heimro/services/database/data-folder.ts`, after any start-up recovery of #59) returned
   `ready`: the row "no marker, `data/` yes, `data.previous/` no" of ADR-0012 §5, or a first start.
   The database start records that result for the run. On every other state – a restore marker,
   `restore-recovery-failed`, `unexpected` (for example `data/` without `home.db`,
   `data.previous/` or `data.failed/` without a marker, or no `data/` but a `restore-staging/`),
   or a start that ended before the check returned – step 2 is skipped, and nothing is renamed or
   deleted. Start-up recovery owns those states. Since 2026-12-24 a marker, `data.previous/` or
   `data.failed/` that the start repair checked but could not remove no longer stops the start, and
   step 2 runs next to it (ADR-0012, addenda on #407 and #430).

A failure of step 1 does not skip step 2.

### 2. Where the module is loaded

- **Loading** means calling `loadStoredFileStat` (`apps/heimro/modules/stored-file-stat/index.ts`),
  which calls `requireNativeModule('StoredFileStat')`, and calling its functions. Importing the
  TypeScript wrapper is not loading. `_layout.tsx` already imports it today, through
  `apps/heimro/services/backup/expo-support-data.ts` (line 14), without loading it. Expo
  autolinking's registration of the module in the binary is not loading either, and this ADR does
  not change it.
- At start, the module is loaded **only by the first `FileStat` call inside the start cleanup
  run**, through the lazy loaders that `createExpoLeftoverFiles` and `createExpoSupportDataFiles`
  already have. No other start code loads it: not the module scope of `_layout.tsx`, not the
  database start, not start-up recovery, not a screen.
- The backup and restore path keeps loading it as ADR-0015 §4 says.

### 3. When loading or a call fails

- A load failure (`FileStatUnavailableError`) or any error of a `FileStat` call fails the step that
  made the call. Nothing is deleted or renamed without a `FileStat` decision, so a step without a
  module deletes nothing.
- The leftover cleanup then ends as `failed`; the support data removal ends with an error. The run
  catches both and ends normally. The start continues unchanged: the database, safe mode, the
  first screen and every way out of ADR-0012 §9 stay available.
- The start shows **no message** for a failed run. The leftovers stay in place, and the next B1 or
  R0 runs the cleanup again; if it fails there, that backup or restore does not start and the user
  gets the `cleanup-failed` message with its ways out, as today.
- **No fallback** to expo-file-system: when `FileStat` is not usable, the start deletes nothing,
  rather than deleting through a link. Support data then stays in `<cache>/support/` until a start
  run that can use `FileStat`, or the next support data write, which deletes the previous one under
  the lock first.

### 4. The notice about an interrupted restore, once

ADR-0012 §5 says: "If the normal start found `restore-staging/`, the app says the restore was
interrupted and the data is unchanged." While `restore-staging/` stays – because the cleanup
fails, or the run is skipped (section 5) – that notice would repeat on every start. It is shown
**once per interrupted restore**:

- On a start where step 2 may run (section 1), the app lists the names of the document directory
  with expo-file-system. If `restore-staging/` is among them and `restore-interrupted.noticed` is
  not, it shows the notice and creates `restore-interrupted.noticed`. Whether the cleanup later
  succeeds does not matter: the message stays true either way. If the file cannot be created, the
  notice may come again on the next start, which is the safe side. This check needs no `FileStat`;
  it runs in the start cleanup run after the "first screen shown" signal (or its timeout) and
  before the guard of section 5, so a skipped run still shows the notice.
- The run hands the notice to the screen as plain state, not as text: it sets a flag in a
  `globalThis` slot next to the run's own and notifies a subscriber, which the root layout reads
  and shows as an i18n message (ADR-0005). The run never renders anything itself.
- Every leftover cleanup (start, B1, R0) deletes `restore-interrupted.noticed` in its
  `restore-staging` step, after `restore-staging/` is gone, and whenever `restore-staging/` is
  absent. A later interrupted restore therefore gets its own notice: R0 cannot start until that
  step has succeeded.
- The notice appears only at the start, never after B1 or R0 (#241, acceptance criterion 5).

### 5. Guard against a native crash, with a bounded skip

- **The guard file** `start-cleanup.started`, in the document directory, holds a small JSON object
  with the identifier of the installed app build and an attempt counter. The identifier comes from
  a dependency the app already has (`expo-constants`; #241 picks the field); no new dependency.
- **Before the run's first `FileStat` use** – after the "first screen shown" signal or its
  timeout, before step 1
  – the run reads the guard file:
  - absent: the run writes it with the current build and the counter 1, and goes on;
  - present, same build, counter below 2: the run writes the counter plus 1 and goes on;
  - present, same build, counter 2 or more: two runs of this build did not end, so this start
    **skips the whole run**. It loads nothing and deletes nothing, and the file stays;
  - present, another build: a new app version tries again. The run writes the current build and
    the counter 1, and goes on;
  - present but not readable as that JSON object: it counts as one unfinished run of the current
    build, so the run writes the current build and the counter 2, and goes on;
  - the file cannot be written: the run is skipped for this start.
- **When the run ends**, in every outcome of section 3, it deletes the guard file. If that delete
  fails, the next start counts it as an unfinished run.
- A run that does not end – a native crash, or a plain kill by the user or the system – leaves the
  counter. So a crash in the module costs at most two starts per app build. After that, the module
  is used again on a start only once a new build is installed, or once a backup or restore has
  deleted the guard file (below).
- **B1 and R0 delete the guard file:** `runDataOperation`
  (`apps/heimro/services/backup/data-operation.ts`) deletes `start-cleanup.started` after
  `runLeftoverCleanup` returned `done`, before the operation runs. The start run does not call
  `runDataOperation`, so it never deletes the file that way. `done` includes the errors the cleanup
  only reports without failing: `manual-backup-check`, `safety-zip-check` and `snapshot-partial`.
  A failed delete there is reported, does not stop the backup or restore, and the file stays.
- **Single files only:** the guard file and `restore-interrupted.noticed` are written, read and
  deleted only as single files with expo-file-system's `File` (`create` without `overwrite`,
  `write`, `text`, `delete`), never with `Directory.delete()` and never recursively. To update the
  guard file, the run deletes it and creates it anew, so it never writes into an existing entry.
  These two names are the one exception to "every delete of the start cleanup run goes through
  `lstat` and `realpath`" (section 8). Deleting either name through the `LeftoverFiles` adapter –
  the `lstat` check of #175, then the native `unlink` (`File.delete` until the addendum on #577 in
  [ADR-0026](0026-purge-and-orphaned-files.md)) – in B1, R0 or step 2 is allowed as well.
- **Links at these names:** expo-file-system's presence check follows links, so a dangling link at
  either name counts as absent, and `create` then fails, so the run or the notice is skipped for
  that start. That is acceptable: both names lie directly in the app's private document directory,
  where no other app writes, the app never creates links, and nothing it unpacks lands there
  (restore extracts only inside `restore-staging/`). A single-file delete removes at most that
  one name and never recurses. When B1 or R0 meets a symbolic link or another non-regular entry at
  either name, it refuses it like any other leftover (`EntryTypeRefusedError`, #175).

### 6. Logs

- Release builds log nothing from the start cleanup run.
- Development builds log each error with fixed identifiers only: the error's `name`, its `code`
  and, for `LeftoverCleanupFailedError`, its `step`. `code` must be one of the fixed codes the app
  and the module define (such as `leftoverCleanupFailed`, `dataFolderProtected`). Never a path, a
  file name, the `cause`, the `message`, the `stack`, a native errno string or a native diagnostic
  text (ADR-0012 §11; ADR-0015 §3; #241, acceptance criterion 4).
- Errors never reach the UI.

### 7. Relation to ADR-0015 and ADR-0012

- **ADR-0015 §4** (l. 163–165), "Only the wiring imports `modules/stored-file-stat`, and only on
  the backup path: the module is loaded when a backup starts, not at app start", is narrowed: the
  module may also be loaded inside the start cleanup run of section 1, under sections 2–5. "A load
  failure ends that backup with `snapshot-failed` `error`" and "app start never depends on the
  module" stay unchanged; the last is now also kept against a native crash (section 5).
- **ADR-0012 §5** (l. 295–299): the list of the leftover cleanup gains
  `restore-interrupted.noticed` (deleted by every cleanup, section 4) and `start-cleanup.started`
  (deleted only by B1 and R0, section 5). The places where the cleanup runs do not change; at
  start it runs only on the normal-start row (section 1).
- **ADR-0012 §5** (l. 300–301): the notice about an interrupted restore is shown once per
  interrupted restore (section 4).
- **ADR-0012 §5** (l. 302): "Every start, with or without a marker, empties `<cache>/support/`"
  now reads: every start cleanup run, with or without a marker, empties it with `FileStat`; a run
  that cannot use `FileStat`, or is skipped, leaves it for a later run (sections 3 and 5).
- **ADR-0012 §6** (l. 313–324): the folder layout gains, next to the markers,
  `start-cleanup.started` (crash guard of the start cleanup) and `restore-interrupted.noticed`
  (the notice was shown). Neither is a marker.
- The rest of both ADRs stays as decided. This ADR edits neither; marking them "amended by
  ADR-0025" is a founder edit.

### 8. Compatibility and data integrity

- **Database, backup format, `change_log`, home-core API:** no change.
- **Files in app storage:** two new names in the document directory, `start-cleanup.started` (a
  small JSON object) and `restore-interrupted.noticed` (empty). Neither is a restore marker nor a
  `data.*` folder, so start-up recovery's table (ADR-0012 §5) and the data-folder check are
  unaffected. A backup never contains them (format v1 holds only the database and the files it
  references, ADR-0012 §1). Support data does not contain them either, since it walks only the
  known layout of each data folder (ADR-0012 §6). An older app version ignores both.
- **Deleting:** every delete of the start cleanup run goes through `lstat` and `realpath`, except the single-file
  deletes of the two names above (section 5). So the start never deletes through a link into
  `data/` or elsewhere (the checks of #175 and PR #214), and never touches `data/`.
- **States the start must not touch:** step 2 runs only on a normal start, so a state that
  start-up recovery owns is never renamed or deleted (section 1).

## Alternatives

- **(b) The normal start only checks markers and renames; every delete is left to B1 and R0** –
  narrows ADR-0012 §5 instead, and keeps leftovers on the device until the user's next backup or
  restore, among them `data.discard/` with a full copy of the old data. It does not solve #250:
  support data, an unencrypted copy of everything, must not outlive its run (ADR-0012 §6), so the
  start would still need a link-safe delete. Rejected in the decision on #241.
- **(c) The start keeps the old adapter, which follows links** – leaves finding N1 open on the
  start path, the one place that runs without any action of the user. Rejected in the decision on
  #241, and against data integrity first.
- **Load the module eagerly at the top of the start** – no gain over lazy loading. Every start
  would touch the module even when there is nothing to delete, and it would compete with the first
  screen.
- **No crash guard** – a native crash in the start run would repeat on every start and lock the
  user out of their data, including the export.
- **A crash guard that skips until the next backup or restore, without a bound** – a plain kill
  during the run would trip it, and for a user who never backs up, the start would never clean
  again: support data and `data.discard/` would stay for good. The bounded skip (two unfinished
  runs per build) was chosen instead, by the orchestrator under the founder's delegation of
  2026-12-05; the founder decides with the merge.
- **Show the interrupted-restore notice on every start that finds `restore-staging/`** – repeats a
  message the user cannot act on while the leftover stays.
- **Fall back to expo-file-system when `FileStat` fails** – would delete through a link in exactly
  the case where the safe path is not available. Rejected.

## Consequences

- #241 can use the link-safe adapter at the normal start, and #250 can make the support data
  removal at start link-safe. Finding N1 is then closed on every path.
- The app start now touches the native module, after the first screen, in a run that nothing waits
  for. A thrown error is caught; a native crash costs at most two starts per build (section 5). The
  device checks of ADR-0015 §6 in nordbriselabs/heimro#59 matter more: a regression in the module now
  shows at start, not only in a backup.
- **Residual privacy risk:** support data, an unencrypted copy of everything in the app, can stay
  in `<cache>/support/` past its run when the module cannot be used, or while the guard skips the
  run (until a new build, a successful backup or restore, or the next support data write). It stays
  in the app's private cache, which the OS may also purge. Accepted, since the other way would
  delete through links. Leftovers such as `data.discard/` stay as long, and are only deleted later
  or by B1 and R0.
- The start cleanup is synchronous work on the JS thread (ADR-0015 §1). Deleting a large
  `data.discard/` can keep it busy for a moment after the first screen. Re-examine if this shows
  on a device; an `AsyncFunction` variant (ADR-0015 §1) would need its own ADR.
- Follow-up work, after this ADR is merged:
  1. **#241:** the start cleanup run (sections 1–6): the lock request after
     `startLiveDatabase()`, the once-per-runtime slot, the "first screen shown" signal, the gate
     on the data-folder check, the lazy loader, the notice file and the guard file with its
     deletion in `runDataOperation`. Tests with the fake `FileStat`
     (`apps/heimro/test-support/`):
     - a throwing loader ends the cleanup as `failed`, deletes and renames nothing, and the start
       continues;
     - step 2 is skipped, nothing is renamed or deleted, and step 1 still runs, for: no marker, no
       `data/` but a `restore-staging/`; `data/` without `home.db`; `data.previous/` or
       `data.failed/` without a marker; a restore marker;
     - the guard: absent, same build below 2, same build at 2 (skip without any loader call, file
       kept), another build, unreadable content, a failed write (skip), deletion after the run in
       every outcome, a failed deletion counted at the next start;
     - `runDataOperation` deletes the guard file only on `done` (also with reported-only errors),
       and a symbolic link at either name is refused there;
     - the notice: shown once with `restore-staging/` present, not again on the next start, shown
       again for a new interrupted restore, its file deleted with `restore-staging/`;
     - the run starts only after the "first screen shown" signal, runs once per runtime, and
       never overlaps a backup;
     - signal never given: the run starts after the 5-second timeout, and the lock is released
       when it ends;
     - no logged value holds a path, `cause`, `message` or native text.
  2. **#250:** `discardSupportDataAtStart` uses `removeSupportData` inside that run;
     `removeSupportDataAtStart` and its link-following `kind` go. Tests: a link in
     `<cache>/support/` leaves its target unchanged; a throwing loader deletes nothing and does not
     throw out of the start; with a restore marker, or an `unexpected` data folder, the support
     data is still removed.
- Re-examine if Expo ships a non-following `lstat` in `expo-file-system` (ADR-0015, consequences):
  then the start no longer needs the module, and the crash guard can go, by a new ADR.
