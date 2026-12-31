# ADR-0035: Make a stored file durable before its row is created

- **Status:** Accepted
- **Date:** 2026-12-07
- **Scope:** heimro (file service, `stored-file-stat` module)
- **Decided by:** architect (agent), 2026-12-12, after review by pr-reviewer, security-reviewer
- **Founder gate:** no
- **Amends:** ADR-0011 §8 (what "write the file completely" means); ADR-0015 (a third, additive
  function in the `stored-file-stat` module, and the module is loaded on the save path). Marking
  them "amended by ADR-0035" is a founder edit. ADR-0012 §4 R0 (one more condition under which a
  restore does not start: an open photo save; additive, no new §9 code). ADR-0012 §5 is not
  changed.
- **Complements:** ADR-0027 §8 – it fills the "durable as #302 decides" of the save phase
  (ADR-0027 §8, "Failure path" and "Capture lock"; #302 of the archive is #32 here) and keeps its
  capture lock, its lock order and its `VerifiedJpeg` unchanged.
- **Related:** #32 (this decision), #34 (file service write), #35 (save a photo: file, then
  row), #10 (file service rules 1, 7, 9), #9 and nordbriselabs/home-platform#205 (device checks
  and the module's development self-test), ADR-0025 (lazy module load), ADR-0026 (purge, orphan
  cleanup D1–D6, module change of point 5), ADR-0027 (capture pipeline, `VerifiedJpeg`, capture
  lock and save phase), ADR-0031 (founder gate); founder choice (a) on
  nordbriselabs/home-platform#379 (when an open save ends)

## Context

ADR-0011 §8 fixes the order of a capture: write the file completely, then insert the row. A crash
then leaves at most an orphan file, never a row pointing to a missing file. That holds for an app
crash or kill: the bytes the app handed to the operating system stay in its page cache and reach
the storage later.

It does not hold for a **power loss** or a forced restart, where the page cache is lost:

- SQLite syncs the row's WAL frames before its `COMMIT` returns: the connection runs with
  `synchronous` FULL (ADR-0011 §5). On Android that makes the row durable. On iOS the row's
  durability is that of plain `fsync`, which this ADR does not change.
- The photo file is not synced at all: expo-file-system 58 has no `fsync` (ADR-0012 §5). Its data
  and its directory entry can still sit in the page cache when the row is already on storage.
  Without `fsync`, no operating system promises that a file's data is on storage, and on Linux an
  `fsync` of the file does not by itself make its directory entry durable; that takes an explicit
  `fsync` of the directory [linux-fsync]. On Apple platforms `fsync` moves the data to the drive,
  but the drive may keep it in its cache and write it in another order; only `F_FULLFSYNC` asks
  the drive to flush [apple-fsync].

So a committed row can point to an empty, truncated or missing file. For a photo this is the
user's only copy: the camera image is not in the gallery, and the capture's temporary files are
deleted after processing. Nothing would notice it either: a backup copies the file as it is (B4
takes the size `lstat` reports, B6 reads it), so the broken file spreads into every later backup.

ADR-0012 §5 accepted this residual risk for backup and restore only, because there it is covered
by checks (R12's size check, an intact ZIP end record before a backup is offered or the old data is
deleted) and the live data stays in place. A stored photo has no such second line.

