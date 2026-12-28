# ADR-0015: Local native module for file facts in Wallory

- **Status:** Accepted
- **Date:** 2026-11-27
- **Scope:** wallory
- **Decided by:** architect (agent), 2026-11-27, after review by pr-reviewer, security-reviewer
- **Related:** #152 (adapter `BackupSnapshotFiles`, founder decision of 2026-11-27 in its
  comments); #58 (round 5); security review of PR #142; nordbriselabs/heimro#59 (device
  checks); #158 (leftover cleanup); ADR-0002; ADR-0011; ADR-0012 B1–B9; ADR-0013 §2

## Context

home-core's `BackupSnapshotFiles` (ADR-0012 B2, B4; port contract in
`packages/home-core/src/backup/working-copy.ts`) asks the app for file facts that decide what goes
into a backup, the user's only copy of their data outside the device:

- `exists` is true for any entry, a dangling symbolic link included, without following it.
- `storedFileSize` gives a size only for a regular file and follows no link **below
  `data/files/`**: not in the last component, not in a folder on the way below `data/files/`. The
  folders above `data/files/` may be links and are never refused for it: on iOS `/var` is a link to
  `/private/var`, on Android `/data/user/0` is often an alias of `/data/data`. The canonical path of
  a file stays inside the canonical path of `data/files/`.
