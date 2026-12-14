# ADR-0039: Exclude the backup folders from the iOS device backup

- **Status:** Accepted
- **Date:** 2026-12-14
- **Scope:** heimro (iOS: `backups/`, `backup-work/`, `restore-staging/`, `snapshots/`; the
  backup service, R2 and R9 of a restore, the start cleanup run)
- **Decided by:** architect (agent), 2026-12-14, after review by pr-reviewer, security-reviewer
- **Founder gate:** no
- **Amends:** [ADR-0012](0012-backup-format-and-restore.md) §4 R2 and R9 and its "Follow-up work
  outside M1" item "iOS: exclude …" (as narrowed by
  [ADR-0034](0034-safe-mode-backup-keeps-the-last-normal-mode-backup.md) §6 point 10);
  [ADR-0025](0025-lazy-file-stat-in-the-start-cleanup.md) §1 (a third step of the start cleanup
  run; where ADR-0025 says the run never touches `data/`, step 3 now reads and may clear one
  metadata attribute of the `data/` entry itself – never its content or entries, see §3) and §2 (a
  second module loaded lazily inside it). Marking them "amended by ADR-0039" is a founder edit.
- **Related:** #106; [ADR-0010](0010-app-identifier-and-device-backup.md) (iOS keeps the normal
  device backup for `data/`); [ADR-0015](0015-local-native-module-for-file-facts.md) §1, §3, §4,
  §5 (the model of a local Expo module); ADR-0034 §5 (the exclusion blocks the first build that
  reaches users); [ADR-0038](0038-review-tiers-and-leaner-adrs.md) §3; #5 (privacy: purged
  entries in copies); #2 (the restore service that wires R0–R12)

## Context

On iOS the system backup (iCloud Backup, and a local backup through Finder) copies the app's
`Documents/` and `Library/` folders, except `Library/Caches/` and `tmp/`. Wallory keeps everything
in `Documents/` (ADR-0011 point 8, ADR-0012 §6). Without further action, the device backup
therefore holds:

- `data/` (`home.db`, `files/`) and the `data.*` folders of a restore – wanted: ADR-0010 keeps the
  device backup for the live data, the only backup many users have;
