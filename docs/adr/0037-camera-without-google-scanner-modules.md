# ADR-0037: Camera and gallery without Google scanners or Play services downloads

- **Status:** Proposed
- **Date:** 2026-12-11
- **Scope:** heimro
- **Decided by:** pending
- **Founder gate:** yes – `expo-camera` brings the CameraX 1.6.0 libraries into the app, and
  their offline check (ADR-0031) could not be done yet (see "Open check: CameraX"); until it is
  done they count as network. The line goes back to `no` only when that check is recorded here
  and finds no network use.
- **Amends:** [ADR-0027](0027-camera-import-and-photo-processing.md) §1 (how `expo-camera` and
  `expo-image-picker` are configured and which `expo-camera` APIs the app may call) and §8 "Device
  check" (more checks). ADR-0027 is not edited; marking it "amended by ADR-0037" is a founder edit.
- **Related:** #39 (adding `expo-camera` and `expo-image-picker`), #40 (camera and gallery UI),
  #59 (device checks of the photo pipeline, founder task), #20 (planning of M2); ADR-0003
  (offline-first), ADR-0022 (no servers, partner sharing in v1.2), ADR-0031 (founder gate, offline
  check); spec "Tech stack and architecture" (names `expo-camera` and `expo-image-picker`),
  "Non-functional requirements" → "Offline" and "Privacy", milestones v1.2 and v1.3

## Context

ADR-0027 decided how F2 takes photos: `expo-camera` `takePictureAsync` for the camera,
`expo-image-picker` for the gallery with `legacy: false` (the Android photo picker), microphone and
photo library permissions off. Its offline check covered `expo-image-manipulator` and
`expo-image-loader`, not `expo-camera` and `expo-image-picker` themselves. While doing #39, the
implementer found that `expo-camera` brings Google scanner libraries into the Android build. This ADR
records the facts, checked again for this ADR, and decides how the app builds both modules.

### Facts on `expo-camera`

Read from the published npm package `expo-camera@58.0.14` (the version `npx expo install` picks for
SDK 58) on 2026-12-11:

1. **Gradle switches.** `android/build.gradle` adds four libraries as `implementation`, or as
   `compileOnly` when a Gradle property is `false`:
   - `expo.camera.barcode-scanner-enabled` switches `com.google.mlkit:barcode-scanning:17.3.0`,
     `com.google.android.gms:play-services-code-scanner:16.1.0` and
     `androidx.camera:camera-mlkit-vision:1.6.0`. The config plugin option
     `barcodeScannerEnabled: false` sets this property in `gradle.properties`, and the same key as a
     Podfile property on iOS.
   - `expo.camera.document-scanner-enabled` switches
     `com.google.android.gms:play-services-mlkit-document-scanner:16.0.0-beta1`. No plugin option sets
     it.

   Without a switch, it adds `androidx.camera:camera-{core,camera2,lifecycle,video,view,extensions}`
   `1.6.0` as `implementation`, `androidx.core:core-ktx:1.18.0`, and `androidx.appcompat` and
   `androidx.exifinterface` as `api`. Outside `dependencies {}`, it forces
   `com.google.guava:listenablefuture:1.0` in every configuration of the module
   (`resolutionStrategy.force`, because CameraX needs the real `ListenableFuture` class). The app has
   no CameraX today. The module's Kotlin sources import only the CameraX packages `core`,
   `camera2`, `lifecycle`, `video` and `view`; none calls `camera-extensions` (`ExtensionsManager`),
   which is linked but unused.

2. **The prebuilt AAR ignores the switches.** The package ships a prebuilt Android library in
   `local-maven-repo/` (`host.exp.exponent:expo.modules.camera:58.0.14`). Its Gradle module metadata
   lists all four libraries as fixed runtime dependencies. `expo-modules-autolinking@58.1.0`
   (`SettingsManager.configurePublication`) uses that prebuilt for every module with a publication
   repository, unless the module's Gradle project name (`expo-camera`) fully matches an entry of
   `expo.autolinking.android.buildFromSource` in the app's `package.json`, read as a regular
   expression. Expo's guide "Prebuilt Expo modules" names that option for "a config plugin option
   that controls native compilation". So without `buildFromSource`, `barcodeScannerEnabled: false`
   changes nothing on Android.
