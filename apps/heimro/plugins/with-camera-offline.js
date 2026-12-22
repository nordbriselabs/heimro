// Config plugin (ADR-0037 §1 point 2): together with the options of the `expo-camera` plugin in
// `app.json` and `buildFromSource` in `package.json`, it keeps Google's scanners and the Play
// services module downloads of `expo-camera` and `expo-image-picker` out of the Android app.
// Prebuild loads this file with Node, so it is CommonJS and uses only `expo/config-plugins`.
const { AndroidConfig, withAndroidManifest, withGradleProperties } = require('expo/config-plugins');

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

module.exports = function withCameraOffline(config) {
  return withoutDownloadRequests(withoutDocumentScanner(config));
};