- `backups/manual/<ms>/*.zip` (one or two full manual backups, ADR-0034) and
  `backups/safety/safety.zip` / `pending.zip` – full copies of user data, including rows and files
  the user has purged since (#5);
- `snapshots/pre-migration-*.db` – copies of the database before migrations, also with purged
  rows;
- `backup-work/` and `restore-staging/` – transient working copies of a backup or restore.

ADR-0012 listed the exclusion of the last four folders as follow-up work; ADR-0034 §5 made the
exclusion of `backups/` a condition for the first build that reaches users. `expo-file-system` 58
offers no way to set `NSURLIsExcludedFromBackupKey`, so it needs native code.

Two facts shape the design:

- **The attribute belongs to the entry and moves with it.** It is stored with the file system
  entry; a rename keeps it. Apple's documentation: setting it on a directory excludes that
  directory with its contents ("move those files into a directory and update the directory's
  resource value"), and "some common file operations cause this property to reset", so it is set
  again whenever the entry is created anew. It is "guidance to the system", "not a mechanism to
  guarantee those items never appear in a backup or on a restored device".
- **R11 renames `restore-staging/` to `data/`** (ADR-0012 §4). An attribute set on
  `restore-staging/` would arrive on `data/` and take the live data out of the device backup,
  against ADR-0010 – on a new iPhone a user without a ZIP backup would lose everything.

## Decision

We add a small local Expo module **`backup-exclusion`** (iOS only) and set the attribute on the
four folders – never on `data/`, a `data.*` folder, the document directory, a file or a sub-folder.
`restore-staging/` loses the attribute again before the restore's commit point, so it never
reaches `data/`.

### 1. The module

- `apps/heimro/modules/backup-exclusion/`: `expo-module.config.json` with `"platforms": ["apple"]`
  and module `BackupExclusionModule`; `ios/BackupExclusion.podspec` (depends only on
  `ExpoModulesCore`, like `StoredFileStat.podspec`); `ios/BackupExclusionModule.swift`;
  `index.ts`. No `android/` folder, no `package.json`, no lockfile change, no config plugin, no
  entry in `app.json`, `app.config.*`, `eas.json` or `Info.plist`. Expo autolinking finds it in
  `apps/heimro/modules/` as it finds `stored-file-stat` (ADR-0015 §5). So it is no new dependency
  (ADR-0015 §4).
- Native name `BackupExclusion`, two **synchronous** functions (`Function`, one system call each;
  the backup ports are synchronous, ADR-0015 §1):
  - `setExcludedFromBackup(path: string, excluded: boolean): void` – builds a fresh
    `URL(fileURLWithPath: path, isDirectory: true)`, sets `URLResourceValues.isExcludedFromBackup`
    and calls `setResourceValues`.
  - `isExcludedFromBackup(path: string): boolean` – reads `.isExcludedFromBackupKey` through
    `resourceValues(forKeys:)` on a fresh `URL` (a `URL` caches resource values, so the read-back
    never reuses the setter's instance). A `nil` value throws.
- It uses no "required reason" API (no `stat`/`lstat`, no timestamp key), so it needs no
  `PrivacyInfo.xcprivacy`. It contains no network code.
- `stored-file-stat`: its native part and its two functions stay unchanged (ADR-0015 §1 and its
  "anything more needs its own ADR"). Two TypeScript changes only: its `index.ts` exports its path
  checker `isAcceptedPath`, which `backup-exclusion` reuses (§2), and its self-test menu takes
  extra dev-menu items to register in the same call (§4).

### 2. Error contract

- As ADR-0015 §3: every Swift error is caught around the whole body of each function and replaced
  by a coded exception with code `ERR_BACKUP_EXCLUSION`, a fixed message and a diagnostic of the
  form `[diagnostic: <identifier>]` – `Cocoa<code>` for `NSCocoaErrorDomain`, `Posix<code>` for
  `NSPOSIXErrorDomain`, `Unknown` otherwise and for a `nil` read. Never the original as `cause`,
  never its `localizedDescription`, never a path. Swift refuses a path holding NUL.
- `index.ts` refuses, before any native call, a path that breaks ADR-0015 §1's rule (absolute, no
  NUL, no trailing `/`, no empty, `.` or `..` segment), checks that a read returns a boolean, and
  rethrows every native error as its own error with a fixed message, no `cause` and no native
  `message` or `stack`, keeping only the identifier.
- The module loads only on its first call (`loadBackupExclusion`, `requireNativeModule`); importing
  `index.ts` loads nothing. On Android the app's wiring never loads it and uses a no-op.

### 3. Where it is set, and when

An app-side port `BackupExclusion` (`apps/heimro/services/files/backup-exclusion.ts`) is injected
into the services, so their tests use a fake. A helper sets the attribute only on an entry that
`FileStat.lstat` reports as `directory` (never through a link) and only on the four names directly
in the document directory; any other path is refused before the port is called. Between the
`lstat` and `setResourceValues` the entry could in theory be replaced (by a link, say); this
window is accepted: only the app writes in its sandbox, and nothing in it creates links or swaps
these folders while the helper runs.

The attribute is set to `true`:

- on `backups/` at every start (step 3 below), and on the backup path (manual backup and R8)
  after `ensureFolders`, before `<ms>/` or `pending.zip` is created;
- on `backup-work/` directly after each `createDirectory` of it (B2, and the rerun after
  `snapshot-damaged`), before the copy is written;
- on `restore-staging/` in R2, directly after `createDirectory` returned for it, before the first
  entry is written;
- on `snapshots/` at every start (step 3 below).

- **Failures never block** the start, a backup, R2 or a migration copy: the helper catches, reports
  `name`, `code` and `step` only (never a path, ADR-0012 §11), and the flow goes on. A folder that
  stays included is the state of today's builds, not a loss of data.
- **R9, amended:** before the marker `restore.json` is written, the restore decides on the
  attribute as it reads now, not on what R2 reported:
  1. Set `isExcludedFromBackup` on `restore-staging/` to `false`. If this throws because the
     module could not be loaded in this run, the step is skipped and the restore goes on: then R2
     could not have set the attribute either. Any other error of the set is reported (`name`,
     `code`, `step` only) and the restore goes on to the read-back.
  2. Read the attribute back (fresh `URL`). It reads `false`: the restore goes on to write the
     marker – also when the set in step 1 threw. It reads `true`, or the read itself throws: the
     restore ends as a failure before R9.

  So a set that keeps failing does not make restore impossible as long as the folder is in fact
  included – the usual case when R2's set failed too. The restore ends only when the folder is
  known to be excluded or its state cannot be read. That failure is the existing one of a failed
  marker write (ADR-0012 §4 R9, before the commit point): every check connection settled,
  `restore-staging/`, `pending.zip` and the picked file's copy deleted, `data/` untouched, and the
  user sees the message the restore service shows for that failure (the restore did not happen,
  the data is unchanged). No new error code and no new UI text: for #2, the port's
  `stagingInclusionFailed` (reasons `still-excluded`, `error`) is internal and maps to that
  failure; it is never stored, exported or shown. R2 and R9 must use **one `BackupExclusion`
  instance** per restore, whose loader keeps the result of its first load: with a fresh instance,
  a load that worked in R2 but fails in R9 would read as "not loaded, skip" and let an excluded
  `restore-staging/` become `data/`. So between R9 and R11 `restore-staging/` is part of the device
  backup, and the data that R11 makes `data/` carries no exclusion.

- **Start cleanup run, step 3 (amends ADR-0025 §1):** after steps 1, 1a and 2, on every start that
  the guard does not skip, whatever the start's state: set `backups/` and `snapshots/` if each is a
  `directory`; and, as a second layer behind R9, read `data/` (if a `directory`) and set it to
  `false` if it reads `true`, reporting that it did. Step 3 never sets `true` on `data/`. A failure
  of step 3 changes no outcome of the run, and a failure of an earlier step does not skip it. The
  module is loaded lazily inside the run, under the run's crash guard (amends ADR-0025 §2).
- **Step 3 and `data/`:** ADR-0025 says the start cleanup run never touches `data/`. Step 3 touches
  only the resource value `isExcludedFromBackup` of the `data/` directory entry itself – metadata
  of that one entry. It never opens, lists, creates, renames or deletes `data/` or anything in it,
  and never reads or writes `home.db` or `files/`. The run keeps holding the data lock with
  `blocksWrites: false`, so the database may write meanwhile. That is safe: the attribute is not
  part of any file SQLite or the file store reads or writes, a write inside `data/` neither reads
  nor resets it, and step 3 only ever moves it to `false`, the state ADR-0010 wants for `data/`.
  The worst outcome of a failed or interrupted clear is the attribute left as it was.
- Nothing is set on `data/`, `data.previous/`, `data.discard/`, `data.failed/`, `data.damaged-*`,
  the document directory, `<cache>/…`, or any file. A file that moves out of an excluded folder
  (none does today) carries no attribute of its own.

### 4. Checking it

Swift is not run in CI. A dev-menu item in development builds (in the same
`registerDevMenuItems` call as the `stored-file-stat` self-test, which replaces earlier items)
logs to Metro, for `backups/`, `backup-work/`, `restore-staging/`, `snapshots/` and `data/`:
`missing`, `not-a-folder` (the entry exists but `lstat` does not report a `directory`),
`excluded`, `included` or `error` (the `lstat` or the read threw; the error itself is not logged,
as it may carry a path). The M9 acceptance checklist gets the device check: the four
folders excluded, `data/` included, also after a backup, a restore and a migration.

## Alternatives

- **Extend `stored-file-stat`** – it would mix a write of metadata into a module of file facts, and
  ADR-0015 keeps it at its functions ("anything more needs its own ADR"); every change rebuilds a
  module the backup and restore paths depend on. Rejected.
- **Leave `restore-staging/` included** – avoids the rename problem without the R9 step, but keeps
  a transient full copy (a restore that was abandoned stays until the next start's cleanup) in the
  device backup, against ADR-0012's follow-up. The R9 step costs one call. Rejected.
- **Clear the attribute on `data/` after R11 only** – leaves `data/` excluded when the clear fails
  or the app crashes before it, possibly for many backups. Kept only as the second layer of step 3.
- **Set the attribute on the document directory or on `data/`'s parent with exceptions** – iOS has
  no per-child exception; it would exclude `data/`. Rejected.
- **A config plugin or a third-party library** – needs `app.json` or a dependency for one call.
  Rejected.
- **Asynchronous functions** – the backup ports are synchronous; one call is microseconds.
- **Set `snapshots/` in the database start, right after creating it** (as #106 asked: set right
  after each creation, before data is written) – would also cover the first pre-migration copy.
  Not chosen: the database start runs before the first screen, and ADR-0025 §2 keeps every native
  module load out of that path – a native crash or a hanging load there would repeat on every
  start and keep the app from its first screen and from every way out of ADR-0012 §9, while the
  start cleanup run loads it after the first screen under its crash guard. The gap is one copy in
  rare cases (see Consequences).
- **R9 clears only when R2's set succeeded in this run** (the alternative to §3's read-back) –
  also keeps a persistent set failure from blocking restore. Not chosen: it trusts that a set that
  threw left the attribute unchanged and carries state from R2 to R9, while §3 decides on what the
  entry holds right before the commit point, the only thing that reaches `data/`.

## Consequences

- **Compatibility and data integrity:** no database, `change_log`, backup format, file name or
  path changes; no `home-core` API change; no new stored or exported error code. The attribute is
  file system metadata outside the data. An older build ignores it; after a downgrade the folders
  stay excluded, which is harmless. On a device restored from an iOS backup the excluded folders
  are missing – the state of a fresh install, which every path already handles. Start-up recovery
  (ADR-0012 §5) still sees consistent rows: before R9 there is no marker; from R9 on
  `restore-staging/` is included; a missing `pending.zip` skips P2, and a missing `safety.zip`
  makes the leftover cleanup rename `data.discard/` to `data.damaged-<ms>/` instead of deleting it
  (kept, not lost).
- Tests: the wrapper with a mocked native module (path refusal, no path in errors, type of a read,
  Android no-op); the helper (only the four names, only `directory`, never `true` on `data/`,
  `data.damaged-*` or a parent); each call site with a fake that records order (set after create,
  before the first write; failures reported and not blocking); R9's clear (read-back `true` or a
  failed read ends the restore before the marker, nothing of `data/` touched; a set that throws
  with a read-back `false` goes on; a load failure skips it; R2 and R9 share one instance);
  step 3 (sets, skips, heals `data/`, never sets it `true`). 80 % line and branch coverage.
- The repo holds a second piece of Swift that CI does not run; each Expo SDK upgrade rechecks it on
  a device. It needs a new development build, not an over-the-air update.
- A pre-migration copy can reach the device backup only when `snapshots/` did not exist or was
  not yet excluded when the database start wrote it, since step 3 runs after the first screen. Once
  step 3 has set it, the folder keeps the attribute (nothing deletes or recreates it), and every
  later copy inside it is excluded. In practice this is the first update from a build before
  ADR-0039 that also brings a migration, and – rarely – a migration on the first start after an
  iOS device restore, which leaves `snapshots/` missing. Such a copy is in the device backup only
  if iOS backs up before step 3 runs, and the next backup drops it. Accepted.
- No privacy text carries an interim note on iOS copies today; a future privacy text describes the
  exclusion as decided here and adds none.
- #2 implements the R9 step of section 3 when it wires the restore.
- Re-examine if `expo-file-system` offers the attribute: then the module can go, by a new ADR.
