# ADR-0044: `expo-sharing` and `expo-document-picker` for the backup screen

- **Status:** Proposed
- **Date:** 2026-12-22
- **Scope:** heimro (backup screen: create and share, import and restore)
- **Decided by:** pending – written by implementer (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no – two free, MIT-licensed runtime dependencies without an account; the network
  code one of them contains is never called (decision 2)
- **Amends** (none of them is edited; marking them "amended by ADR-0044" is a founder edit):
  - [ADR-0012](0012-backup-format-and-restore.md) §4 R9 and §5 (when the picked file's copy is
    deleted) and §6 (`safety.zip` and `pending.zip` are shared as a one-time copy)
  - ADR-0012 §7 (the one-time copy gets its own space check) and §9 (the ways out share a safety
    backup only as that copy; with too little storage for it the app offers "Speicher verwalten"
    only, never deleting a backup, since in a dead end a backup may be the only restorable copy)
  - ADR-0012 "Follow-up work": "Delete all data", when it comes, also removes
    `<cache>/shared-backup/`
  - [ADR-0025](0025-lazy-file-stat-in-the-start-cleanup.md) §1 (new step 1b of the start cleanup run)
  - [ADR-0037](0037-camera-without-google-scanner-modules.md) §1 point 3 and §5 (`buildFromSource`
    holds more than `["expo-camera"]`)
- **Related:** #281, #284 (create and share, adds `expo-sharing`), #289 (import and restore, adds
  `expo-document-picker`); [ADR-0012](0012-backup-format-and-restore.md) §4–§9 and §11 (assumes both
  packages, did not check them), [ADR-0015](0015-local-native-module-for-file-facts.md) (local native
  module), [ADR-0022](0022-consumer-apps-without-servers.md),
  [ADR-0037](0037-camera-without-google-scanner-modules.md) (offline check, `buildFromSource`),
  [ADR-0042](0042-react-native-svg-as-the-photo-editor-drawing-layer.md) (API allowlist test)

## Context

The backup is the user's only copy of their data outside the app. To get it out, the app needs the
system's share dialog; to get it back in, the system's file dialog. ADR-0012 names `expo-sharing` and
`expo-document-picker` for that, but nobody had checked their license, network code and data flows.
`node_modules/expo/bundledNativeModules.json` of the installed `expo@58.1.4` lists
`expo-document-picker ~58.0.5` and `expo-sharing ~58.0.24`.

## Decision

1. **`expo-sharing` 58.0.24 is allowed** for sharing finished ZIP files, under decisions 2, 3, 4
   and 6.
2. **Its receiving side ("share into the app") is forbidden.** It contains HTTP code. The app calls
   only `shareAsync` and `isAvailableAsync`.
3. **Both packages are built from source, on Android and on iOS.** The prebuilt Android libraries
   inside the npm packages could not be opened in this check; the Kotlin and Swift sources were read.
   `buildFromSource` for both platforms makes the checked sources the ones that ship.
4. **`app.json` stays unchanged.** Neither config plugin is listed there.
5. **`expo-document-picker` 58.0.5 is allowed on one condition:** before #289 adds it, its two Gradle
   dependencies `commons-io:commons-io:2.6` and `androidx.annotation:annotation:1.0.0` are checked
   ("Open condition"). Until then it is not added. If the check fails or cannot be done, #289 builds
   a small local Expo module instead ("Fallback").
6. **Only the calls under "Allowed use" are allowed**, enforced by tests ("Guards").

### Allowed use

**Sharing.** One adapter file imports `expo-sharing`.

- `shareAsync(url, options)` gets the `file://` URL of one of these files, and only after its ZIP end
  record was read back intact (ADR-0012 §6):
  - a verified manual backup in its own `backups/manual/<ms>/` folder;
  - a one-time copy of `safety.zip` or `pending.zip` (next point), never these two files themselves;
  - the finished support data ZIP in `<cache>/support/<random name>/`.
- **A shared URI never delivers other data later.** On Android the read access belongs to the URI, and
  `FileProvider` derives the URI from the path. Deleting or replacing the file does not end the access.
  `safety.zip` and `pending.zip` always have the same path, so an app that once received one of them
  could read every later unencrypted safety backup until the device restarts. So a path that was
  shared once is never written again:
  - Manual backups and support data already have a new folder each time.
  - The safety backups are copied to `<cache>/shared-backup/<random 128-bit name>/<name>.zip` first, on
    both platforms. The copy runs under the data lock, after a space check with the reserve of ADR-0012
    §7. It is shared only if its size and SHA-256 equal the source's and its end record is intact.
  - The copy is deleted before the next one is made, when the user leaves the screen and at every start
    (step 1b below), not when `shareAsync` resolves.
  - If there is no space for the copy, the app offers "Speicher verwalten" only, never deleting a
    backup. It never falls back to the fixed path.