The spec keeps the bar: "saving does not start if the photo cannot be written completely" ("Edge
cases and error handling") and "no data loss on app crash" ("Non-functional requirements" → "Data
safety"). Issue #32 names two options: (a) `fsync` of file and folder in the local module of
ADR-0015, no new dependency; (b) accept the residual risk for captures too.

## Decision

We take option (a). A stored file counts as "written completely" (ADR-0011 §8) only after it is
written, its size is checked and it is **synced to storage** with its folders, through a new
asynchronous function `syncToStorage` of the `stored-file-stat` module. Only then may the row that
names it be created. No new dependency, no change to stored data.

### 1. The order of a save

The file service (#34) writes every file it stores under `data/files/` – photos now, documents
when F5 arrives – in this order, and its write resolves only after step 3:

1. Create the file exclusively and write all its bytes (#34, #10 rule 1).
2. `lstat` the file (ADR-0015): it must be a `file` whose `size` equals the number of bytes
   written. Anything else fails the write.
3. `syncToStorage(<absolute file path>, <absolute path of data/>, <bytes written>)` (point 2)
   resolves.

The ordering argument does not need the row to be on permanent storage: the file and its folders
are synced (on iOS with `F_FULLFSYNC`) before the row is even written, so whenever the row exists
after a power loss, its file is already there. The row's own durability stays as ADR-0011 §5 has
it; this ADR does not set `PRAGMA fullfsync`.

The save (#35) calls `PhotoRepository.create` only after the write resolved. A row is created only
for a file whose sync resolved **in the same save** and that the attempt creating the row finds in
place **under the capture lock**:

- **Every attempt is a save phase of ADR-0027.** The first attempt and every "Erneut versuchen"
  each run as their own save phase of ADR-0027 §8: take the capture lock, do bounded work only
  (steps 1–3 and `PhotoRepository.create`, or the part of them the attempt needs), release the
  lock in a `finally`. The capture lock is never held while the save error waits for the user.
  Between two attempts the orphan cleanup (ADR-0026 D3, under the data lock and the capture lock)
  may run, for example after "Papierkorb leeren" in another tab; the rules below stay safe against
  it because D3 deletes only files no row names, and each attempt checks its file again under the
  lock.
- If step 1, 2 or 3 fails, or the module cannot be loaded, the save fails before
  `PhotoRepository.create` is called: no row, the user sees the save error with its next step
  (#35 AC 1). The file is left as an orphan for the orphan cleanup (ADR-0026 point 5); the file
  service never deletes it itself (#10 rule 9).
- **A failed path is never used again.** A retry after a failure in step 1–3 writes the bytes again
  to a **new** path (ADR-0027 §8's test case "a second save attempt, which writes a new file and
  one row" is such a failure before `PhotoRepository.create` runs). If the path is built from the
  row's ID (#10 rule 7), that means a new ID; no row with the old ID can exist, because
  `PhotoRepository.create` never ran. A file whose write or sync failed may be short, so no later
  row may name it.
- **The save keeps its `VerifiedJpeg` until the row exists.** The bytes of a photo save are the
  `VerifiedJpeg` of ADR-0027, held in memory by the capture flow as ADR-0027 §8 says (in no state
  store, navigation parameter or log, and in no cache file); the photo write of the file service
  accepts only a `VerifiedJpeg` (ADR-0027 §2 point 6). The save keeps it until
  `PhotoRepository.create` succeeded or the save has ended otherwise ("When an open save ends",
  below). Only a deliberate, confirmed discard or a loss of the screen ends a save before its row
  exists, so a save is never dropped silently by navigation the user can undo. A failed write,
  size check, sync or module load is shown as the save error with "Erneut versuchen" (#35 AC 1),
  the user's input stays in place, and the retry writes this same `VerifiedJpeg` to the new path.
  If the app is killed or crashes, the `VerifiedJpeg` is gone with it (ADR-0027 §8).
- **A failed `PhotoRepository.create`** (its outcome may be unknown) is retried in a new save
  phase. Under the capture lock, the retry first `lstat`s the file the failed attempt synced:
  - a regular file whose size is the number of bytes written: the retry calls
    `PhotoRepository.create` with the same ID and this file, writes no new file, and
    `entity-exists` counts as saved (#10 rule 9, #35 AC 2);
  - missing, or anything else: the retry does not reuse the ID. It writes the `VerifiedJpeg`
    through steps 1–3 to a new path with a new ID and then creates the row. No row with the old ID
    exists: the failed create had settled before the save error showed, and D3 deleted the file
    only because no row named it. (A photo the failed create did commit, and that the user then
    deleted and purged before pressing "Erneut versuchen", is saved again under the new ID – the
    retry is the user's explicit request to save it.)

  Without this check a retry could commit a row whose file is missing: while the save error waits,
  no lock is held, the file passes D6 once it is 24 hours old, and an orphan cleanup after a manual
  purge deletes it.

- **No restore while a save is open.** The open-save guard keeps a restore away from a save
  (#34 AC 3, #35 AC 6):
  - **What it is.** It is neither the capture lock nor the data lock, and it is no lock held
    across user input in ADR-0027's sense: nothing waits on it and nothing is queued behind it; it
    only makes a restore refuse to start. It adds nothing to ADR-0027's lock order (data lock,
    then capture lock), which stays intact: a save never requests the data lock while it holds the
    capture lock. It is one in-memory state in a `globalThis` slot, like the data lock
    (`data-lock.ts`), that knows the open saves, the steps of ended saves that are still running,
    and whether a restore runs.
  - **Checked and set without an `await` in between, from both sides** (#34 AC 3). A save
    checks that no restore runs and registers itself as open in one synchronous step, before
    step 1 of its first attempt. A restore checks that no save is open and no step of an ended
    save runs, and marks itself as running in one synchronous step, before it takes the data lock
    for R0. A save that finds a restore running writes nothing (#34 AC 3) and shows the save
    error with its input in place; its text says what happened and the next step ("Gerade läuft
    eine Wiederherstellung. Das Foto wurde nicht gespeichert. Nimm es danach erneut auf oder wähle
    es erneut aus."). This error offers no "Erneut versuchen": after the restore the app rebuilds
    its state (ADR-0012 R12), and a retry would save against the restored data. The restore clears its mark in a `finally` on every exit that does not end the
    app – a refusal, a failure before R0 (a failed leftover cleanup, a marker present, a second
    handle open) and every outcome of R1–R12, the errors of ADR-0012 §9 included – so a save after
    such an exit proceeds.
  - **How long.** A save is open from that registration until `PhotoRepository.create` succeeded
    (`entity-exists` included) or the save has ended otherwise and no step of it is running any
    more ("When an open save ends", below). A failed step does not end it: while the save error
    waits for "Erneut versuchen" or cancel, the save is still open.
  - **Refused, not queued.** A restore attempted while a save is open is refused before it changes
    anything (before R0 of ADR-0012), with the typed reason `photo-save-open`. That reason is an
    outcome of the restore's start, next to – not one of – the codes of ADR-0012 §9 and ADR-0030:
    it says nothing about the backup file, and no restore step ran. Its message names the open
    photo save, where the user finds it, and the next step ("Speichern abschließen oder
    abbrechen"). The restore does not start later on its own; the user starts it again.
  - **After the save has ended,** a restore never gets this refusal. If a step of the ended save
    is still running (bounded work only), the restore waits for it before it takes the data lock,
    shows progress ("Ein Foto wird noch gespeichert …"), then checks the guard again and marks
    itself as running in one synchronous step, and starts.

  Two reasons for the guard:
  - A resolved sync proves nothing about which `data/` it synced: if the native code had already
    opened the file when a restore moved `data/` away, it syncs the file in the moved-away folder
    and resolves, and a row created afterwards would land in the restored database and name a file
    the new `data/files/` does not have.
  - A retry of `PhotoRepository.create` with the same ID names the file the first attempt synced.
    Had a restore run in between, that file would sit in the moved-away `data/`, and the retry
    would create a row in the restored `home.db` whose file the current `data/files/` does not
    have.

  **When an open save ends.** Besides a successful `PhotoRepository.create`, every end of an open
  save counts as a cancel and releases the guard (founder choice (a) on
  nordbriselabs/home-platform#379), so a restore is never refused for a save the user can no longer
  see or finish. What ends a save:
  - **A deliberate leave asks first.** The cancel action and back navigation (button or gesture)
    from the save screen while a save is open first ask "Foto verwerfen?". The text says that the
    photo is not saved and has to be taken or picked again once discarded; it promises no deletion
    of a file already written, since such a file stays an orphan for the orphan cleanup (ADR-0026
    D1, D4). The confirm button says "Verwerfen" (not "OK"), the other one keeps the save. Only a confirmed discard ends the
    save; declining keeps it open.
  - **A tab switch does not end it.** A tab switch or other navigation that leaves the save screen
    mounted keeps the save open with its `VerifiedJpeg` and its guard. The user can return to it,
    and the restore refusal names where it is.
  - **A lost screen ends it without asking.** The save screen unmounting, an error boundary
    replacing it, or the save's state being dropped in any other way ends the save at once.

  What an ended save does:
  - **Steps 1–3 and a waiting save error:** if the save ends while it waits on its save error, or
    while its write, size check, sync or module load is running, it never creates a row. No later
    step of it calls `PhotoRepository.create`, and no retry of it exists. A step that is still
    running finishes, its result is discarded, and the guard is released once it has settled. The
    save leaves at most an orphan file, never a row; the orphan cleanup handles it under
    ADR-0026's rules.
  - **A running `PhotoRepository.create`:** a create already running when the save ends finishes
    as usual, and the guard is released only once it has settled. If it commits (`entity-exists`
    included), the photo is saved and stays; its result is never undone. Its file exists in the
    current `data/files/`, because no restore ran while the save was open. If its outcome is
    unknown, the ended save does not retry it: either the row exists with its synced file, or the
    file is an orphan for the orphan cleanup.
  - **The `VerifiedJpeg`** is dropped at every end of the save; there is no copy of it to delete.

  The guard lives in memory with the save. If the app ends while a save is open, the save ends
  with it – there is no retry after a restart – and the file it wrote is at most an orphan for
  the orphan cleanup.

### 2. Module change (amends ADR-0015, additive)

The module gets one more function. `FileStat` (`services/files/file-stat.ts`) stays as it is; the
new function gets its own small interface in `apps/heimro/services/files/file-sync.ts`, so every
existing adapter and fake stays untouched:

```ts
export interface FileSync {
  /**
   * Flushes the regular file at `filePath`, whose size must be `expectedSize` bytes, then every
   * folder from its parent up to and including `topDirectory`, to storage. Resolves only when all
   * of it is synced; rejects on every error, a refused path included.
   */
  syncToStorage(filePath: string, topDirectory: string, expectedSize: number): Promise<void>;
}
```

The `lstat` of step 2 and the size check here look at the same file through two different calls;
the check on the descriptor that is synced is the one that binds, the `lstat` stays because it
also proves the path is no symbolic link before any native sync runs.

- **Asynchronous** (`AsyncFunction` in the Expo Modules API, run off the JavaScript thread
  [expo-modules]): a flush to storage can take tens of milliseconds, so it must not block the UI.
  ADR-0015 §1 foresaw async variants beside its synchronous functions.
- **Path and size rules:** `index.ts` refuses, before any native call, either path that breaks
  the rules of ADR-0015 §1, a `filePath` that does not start with `topDirectory + '/'`, and an
  `expectedSize` that is not a non-negative safe integer. A refusal is a rejection of the returned
  promise with the fixed error below, not a synchronous throw, so callers handle one way out. The
  file service passes the absolute path of `data/` as `topDirectory`, so the folders synced are at
  most `data/files/<kind>/`, `data/files/` and `data/`. Folders above `data/` belong to the
  operating system and are not synced. As defence in depth (ADR-0015 §2), the native code refuses
  a NUL in either path again with `ERR_FILE_STAT`.
- **Native steps,** each on a descriptor the function opens itself and closes on every way out
  (`defer` in Swift, `finally` in Kotlin):
  1. Open `filePath` with `O_RDONLY | O_NOFOLLOW`, on iOS also `O_CLOEXEC`. `fstat` it; anything
     but a regular file, or an `st_size` other than `expectedSize`, throws. `fsync` it. The file's
     descriptor stays open until step 3 is done.
  2. For each folder from the file's parent up to `topDirectory`: open with
     `O_RDONLY | O_NOFOLLOW`, on iOS also `O_CLOEXEC | O_DIRECTORY`; `fstat` (anything but a
     directory throws), `fsync`, close.
  3. iOS only, last: `fcntl(fileDescriptor, F_FULLFSYNC)` on the still open file descriptor. It
     asks the drive to flush all its buffered data [apple-fsync], so the file and the folder
     entries the steps before pushed to the drive reach permanent storage. Once is enough; it is
     not repeated per folder. Then the file's descriptor is closed.

  | Step       | iOS (Swift)                                             | Android (Kotlin)                                                         |
  | ---------- | ------------------------------------------------------- | ------------------------------------------------------------------------ |
  | open       | `open(2)`                                               | `Os.open(path, flags, 0)`, flags from `OsConstants` as above             |
  | type check | `fstat(2)`, `S_IFREG` / `S_IFDIR`, `st_size`            | `Os.fstat(fd)`, `OsConstants.S_ISREG` / `S_ISDIR`, `st_size`             |
  | sync       | `fsync(2)`; at the end `fcntl(F_FULLFSYNC)` on the file | `Os.fsync(fd)` (Linux `fsync` also flushes the disk cache [linux-fsync]) |
  | close      | `close(2)`                                              | `Os.close(fd)`                                                           |

  The functions `Os.open`, `Os.fstat`, `Os.fsync` and `Os.close` and the constants `O_RDONLY`,
  `O_NOFOLLOW`, `S_ISREG`, `S_ISDIR` and `errnoName` exist since API 21 [android-os]
  [android-osconstants]; Heimro's `minSdkVersion` is 26 (ADR-0012 §5). `OsConstants.O_CLOEXEC`
  exists only since API 27 [android-osconstants], and reading it on API 26 would throw
  `NoSuchFieldError`, an error outside the `ERR_FILE_STAT` contract that would fail every save.
  The Android code therefore never uses it: the app starts no other process, and the descriptors
  are closed within the call, so close-on-exec protects nothing there. `OsConstants` has no
  `O_DIRECTORY`; the `fstat` check covers it. The Android code uses no `FileChannel`,
  `FileOutputStream` or `java.io.File`.

- **Error contract** as ADR-0015 §3: every error throws – `ENOENT` too, since a file the save just
  wrote must exist – including an error of `close` after a successful sync. Native code throws
  only the coded exception `ERR_FILE_STAT` with a fixed message and the errno name as diagnostic
  (iOS from `errno`, Android `OsConstants.errnoName(e.errno)` of the `ErrnoException`, else the
  exception class name); no path, no `cause`, no native `message`. `index.ts` turns a rejection
  into its own fixed error (`FileStatFailedError` with operation `syncToStorage`), and a result
  other than `undefined` into the same error. `FileStatOperation` gains `'syncToStorage'`
  (additive), and the doc comments of `FileStatOperation` and `FileStatFailedError` name it.
  Added 2026-12-31 (#525): `null` counts as "no result" like `undefined`, here and in the tests of
  section 4, because Expo delivers a Kotlin function without a result as `null` on Android.
- **Privacy manifest:** `fstat` is in the same "file timestamp" category of required-reason APIs
  as `lstat`, and the use (files inside the app container) is the declared reason `C617.1`
  (ADR-0015 §5). `open`, `fsync`, `fcntl` and `close` are no required-reason APIs. No new entry;
  the module PR checks the privacy report of the EAS build again.
- **Loading:** the save path loads the module on its first save, as the backup path does (ADR-0015
  §4, ADR-0025). A load failure fails that save (point 1); app start never depends on it.

### 3. What this ADR does not change

- **Backup and restore** keep ADR-0012 §5 and its accepted residual risk. Using `syncToStorage`
  for B8 or the restore's staging is possible later, by a new ADR.
- **Cache files** (the capture pipeline's temporary files, support data) are not synced: losing
  them loses no stored data.
- **Stored data:** no table, column, path rule, file name form, backup format or `home-core` API
  changes.

### 4. Tests

- **Jest, `index.ts` with a mocked native module:** valid paths pass through unchanged; a bad
  `filePath` or `topDirectory` (relative, NUL, trailing `/`, empty, `.` or `..` segment) and a
  `filePath` outside `topDirectory` (`/a/data-old/x` against `/a/data`) and a bad `expectedSize`
  (negative, fractional, `NaN`, above `Number.MAX_SAFE_INTEGER`) are refused as a rejected promise
  before any native call; a native rejection whose message or stack holds a path becomes the fixed
  error with no `cause`; a resolved value other than `undefined` is refused.
- **A fake `FileSync`** in `apps/heimro/test-support/` that records calls and rejects on demand,
  with its own tests (80 % coverage rule).
- **File service and save (#34, #35), on fakes:** the recorded call order is write → `lstat` →
  `syncToStorage` → `PhotoRepository.create`; a rejected sync, a size mismatch and a module load
  failure each leave no row, do not delete the file, show the save error with "Erneut versuchen"
  and keep the input; the retry writes the same bytes (compared byte for byte) to a new path, and
  the sync receives their length as `expectedSize`; a failed `PhotoRepository.create` after a
  resolved sync, with its file in place, is retried with the same ID and writes no new file.
- **Every attempt under the capture lock (#35), on fakes:** the first attempt and every retry
  take the capture lock before the write or the retry's `lstat` and release it on every way out;
  no lock is held while the save error waits; the save never requests the data lock while it
  holds the capture lock.
- **Orphan cleanup between a failed create and its retry (#35), on fakes:**
  `PhotoRepository.create` fails after a resolved sync; the orphan cleanup then deletes the file
  (as after "Papierkorb leeren" with the file older than 24 hours); "Erneut versuchen" finds it
  missing, writes a new file with a new ID and creates exactly one row, whose file exists; no row
  names the deleted path. The same with a file of the wrong size in place of the synced one.
- **Restore during a save (#34, #35), on fakes:** a restore attempted while `syncToStorage` is
  pending (the fake holds its promise open) is refused with `photo-save-open` before R0 and never
  starts while the save is open; no row is created against a swapped `data/` – checked with a
  fake whose sync resolves after the restore would have swapped the folder. A save attempted while
  a restore runs writes nothing and shows the save error. The guard's check and set run with no
  `await` between them on both sides (a save and a restore started in the same tick: exactly one
  of them proceeds). After a restore that failed at R1 (e.g. `backup-not-recognized`), and after
  one refused with `photo-save-open`, a save proceeds and creates its row.
- **Restore between a failed create and its retry (#35), on fakes:** `PhotoRepository.create`
  fails after a resolved sync, so the save error waits for the user; a restore attempted now is
  refused before it changes anything, with the open photo save and "Speichern abschließen oder
  abbrechen" in its message; then "Erneut versuchen" creates the row with the same ID, and its
  file exists in the current `data/files/`. After the user cancels the save instead, the same
  restore is allowed. In no order of these steps does a row exist whose file is missing from the
  current `data/files/`.
- **Leaving an open save (#35), on fakes:**
  - Back navigation and the cancel action while a save is open show "Foto verwerfen?" with the
    confirm button "Verwerfen"; declining keeps the save, its `VerifiedJpeg` and the guard;
    confirming ends the save.
  - A tab switch that keeps the save screen mounted does not end the save: a restore is still
    refused, the refusal names where the open save is, and returning to the screen finds the input
    and the save error in place.
  - With the save error waiting after a failed step, and again with `syncToStorage` pending (the
    fake holds its promise open), the save ends by a confirmed discard, by unmounting and by an
    error boundary replacing the screen. A restore attempted afterwards is never refused with
    "Speichern abschließen oder abbrechen"; in the pending case it waits, shows "Ein Foto wird
    noch gespeichert …" and starts only once the sync has settled. No row of that save is ever
    created, and its file is at most an orphan that the orphan cleanup finds.
  - With `PhotoRepository.create` pending (the fake holds it open), the save ends by unmounting:
    the guard is released only after the create has settled, a restore waits for it, and a
    committed row (`entity-exists` included) stays and names a file that exists in the current
    `data/files/`. With the create rejecting instead, no retry follows, and either the row exists
    with its file or no row names the file.
- **Device checks** (#9, through the module's development self-test of
  nordbriselabs/home-platform#205), on iOS and on Android, there on an API 26 emulator (the
  `minSdkVersion`, so a constant or function the oldest supported release lacks fails there) and
  on a current release: `syncToStorage` resolves for a regular file under a scratch folder; it
  rejects for a missing file, a size other than `expectedSize`, a symbolic link as the file
  (`O_NOFOLLOW`), a directory passed as the file, and a symbolic link among the folders; a native
  error carries no path; the time of one call for a 3 MB file is recorded. The save path is not
  released to users before these checks have passed.
- **What no test proves:** durability across a real power loss. It rests on the documented
  contracts of `fsync` and `F_FULLFSYNC`; the tests prove that the save calls them in the right
  order and never creates a row when they fail.

### 5. Follow-up work

1. A module issue: `syncToStorage`, `services/files/file-sync.ts`, the fake, the `index.ts` tests
   and the device checks above. It can share one development build and one device check run with
   the module change of ADR-0026 point 5.
2. #34 writes against the `FileSync` interface (with the fake), so it does not wait for (1).
   #35 calls `PhotoRepository.create` only after the file service's write resolved, and its AC 7
   is met by point 1. Capture is released to users only after (1) and its device checks.
3. For #35 (implementation detail, not a new rule): when a save ends after a
   `PhotoRepository.create` whose outcome is unknown, the save flow checks whether the entity
   exists, so that the user sees a photo that was saved as saved instead of assuming it lost. The
   "Foto verwerfen?" prompt and the refusal text belong to #35's screens as well, and so does
   the progress of a retry: a retry that waits for the capture lock shows the capture UI's
   progress indicator of ADR-0027 §8 (#40, #41) while it waits.
4. The restore side of the open-save guard belongs to #35 too: the check "no save open, no step
   of an ended save running" in the existing restore start (`apps/heimro/services/backup/`), the
   refusal `photo-save-open` with its text, and the progress "Ein Foto wird noch gespeichert …"
   on the restore screen.
5. Documents (F5) are stored under `data/files/` with the same order (point 1) and need the same
   open-save guard against a restore; the F5 save issue takes it over, and the guard is then an
   open file save, not only an open photo save.
6. Hardening idea, not part of this decision: deleting the file of a confirmed discard under the
   capture lock, so that it does not stay as an orphan. It belongs to #35 and the orphan rules of
   ADR-0026; until then the discard dialog promises no deletion (point 1).

## Alternatives

- **(b) Accept the residual risk for captures too** – a power loss or forced restart right after a
  save can leave a committed row pointing to an empty or short photo, the user's only copy, and
  every later backup carries the broken file without noticing. Unlike the backup case of ADR-0012
  §5, no check covers it and no older copy remains. The fix costs one small native function and no
  dependency, so the risk is not worth accepting.
- **The module writes the bytes itself** (`open` with `O_CREAT | O_EXCL | O_NOFOLLOW`, write,
  `fsync` in one native call) – one descriptor from create to sync and an exclusive create in
  native code, but a 3 MB byte array crosses the bridge, the module grows by a write path CI does
  not run, and it duplicates the write of #34. Syncing by path covers the same file: `fsync`
  flushes the file's data whatever descriptor wrote it, and the folder sync covers its name even if
  the write replaced the file by a rename. Kept as the way out if a device check shows otherwise.
- **Sync only the file, not its folders** – on Linux the directory entry needs its own `fsync`
  [linux-fsync]; without it the row could point to a missing file after a power loss.
- **`F_FULLFSYNC` on every descriptor** – the same effect as one at the end, since it flushes the
  whole drive cache, at several times the cost per save.
- **A synchronous function** – the other module functions are synchronous, but a flush can take
  tens of milliseconds and would block the UI on every save.
- **A third-party file library with `fsync`** – a dependency with weight that would need an
  offline and license audit (ADR-0031), for a few system calls; expo-file-system 58 has none.
- **Store photos as BLOBs in SQLite** – durable with the commit, but contradicts the storage layout
  of ADR-0011 §8 and the backup format of ADR-0012, and bloats the database and its copies.
- **Detect broken files at start instead** (e.g. compare with a stored size or look for the JPEG
  end marker) – finds the damage but cannot undo it, and a stored size needs a schema change. It
  could come later as defence in depth, not instead.

## Consequences

### Compatibility and data integrity

- **Stored data, formats, API:** none change. No migration, no backup or `change_log` change, no
  `home-core` export. No app version that writes photos has shipped, so no file on a device was
  written without the sync.
- **Module:** additive. `FileStat` and the existing functions keep their shape and behaviour; the
  backup adapter (nordbriselabs/home-platform#152) and the start cleanup (ADR-0025) are untouched.
- **Failure path:** a failed write, size check or sync leaves no row and at most an orphan file,
  which the orphan cleanup handles under ADR-0026's rules; a failed path is never reused. The save
  keeps its `VerifiedJpeg` in memory for the retry. Every attempt runs as a save phase under the
  capture lock, and a retry after a failed `PhotoRepository.create` reuses the ID only when it
  finds the synced file in place under that lock – otherwise it writes a new file with a new ID –
  so an orphan cleanup between two attempts never leaves a row without its file. No restore
  starts while a save is open – from the start of the
  write until `PhotoRepository.create` succeeded or the save was cancelled, the wait on
  "Erneut versuchen" included – so neither a first attempt nor a retry creates a row naming a file
  of a swapped `data/`. Every end of an open save counts as a cancel and releases the guard, so
  the guard never outlives a save the user can see or finish. A deliberate leave asks "Foto
  verwerfen?" first and a tab switch keeps the save open, so navigation never drops the photo
  silently. A save that ends while waiting on its error or during steps 1–3 leaves at most an
  orphan file, never a row; a `PhotoRepository.create` already running when it ends finishes as
  usual, and a row it commits stays and names a file in the current `data/files/`. The price: a
  restore is refused until the user finishes or discards an open photo save, and waits for a step
  still running in an ended one.
- **Orphans an ended save leaves:** under ADR-0026 D1 and D4 the orphan cleanup may keep such a
  file, and it then stays on the device unseen until a later feature (#28) offers kept orphans
  back. It never goes into a backup (ADR-0012 takes only referenced files) and never leaves the
  device.

### Other consequences

- **Easier:** ADR-0011 §8's promise – never a row pointing to a missing or broken file – now holds
  against power loss, not only against a crash.
- **Harder:** native code changes again, so a new development build and an iOS EAS build (ADR-0015
  §5), and the device checks on both platforms. Each save waits for a flush to storage; #35
  shows progress for the save while it runs. The save holds its `VerifiedJpeg` in memory until
  the row exists.
- **Residual risk:** storage hardware or firmware that ignores flush requests; the operating
  systems' contracts are all we can rely on. Backup and restore keep the residual risk of ADR-0012
  §5.
- **Re-examine** when expo-file-system ships an `fsync` (then the module function can go, by a new
  ADR), when the device check shows one call takes longer than 500 ms on a three-year-old device,
  or when backup or restore should use `syncToStorage` (ADR-0012 §5).

## Sources

[linux-fsync]: https://man7.org/linux/man-pages/man2/fsync.2.html
[apple-fsync]: https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/fsync.2.html
[expo-modules]: https://docs.expo.dev/modules/module-api/
[android-os]: https://developer.android.com/reference/android/system/Os
[android-osconstants]: https://developer.android.com/reference/android/system/OsConstants
