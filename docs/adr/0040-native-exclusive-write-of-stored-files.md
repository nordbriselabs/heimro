# ADR-0040: The native module creates and writes stored files itself

- **Status:** Proposed
- **Date:** 2026-12-16
- **Scope:** heimro (file service, `stored-file-stat` module)
- **Decided by:** architect (agent), 2026-12-16, reviewed by pr-reviewer and security-reviewer;
  the security-reviewer re-reviews the residual risks of §2 after fix round 2 before acceptance
- **Founder gate:** no
- **Amends:** [ADR-0035](0035-durable-stored-file-before-its-row.md) §1 step 1 (which code
  creates and writes the file), §2 (two more functions in the module) and §4 (device checks); it
  takes the alternative "The module writes the bytes itself" in part, without moving the sync into
  the write. [ADR-0015](0015-local-native-module-for-file-facts.md) §1–§3 (the module, until now
  file facts plus `unlink`, gets two writing functions; additive). `syncToStorage` and the
  `FileSync` port of ADR-0035 §2 stay as decided. Marking them "amended by ADR-0040" is a founder
  edit.
- **Related:** #154 (replaced by #156, the `syncToStorage` part, and #157, the write part, which
  waits for this ADR), #34 and PR #152 (file service, `StoredFileWrites`),
  #35 (photo save), #10 rules 1, 4, 7, 9; [ADR-0026](0026-purge-and-orphaned-files.md) (orphan
  cleanup); [ADR-0038](0038-review-tiers-and-leaner-adrs.md) §2 (d)

## Context

ADR-0035 §1 step 1 asks the file service to "create the file exclusively and write all its
bytes"; the `StoredFileWrites` port of PR #152 makes that precise: `writeNewFile(path, bytes)`
rejects if any entry, a link included, is already at `path`, and never writes through it – the
effect of `open` with `O_CREAT | O_EXCL | O_NOFOLLOW` in one step. #154 was to build the live
adapter over expo-file-system 58 and said: if the library cannot promise this, the module writes
the bytes itself, after an ADR.

Reading expo-file-system 58.0.16 (the version in the lockfile) shows that it cannot:

- **iOS:** `File.create` checks `fileExists` (which follows links), may remove the entry, then
  calls `createFile`; `File.write` writes with `Data.write(to:)` by path. Check and create are
  separate steps, and the write follows a link that appears at the path in between.
- **Android:** `create` uses `createNewFile`, which is exclusive, but the write is a separate
  `FileOutputStream` opened by path, which follows a link.