- It never gets a database path (`home.db`, `home.db-wal`, `snapshots/`, `backup-work/`), a folder, a
  `*.partial` file, an unverified ZIP, a single photo or invoice, or a URL that is not `file://`. **The
  packages do not enforce this:** on both platforms the module accepts any path in the app's document
  and cache directories, and on iOS even `http` and `https` URLs (facts 7 and 8). So the adapter takes
  only a value that the end-record check creates (a branded type), never a plain string.
- Options on Android: `mimeType: 'application/zip'` and `dialogTitle`. On iOS: `anchor` and
  `dialogTitle` only, never `mimeType` or `UTI`: with one of them the module may put a link to or a
  copy of the unencrypted backup into `<cache>/expo-sharing-tmp/` (fact 9).
- The app does not delete the shared file when `shareAsync` resolves: on Android that says only that
  the chooser closed (ADR-0012 §6).

**Picking.** One adapter file imports `expo-document-picker`.

- `getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, multiple: false })`. No type filter:
  a provider may report a ZIP under another type, and a filter would then hide the user's backup.
  Whether the file is a backup is decided by R1 (ADR-0012), not by its type.
- `name`, `mimeType`, `size` and `lastModified` come from another app and are untrusted: they decide
  nothing and appear in no log or error text. The size is taken from the opened copy, as
  `restore-staging.ts` already requires.