- Every I/O error other than "nothing there" throws, so the backup ends with `snapshot-failed`
  `error` and its ways out. A present file is never listed as missing (founder decision F2 (a),
  #152 AC 4).

The pinned `expo-file-system` 58.0.14 cannot give these facts (implementer's finding on #152,
checked in its JS types and native code):

- `Paths.info`, `File.exists`, `File.size`, `File.info` and `Directory.exists` follow links. iOS
  uses `FileManager.fileExists(atPath:isDirectory:)`, Android `java.io.File.exists()`, `isFile()`
  and `length()`. There is no `lstat` and no `realpath`.
- `PathInfo.exists` is false "if the path does not exist or if there is no read permission", and
  `java.io.File` turns `EIO` into false as well: an unreadable file looks missing.

On 2026-11-27 the founder chose option (a) on #152: a small local Expo module in
`apps/wallory/modules/` with `lstat` without following links and `realpath`, every other error
throws. This ADR fixes its shape.

## Decision

We add the local Expo module **`stored-file-stat`** in `apps/wallory/modules/stored-file-stat/`
(native name `StoredFileStat`), written with the Expo Modules API in Swift and Kotlin. It has two
**synchronous** functions over plain absolute paths, and every error except "no entry" throws.

### 1. API

The interface lives in app code outside the module, in `apps/wallory/services/files/file-stat.ts`;
the module implements it.

```ts
export type EntryStat =
  | { readonly type: 'file'; readonly size: number } // bytes, as lstat reports them
  | { readonly type: 'directory' | 'symlink' | 'other' };
export interface FileStat {
  /** The entry at `path` itself, never following a link. null only if there is no entry. */
  lstat(path: string): EntryStat | null;
  /** The canonical absolute path, every link resolved. Throws on every error, ENOENT included. */
  realpath(path: string): string;
}
```

- `path` is a plain absolute path, not a `file://` URI. The app converts with
  `services/database/paths.ts`. The module's `index.ts` refuses, before any native call, a path
  that is not absolute, contains a NUL character, ends with `/` (except `/` itself), or has an
  empty, `.` or `..` segment (`a//b`, `a/./b`, `a/../b`). Its error message is fixed and never
  holds the path. A NUL would cut the C string short; a trailing `/` makes POSIX `lstat` follow a
  link in the last component, while Android's `Path` drops it, so the platforms would disagree;
  `..` after a link resolves against the link's target.
- **Synchronous** (`Function`, not `AsyncFunction`, in the Expo Modules API): the ports of
  `BackupSnapshotFiles` and `SnapshotFiles` are synchronous, as home-core is typed against the
  synchronous driver (ADR-0011). One call is a single system call of microseconds. The adapter
  makes a few calls per referenced file (one `lstat` per folder below `data/files/` and one for the
  file), all on the JS thread, so a few thousand photos block it for a noticeable moment. The
  backup screen shows a natively animated progress indicator and starts the synchronous step only
  after the indicator has rendered (one frame yielded), so the app does not look frozen; a state
  update right before a synchronous step would not be drawn until the JS thread is free. Folders
  already `lstat`ed as `directory` in one B4 run may be reused for the next file, since B1's data
  lock keeps them unchanged (a hint for #152, not a rule). If a later caller needs async calls,
  `AsyncFunction` variants can be added beside these without changing them.
- `size` is passed as a JS number. home-core rejects a size that is no safe integer ≥ 0
  (`InvalidPortResultError` in `packages/home-core/src/backup/working-copy.ts`; ADR-0013 §2 maps
  it to its outcome), so the module does not check it again.

### 2. Native calls

| Function   | iOS (Swift)                                             | Android (Kotlin, API 26+, `minSdkVersion` 26 already)                                    |
| ---------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `lstat`    | `lstat(2)`; type from `st_mode`, size from `st_size`    | `Files.readAttributes(path, BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)` |
| `realpath` | `realpath(3)` with a `NULL` buffer, freed after copying | `Path.toRealPath()` (follows links, the default)                                         |

- Neither uses `FileManager`, `java.io.File` or anything else that turns an error into a boolean.
- Swift passes the path as UTF-8 through Swift's `path.withCString` (a NUL is already refused in
  `index.ts`). As a second layer of defence, Swift and Kotlin also refuse a path containing NUL and
  throw `ERR_FILE_STAT`, since `withCString` would cut the path at the NUL. Swift does not use `NSString.fileSystemRepresentation` or
  `FileManager.fileSystemRepresentation(withPath:)`: they raise an Objective-C `NSException` on a
  path they cannot represent, which Swift cannot catch, so the app would crash. Swift reads `errno`
  immediately after the failing call, before any other call can overwrite it, and frees the
  `realpath` buffer with `defer { free(buffer) }` on every path out.

### 3. Error contract

- **"No entry" is only `ENOENT`** on iOS and only `NoSuchFileException` on Android (the JDK maps
  exactly `ENOENT` to it). Only `lstat` returns null for it.
- **Everything else throws**: `EACCES`, `EPERM`, `EIO`, `ELOOP`, `ENAMETOOLONG`, `ENOTDIR`, any
  other errno, `AccessDeniedException`, `FileSystemException`, `SecurityException`, any other
  exception, and every error of `realpath`. `ENOTDIR` throws too: the adapter stops its walk at the
  first ancestor that is not a `directory` (below), so it never `lstat`s a path under a file and
  `ENOTDIR` only appears in a race; throwing is the side that never lists a present file as
  missing.
- **When the adapter may call `realpath`:** only on an entry that `lstat` has just reported as
  `directory` or `file`. Whether an entry is missing is decided by `lstat` alone, never by
  `realpath`, so a missing `data/files/` or a missing file is `null`/missing, not an error. An
  `ENOENT` from `realpath` after that is a race and throws.
- **The root `data/files/`:** the adapter `lstat`s it first. `null` makes every referenced file
  missing (no file can exist under it). `directory` is the only other accepted type: then the
  adapter takes its `realpath` as the canonical root. Any other type – `file`, `symlink` or
  `other` – throws, so no file is listed as missing because of a broken root. If `data/` itself
  is a file, `lstat(data/files)` gives `ENOTDIR` and the backup ends with `snapshot-failed` (the
  safe side; it can only happen through a bug).
- **When `null` means missing:** the adapter walks top-down from `data/files/` and `lstat`s each
  folder below it, then the file. The walk stops at the first ancestor below `data/files/` that is
  not a `directory`: `null`, `file`, `symlink` or `other` makes the file missing, and the file
  itself is not `lstat`ed (a link is not followed; nothing can lie under a file or a missing
  folder, so no regular file reachable without links below `data/files/` is listed as missing). A
  `null` for the file itself counts as missing
  only after every ancestor was `lstat`ed as `directory`. The containment check compares against
  `canonicalRoot + '/'`, never a bare prefix, so `data/files-old/` is not inside `data/files/`.
- **No path in any error.** JDK `NoSuchFileException` and `AccessDeniedException` carry the path
  as their message, Expo's `CodedException(message, cause)` falls back to the cause's message, an
  uncaught Kotlin exception becomes an `UnexpectedException` with the JDK message, and a Swift
  error that is not a coded exception is wrapped with its description. So the native code of each
  function catches every `Throwable` (Kotlin) and every `Error` (Swift) around its whole body and
  throws only a coded exception with code `ERR_FILE_STAT`, a fixed message and, as diagnostic, the
  errno name (iOS) or `javaClass.simpleName` (Android). It never passes the original as `cause`,
  never uses its `message` or `localizedDescription`, and never logs the path. `index.ts` catches
  every native error and throws its own fixed error, with no `cause` and no native `message` or
  `stack`.
- `ERR_FILE_STAT` never reaches the UI. The adapter lets it end the backup; the user sees the
  message of `snapshot-failed` with its ways out (ADR-0013). The rule that errors name the port,
  never the value, follows the doc comment of `InvalidPortResultError`
  (`packages/home-core/src/backup/working-copy.ts`).
- **Check, then read.** B4 decides with `lstat`, B6 reads the file later. That gap is acceptable:
  `data/files/` lies in the app sandbox, where no other app writes, and B1's app-wide data lock
  keeps capture, housekeeping and purge out of it until B9. An unreadable file (mode `000`) is
  listed by `lstat` with its size, as `lstat` needs only search permission on its folder; reading
  it in B6 fails and ends the backup with `snapshot-failed` `error`. B6 should also compare the size
  it reads with B4's `lstat` size and end with `snapshot-failed` `error` on a difference; it costs
  almost nothing and catches a change between B4 and B6. #152 implements it.

### 4. Where it sits

- `apps/wallory/modules/stored-file-stat/`: `expo-module.config.json`, `index.ts` (the
  `requireNativeModule('StoredFileStat')` wrapper implementing `FileStat`), `ios/` (module,
  podspec, `PrivacyInfo.xcprivacy`) and `android/` (`build.gradle`, module).
- `index.ts` imports `requireNativeModule` from `expo`, a direct dependency of Wallory. With pnpm's
  strict layout the app cannot import `expo-modules-core`, which is no direct dependency.
- The module is app code (rule "code stays in the app first"), not a workspace package. It is no
  new dependency: no `package.json` entry, no lockfile change. The podspec depends only on
  `ExpoModulesCore`, `build.gradle` only on `expo-modules-core`.
- The backup adapter of #152 depends on the `FileStat` interface of `services/files/file-stat.ts`,
  injected by the app's wiring, not on the native module, so adapter tests never load the native
  wrapper. Only the wiring imports `modules/stored-file-stat`, and only on the backup path: the
  module is loaded when a backup starts, not at app start. A load failure ends that backup with
  `snapshot-failed` `error`; app start never depends on the module.

### 5. Build (ADR-0002)

- Expo autolinking finds local modules in `<app root>/modules` by default (`nativeModulesDir`,
  `expo-modules-autolinking` 58.1.0, `build/commands/autolinkingOptions.js`). Prebuild on EAS
  generates `ios/` and `android/` with the module linked; nothing native is checked in beyond the
  module's own sources. No config plugin: the module needs no permission and no `Info.plist` or
  manifest entry.
- This fits ADR-0002. It rejected a fully native app (two codebases, no Mac); it allows native
  modules that are Expo-compatible. This is one Expo module of two functions in an Expo app.
- iOS: `lstat` is a "required reason" API (file timestamp category). The module ships its own
  `PrivacyInfo.xcprivacy` in a pod resource bundle, as `expo-file-system` does, with
  `NSPrivacyAccessedAPICategoryFileTimestamp` and reason `C617.1` (metadata of files inside the
  app container), `NSPrivacyTracking` false and an empty `NSPrivacyCollectedDataTypes`. Because a
  statically linked pod's manifest is not always merged, the same entry also goes into `app.json`
  `expo.ios.privacyManifests`, and the module PR checks the privacy report of the EAS build.
- Expo Go cannot load it; Wallory already runs on development builds (`expo-dev-client`). Native
  code changes the binary: a new development build is needed, and an over-the-air update could not
  ship it (Wallory uses no EAS Update today; if it does later, `runtimeVersion` must cover this).

### 6. Tests

- **Jest with fakes** (CI): the #152 adapter is tested against an in-memory fake `FileStat` in
  `apps/wallory/test-support/` that models files, folders and links (dangling, looping) with POSIX
  resolution (`ENOTDIR` for a path under a file, `ELOOP` for a loop), and throws injected errors.
  It needs no Node types (`apps/wallory/tsconfig.json` has `"types": []`) and works as root, where
  `chmod` would not trigger `EACCES`. Adapter cases:
  - dangling link, linked folder below `data/files/`, link as last component;
  - a link **above** `data/files/` (a linked root, as `/var` → `/private/var`) still yields a size;
  - a missing `data/files/` and a missing file are missing without a `realpath` call;
  - a missing ancestor, a file as ancestor (the database refers to `a` and `a/b.jpg`), and a
    `symlink` or `other` ancestor make the file missing, and the file itself is not `lstat`ed;
  - `data/files/` as `file`, `symlink` or `other` throws;
  - an `ENOENT` from `realpath` after `lstat` reported a `directory` or `file` (a race) throws;
  - a thrown `EACCES` and `EIO` end the backup;
  - `data/files-old/` is not inside `data/files/`.
- **The fake has its own tests**, as it now carries the POSIX semantics the adapter relies on:
  `lstat` follows links in intermediate components but not in the last; `lstat` under a file
  throws `ENOTDIR`; `realpath` of a loop throws `ELOOP`; `realpath` of a dangling link throws
  `ENOENT`. The 80 % coverage rule applies to the fake too.
- The module's `index.ts` is tested with a mocked native module: it passes valid paths through
  unchanged; it rejects a relative path, a NUL, a trailing `/`, and empty, `.` and `..` segments
  before any native call; a mocked native error whose message or stack carries a path is not
  passed through: what `index.ts` rethrows has no `cause` and copies neither the native `message`
  nor its `stack`. The 80 % coverage rule applies to these TypeScript files.
- **Swift and Kotlin** are not run in CI (no Mac, no emulator). They are checked on a device in
  nordbriselabs/heimro#59, on iOS and Android:
  - `lstat` of a regular file, folder, link, dangling link and missing path;
  - `lstat` and `realpath` of an entry in a folder without search (`x`) permission throw
    (`EACCES`, `AccessDeniedException`);
  - `realpath` of a link loop throws (`ELOOP`, `FileSystemException`);
  - a mode-`000` file is reported as `file` with its size and fails later at reading (B6);
  - a trailing-slash path is rejected;
  - `realpath` of the data folder resolves `/var` to `/private/var` on iOS and `/data/user/0` to
    its canonical path on Android;
  - a native error message carries no path.
- **The backup feature is not released to users before these device checks have passed in
  nordbriselabs/heimro#59.** This rule becomes an acceptance criterion there and in the issue that
  releases the backup to users, so it is not missed at release.

### 7. Follow-up work

1. **Module issue and PR** (`apps/wallory/modules/stored-file-stat/` with `index.ts` and its
   tests, `services/files/file-stat.ts`, the privacy manifest and its `app.json` entry), after
   this ADR is merged. Adds the device checks of section 6 to nordbriselabs/heimro#59.
   Recommendation for how to run them without a Mac (both reviewers): a self-check in the development build. The code that
   creates the cases (links, permissions) is compiled into debug builds only (`#if DEBUG`, Android
   `src/debug/`) and never ships in a release; it is started from an `expo-dev-client` dev-menu
   item, not a screen, so it needs no UI texts. It creates its cases only in a scratch folder
   under the cache or tmp directory, never in `data/` or `snapshots/`, and restores permissions
   and deletes the scratch folder in a `finally` block. That question is settled in the module
   issue.
2. **#152** as the adapter `BackupSnapshotFiles` over the injected `FileStat`, following the rules
   of section 3, after (1). #159 and #162 keep waiting for #152.

## Alternatives

- **A third-party library** (such as a fork of react-native-fs) – a dependency with weight, its
  `stat` mostly follows links too, and we would have to audit and track it. Rejected by the
  founder's decision on #152.
- **Stay with expo-file-system 58 and relax #152 AC 2–5** – links would be followed and an I/O
  error would look like a missing file, against F2 (a) and the security review of PR #142.
  Rejected by the founder's decision on #152.
- **Android `android.system.Os.lstat`** – gives the exact errno, but `Os` has no `realpath`, and
  `java.nio.file` maps `ENOENT` alone to `NoSuchFileException`, which is all the contract needs.
  One API family per platform is simpler.
- **Asynchronous functions** – would force async ports into home-core's synchronous backup steps
  for no gain at this call size.

## Consequences

- #152 AC 2–5 and F2 (a) become possible without a new dependency or a paid service.
- The repo now holds native Swift and Kotlin code that CI does not run. It stays two functions;
  anything more needs its own ADR. Each Expo SDK upgrade must rebuild and recheck it on a device.
- Swift compiles only on EAS (no Mac): every fix to it costs an iOS build from the EAS quota
  (ADR-0002, consequences). Keeping the module at two functions keeps that rare.
- The database start adapter (`services/database/expo-database-files.ts`) still follows links in
  `kind` and `exists` (its documented limit). Moving it onto `FileStat` is a separate issue.
- expo-file-system's delete follows symbolic links on Android (found in PR #172): a link from
  `data.discard/` into `data/` would delete live data. The leftover cleanup (#158) can use
  `FileStat.lstat` to refuse deleting through links, as a follow-up outside this ADR.
- Re-examine if Expo ships a non-following `lstat` and `realpath` in `expo-file-system`: then the
  module can go, by a new ADR.
