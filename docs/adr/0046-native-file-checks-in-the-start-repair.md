# ADR-0046: Native file checks and crash protection in the start repair

- **Status:** Proposed
- **Date:** 2026-12-22
- **Scope:** heimro (app start, start-up recovery of a restore, `stored-file-stat` module)
- **Decided by:** pending – written by implementer (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends:** [ADR-0025](0025-lazy-file-stat-in-the-start-cleanup.md) §1, §2 and §4;
  [ADR-0015](0015-local-native-module-for-file-facts.md) §1 and §4;
  [ADR-0012](0012-backup-format-and-restore.md) §4, §5 and §6; and, for every start on which the
  guard stops the repair, [ADR-0027](0027-camera-import-and-photo-processing.md) §8 and
  [ADR-0039](0039-exclude-backup-folders-from-the-ios-device-backup.md) §3 – see section 8. None of
  them is edited; marking them "amended by ADR-0046" is a founder edit.
- **Related:** #302, #282, PR #301 (`restore-recovery.ts`), #303 to #305 (implementation), #287
  (restore while the app runs), #59 (device checks);
  [ADR-0029](0029-keep-old-data-when-the-safety-backup-is-missing.md)

## Context

An interrupted restore is finished or undone at the next start, before the database is opened
(ADR-0012 §5). `recoverInterruptedRestore` (`apps/heimro/services/backup/restore-recovery.ts`)
does that; nothing calls it at the app start yet. "The repair" below means one run of it. Three
things are open:

1. **It may not load the module it needs.** The repair finds its row and confirms each rename and
   delete with `FileStat`, so that nothing runs through a link (ADR-0015). ADR-0025 §2 allows
   loading `StoredFileStat` at start only in the start cleanup run, "not start-up recovery".
2. **A native crash would repeat.** `start-cleanup.started` (ADR-0025 §5) covers only the cleanup
   run, and `restore-check.started` only the check (R12). A crash in any other native call of the
   repair would come back at every start, and the user could never open the app again.
3. **A connection may stay open.** If R12's connection cannot be shown closed, the repair returns
   `restartRequired: true`: this process must not open `data/home.db` or repair again. A
   JavaScript reload keeps the process but starts a new runtime, and everything in `globalThis` is
   gone. ADR-0012 §5 already says that a reload does not count as a restart.

On point 3, read in the installed sources: when a runtime is torn down, expo-sqlite 58.0.19 tries to
close its connections and drops every error (`SQLiteModule`, `onDestroy` and its iOS counterpart),
so the next runtime cannot learn whether they closed. `sessionId` of expo-constants 58.0.16 is a
random value per service instance, not per process.

## Decision

The repair may load `StoredFileStat` at start, behind its own crash guard
`restore-recovery.started`, which allows three unfinished runs per build. The module gets a latch
in process memory that survives a JavaScript reload and ends with the process. When in doubt, the
start opens nothing and changes nothing.

### 1. When a repair is needed

The start lists the names in the document directory with expo-file-system, without `FileStat`. It
runs the repair only if one of these is true:

- `restore.json`, `restore-rollback.json`, `data.previous/` or `data.failed/` is there;
- `restore-staging/` or `data.discard/` is there, but no `data/`;
- `restore-check.started` is there. Without a marker this is the one state in which a connection
  can still be open and no other name shows it: P3 deleted the marker, then failed to delete
  this file, or a run that keeps the latch created it again (section 5).

Every other start stays as it is: synchronous, and no native module of `apps/heimro/modules/` is
loaded before the first screen. If the listing fails, nothing is opened, as today. A `data/`
without `home.db` and without these names stays `data-folder-unexpected`.

### 2. Order of a run

1. The data lock is requested at once, with `blocksWrites: true`. No connection to
   `data/home.db` is open.
2. The run waits until the notice about the repair is drawn, at most **5 seconds** after it got
   the lock (as in ADR-0025 §1). Closing the app while it waits costs no attempt.
3. It enters the guard (section 3).
4. It loads the module and takes the latch (section 5).
5. It runs `recoverInterruptedRestore`. The steps and the table of ADR-0012 §5 do not change.
6. It hands over the connection of a passed check, or opens the database normally once after
   `restored` without a connection, `undone` or `not-needed`. After `failed` it opens nothing.
7. It releases the latch unless a connection may still be open, then deletes the guard file. A run
   that found the latch held skips steps 5 and 6, does not release the latch, and puts the guard
   file back instead of deleting it (section 3).

The start cleanup and the housekeeping are requested only after the run. If the guard stopped the
run, the start cleanup is **not requested at all** on this start: it would load the same module and
could crash the screen that explains the problem.

### 3. The guard file

`restore-recovery.started`, in the document directory, holds the build identifier and the number
of unfinished runs. It uses the code of `start-cleanup-guard.ts` with its own name and limit, and
the single-file rules of ADR-0025 §5. It is written before the first native call of the repair, so
it also covers a crash in expo-sqlite.

| Guard file                                      | At an automatic run                                |
| ----------------------------------------------- | -------------------------------------------------- |
| absent, or of another build                     | write counter 1, run                               |
| this build, counter 1 or 2                      | write the counter plus 1, run                      |
| this build, counter 3 or more                   | do not run; the file stays                         |
| unreadable                                      | counts as one unfinished run: write counter 2, run |
| cannot be deleted, written or read back exactly | do not run                                         |

- **Reading back** is new against ADR-0025. Without it, a file that can be written but never read
  would count as "one unfinished run" at every start, and the limit would never be reached.
- **Three, not two:** a crash in the check uses one attempt and the rollback after it the next. One
  is left for a user or a system that simply ends the app.
- **"Do not run"** means: nothing is loaded, changed or opened, and the start ends as
  `restore-recovery-failed`.
- **At the end of a run**, whatever its outcome, the file is deleted, with one exception:
- **A run that found the latch held** (section 5) did no repair step, so it proves nothing and must
  not reset the counter. It puts back what it found: no file if there was none, else the earlier
  build and counter (counter 1 of this build for an unreadable file). A file it did not write, as in
  a retry at the limit, stays as it is. If putting it back fails, that is only reported.
- **A file that stays** (the delete failed, or the app ended just before) is deleted by the leftover
  cleanup as a single file; that cleanup never runs with a marker. If this delete fails too, it is
  only reported, as for `start-cleanup.started` in `data-operation.ts`: the cleanup does not end as
  `failed` because of it, and backup and restore still run. The worst result is that a later repair
  starts with an old counter or does not run by itself; "Erneut versuchen" then still runs it.

### 4. Failures and "Erneut versuchen"

- **Loading or a call fails** without a crash: `restore-recovery-failed`. There is no fallback to
  expo-file-system, and no step runs without a decision by `FileStat`.
- **"Erneut versuchen"** runs section 2 again, also when the guard stopped the automatic run,
  because the user asked for it. At the limit it leaves the guard file as it is; below the limit it
  counts like an automatic run. If the file cannot be written, it runs without it. If it crashes at
  the limit, the next start shows the message again instead of looping. A retry never resets the
  counter by itself; only a run that ends, and did not find the latch held, deletes the file.
- **Not after `restartRequired: true`.** If the guard stopped the run after a reload, the start
  does not know about the latch and offers the retry. The retry then takes the latch first, finds it
  held, touches nothing and asks for the restart.

### 5. The restart latch

`StoredFileStat` gets two synchronous functions over one boolean in process memory (a static value
in Swift and Kotlin, guarded by a lock, never stored):

```ts
/** Takes the latch. False if it is already held in this process; nothing changes then. */
acquireRestoreLatch(): boolean;
/** Releases the latch. Releasing a free latch does nothing. */
releaseRestoreLatch(): void;
```

- **Taken before, not after.** The run takes the latch before it touches anything, so a reload in
  the middle of a run is covered too, and no failing call is needed at the moment things go wrong.
- **Released** once the connection is the app's one handle in the database slot, or once no
  connection is open. After `restartRequired: true` it stays held.
- **Already held:** a connection or a native call of an earlier runtime may still be alive. The run
  ends as `restore-recovery-failed` with `restartRequired: true` and touches nothing. The guard file
  keeps its earlier state (section 3).
- **Not known** (module missing, call failed, run stopped by the guard): nothing is opened.
- **Failed release:** reported only. A later run in this process then asks for a restart.
- **After a real restart** the memory is gone and the latch is free. No file records it, so none
  can lock the user out.

This works after a reload because every state of a repair, and of a restore from R10 on, in which a
connection may be open leaves one of the names of section 1, which leads to a run that asks the latch
first. Two cases of a connection to `data/home.db` leave no name and are accepted: one left open without a
repair (below), and the one of R8 before the marker (addendum on #485). In the states that should leave a
name it can still be missing after several faults at once: "Residual risk – no name left" under
"Consequences". A connection to the copy in `restore-staging/` is another matter (addendum on #525).

| Where the connection may stay open                             | Name left on the device                |
| -------------------------------------------------------------- | -------------------------------------- |
| Reload during the check; P1, P2 or marker rename failed        | `restore.json`                         |
| Closing failed in the rollback                                 | `restore-rollback.json`                |
| P3 failed at the marker                                        | `restore.json`                         |
| P3 failed at `restore-check.started`                           | `restore-check.started`                |
| R10 could not show the live connection closed (#287)           | `restore.json`                         |
| Hand-over or start after P3 or the undo refused, or not closed | `restore-check.started`, created again |
| The database start after a repair refused, or not closed       | `restore-check.started`, created again |

The last two rows were added with #364 and #459. The running restore, at every end after R10 that keeps
the latch, and the start repair, at every end that keeps it, create that file again if it is gone. If that
fails, it is only reported.

**The cleanup keeps the name (#459).** While the database slot requires a restart and names a connection
that could not be closed, the leftover cleanup does not touch `restore-check.started`, neither at start
nor before a data operation. That blocks a restore, which that slot refuses anyway, and no backup. After a
real restart the file leads to one more run of the repair: the latch is free, nothing is to be repaired,
the database opens, and the cleanup deletes the file.

**Accepted: a connection left open without a repair (#459).** The same can happen to a connection when the
latch is free: at a start without a repair, in the retry of safe mode, or after a failed ROLLBACK in the
running app. If closing it fails as well and the runtime is reloaded, the start opens `data/home.db` a
second time. This stays as it is:

- It needs a failed close and a reload, and the app itself never triggers a reload. At a start and in the
  running app a failed ROLLBACK has to come first; in the retry of safe mode it does not (corrected with
  #485).
- The worst expected result is a locked database until the app is closed completely. What the first
  connection had not committed was never saved. This was concluded from the code, not reproduced.
- Nothing renames `data/` under that connection: after a reload no restore starts (addendum below).
- A name alone would not help, since the latch is free: the repair would take it and open the database.
  Closing the gap would mean to load the native module and take the latch exactly when the database start
  has failed, on starts that section 1 keeps free of it.

Within one runtime, `restartRequired` in the database slot also stops the retry of safe mode. The
running restore (#287) takes the same latch before it writes the marker, does not start if the latch
is held, and releases it by the same rule. A free latch does not prove that no earlier runtime left
a connection open; #287 has to close that gap (see "Consequences").

**What the user does:** the message asks to close the app completely. Android may keep the process
after the app is swiped away; the message then still appears. So it also names restarting the phone,
which always ends the process.

### 6. One message instead of two

The result of the repair replaces the notice of ADR-0025 §4 for the same restore. `undone` can leave
`restore-staging/`, which would raise that notice.

- In a runtime whose repair ended as `undone`, the start cleanup does not raise the notice.
- After the result was shown, the app creates `restore-interrupted.noticed`, but only if
  `restore-staging/` is still there, checked in the same synchronous step. Otherwise the file could
  outlive its restore and hide a later notice.
- If the app ends before the result was shown, the next normal start shows the notice of
  ADR-0025 §4 only if `restore-staging/` is still there. That can happen only after an `undone`
  without a rollback (unreadable marker, before or between R11's renames), and only
  until the cleanup has deleted the folder. The notice is true then: the restore was interrupted, the
  data is unchanged. Since the addendum on #396 in [ADR-0012](0012-backup-format-and-restore.md), every
  marker before R11 leads to `undone` too, and a start sets `restore-staging/` aside in each such undo.
  So it leaves the folder no more, and this message is lost as well. Only the undo of a running restore
  (#364) still leaves it.
- In every other case the message is lost: after `restored` the folder has become `data/`, and after
  a rollback it has become `data.failed/` and is deleted. The result is not stored for a later
  start (see "Consequences").
- `not-needed` shows nothing, except after a failed run of the same runtime that had already
  finished the restore (only `restore-check.started` was left): then the app says "restored" (#303).

### 7. Played through

Every step is one rename or one delete, and each state in between is a row of ADR-0012 §5. So a
crash never leaves partial data; what has to be shown is that the starts end.

| Case                                                  | What happens                                                                                                                                                                                    |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The module crashes at its first call, every time      | Three starts crash. The fourth loads nothing and shows the message. All folders are untouched.                                                                                                  |
| It crashes at a later call, every time                | Each start goes on from the row the last one left. After three crashes the message appears. Old or new data is complete in one of the folders.                                                  |
| It crashes when the latch is released                 | The repair is done and its marker is gone. The next start is normal, and the cleanup deletes the guard file.                                                                                    |
| Crash in the check, then rollback                     | Start 1 crashes with `restore-check.started` in place. Start 2 rolls back, ends and deletes the guard file. One attempt was left.                                                               |
| The user ends the app during the repair               | Each time costs one attempt. During the check it leads to a rollback at the next start, as ADR-0012 decides. After three times the message appears, and "Erneut versuchen" finishes the repair. |
| Update to a new build at the limit                    | The counter starts again at 1. A fixed module finishes the repair without any action by the user.                                                                                               |
| The limit is reached, the user taps, it crashes again | The next start shows the message. No loop.                                                                                                                                                      |
| Storage full, guard file cannot be written            | The message appears, nothing is touched. "Erneut versuchen" runs without the guard file.                                                                                                        |
| Reload after `restartRequired: true`                  | A name of section 1 starts a run, the latch is held, nothing is opened. After a real restart the repair goes on.                                                                                |

### 8. What this changes in other ADRs

- **ADR-0025 §2:** "not start-up recovery" no longer holds. The module is loaded at start in the
  start cleanup run and in the repair, nowhere else.
- **ADR-0025 §1:** after a repair, the cleanup run is requested after it, not directly after
  `startLiveDatabase()`, and not at all if the guard stopped the repair. On every such start the
  steps that otherwise run on every start are left out too: support data (ADR-0025 §1, ADR-0012 §5),
  `<cache>/photo-pipeline/` (ADR-0027 §8) and the iOS backup attribute (ADR-0039 §3).
- **ADR-0025 §4:** the notice does not appear for a restore whose repair result was shown.
- **ADR-0015 §4:** the module may be loaded in the repair. "App start never depends on the module"
  gets one exception: a start that needs a repair does not open the database without it.
- **ADR-0015 §1:** the module gets the two latch functions, which take no path and touch no file.
- **ADR-0012 §4:** the running restore (#287) does not start while the latch is held, takes it
  before it writes the marker (R9), and releases it by the rule of section 5.
- **ADR-0012 §5:** the leftover cleanup also deletes `restore-recovery.started`; a failure there is
  only reported and does not make the cleanup `failed` (section 3). A start with only
  `restore-check.started` asks the latch before it is a normal start; the table stays.
- **ADR-0012 §6:** the folder layout gets `restore-recovery.started`. It is not a marker.

Hard limits: no network traffic, no cost, no account, no new dependency. The database, the backup
format, `restore.json` and the `home-core` API do not change. The guard file holds only the build
identifier and a counter, and neither a backup nor support data contains it. Logs stay as in
ADR-0025 §6.

### 9. Tests for the implementation (#303 to #305)

With the fake file system and a fake latch that outlives a simulated reload but not a restart:

- **Trigger:** each name of section 1 alone and combined with `data/`; a normal start loads no
  native module; a failed listing opens nothing.
- **Guard:** every row of the table in section 3, including a file that cannot be read back; written
  before the first native call; deleted after every outcome except with the latch held; a leftover
  file is deleted by the cleanup, and never with a marker; if that delete fails, it is reported, the
  cleanup ends as `done`, and backup and restore run.
- **Guard with the latch held:** the run leaves the guard file as it was before: absent, counter 1
  or 2, another build, and counter 3 in a retry; an unreadable file becomes counter 1. If it cannot
  be put back, that is only reported. The latch stays held.
- **Crash** at every native call, on every start: at most three crashes, then the message; the old
  or the new data is complete; nothing is loaded at the limit, by the start cleanup neither.
- **Crash in the check:** the next start rolls back before the limit is reached.
- **App ended** three times in a row, then "Erneut versuchen" finishes the repair.
- **New build** at the limit: the counter is 1 and the repair runs.
- **Retry:** at the limit, with an unwritable guard file, after a load failure; two calls at once
  run one repair; a crash at the limit leads to the message.
- **Latch:** for each row of the table in section 5, a reload opens nothing, renames nothing and
  offers no retry once the latch is known to be held; a restart goes on with the repair. Released
  after the handover, after `undone` and after `failed` without an open connection.
- **Wait:** the run starts when the notice is drawn, or after 5 seconds.
- **Message:** no second notice after `undone`, on this start and the next;
  `restore-interrupted.noticed` is not created once `restore-staging/` is gone.
- **App ended before the result was shown:** after an undo without a rollback with `restore-staging/`
  still there, the notice comes at the next start; after such an undo with the folder already cleaned
  up, after a rollback and after `restored`, no notice comes, the start is normal and the data is
  complete.
- **On a device (#59), iOS and Android:** the latch is held after a reload and free after the
  process has ended; whether swiping the app away ends the process on Android.

## Alternatives

- **Repair without `FileStat`, with expo-file-system only** – follows links when it deletes and when
  it reports an entry's type. Deleting `data.failed/` could hit live data. Against ADR-0015.
- **Only rename at start, delete later** – changes the steps of ADR-0012 §4 and §5, needs a second
  implementation, and the renames would still be unchecked.
- **Share `start-cleanup.started`** – crashes of the cleanup would block the repair, and the other
  way round.
- **Repair only after a tap** – needs no counter, but every interrupted restore would need the user,
  and ADR-0012 §5 asks for the repair at start.
- **No limit** – a crash at every start would lock the user out for good.
- **For the reload: only `globalThis`** – is empty after a reload.
- **For the reload: a file** – survives the reload, but also a real restart. Without a sign of the
  process it would either lock the user out or be ignored.
- **For the reload: `sessionId` of expo-constants, or a time** – the first is not tied to the
  process, and with a time nobody can tell a quick restart from a reload.
- **For the reload: trust that expo-sqlite closes everything on teardown** – it drops the error in
  exactly the case that matters.
- **A module of its own for the latch** – a second module that can fail to load, for two functions.
  Without `StoredFileStat` there is no repair anyway.

## Consequences

- An interrupted restore can be finished at start without giving up the link checks.
- **Residual risk – the module always crashes:** after three starts the app shows the message. All
  data is still complete on the device, but the app cannot reach it until an update. On Android only
  the app version counts as the build (`installedBuild`), so a fix there needs a new version number.
- This also holds in the rare state with only `restore-check.started`, although `data/` is complete
  there. Opening it without asking the latch could open the database twice.
- **Residual risk – no name left:** if the file system reports that deleting `restore-check.started`
  failed although it is gone, the connection cannot be shown closed, and the runtime is reloaded,
  the start opens the database. That needs three faults at once, and the app itself never triggers a
  reload. Since #364 the running restore, and since #459 the start repair, create the file again then, so a
  fourth fault is needed: that this fails too. The same holds if the start repair deleted the markers and
  the database start after it left a connection that could not be closed. A start without a repair takes no
  latch and leaves no name; section 5 says why that is accepted.
- **Residual risk – an old connection after a reload:** the latch is released once the connection is
  in the database slot. If expo-sqlite fails to close that connection on a later reload, the new
  runtime does not know, and a restore started in the same process (#287) could rename `data/` under
  it. This gap exists after any normal start; this ADR does not cause it and does not close it. #287
  has to close it before the running restore ships. One way is a second value in process memory, "a
  runtime with an open database already existed in this process", on which a restore first asks for
  a restart. **Closed by the addendum below (#351, #361).**
- **Residual risk – the result message is lost:** if the app ends after the repair and before its
  result was shown, the user is told nothing, except in the one case of section 6. The data is
  complete, old or new; only the message is missing. ADR-0012 §9 wants "restored" or "undone"
  reported, but stores no result either. Accepted, so that no further file is needed.
- When the guard stops the run, support data and photo leftovers stay in the private cache, and step
  3 of ADR-0039 §3 is skipped: `backups/` and `snapshots/` do not get the attribute that keeps them
  out of the iOS device backup, and one on `data/` is not cleared. An attribute already set stays.
  This lasts until a later start whose repair is not stopped; if the module always crashes, until an
  update. ADR-0025 accepts the same while its own guard skips the run.
- The module gets more native code that CI does not run; the device checks go to #59.
- Re-examine if expo-file-system gets a non-following `lstat`, if expo-sqlite reports failed closes
  on teardown, or if expo-constants gives the Android `versionCode`.

## Addendum 2026-12-23: an old connection after a reload (#351, #361)

Closes the gap that section 5 and the residual risk "an old connection after a reload" left open.

- **What is counted:** not "a runtime with an open database", as suggested above, but every
  JavaScript runtime of the process. A runtime that is reloaded before it could report would be
  missed otherwise. `StoredFileStat` adds one to a value in process memory when Expo creates the
  module for a runtime, which happens before that runtime's JavaScript can use any native module.
  No JavaScript has to load the module for it, so section 1 stays true: a start without a repair
  loads no native module before the first screen. The module gets a third function without a path,
  `countJavaScriptRuntimes`.
- **The answer** (`earlierRuntime`): `ruled-out` only for the count 1, else `possible`. After a
  reload it is `possible` even if the old connection was closed, since nobody can tell.
- **Who asks, and when** (`restore-start.ts`): every restore anew, under the data lock and before the
  leftover cleanup, the first step that changes anything. On `possible` it does not start and asks
  for a full restart.
- **No substitute for the other checks.** `ruled-out` says nothing about the connections of the
  asking runtime. So the restore is also refused if the database slot requires a restart, and if
  the latch of section 5 is held. That look takes the latch and releases it in the same synchronous
  step; the run takes it for good before the marker, as section 5 says.
- **No dead end in the restart:** if the module cannot be loaded, or the count or the latch cannot be
  read, that would usually be the same after a restart. The refusal then has a reason of its own
  (`process-state-unknown`) and asks for no restart.
- **Residual risk – a normal start that counts more than one runtime:** every restore would be
  refused with `earlier-runtime`, also after each restart. The app cannot tell this from a reload
  without storing something across processes, which could lock the user out itself. No data is at
  risk. The device check (#59) has to show the count 1 after a normal start on iOS and Android
  before the restore ships, and the message (#289) has to name a way out besides the restart.

## Addendum 2026-12-29: the connection of R8 after a reload (#485)

Adds a case to section 5 and corrects two sentences there.

**The case.** R8 of a running restore reads `data/home.db`, on a connection of its own or on that of a
start that failed in the connection setup. If the restore ends before the marker and that connection
cannot be shown closed, the run ends as `restart-required`, cause `safety-backup-connection`. The
database slot is locked, so nothing in this runtime opens the file again. But no name of section 1 is on
the device, and usually the latch is free: R9 has not taken it, or has released it. After a JavaScript
reload the start needs no repair, asks nothing and opens `data/home.db` a second time.

It is the same if the run ends before a marker exists with another cause (`earlier-restore`,
`marker-may-exist`, `unexpected`) and the close fails too, or if the reload falls into R8 and expo-sqlite
does not close the connection on teardown. The latch may be held then, but without a name no start asks it.

**What follows.**

- The start opens the old data. No marker was written, and R8 changed no row and no schema (what SQLite may
  still change in the files: addendum on #525).
- Nothing renames `data/` under the old connection. That start runs no repair, and every new restore in
  this process is refused as `earlier-runtime` (addendum on #351) before it changes anything.
- The worst expected result is a locked database until the app is closed completely. R8 writes no row and
  opens no transaction of its own, so no entry can be lost with that connection. It can also block a
  checkpoint (addendum on #525).
- After a real restart nothing is left of it: the start is normal.

**Accepted, no change to the app.** It takes a failed close and a reload, and the app itself never
triggers a reload. Leaving `restore-check.started` would not help where the latch is free: the repair
would take it and open the database. Closing the gap would mean to take the latch before R8 and to leave
a name, so a mere backup of the old data could send the next start into the repair, with its own ways to
fail, although there is nothing to repair.

**The two sentences of section 5.** "Every state with a possibly open connection leaves one of the names"
holds only for the repair and for the restore from R10 on. "It needs a failed ROLLBACK" does not hold here,
nor in the retry of safe mode: a failed close and a reload are enough. Both are corrected in place.

**What is shown.** `run-restore-crashes.test.ts` checks on the fake device: exactly one second open, no
rename, the old data open, a new restore refused, and a normal start after a restart. How SQLite behaves
with both connections was concluded from the code, not reproduced on a device.

## Addendum 2026-12-31: what the old connection can still do (#525)

Makes section 5 and the addendum on #485 more exact. Nothing in the app changes.

**A blocked checkpoint.** If the old connection did not close because a statement that reads is still active, it
can block the checkpoints of the new one (`blocked`, [ADR-0028](0028-secure-delete-and-wal-checkpoint.md) §2,
`packages/home-core/src/database/wal-checkpoint.ts`). Content that was deleted for good then stays in `home.db`
and `home.db-wal` until a later checkpoint succeeds, and the log can grow. No committed entry is lost. After a real
restart the old connection is gone, and the housekeeping of the start runs a checkpoint. The same holds for the
connection left open without a repair (section 5, #459).

**`data/` is not strictly "only read" in R8.** If R8 opens a connection of its own, it runs the normal setup with
`PRAGMA journal_mode = WAL`. By opening, switching and closing, SQLite can change the header of `home.db`, create
or remove `home.db-wal` and `home.db-shm`, and move committed content from the log into the file. R8 changes no
row and no schema, and no file in `data/files/`.

**A connection of R4 to R7** can stay open without a name, too: the restore then ends as `restart-required`, cause
`check-connection`, before R8 and before the latch is taken. It is a connection to the copy in `restore-staging/`,
not to `data/home.db`.

- Next to `data/`, that folder calls for no repair. After a reload the start opens `data/home.db` as usual, and the
  leftover cleanup sets `restore-staging/` aside.
- Without `data/` (ADR-0057), the folder leads to the repair, but the latch is free. So the repair can set it aside
  as well.

The folder can be renamed under the old connection in both. That costs no data of the user: the copy has no number
and no entry that is not also in the picked backup, which is only read. Accepted.

All of this was concluded from the code, not reproduced on a device.