- **The copy in the cache** is `<cache>/DocumentPicker/<uuid>.<extension>`:
  - It is only read. R1–R7 treat it as a crafted file.
  - **Kept for "Erneut versuchen":** a failure that offers this button keeps the copy, because the retry
    uses the same file (ADR-0014 §7.10, ADR-0030 §2). It then stays until a retry succeeds, the restore
    is cancelled, the user leaves the screen or no button leads to it any more: after another way on from
    the result, with a new backup and when the next file dialog opens, even if nothing is picked there
    (changed 2027-01-01, #719; before, it stayed until another file was picked).
  - **Deleted otherwise:** when the restore succeeds, is cancelled, or fails without offering "Erneut
    versuchen", when the user leaves the screen, and at every start (step 1b below). After a restart
    there is no retry with the old copy: ADR-0014 keeps the picked file only for the current screen.
  - A failed copy can leave a partial file whose name the app never learns (fact 4). So every deletion
    empties the folder instead of deleting one known path; before the picker opens and after a new
    pick, everything goes except the copy still in use. The link-safe removal of the other cache
    folders does it: only regular files directly in the folder, decided by `FileStat`, never
    recursive. The extension comes from another app, so the name check covers only the UUID in front
    of it.
  - A result that arrives after the user left the screen is deleted at once.
- Cancelling changes nothing and shows no error. A rejected promise (for example a cloud file without
  a network) shows a German message with a next step.

**Errors of both packages.** Native error texts can contain the URI or path of the file: the picker's
`"Failed to read document details for URI: …"` and `"InputStream for … was null."`, and
`expo-sharing`, which puts the text of any exception into its own. So each adapter maps every
rejection to a fixed code of its own. It passes on neither `message` nor `cause`, not even to
development logs.

### Clean-up at start: step 1b

The start cleanup run of ADR-0025 gets a **step 1b, after step 1a and before step 2**: it empties
`<cache>/shared-backup/` (added by #284) and `<cache>/DocumentPicker/` (added by #289).

- It runs **at every start, with or without a restore marker**, like the clean-up of
  `<cache>/support/`. ADR-0012 §5 deleted the picked copy only at a normal start. Start-up recovery
  works on `restore-staging/`, never on the picked copy, so nothing needs it after a restart.
- **Order and lock:** the run holds the data lock, sharing copies and restores take the same lock, and
  the picker opens only after the promise of `requestStartCleanup()` has settled (it never rejects and
  runs once per runtime), so step 1b never deletes a file that is being copied, picked or read.
- The data lock is not held while the picker is open: that would make a backup wait for the user.
- A failure is reported with a fixed code and skips no other step. If the run is skipped (ADR-0025 §5)
  or cannot use `FileStat`, the files stay until a later run or the next deletion above.

### Build configuration

- `apps/heimro/package.json` → `expo.autolinking` gets `expo-sharing` (#284) and
  `expo-document-picker` (#289) in **both** `android.buildFromSource` and `ios.buildFromSource`. It is
  not a rule file. Both lists are needed: a platform's list replaces a shared one, it is not merged.
- **Today** `package.json` has no `expo` key and `expo-camera` is not installed. ADR-0037 §1 point 3
  and §5 expect the Android list to be exactly `["expo-camera"]`. That was right for one package; now
  the list must contain `expo-camera` once #283 adds it, next to the entries of this ADR. Whichever PR
  comes second adds its entry and removes none.
- **Android:** `SettingsManager.configurePublication` of the installed `expo-modules-autolinking@58.1.0`
  skips the prebuilt library when an entry fully matches the project name;
  `convertPackageToProjectName` leaves both package names as they are.
- **iOS:** the same package can link prebuilt XCFrameworks when `EXPO_USE_PRECOMPILED_MODULES` is on.
  A test that this switch stays off would not do: the installed `expo-build-properties@58.0.12`, which
  `app.json` already lists, requests it by default (`ios.usePrecompiledModules ?? true`). How the
  generated Podfile passes that on was not read.
  `precompiled_modules.rb` checks `buildFromSource` first and then never uses a prebuilt framework for
  that package. The two checked npm packages contain no XCFramework, so today they would be built from
  source anyway; the entry keeps it that way.
- **`npx expo install expo-sharing` would edit `app.json`:** the installed `@expo/cli` adds the config
  plugin of every package that ships one, unless it is on a skip list. `expo-document-picker` is on
  that list, `expo-sharing` is not. `app.json` belongs to the founder. So #284 and #289 write the
  version into `package.json` and run `pnpm install --ignore-scripts`; no `app.json` change is
  committed. **This is an exception to `apps/heimro/CLAUDE.md`**, which allows adding Expo packages only
  with `npx expo install` and a `--check` afterwards; the harness blocks both commands. In their place,
  the version comes from `bundledNativeModules.json`, and guard 3 checks it. The exception covers these
  two packages only. A general rule is the founder's to add.
- `expo-sharing`'s plugin does nothing without `ios.enabled` or `android.enabled`; both would turn on
  the forbidden receiving side.
- Expo's prebuild runs `expo-document-picker`'s plugin by itself (`withDefaultPlugins.js`). It adds
  iCloud entitlements only if `ios.usesIcloudStorage` is set. Heimro does not set it and never does.

### Guards

Jest tests, added by the PR that adds the package:

1. **API allowlist**, on the pattern of `__tests__/config/svg-allowlist.test.ts`: only the one adapter
   file may name the package, and only in a static import of `shareAsync` and `isAvailableAsync`, or
   of `getDocumentAsync`; type-only imports are allowed.
2. **Configuration:** `buildFromSource` matches the package for Android and for iOS, and there is no
   `expo.autolinking.apple` key, which would replace the `ios` one; `app.json` lists neither plugin and
   does not set `ios.usesIcloudStorage`.
3. **Checked version:** the installed version is exactly the one checked here, and it fits the range in
   `bundledNativeModules.json`. An update fails the test until the check under "What was checked" is
   repeated for it and recorded.
4. **Adapter:** the options per platform, and that nothing except a checked ZIP reaches `shareAsync`.
5. **One-time path:** sharing `safety.zip` or `pending.zip` never passes a path under
   `backups/safety/`; sharing twice gives two different paths; a copy that differs from its source, or
   for which there is no space, is not shared.
6. **Errors:** a native rejection whose message and cause contain a URI and a path leaves both adapters
   as the fixed code only.
7. **Clean-up:** step 1b runs with and without a restore marker, and its failure skips no other step;
   the picker does not open before the start cleanup has settled; the copy survives a failure that
   offers "Erneut versuchen" and is gone after each of the other endings.

The PR also compares the integrity hash in `pnpm-lock.yaml` with the one below.

## What was checked (2026-12-22)

Both packages were installed from the npm registry into an empty folder outside the repo with
`npm install … --ignore-scripts --legacy-peer-deps`; nothing in them was run.

| Package                       | Integrity (`sha512-…`)                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------ |
| `expo-document-picker@58.0.5` | `DHv8GhjDwu2BbDWhV2j52iaqwWsA9P7n5nAwreiKRGQSxv0wpF/C0Cqpqj1B72io8E2KXddwxxKPWVPlV/kgtA==` |
| `expo-sharing@58.0.24`        | `Wn4zdt+2l2uoKI7k/BZc3INnWdXjOg2ig4W2Sh6dd7PFpVI/e7dADjX/XpyjcDMqFyfPZKOObpEPsvqvV+41fQ==` |

**Read in full:** `package.json`, `LICENSE`, `expo-module.config.json`, `android/build.gradle`,
`AndroidManifest.xml`, all Kotlin files, all Swift files under `ios/`, the Android XML resource, the
podspecs, `spm.config.json`, the TypeScript sources of the JavaScript API, the Gradle module metadata
and POM of the prebuilt libraries. **In part:** the config plugins (all of the picker's; the entry
files and options of `expo-sharing`'s). From the repo's `node_modules`:
the path permission and file name helpers of `expo-modules-core@58.2.3` and the plugin and
autolinking code named above.

**Searched** in the `.kt`, `.swift`, `.js`, `.ts`, `.gradle`, `.podspec` and `.xml` files of both
packages, config plugins and the share extension template included:

- network: `HttpURLConnection`, `openConnection`, `openStream`, `okhttp`, `URLSession`, `URLRequest`,
  `java.net`, `socket`, `fetch(`, `XMLHttpRequest`, `WebSocket`, `NWConnection`, `CFNetwork`,
  `http://`, `https://`;
- everything else, also in the `.json`, `.module` and `.pom` files: `analytics`, `telemetry`,
  `firebase`, `crashlytics`, `sentry`, `segment.`, `amplitude`, `com.google`, `play-services`, `gms`,
  `loadLibrary`, `Class.forName`, `DexClassLoader`, `dlopen`, `uses-permission`, `eval(`,
  `child_process`, `preinstall`, `postinstall`. **No hit.**

### Result per package

|                         | `expo-document-picker` 58.0.5                                          | `expo-sharing` 58.0.24                                                                           |
| ----------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| License                 | MIT                                                                    | MIT                                                                                              |
| Own network code        | none; URL hits are comments, an XML namespace and the podspec's source | **yes, only on the receiving side** (fact 6)                                                     |
| Analytics, telemetry    | none                                                                   | none                                                                                             |
| Google or Play services | none                                                                   | none                                                                                             |
| npm dependencies        | none (peer: `expo`)                                                    | `@expo/config-plugins`, `@expo/config-types`, `@expo/plist`; only the config plugin imports them |
| Gradle dependencies     | `commons-io:commons-io:2.6`, `androidx.annotation:annotation:1.0.0`    | `com.facebook.react:react-android` (in the app)                                                  |
| Pod dependencies        | `ExpoModulesCore`                                                      | `ExpoModulesCore`                                                                                |
| Android permissions     | none                                                                   | none                                                                                             |
| Android manifest        | a `<queries>` entry for `OPEN_DOCUMENT`                                | a `<queries>` entry for `SEND`; the provider `SharingFileProvider`, `exported="false"` (fact 7)  |
| Needed in `app.json`    | nothing                                                                | nothing                                                                                          |
| Install scripts         | none                                                                   | none                                                                                             |

- **npm:** the three `@expo/*` packages resolve to 58.0.14, 58.0.3 and 0.10.2, the versions already in
  `pnpm-lock.yaml`. So the two packages themselves are the only new npm packages.
- **Prebuilt metadata:** it also lists `kotlin-stdlib-jdk7:2.2.10`, `org.jetbrains:annotations:23.0.0`
  and `pika-api:1.1.0`. The installed `expo-file-system@58.0.18` already brings the same versions.
- **No permission is no network barrier:** the app already has `INTERNET`, so only decision 2 keeps the
  code of fact 6 silent.

### Facts that shape the decision

`expo-document-picker`:

1. **Android** opens the system dialog with `ACTION_OPEN_DOCUMENT`. It never calls
   `takePersistableUriPermission`, so no lasting read permission is stored.
2. **iOS** opens `UIDocumentPickerViewController` with `asCopy: true`; the module then copies the file
   once more into the cache folder.
3. The name of the copy is a new UUID plus the extension of the picked file, so a crafted name cannot
   choose the path.
4. The copy has no space check, and a failed copy is not deleted. On Android it runs in the handler
   for the activity result.

`expo-sharing`:

5. `shareAsync` makes no network call on either platform. It hands the file to the system dialog.
6. `getResolvedSharedPayloadsAsync` (and the hook `useIncomingShare`, which calls it) sends a `GET` to
   a URL that another app shared into this app: `HttpURLConnection` on Android, `URLSession` on iOS.
   Nothing in the package calls it on its own.
   On Android the module keeps an incoming `SEND` intent in memory even without the plugin; unless the
   app calls the receiving API, nothing reads it.
7. On Android, `SharingFileProvider` covers the app's whole files and cache directories and external
   storage. Other apps cannot open it (`exported="false"`) and get read access only to the one URI
   that is shared. The module accepts every path the app itself can read, `home.db` included.
8. On iOS the module's check accepts paths in the app's directories and also `http`, `https`, `ph`
   and `assets-library` URLs.
9. On iOS, if `mimeType` or `UTI` stands for another extension than the file has, the module puts a
   hard link or a copy with the new extension into `<cache>/expo-sharing-tmp/`. It removes it at the
   next share or app start.

### What could not be checked

| Not checked                                                                                             | Why                                                              | Consequence                                                        |
| ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------ |
| Contents of the prebuilt `.aar` and `-sources.jar` files, so whether they match the Kotlin sources read | ZIP archives; the harness allows no tool that unpacks them       | Decision 3: built from source, the prebuilt files are not used     |
| `commons-io:2.6` and `androidx.annotation:1.0.0`: code, POM, license, advisories                        | On Maven repositories; the harness allows no download from there | Decision 5: open condition                                         |
| The rest of `expo-sharing`'s config plugin and its share extension template                             | Searched for the terms above, not read line by line              | Decision 4: the plugin is not used, the template is not in the app |
| Behaviour of the system dialogs (points under "Limits")                                                 | No device in the session                                         | Device checks below                                                |

### Open condition: Gradle dependencies of the picker

- The app already has `commons-io` 1.4 through `expo-file-system`; the picker would raise it to 2.6
  for the whole app, `expo-file-system` included.
- The picker's only use is `FilenameUtils.getExtension(name)`. That is what its source shows; it says
  nothing about the rest of the library.
- **The check**, before `expo-document-picker` enters `package.json`: read the POM and the sources of
  both artifacts, search them for the terms above, record license and published advisories, and confirm
  that `expo-file-system` works with 2.6. From memory, not looked up: CVE-2021-29425 (before 2.7) and
  CVE-2024-47554 (before 2.14) affect 2.6, in functions the picker does not call. The check confirms
  or corrects this.
- The result goes into a new ADR or a dated addition to this one while it is `Proposed`, and the
  `security-reviewer` reviews it. Harness runs cannot download from Maven today, so it needs a
  session that can, as for "Check: CameraX" in ADR-0037.

### Fallback

If the condition is not met when #289 starts, #289 adds a local Expo module `document-picker` in
`apps/heimro/modules/`, after ADR-0015: `ACTION_OPEN_DOCUMENT` on Android,
`UIDocumentPickerViewController` on iOS, a copy into the same cache folder with the same clean-up. It
needs no third-party library and no waiting. The rules under "Allowed use" apply to it unchanged.

**Addition of 2026-12-28 (#502): the fallback is built**, as the open condition is still not met.
`expo-document-picker` is not added. Two details differ from the package:

- The copy is always `<uuid>.bin`. The module does not even ask for the name of the picked file, so
  the extension no longer comes from another app.
- On iOS the module moves the system's copy into the cache folder instead of copying it, and deletes
  it after an error. If the app is killed between the end of the system's copy and the move, that copy
  stays in the app's `tmp/`. Whether one stays behind otherwise is still a device check.

**Addition of 2026-12-28 (#635): limits for what other apps hand over.**

- **Android, own providers:** the module refuses a `content://` URI with `unreadable` before opening
  it if its authority, without a leading `<userId>@`, is Heimro's package name or begins with it and a
  dot. The module would open such a URI with Heimro's own rights, so another app that answers the
  dialog could otherwise make Heimro import a file of its own.
- **Android, endless files:** before every write the module reads the free storage. If the write would
  leave less than the reserve of ADR-0012 §7 (200 MB), it stops with `storage-full` and deletes the
  unfinished copy. The size the provider reports is still not read.
- **iOS, the system's copy in `tmp/`:** it also stays if deleting it fails. **There is no clean-up at
  start yet.** Which folder in `tmp/` the system uses is not proven; the module only checks that the
  copy it was given lies somewhere in `tmp/`. Other parts of the system and of the app use `tmp/` too,
  so nothing there is deleted on a guess. The device check in #59 finds the place; #635 stays open for
  the clean-up. Until then a copy stays until the system empties `tmp/`, at a time it chooses.

## Limits we state openly

- **Cloud providers in the file dialog.** The system dialog can show Google Drive, iCloud Drive and
  others. If the user picks a file there, that provider's app downloads it. Heimro itself opens no
  connection and does not learn where the file came from. Without a network this can fail.
- **Cloud targets in the share dialog.** The user can share the backup to any app, a cloud app
  included. The backup is unencrypted (ADR-0012 §11), so the screen says so before the dialog opens.
- **Android: read access after sharing.** The target app can read whatever lies at the shared URI until
  the device restarts (residual risk accepted in ADR-0012 §11). Deleting the file does not end the
  access, it only leaves nothing to read. Because a shared path is never used again ("Allowed use"),
  the app can reach only the file the user shared, and only while it exists. The module calls
  `grantUriPermission` and never `revokeUriPermission`. The source passes the chooser's own intent when
  it looks for apps to grant to, so the lasting grant may reach fewer apps than ADR-0012 says; this was
  not tested, and we keep planning with the wider reading.
- **iOS: a second copy.** The system makes its own copy of a picked file (`asCopy: true`), and the
  module does not delete it. Where it lies and how long is not checked. It would be an unencrypted
  backup outside our clean-up. **If the device check finds that it stays behind, #289 must delete it
  reliably or use the local module of "Fallback" on iOS**, which works on the system's copy and deletes
  it itself. No build with the picker goes to testers before this is settled. This describes the
  package; for the local module, which is what Heimro uses, see the additions of 2026-12-28 under
  "Fallback".
- **Sharing a safety backup needs its size in free space** once more, for the one-time copy. With full
  storage the user has to free space first, also in the dead ends of ADR-0012 §9.
- **Large backups.** Picking copies the whole file before R1's space check can run. Storage can fill
  up, and on Android the app may stop responding during the copy. The live data is not touched. On
  Android the local module copies in the background and keeps a reserve free ("Fallback", #635).

**Device checks** (added to the acceptance of #284 and #289): sharing a backup from a release build on
both platforms; picking a backup of several hundred MB; picking a cloud file offline; both cache
folders are empty after a successful restore, after leaving the screen and after a restart; on iOS,
whether the system's copy stays behind (before any build goes to testers).

## Hard limits

- **Cost:** none; both packages are MIT-licensed, without an account or paid tier.
- **User data:** leaves the device only when the user shares a file and picks the target. This is the
  export `CLAUDE.md` allows.
- **Network and tracking:** no call the app is allowed to make opens a connection; no analytics or
  telemetry was found in the two packages. For the picker's Gradle dependencies this is still open.

## Alternatives

- **Local Expo modules for both** – the least third-party code. Not chosen for sharing: the checked
  path of `expo-sharing` is small and offline, and an own module would need its own `FileProvider`,
  chooser and iPad handling on two platforms. For the picker it is the fallback.
- **Allow the picker now, because only `getExtension` is called** – plausible, but it would present an
  unread library as checked.
- **Share `safety.zip` directly and call `revokeUriPermission` later** – `expo-sharing` offers no such
  call, and no moment is safe: the app does not learn when the target app has finished reading.
- **Give every safety backup its own file name** – would avoid the copy, but ADR-0012 §12 makes these
  names permanent, and start-up recovery relies on them.
- **Use the prebuilt Android libraries** – saves a little build time, but ships binaries nobody here
  could compare with the sources.
- **`copyToCacheDirectory: false` on Android** – would allow a space check before the copy. Not chosen:
  the restore reads a stable local file several times and offers "try again" (ADR-0012, ADR-0014);
  a provider's URI can stop working in between. Re-examine if large backups fail in the device check.
- **Share sheet of React Native (`Share`)** – part of the app already, but its Android side shares text
  only, not files.

## Consequences

- #284 can start with `expo-sharing`. #289 needs the open condition or the fallback; neither blocks
  #284.
- Android builds compile up to two more modules from source; iOS builds do so already.
- The start cleanup run gets one more step, and #284 brings a copy step for safety backups.
- Every update of the two packages needs a new look at their sources (guard 3). That is intended:
  `expo-sharing` already contains network code, and an update could move it.
- No stored or exported format changes.
- **Re-examine** when the app should receive files from other apps (that needs `expo-sharing`'s
  forbidden side or an own module), when F5 picks documents, or when a version adds a dependency, a
  permission or network code.