The gap is small (the app container, under the capture lock), but the file service promises
"never writes through a link" (#10 rule 4), and a write through a link would put the user's only
copy of a photo outside `data/files/` while its row names the path inside. The file service's
`lstat` before and after the write narrows the gap; it cannot close it.

## Decision

The `stored-file-stat` module gets two **asynchronous** functions, and the live `StoredFileWrites`
adapter runs over them, not over expo-file-system. The order of ADR-0035 §1 stays: write, `lstat`
and size check, `syncToStorage`, then the row. The write does **not** sync; `syncToStorage` stays
the only step that makes the file durable.

### 1. API

The `StoredFileWrites` interface of `apps/heimro/services/files/stored-files.ts` is unchanged.
The module implements it:

```ts
/** Creates the single folder at `path`, whose parent exists. Rejects if any entry is there. */
createDirectory(path: string): void;
/**
 * Creates a new regular file at `path` and writes all of `bytes`. Rejects if any entry, a link
 * included, is at `path`, and never writes through it. A partial file may remain on failure.
 */
writeNewFile(path: string, bytes: Uint8Array): Promise<void>;
```

- `createDirectory` is a synchronous `Function`, as the interface is synchronous: `mkdir` is one
  system call of microseconds, like `lstat` (ADR-0015 §1). `writeNewFile` is an `AsyncFunction`,
  run off the JavaScript thread, because writing a 3 MB photo must not block the UI.
- `index.ts` refuses, before any native call, a `path` that breaks ADR-0015 §1 and, for
  `writeNewFile`, `bytes` that is no `Uint8Array`. A refusal of `writeNewFile` is a rejected
  promise, not a synchronous throw; a refusal of `createDirectory` throws, as `lstat` does. The
  native code refuses a NUL again (ADR-0015 §2). The result must be `undefined`, else it is the
  fixed error.
- The bytes cross the bridge once as a typed array. The native side works on its own copy (Swift
  `Data`, Kotlin `ByteArray`, or an explicit copy if the Expo conversion does not copy), so a
  change of the JavaScript array during the asynchronous write cannot change what is written.
  The file service passes the `VerifiedJpeg`'s bytes, which nothing changes anyway.
- `FileStatOperation` gains `'createDirectory'` and `'writeNewFile'` (additive), and the doc
  comments of `FileStatOperation` and `FileStatFailedError` name them.

### 2. Native steps

`createDirectory`: `mkdir(path, 0o700)`. `mkdir` never follows a link in the last component; any
entry at `path` gives `EEXIST`, which throws. Not recursive.

`writeNewFile`, on one descriptor that it closes on every way out (`defer` / `finally`):

1. `open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)`, on iOS also `O_CLOEXEC`. With
   `O_CREAT | O_EXCL` any entry at `path` – a file, a folder, a link, a dangling link – fails with
   `EEXIST`, and nothing is followed; `O_NOFOLLOW` states the intent once more.

   `O_NOFOLLOW` and `O_EXCL` protect **only the last component** of `path`; the kernel still
   follows a link in any parent folder. The parent folders from `data/files/` down to the file's
   folder are secured by the file service, not by this call: before the call, `ensureFolder`
   (PR #152, `prepareFolders`) checks `data/files/` and every folder below it with `lstat` and
   refuses a link or any other non-folder, and compares each folder below `data/files/` by its
   `realpath` with the canonical root `realpath(data/files)` plus its segments; after the write,
   the file's `realpath` must lie inside `realpath(data/files)` (ADR-0035 §1 step 2, #10 rule 4), else the save fails
   with `files-folder-unsafe` and no row is created. A native chain of `openat` calls with
   `O_NOFOLLOW` per folder would close the gap between check and write as well, but
   `android.system.Os` offers no `openat` (nor `mkdirat` or `fstatat`) in its public API
   [android-os], so the Android side would need JNI or its own C code; ruled out for now. The
   module PR confirms this against the `compileSdkVersion` it builds with; should `Os` gain
   `openat`, a descriptor chain is the option to re-examine.

   Residual risks, all of which need code that runs as the app inside its private container:

   - **`data/` and above are not checked.** Nothing checks `data/` itself or any folder above
     it with `lstat`, and the canonical root is `realpath(data/files)`, which follows a link at
     `data/` or above. If `data/` is a link, the canonical root and every file move with it,
     and the check after the write still passes. An `lstat` of `data/` as a real folder before
     the folder check is an option for #157; this ADR does not decide it, as the code of PR #152
     does not do it today.
   - **A parent folder swapped between check and `open`.** A folder below `data/files/` swapped
     for a link between the file service's check and the `open` (while the capture lock holds)
     lets the bytes land in a new file **outside** `data/files/`. The check after the write
     catches it, the save fails with `files-folder-unsafe` and no row is created.
   - **Real photo bytes outside `data/files/`.** In that case the file holds the photo's real
     bytes (in full or in part). On `files-folder-unsafe` after the write the file service does
     **not** delete it: the delete would go by a path whose parent is a link, so it would reach
     through that link. No row names the file, and the orphan cleanup of ADR-0026 only walks
     `data/files/`, so no user delete reaches those bytes and "delete all" removes them only if
     it clears more than `data/files/` and the database. This is a known gap to the promise "delete does what it says". The device check of §5 records
     where such a file lands; follow-up (§6 point 3): check whether "delete all" clears the
     whole app data folder, which would close the gap for that path.

2. Write all bytes: loop until every byte is written, continue after a short write, retry on
   `EINTR`; every other error throws. Zero bytes are allowed and leave an empty file.
3. `fstat` the descriptor: anything but a regular file whose `st_size` equals the number of
   bytes throws.
4. `close`; an error of `close` throws.

No `fsync` here: `syncToStorage` opens the same file by path with `O_NOFOLLOW`, checks its type
and size on that descriptor and `fsync`s it, its folders and, on iOS, issues `F_FULLFSYNC`
(ADR-0035 §2). `fsync` flushes a file's data whatever descriptor wrote it [linux-fsync]
[apple-fsync], so a second `fsync` in the write would only cost time.

On failure after step 1 the partial file stays; the native code never deletes it. Inside
`data/files/` it is an orphan for the orphan cleanup (ADR-0026); outside it (the swap of step 1)
the cleanup does not find it, with the residual risk named there. A retry writes to a new path
with a new ID (ADR-0035 §1, "A failed path is never used again").

| Step  | iOS (Swift)                      | Android (Kotlin)                                                       |
| ----- | -------------------------------- | ---------------------------------------------------------------------- |
| mkdir | `mkdir(2)`                       | `Os.mkdir(path, mode)`                                                 |
| open  | `open(2)` with the flags above   | `Os.open(path, flags, mode)`, flags from `OsConstants`, no `O_CLOEXEC` |
| write | `write(2)` in a loop             | `Os.write(fd, bytes, offset, count)` in a loop                         |
| check | `fstat(2)`, `S_IFREG`, `st_size` | `Os.fstat(fd)`, `OsConstants.S_ISREG`, `st_size`                       |
| close | `close(2)`                       | `Os.close(fd)`                                                         |

`Os.mkdir`, `Os.open`, `Os.write`, `Os.fstat`, `Os.close` and the constants `O_WRONLY`,
`O_CREAT`, `O_EXCL`, `O_NOFOLLOW`, `S_IRUSR`, `S_IWUSR`, `S_IRWXU` exist since API 21
[android-os] [android-osconstants]; `minSdkVersion` is 26. As in ADR-0035 §2, the Android code
never reads `OsConstants.O_CLOEXEC` (API 27) and uses no `FileOutputStream`, `FileChannel` or
`java.io.File`. Swift uses no `FileManager` and no `Data.write(to:)`.

The new file gets the container's default iOS data protection class, as a file written by
`Data.write(to:)` without options did; nothing about protection changes.

### 3. Error contract

As ADR-0015 §3 and ADR-0035 §2: every error throws, `EEXIST` included; native code throws only
`ERR_FILE_STAT` with a fixed message and the errno name (iOS) or `errnoName` of the
`ErrnoException`, else the exception class name (Android) as diagnostic; no path, no `cause`, no
native `message`. `index.ts` turns every rejection into `FileStatFailedError` with the operation
name. The file service keeps mapping a failed write to `write-failed` and checks for an existing
entry with `lstat` first, as PR #152 does (`file-exists`).

### 4. Privacy manifest

`fstat` is already declared under the reason `C617.1` (ADR-0015 §5, ADR-0035 §2). `open`,
`write`, `mkdir` and `close` are no required-reason APIs. No new entry; the module PR checks the
privacy report of the EAS build again.

### 5. Tests

- **Jest, `index.ts` with a mocked native module:** valid paths and a `Uint8Array` pass through
  unchanged; a bad path (relative, NUL, trailing `/`, empty, `.` or `..` segment) and non-`Uint8Array`
  bytes are refused before any native call, `writeNewFile` as a rejected promise; a native
  rejection whose message or stack holds a path becomes the fixed error with no `cause`; a result
  other than `undefined` is refused.
- **Live `StoredFileWrites` adapter, with a mocked module:** a load failure becomes the port's
  load failure; errors hold no path and no platform text. Every file with logic reaches 80 % line
  and branch coverage.
- **Device checks** through the module's development self-test, on iOS and on Android (an API 26
  emulator and a current release): `writeNewFile` writes a file whose bytes read back equal;
  it rejects and leaves the target unchanged when a file, a folder, a link to a file, a link to a
  folder or a dangling link is at `path` (for the links: the link's target is unchanged and no
  file appears there); `createDirectory` creates one folder and rejects on any existing entry, a
  link included; no native error holds a path; the time of writing a 3 MB file is recorded.
- **Device check of a link in a parent folder**, through the file service on a device: with a
  folder under `data/files/` replaced by a link to a folder outside it (for example
  `data/files/photo` as a link), a photo save fails with `files-folder-unsafe`, no row is
  created, and no file appears at the link's target. If the order of a test cannot stop a file
  appearing there (a swap after the folder check), the check records where the orphan lands, that
  the file service left it in place, and whether the user's delete and "delete all" leave it, so
  the residual risk of §2 step 1 is documented.
- The tests of the file service (PR #152) on fakes stay as they are: the port and its contract
  do not change.

### 6. Follow-up work

1. #154 is split: the `syncToStorage` part (#156: native function, `index.ts`, live `FileSync`
   adapter, self-test, README) is unchanged by this ADR and goes ahead on its own; the write part
   (#157: `createDirectory`, `writeNewFile`, live `StoredFileWrites` adapter) starts after this
   ADR is merged. Both may share one development build and one device check run.
2. The save path is released to users only after both parts and their device checks
   (ADR-0035 §4 and §5 point 2, unchanged).
3. Check whether "delete all" (ADR-0026) clears the whole app data folder, `data/` and what lies
   beside it, or only `data/files/` and the database; if only the latter, an issue decides how
   photo bytes outside `data/files/` (§2 step 1) are removed without deleting through a link.

## Alternatives

- **The live adapter over expo-file-system 58** – check-then-create on iOS and a write by path
  that follows a link on both platforms; it breaks the port's contract. Rejected.
- **One native call that writes and syncs** (`O_CREAT | O_EXCL | O_NOFOLLOW`, write, `fsync` of
  file and folders, `F_FULLFSYNC`, as ADR-0035's alternative described) – one descriptor from
  create to sync, but it merges two ports the file service of PR #152 keeps apart, changes the
  order and fakes already tested, and leaves `syncToStorage` without a caller although ADR-0035 §3
  keeps it for backup and restore later. The re-open by path costs one `open` and one `fstat`, and
  its `O_NOFOLLOW` plus type and size check on the synced descriptor catch a swap between the two
  calls. Rejected.
- **`fsync` in the write as well** – the file's data would be flushed twice per save for no gain;
  durability is decided in one place, `syncToStorage`. Rejected.
- **Write to a temporary name, then rename into place** – a `rename` replaces a link at the
  target instead of failing, so exclusivity would need `renameatx_np(RENAME_EXCL)` on iOS and
  `renameat2(RENAME_NOREPLACE)` on Android, which `android.system.Os` does not offer. More code for
  nothing the exclusive `open` does not already give. Rejected.
- **A third-party file library** – a new runtime dependency with an offline and license audit for
  a few system calls. Rejected.
- **Keep expo-file-system and accept the gap** – the app container is private, but the promise
  "never writes through a link" would be false, and the safe way costs one small native function.
  Rejected.

## Consequences

- **Stored data, formats, API:** none change. Same path rule, same file name, same bytes; no
  migration, no backup or `change_log` change, no `home-core` change. No app version that writes
  photos has shipped.
- **Data integrity:** a stored file is now created by an exclusive `open` that never follows a
  link in its last component, and its parent folders from `data/files/` down are checked by the
  file service before and after the write. So whenever a row is created, the photo's bytes are at
  the path that row names, inside `realpath(data/files)`. A failed write leaves at most a partial
  orphan, never a row (ADR-0035 §1 unchanged); only a parent folder swapped for a link between
  check and write can leave that orphan outside `data/files/`, where the ADR-0026 cleanup and the
  user's delete do not reach it (§2 step 1, §6 point 3). `data/` and the folders above it are not
  checked (§2 step 1).
- **Module:** additive; `lstat`, `realpath`, `list`, `unlink`, `mtimeMs` and `syncToStorage` keep
  their shape and behaviour. The module now writes, so it is no longer only a file-facts module;
  its name stays, as renaming it would touch every adapter for no gain.
- **Harder:** a native write path that CI does not run, checked only on devices; a new
  development build and iOS EAS build (ADR-0015 §5). The 3 MB of a photo cross the bridge once.
- **Re-examine** when expo-file-system offers an exclusive create that never follows a link and
  a write on the same handle; then the adapter can move back by a new ADR.

## Hard limits

- **Cost:** none – system calls in the app's own module, no service, no new dependency.
- **User data:** stays on the device in the app container; no network, no telemetry. No error,
  log or result holds a path.
- **Security:** closes a write-through-a-link gap; mode `0600` / `0700`, no change to iOS data
  protection; the `security-reviewer` reviews this ADR and the module PR.

## Sources

[linux-fsync]: https://man7.org/linux/man-pages/man2/fsync.2.html
[apple-fsync]: https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/fsync.2.html
[android-os]: https://developer.android.com/reference/android/system/Os
[android-osconstants]: https://developer.android.com/reference/android/system/OsConstants