3. **The manifest asks Play services for a download.** The module's `AndroidManifest.xml` (source and
   prebuilt) declares a `<meta-data>` entry `com.google.mlkit.vision.DEPENDENCIES` with the value
   `barcode_ui`, whatever the Gradle properties say. That entry asks Google Play services to fetch
   the code scanner module for the app.
4. **Runtime guards.** The Android code checks for the scanner classes with `Class.forName` before
   it uses them (`CameraUtils.isMLKitBarcodeScannerAvailable`, `isMLKitDocumentScannerAvailable`), and
   its consumer ProGuard rules carry `-dontwarn` for the absent classes. The changelog of 58.0.13
   fixes R8 release builds with either scanner off (expo/expo#52278).
5. **iOS** has no Google code. Barcodes use AVFoundation and Vision; ZXing comes in a separate pod
   `ExpoCameraBarcodeScanning`, autolinked only when the Podfile property is not `false`; the document
   scanner is Apple's VisionKit. All of them run on the device.
6. **Web-only extras.** `expo-camera` depends on `barcode-detector` (and so on `zxing-wasm`), imported
   only by its `*.web.js` files. `zxing-wasm@3.1.9` loads its binary from `fastly.jsdelivr.net`. Heimro
   builds only for `ios` and `android` (`app.json` → `platforms`), so Metro never bundles these files.

### Facts on `expo-image-picker`

Read from the published npm package `expo-image-picker@58.0.10` on 2026-12-11:

7. **The manifest asks Play services for a download too.** `android/src/main/AndroidManifest.xml` and
   the manifest of the prebuilt AAR (`host.exp.exponent:expo.modules.imagepicker:58.0.10`, used
   because the picker is not in `buildFromSource`) declare the disabled service
   `com.google.android.gms.metadata.ModuleDependencies` with the meta-data
   `photopicker_activity:0:required`. Android's photo picker guide documents exactly this entry: on
   devices with Android 4.4 to 10, and Android Go devices with 11 or 12, it makes Google Play services
   install Google's backported photo picker module for the app. Heimro's `minSdkVersion` is 26, so
   this concerns Android 8–10, and Android Go 11–12 (Android 11 and 12 devices without the Google
   Play system update that brings the system photo picker fall back the same way). It is the same mechanism as `barcode_ui` in fact 3. ADR-0027 chose
   `legacy: false` (the photo picker instead of the storage-permission path); it did not look at
   this entry and did not decide this download.
8. **The gallery works without it.** The picker builds its intent with androidx
   `ActivityResultContracts.PickVisualMedia` (`ImageLibraryContract.kt`, `androidx.activity` 1.11.0).
   The guide says: "If the photo picker isn't available on a device, the library automatically
   invokes the `ACTION_OPEN_DOCUMENT` intent action instead." That is the system document picker,
   available since Android 4.4, and it needs no storage permission either. On a device where Play
   services already has the backported picker (for example because another app requested it),
   androidx opens that one; it is then a component of the device that our app neither ships nor
   requests, like the system photo picker on Android 11 and later.
9. **No Google library.** Neither `android/build.gradle` nor the runtime variant of the prebuilt's
   Gradle module metadata (`expo.modules.imagepicker-58.0.10.module`) has a `com.google.` dependency.

Google's ML Kit terms and its Android data disclosure say that ML Kit APIs send usage and
performance metrics to Google. That page could not be re-read from this session (host not reachable),
and the decision does not depend on it: under ADR-0031 a module counts as network when in doubt. The
spec says "no data leaves the device unless the user exports or shares" and "No tracking". No v1.0
feature scans a barcode, QR code or document.

### Offline check (ADR-0031)

Done on 2026-12-11 on the published packages `expo-camera@58.0.14`, `expo-image-picker@58.0.10` and
`expo-modules-autolinking@58.1.0`, and on these Maven artifacts that are new to the app:
`com.vanniktech:android-image-cropper:4.7.0` (from the picker; POM and sources jar),
`io.github.expo.pika:pika-api:1.1.0` (POM) and `com.google.guava:listenablefuture:1.0` (POM and
sources jar, from Maven Central). Read: `build.gradle`, the source manifests, the prebuilt AARs'
manifests and Gradle module metadata, the config plugins, the podspecs and `spm.config.json`. The
Kotlin, Java and Swift sources were searched for `HttpURLConnection`, OkHttp, `URLSession`,
`java.net`, sockets, `openConnection`, URLs, analytics, telemetry, Firebase and Crashlytics.

- **No network code of their own.** None of the native sources of `expo-camera` and
  `expo-image-picker` opens a connection or contains an analytics or telemetry endpoint (the only URL
  is a link in a code comment). The cropper's 21 source files contain none either. `pika-api` is a
  Kotlin compile-time helper that `expo-image-manipulator` already brings. `listenablefuture:1.0`
  has no dependencies and one source file: the interface `ListenableFuture` with one method
  (`addListener`); its only URLs are links in Javadoc.
- **Not checked: CameraX.** The six `androidx.camera` artifacts of fact 1 (version 1.6.0) and their
  transitive dependencies could not be read: Google's Maven repository (`dl.google.com`, also behind
  `maven.google.com`) is not reachable from the team's cloud session. Their POM and Gradle module
  metadata, the transitive artifacts that are new to the app, and their sources jars are still to
  be read and searched (see "Open check: CameraX"). `camera-extensions` deserves a close look: when
  an app uses `ExtensionsManager`, it loads the device maker's extension libraries from the device
  (code neither we nor Google ship); `expo-camera` does not call it.
