// Config plugin (ADR-0037 §1 point 2): together with the options of the `expo-camera` plugin in
// `app.json` and `buildFromSource` in `package.json`, it keeps Google's scanners and the Play
// services module downloads of `expo-camera` and `expo-image-picker` out of the Android app.
// It also keeps the network state permission out of release builds (ADR-0045).
// Prebuild loads this file with Node, so it is CommonJS and uses only `expo/config-plugins` and
// Node built-ins.
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const {
  AndroidConfig,
  withAndroidManifest,
  withFinalizedMod,
  withGradleProperties,
} = require('expo/config-plugins');

/** The Gradle switch of the document scanner; the `expo-camera` plugin has no option for it. */
const DOCUMENT_SCANNER_PROPERTY = 'expo.camera.document-scanner-enabled';

/** Entries of `<application>` with which a library asks Play services to download a module. */
const DOWNLOAD_REQUESTS = [
  // `expo-camera`: the ML Kit code scanner (`barcode_ui`).
  { element: 'meta-data', name: 'com.google.mlkit.vision.DEPENDENCIES' },
  // `expo-image-picker`: the backported Android photo picker.
  { element: 'service', name: 'com.google.android.gms.metadata.ModuleDependencies' },
];

/** Sets the property to `false` exactly once and keeps every other entry. */
function withoutDocumentScanner(config) {
  return withGradleProperties(config, (modConfig) => {
    modConfig.modResults = modConfig.modResults.filter(
      (item) => !(item.type === 'property' && item.key === DOCUMENT_SCANNER_PROPERTY),
    );
    modConfig.modResults.push({
      type: 'property',
      key: DOCUMENT_SCANNER_PROPERTY,
      value: 'false',
    });
    return modConfig;
  });
}

/** Adds one `tools:node="remove"` entry per request, so the manifest merger drops the library's. */
function withoutDownloadRequests(config) {
  return withAndroidManifest(config, (modConfig) => {
    modConfig.modResults = AndroidConfig.Manifest.ensureToolsAvailable(modConfig.modResults);
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(modConfig.modResults);
    for (const { element, name } of DOWNLOAD_REQUESTS) {
      const others = (application[element] ?? []).filter((item) => item.$['android:name'] !== name);
      application[element] = [...others, { $: { 'android:name': name, 'tools:node': 'remove' } }];
    }
    return modConfig;
  });
}

/** Requested by CameraX's `media3-common`; the app needs it nowhere. */
const NETWORK_STATE_PERMISSION = 'android.permission.ACCESS_NETWORK_STATE';

/**
 * Removes the network state permission in the manifest of the release build type. Not through
 * `blockedPermissions` in `app.json`: that lands in the main manifest and would take the permission
 * from the development build too, whose dev launcher needs it.
 *
 * Expo has no mod for this file. A finalized mod runs after all other kinds, so no step of another
 * kind can overwrite the file later. An existing file that cannot be read stops the prebuild, so
 * the entry is never left out silently.
 */
function withoutNetworkStateInRelease(config) {
  return withFinalizedMod(config, [
    'android',
    async (modConfig) => {
      const path = join(
        modConfig.modRequest.platformProjectRoot,
        'app',
        'src',
        'release',
        'AndroidManifest.xml',
      );
      const release = AndroidConfig.Manifest.ensureToolsAvailable(
        existsSync(path)
          ? await AndroidConfig.Manifest.readAndroidManifestAsync(path)
          : { manifest: { $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' } } },
      );
      const others = (release.manifest['uses-permission'] ?? []).filter(
        (item) => item.$['android:name'] !== NETWORK_STATE_PERMISSION,
      );
      release.manifest['uses-permission'] = [
        ...others,
        { $: { 'android:name': NETWORK_STATE_PERMISSION, 'tools:node': 'remove' } },
      ];
      await AndroidConfig.Manifest.writeAndroidManifestAsync(path, release);
      return modConfig;
    },
  ]);
}

module.exports = function withCameraOffline(config) {
  return withoutNetworkStateInRelease(withoutDownloadRequests(withoutDocumentScanner(config)));
};
