# ADR-0010: App identifier and device backup for Wallory

- **Status:** Accepted
- **Date:** 2026-11-22
- **Scope:** wallory
- **Decided by:** Founder (pending; options chosen in #15)

## Context

Issue #15 sets up EAS builds (ADR-0002). For that, the app config needs an iOS bundle identifier and
an Android package name, and we have to decide what the operating system's own backup may do with
the app's data. Both choices are hard to reverse once the app is released.

**The identifier decides where the data lives.** Wallory keeps all data on the device (ADR-0003): the
SQLite database and the photo and PDF files in app storage. iOS and Android give every identifier
its own sandbox. An app with a different identifier is a different app to the operating system and
the stores: it cannot read the old sandbox, it does not update the old installation, and it gets
its own store listing, reviews and purchases. Changing the identifier after the first release would
leave every user's database and photos behind in an app that no longer receives updates. Their only
way across would be our ZIP backup (spec A-Q-1). The identifier also leaks into other places:

- Expo prebuild registers the iOS bundle identifier as a second URL scheme next to `wallory`
  (checked with `expo prebuild` on SDK 58: `CFBundleURLSchemes` contains `wallory` and the bundle
  identifier).
- On Android it becomes the `applicationId` and the namespace, and it is part of the
  `FileProvider` authority (`${applicationId}.FileSystemFileProvider`) that `expo-file-system` uses
  to share files.
- In-app purchases (spec → "Freemium and Pro") and the EAS signing credentials are bound to it.

**What the system backup does by default.** Expo's default is `android:allowBackup="true"`
(`@expo/config-plugins` 58, `getAllowBackup` returns `true` when `android.allowBackup` is not set;
confirmed in a prebuild). Android Auto Backup then copies the app's files and databases to the
user's Google Drive. As raised in the #28 pre-review and discussed in #15:

- The Auto Backup quota is 25 MB per app. Once the data grows past it, Android stops making new
  backups but keeps the last one.
- After a reinstall or on a new phone, Android can restore that old backup silently: an old
  database, possibly with photo paths whose files are missing or newer than the database. That is
  a half-consistent state the app did not write, and it bypasses our own backup and restore flow
  (safety backup first, checksum, version check; spec → "Edge cases and error handling").
- The user does not see what was restored or when it was taken.

On iOS, the app's Documents and Application Support directories are part of the normal device and
iCloud backup. That backup is a snapshot of the whole device, taken regularly, without a per-app
limit like Android's 25 MB, and restored together with the app. It does not have the stale-copy problem above.

## Decision

1. We use **`de.nordbriselabs.wallory`** as both the iOS bundle identifier and the Android package
   name (reverse DNS of the founder's domain, the same on both platforms; option (a) in #15). It is
   set before the first build that reaches a user and is never changed afterwards.
2. On Android we set **`android.allowBackup: false`** (option (a) in #15). Our own ZIP backup
   (spec A-Q-1) is the only intended restore path.
3. On iOS we **keep the normal device and iCloud backup** and say so in the privacy text.

## Alternatives

Identifier:

- **`com.nordbriselabs.wallory`** – works as well, but `de.` is the reverse DNS of a domain the
  founder controls, so nobody else can claim it.
- **Different identifiers per platform** – no benefit, and two values to keep apart in docs, EAS
  and store setup.
- **A placeholder now, the real one later** – every installed development or test build would hold
  data in the wrong sandbox, and the change would have to happen before release anyway.

Android backup:

- **(b) Keep `allowBackup` and exclude the database and files with backup rules** – needs two XML
  rule files (`fullBackupContent` for Android 11 and lower, `dataExtractionRules` for 12 and
  higher) through a config plugin of our own, and every new storage location must be added to the
  rules. Forgetting one brings back the stale-restore problem. More moving parts for a backup that
  would then hold almost nothing.
- **(c) Keep the default and only update the privacy text** – leaves the silent restore of an old,
  half-consistent database in place. That contradicts data integrity first (`CLAUDE.md`).

iOS backup:

- **Exclude the data from iOS backup** (`NSURLIsExcludedFromBackupKey`) – the iOS backup is a
  consistent device snapshot without a per-app limit, and for many users it is the only backup they
  have. Excluding it would lose data on a new iPhone for users who never made a ZIP backup.

## Consequences

- The identifier is fixed from the first EAS build. Changing it later is a data migration for every
  user (export from the old app, import into the new one) and a new store listing. It needs a new
  ADR.
- Setting it now is safe: Wallory has not been released and no build with another identifier
  exists, so no user data sits in another sandbox. Development builds made before this change used
  Expo Go, which keeps its data in Expo Go's own sandbox.
- On Android, a new phone or a reinstall starts empty unless the user restores a ZIP backup. The
  spec already says so for v1.0 ("New phone or reinstall": data only comes back via backup, with
  reminders) – this ADR makes the Android behaviour match it. The backup reminder (spec) becomes
  more important.
- Android 12 and higher: on devices from some manufacturers, `allowBackup="false"` disables the
  Google Drive backup but not a device-to-device transfer when setting up a new phone
  ([Android 12 behaviour changes → Backup and restore](https://developer.android.com/about/versions/12/behavior-changes-12#backup-restore)).
  Such a transfer copies the current data at that moment, so it does not have the stale-copy
  problem, but it is outside our restore flow. Revisit if it causes problems; the fix would be
  `dataExtractionRules` with a `device-transfer` exclude, through a config plugin.
- The privacy text has to say that on iOS the data is part of the user's device and iCloud backup,
  and that on Android it is not part of the Google backup.
- The app must start correctly with data restored by the iOS backup. That is no extra work: on
  start, the migrations bring any older database up to date (ADR-0003, spec → "Migration fails on
  app start").
- Revisit when cloud sync (v1.1) arrives: the sync then becomes a restore path of its own, and the
  Android decision can be reconsidered together with it.