- **Network-capable path.** `scanFromURLAsync` hands any URL to the platform's image loader (Glide
  on Android, React Native's loader on iOS), so it can load from the network on both platforms; §3
  forbids it.
- **Third-party code and downloads with a data flow to Google.** The four Google libraries of fact 1,
  the `barcode_ui` download request of fact 3 and the photo picker download request of fact 7. §1
  removes all of them.

After §1, the native code of `expo-camera` and `expo-image-picker`, the cropper, `pika-api` and
`listenablefuture` are offline in the sense of ADR-0031. CameraX 1.6.0 is not yet checked, so under
ADR-0031 it counts as network until "Open check: CameraX" is done.

### Open check: CameraX

Before this ADR is decided, someone with access to Google's Maven repository (a team session whose
network settings allow `dl.google.com`, or the founder) reads, for
`androidx.camera:camera-{core,camera2,lifecycle,video,view,extensions}:1.6.0`, the POM and the
`.module` file, lists the transitive runtime dependencies that the app does not have yet, and
searches the sources jars of all of them with the same terms as above (plus `ContentResolver`
queries to other apps' providers and `bindService` to Google packages). The result goes into this
section, with versions and the date.

- **No network use found:** the `Founder gate` line goes back to `no`, the claim above is widened to
  CameraX, and §4 point 3 keeps the allow-list.
- **Network use, analytics or telemetry found** in an artifact `expo-camera` brings: the ADR is
  drafted again. CameraX is a fixed dependency of `expo-camera` (no switch), and dropping
  `expo-camera` contradicts ADR-0027 §1 and the spec's tech stack, so every way out – keeping it,
  excluding the artifact, or another camera – is a founder topic and the line stays `yes`.

## Decision

We build `expo-camera` **from source with both scanners off**, and **remove both Play services
download requests** (ML Kit `barcode_ui` and the backported photo picker) from the merged manifest.
So no Google ML Kit or Play services library and no request to download a Google module is in the
app. The app uses `expo-camera` only for the preview, the camera permission and `takePictureAsync`,
and `expo-image-picker` as ADR-0027 §1 decided.

### 1. Android build configuration

1. `app.json`, plugin `expo-camera`: `barcodeScannerEnabled: false`, next to the options of
   ADR-0027 §1 (`cameraPermission` with the German text, `microphonePermission: false`,
   `recordAudioAndroid: false`).
2. A **local config plugin** in `apps/heimro/plugins/` (CommonJS, using only `expo/config-plugins`),
   listed in `app.json` → `plugins` after `expo-camera` and `expo-image-picker`, that
   - sets `expo.camera.document-scanner-enabled=false` with `withGradleProperties`, keeping every
     other property and adding the entry only once, and
   - adds to `<application>` with `withAndroidManifest`, each only once and declaring the `tools`
     namespace if it is missing, so the manifest merger drops the entries of facts 3 and 7:
     - `<meta-data android:name="com.google.mlkit.vision.DEPENDENCIES" tools:node="remove"/>`
     - `<service android:name="com.google.android.gms.metadata.ModuleDependencies" tools:node="remove"/>`
3. `apps/heimro/package.json`: `expo.autolinking.android.buildFromSource` is `["expo-camera"]`, so
   Gradle builds the module from source and the two properties take effect (fact 2). Only
   `expo-camera` is listed; the other modules stay prebuilt. The picker needs no source build: its
   download request is a manifest entry, which the merger removes from the prebuilt as well.

### 2. iOS

`barcodeScannerEnabled: false` also keeps the ZXing pod out. The rest of `expo-camera` on iOS uses
Apple frameworks only and stays as it is. `expo-image-picker` uses PHPicker (ADR-0027 §1).

### 3. APIs the app never uses

The app calls from `expo-camera` only `CameraView` (preview), `takePictureAsync` as in ADR-0027 §1,
and the camera permission functions (`useCameraPermissions`, `getCameraPermissionsAsync`,
`requestCameraPermissionsAsync`). It never uses `scanFromURLAsync`, `launchScanner`,
`dismissScanner`, `scanDocumentAsync`, the props `barcodeScannerSettings`, `barcodeScannerEnabled`
and `onBarcodeScanned`, recording (`recordAsync`, `toggleRecordingAsync`, `stopRecording`,
`mode="video"`) or the microphone permission functions (`useMicrophonePermissions`,
`getMicrophonePermissionsAsync`, `requestMicrophonePermissionsAsync`). `scanFromURLAsync` would load
any URL on both platforms (offline check), and recording needs the microphone ADR-0027 keeps off.

### 4. Guards against regressions (tests in #39)

An `expo-camera` or `expo-image-picker` update could add a library, a switch or a manifest entry. Jest
tests in `apps/heimro/__tests__/config/` (test files may read files with Node built-ins) fail then:

1. **Plugin unit tests:** the local plugin sets the property, keeps other properties, is idempotent,
   adds both `tools:node="remove"` entries once each and declares the `tools` namespace.
2. **App config:** `barcodeScannerEnabled: false` on `expo-camera`, the local plugin in `plugins`
   after both modules, and `buildFromSource` containing `expo-camera` in `package.json`.
3. **Installed package scan**, on the installed packages:
   - `expo-camera`: read `android/build.gradle` and collect every `findProperty('expo.camera.…')`
     switch and every dependency declared inside `dependencies {}` – plain entries and
     `add(<configuration>, "…")` calls – that is not
     `androidx.camera:camera-{core,camera2,lifecycle,video,view,extensions}`, `androidx.core`,
     `androidx.appcompat`, `androidx.exifinterface` or a test configuration. The test passes only if
     every such dependency is added through a switch, and every switch is one the app sets to `false`.
     The CameraX version (`camerax_version`) must be the one checked in "Open check: CameraX"
     (`1.6.0`); another version fails the test until the check is repeated. Outside
     `dependencies {}`, the test collects every `resolutionStrategy.force` coordinate and pins the
     list to exactly `com.google.guava:listenablefuture:1.0` (checked above: one interface, no
     dependencies), so a new forced artifact fails too.
   - `expo-image-picker`: the prebuilt is what Gradle links, so read both `android/build.gradle` and
     the runtime variant of the Gradle module metadata (`local-maven-repo/**/expo.modules.imagepicker-*.module`,
     JSON); neither may have a dependency in a `com.google.` group.
   - Both: read `android/src/main/AndroidManifest.xml` and collect the names of every element under
     `<application>` (`<service>`, `<meta-data>`, `<activity>`, `<receiver>`, `<provider>`, also
     nested) whose name starts with `com.google.`. The test pins the expected list exactly –
     `expo-camera`: the meta-data `com.google.mlkit.vision.DEPENDENCIES`; `expo-image-picker`: the
     service `com.google.android.gms.metadata.ModuleDependencies` – and requires that every pinned
     entry is one the local plugin removes. A new or renamed `com.google.` entry fails the test.
4. **Source scan:** no `.ts` or `.tsx` file under `apps/heimro/` outside `node_modules/` and
   `__tests__/` contains the names forbidden in §3 (the `app.json` plugin option
   `barcodeScannerEnabled: false` is configuration, not a use of the prop).

The tests read the source manifests, not the manifests inside the AARs (a zip): for the versions of
this ADR both list the same entries, and the device check reads the merged manifest of the real
build.

### 5. Verification on real builds

- **#39 (no native build needed), outputs in the PR description:**
  - `npx expo config --type introspect` shows `expo.camera.barcode-scanner-enabled=false` and
    `expo.camera.document-scanner-enabled=false` in the Gradle properties, both
    `tools:node="remove"` entries in the Android manifest, and the Podfile property on iOS.
  - `npx expo-modules-autolinking resolve --platform android --json` (from `apps/heimro`) shows
    `configuration.buildFromSource` as `["expo-camera"]`, and the Android project of `expo-camera`
    with the `name` `expo-camera`, so the regular expression matches it and Gradle builds it from
    source (fact 2).
  - `npx expo export --platform android --platform ios` gives bundles that contain neither `zxing`,
    `barcode-detector` nor `jsdelivr`.
  - Only if the session can run an Android build: `./gradlew :app:dependencies --configuration
releaseRuntimeClasspath` in the prebuilt `android/` folder lists no `com.google.mlkit` and no
    `play-services-*scanner*` artifact. Not required, because team sessions usually have no Android
    SDK; the device check covers it.
- **Device check (#59, founder, on the Android `preview` build – a release build with R8):**
  - The APK contains no class under `com/google/mlkit/` and no class of the code or document scanner
    (`dexdump` or Android Studio's APK analyser). This also proves that `buildFromSource` took
    effect: with the prebuilt, these classes would be in the APK.
  - The merged manifest has neither `com.google.mlkit.vision.DEPENDENCIES` nor a
    `com.google.android.gms.metadata.ModuleDependencies` service.
  - The camera opens and takes a picture in that build.
  - On the Android 8 emulator of ADR-0027 §8 (no system photo picker), the gallery import opens the
    system document picker – or, on an image whose Play services already has the backported picker
    from another app, that picker – and a synthetic JPEG chosen there is imported and stored; the app
    asks for no storage permission.
  - No build with `expo-camera` goes to testers before these checks have passed. After the merge,
    the orchestrator adds them as point 8 to #59.

If a check finds a Google scanner library or one of the manifest entries in a build, that build does
not go to testers and the finding becomes a `security` issue; the camera code stays as it is. If the
gallery fails on the Android 8 emulator, that is a bug for #40, not a reason to put the download
request back (see Alternatives).

### What #39 does

In this order, in one PR (`Closes #39`):

1. `npx expo install expo-camera expo-image-picker` in `apps/heimro` (with `EXPO_OFFLINE=1` if the
   session has no Expo API access), then `npx expo install --check`. Expected: `expo-camera ~58.0.14`
   (at least 58.0.13 for the R8 fix), `expo-image-picker ~58.0.10`.
2. `app.json`: the plugin options of ADR-0027 §1 and of §1 point 1 above, the local plugin of §1
   point 2, the blocked permissions of ADR-0027 §1, and the German camera text in the German
   `locales` entry.
3. `package.json`: `buildFromSource` of §1 point 3.
4. The local plugin of §1 point 2 and the tests of §4, each file with logic at ≥ 80 % line and
   branch coverage.
5. The outputs of §5 (#39 part) and the list of iOS usage keys that remain (ADR-0027 §1) in the PR
   description.

## Alternatives

- **(b) Keep the defaults** – ML Kit and the Play services scanners stay in the app, send metrics to
  Google and fetch modules from Google. That is a third party with a data flow off the device, a
  founder topic (ADR-0031) that would need a founder-merged ADR, and it would contradict the spec's
  "Privacy" requirement. No v1.0 feature needs a scanner.
- **(c) Only the barcode scanner off** – `play-services-mlkit-document-scanner` and the
  `barcode_ui` request would stay, with the same problem as (b). The document scanner needs one more
  property in the same local plugin, so turning it off too costs almost nothing.
- **Keep the picker's photo picker download request, with `Founder gate: yes`** – users on Android 8–10,
  and Android Go 11–12, would get Google's photo picker (a grid of their photos) instead of the system document
  picker. But the request makes Play services download a Google module for our app, which is the
  same founder topic as `barcode_ui`. The gallery works without it (fact 8), and the cost falls only
  on Android 8–10, and Android Go 11–12. If the founder wants the nicer picker on those devices, a later ADR with
  `Founder gate: yes` can bring the entry back; removing it now is the reversible direction.
- **Only `barcodeScannerEnabled: false`, as the implementer proposed for option (a)** – has no
  effect on Android while the prebuilt AAR is used (fact 2), and leaves both manifest entries.
- **`buildFromSource: [".*"]`** – would build every Expo module from source and slow every Android
  build for no gain; only `expo-camera` has a switch that matters.
- **Exclude the Google groups in `android/app/build.gradle` through a config plugin**
  (`configurations.all { exclude group: 'com.google.mlkit' }`) – patches generated Gradle text,
  which breaks quietly when the template changes. It also removes classes that a prebuilt module was
  compiled to use, and leaves the manifest entries. The Expo switches are the documented way.
- **`legacy: true` on the picker** – the storage-permission path with `READ_EXTERNAL_STORAGE`,
  which ADR-0027 §1 blocks; contradicts ADR-0027 and asks every user for a permission.
- **Take photos with the system camera through `expo-image-picker` `launchCameraAsync`**, without
  `expo-camera` – contradicts ADR-0027 §1 and the spec's tech stack (both founder-merged). The system
  camera app may also save the photo to the gallery with location, and an in-app preview is lost.
- **`react-native-vision-camera`** – a third-party library the spec does not name. It solves nothing
  that the switches do not already solve.

## Consequences

- **Compatibility and data integrity:** none. No schema, stored file, backup, `change_log` or
  `home-core` API changes; this is build configuration of two modules no shipped version contained.
  The gallery returns the same kind of content URI from the document picker as from the photo
  picker, so the photo pipeline of ADR-0027 is unchanged. It can be reversed by a later ADR.
- **Founder gate `yes`, for now:** what this ADR decides adds nothing: it removes third-party
  libraries and two download requests, adds no network traffic, service, SDK, account or cost, and
  stores nothing elsewhere. `expo-camera` and `expo-image-picker` are named in the spec's tech
  stack and their use was decided in the founder-merged ADR-0027; `legacy: false` stays. Turning off
  scanners narrows no spec feature: no v1.0 feature scans. Which system picker Android 8–10, and
  Android Go 11–12, show is no change of what F2 does: the user still picks a photo from the device
  without a permission. The line is `yes` only because the offline check of the CameraX libraries
  that `expo-camera` brings is still open, and under ADR-0031 an unchecked dependency counts as
  network. With that check done and clean, the line is `no`.
- **UX cost:** on Android 8–10, and Android Go 11–12, without the backported picker, the gallery
  import opens the system document picker (file browser with an "Images" root) instead of the photo
  grid. Android 11 and 12 devices without the Google Play system update that brings the photo picker
  fall back the same way. Other devices with Android 11 and later, and iOS, are unchanged. The device
  check on the Android 8 emulator covers it.
- Android builds compile `expo-camera` from source: a little longer EAS builds, nothing else.
- The app cannot scan barcodes, QR codes or documents.
- Every update of `expo-camera` or `expo-image-picker` runs through the tests of §4. If one fails, the
  offline check is repeated before the update is merged.
- Re-examine when:
  - the partner sharing of v1.2 (ADR-0022, pairing "by short code or QR") chooses QR scanning – its
    transport ADR decides how, and needs the founder if it brings ML Kit or another Google module
    back;
  - spec v1.3 "Reading documents, only on the device" is planned – its feasibility check decides
    the scanner or OCR, and the same holds;
  - Expo adds a plugin option for the document scanner (then the local plugin keeps only the
    manifest part), drops the prebuilt AAR or changes `buildFromSource` or the project name the
    regular expression matches;
  - the `resolve` output of #39 or the #59 check finds `expo-camera` linked as a prebuilt or a
    Google scanner class in the release build;
  - the gallery fails on Android 8–10, or Android Go 11–12, without the backported picker;
  - `expo-camera` moves to another CameraX version, or adds or forces another artifact (§4 point 3
    fails): the CameraX check is repeated for it.
