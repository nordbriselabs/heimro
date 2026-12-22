# ADR-0045: Block the network state permission in release builds only

- **Status:** Proposed
- **Date:** 2026-12-22
- **Scope:** heimro (Android build configuration)
- **Decided by:** pending – written by implementer (agent), to be reviewed by reviewer and
  security-reviewer
- **Founder gate:** no
- **Amends:** [ADR-0037](0037-camera-without-google-scanner-modules.md) §1 point 1 (where
  `ACCESS_NETWORK_STATE` is blocked), §1 point 2 (the local plugin also uses Node built-ins and
  writes one more file) and §4 point 2 (what the test checks). ADR-0037 is not edited; marking it
  "amended by ADR-0045" is a founder edit.
- **Related:** #308, #299 (the founder's change of `app.json`), #59 point 8 (check on a real build)

## Context

CameraX brings `androidx.media3:media3-common`, whose manifest requests
`android.permission.ACCESS_NETWORK_STATE`. The app needs it nowhere, so ADR-0037 blocks it in
`app.json` → `android.blockedPermissions`. Expo writes that block into the main manifest, which
applies to every build type, so to the development build as well.

**Read in the installed sources (`expo-dev-launcher` 58.1.1):**

- Its debug manifest requests `ACCESS_NETWORK_STATE` itself.
- `BindingView.init` calls `PackagerService.start()`. From Android 13 on, `NsdDiscoveryBase.start()`
  calls `NsdManager.discoverServices` with a `NetworkRequest`. Nothing on this path catches an
  exception.
- Its release source set is `src/disableInRelease`, without this code, unless the Gradle property
  `expo.devlauncher.configureInRelease` is `true`.
- Expo runs finalized mods after all other mods. Among the installed `@expo/*` packages and the
  config plugins the app uses, only one step touches `app/src/release/`: Expo's package rename
  (`renamePackageOnDisk`), for code in `java/` and `jni/`. It is a dangerous mod, so it runs earlier.

**Assumed, not proven here:**

- Android throws a `SecurityException` there without the permission, and the development build
  crashes. Likely, but nobody has tried it on a device.
- A `tools:node="remove"` in the release manifest removes a library's request from release builds
  and from no other. This is how the manifest merger is documented (build type before `main` before
  libraries).
- EAS builds the profiles `preview` and `production` as the `release` build type and `development`
  as a debug build type.

## Decision

`ACCESS_NETWORK_STATE` is blocked only in builds without the dev launcher, that is in release builds.

1. The local plugin `apps/heimro/plugins/with-camera-offline.js` writes
   `<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" tools:node="remove"/>`
   into `android/app/src/release/AndroidManifest.xml`. It keeps the other elements of an existing
   file (not its XML comments), and running twice changes nothing.
2. It does so in a finalized mod, so no mod of another kind can overwrite the file afterwards. If an
   existing file cannot be read as a manifest or the file cannot be written, the prebuild stops.
3. `app.json` does not name the permission. All other entries of `blockedPermissions` stay.
4. Tests in `apps/heimro/__tests__/config/network-state-block.test.ts` run the plugin on a temporary
   Android project. They fail if `app.json` names the permission, if `preview` or `production` in
   `eas.json` could be anything but a release build without the dev launcher, or if a config file
   sets `configureInRelease`.

## Alternatives

- **Block it in `app.json` per EAS profile** – needs `app.config.*`, one more file only the founder
  may change.
- **No block** – `media3-common` would bring the permission into the shipped app.
- **Keep the block in the main manifest and request the permission again in the debug manifest** –
  how the merger resolves that was not clear.
- **A Gradle task that fails a release build whose merged manifest has the permission** – the
  strongest guard, but it patches generated Gradle text that no team session can build. Worth another
  look if the check in #59 finds the permission.

## Consequences

- The development build has the permission. It is not shipped, and its dev launcher uses the network
  anyway.
- Another build type or a product flavor with its own shipped build would not be covered by itself.
- The tests see neither EAS environment variables stored on the server nor the merged manifest. The
  proof stays with #59 point 8: the preview build has no `ACCESS_NETWORK_STATE`, and the development
  build starts on Android 13 or later. No build goes to testers before that (ADR-0037 §5).
- Re-examine when `expo-dev-launcher` no longer needs the permission, or when a build profile, build
  type or flavor is added.
