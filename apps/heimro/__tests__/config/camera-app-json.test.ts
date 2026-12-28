// The camera and gallery entries for `app.json` (ADR-0027 §1, ADR-0037 §1). `app.json` is changed
// only by the founder, so this test runs the prepared text `app-json-with-camera.json` through the
// installed config plugins and checks what a prebuild would write. Once the text is in `app.json`,
// the test reads `app.json` itself and the copy goes.
import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import {
  type AndroidConfig,
  compileModsAsync,
  type ConfigPlugin,
  withPlugins,
} from 'expo/config-plugins';

import localeDe from '../../locales/de.json';
import prepared from './app-json-with-camera.json';

type Config = Parameters<ConfigPlugin>[0];

/** The plugins `expo prebuild` adds around those of `app.json`; part of `expo`'s own toolchain. */
interface PrebuildConfig {
  withLegacyExpoPlugins: ConfigPlugin;
  withIosExpoPlugins: ConfigPlugin<{ bundleIdentifier: string }>;
  withAndroidExpoPlugins: ConfigPlugin<{ package: string; projectRoot: string }>;
}

const { withLegacyExpoPlugins, withIosExpoPlugins, withAndroidExpoPlugins } =
  jest.requireActual<PrebuildConfig>('@expo/prebuild-config');
const { getResolvedLocalesAsync } = jest.requireActual<{
  getResolvedLocalesAsync(
    projectRoot: string,
    locales: Record<string, string>,
    platform: 'ios' | 'android',
  ): Promise<{ localesMap: Record<string, Record<string, string>> }>;
}>('@expo/config-plugins/build/utils/locales.js');
const { dirname, resolve } = jest.requireActual<{
  dirname(path: string): string;
  resolve(...paths: string[]): string;
}>('node:path');

const CAMERA_TEXT =
  'Heimro nimmt mit der Kamera Fotos von deinen Wänden und Dokumenten auf. Die Fotos bleiben auf deinem Gerät.';

/** `apps/heimro`: two folders above this test file. */
function appRoot(): string {
  const testPath = expect.getState().testPath;
  if (testPath === undefined) throw new Error('Jest names no test path');
  return resolve(dirname(testPath), '..', '..');
}

/** What the plugins write into the native files, without writing any file. */
interface NativeFiles {
  gradleProperties: AndroidConfig.Properties.PropertiesItem[];
  manifest: AndroidConfig.Manifest.AndroidManifest;
  infoPlist: Record<string, unknown>;
  podfileProperties: Record<string, unknown>;
}

/** Applies the plugins in the order of `getPrebuildConfigAsync` in `@expo/prebuild-config`. */
async function prebuild(expo: unknown): Promise<NativeFiles> {
  const projectRoot = appRoot();
  // A copy, because the plugins change the config they get.
  const { plugins, ...rest } = JSON.parse(JSON.stringify(expo)) as Config & {
    plugins: (string | [string, unknown])[];
  };
  let config: Config = { ...rest, _internal: { projectRoot } };
  config = withPlugins(config, plugins);
  config = withLegacyExpoPlugins(config);
  config = withIosExpoPlugins(config, { bundleIdentifier: prepared.expo.ios.bundleIdentifier });
  config = withAndroidExpoPlugins(config, {
    package: prepared.expo.android.package,
    projectRoot,
  });
  const compiled = await compileModsAsync(config, {
    projectRoot,
    introspect: true,
    platforms: ['ios', 'android'],
  });
  const { android, ios } = compiled._internal?.modResults;
  return {
    gradleProperties: android.gradleProperties,
    manifest: android.manifest,
    infoPlist: ios.infoPlist,
    podfileProperties: ios.podfileProperties,
  };
}

/** Every usage text of an `Info.plist`. */
function usageTexts(infoPlist: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(infoPlist).filter(([key]) => key.endsWith('UsageDescription')),
  );
}

describe('the prepared app.json (ADR-0027 §1, ADR-0037 §1)', () => {
  let native: NativeFiles;
  beforeAll(async () => {
    native = await prebuild(prepared.expo);
  });

  it('turns both scanners off in the Gradle properties', () => {
    const camera = native.gradleProperties.filter(
      (item) => item.type === 'property' && item.key.startsWith('expo.camera.'),
    );

    expect(camera).toHaveLength(2);
    expect(camera).toEqual(
      expect.arrayContaining([
        { type: 'property', key: 'expo.camera.barcode-scanner-enabled', value: 'false' },
        { type: 'property', key: 'expo.camera.document-scanner-enabled', value: 'false' },
      ]),
    );
  });

  it('keeps the other Gradle properties of app.json', () => {
    expect(native.gradleProperties).toContainEqual({
      type: 'property',
      key: 'android.minSdkVersion',
      value: '26',
    });
  });

  it('removes both download requests from the manifest', () => {
    const [application] = native.manifest.manifest.application ?? [];

    expect(application?.['meta-data']).toContainEqual({
      $: { 'android:name': 'com.google.mlkit.vision.DEPENDENCIES', 'tools:node': 'remove' },
    });
    expect(application?.service).toContainEqual({
      $: {
        'android:name': 'com.google.android.gms.metadata.ModuleDependencies',
        'tools:node': 'remove',
      },
    });
    expect(native.manifest.manifest.$['xmlns:tools']).toBe('http://schemas.android.com/tools');
  });

  // The network state permission is not here: only release builds block it (ADR-0045).
  it('asks for the camera and blocks microphone, media, storage and overlay', () => {
    const permissions = native.manifest.manifest['uses-permission'] ?? [];
    const byNode = (removed: boolean) =>
      permissions
        .filter((item) => 'tools:node' in item.$ === removed)
        .map((item) => item.$['android:name'])
        .sort();

    expect(byNode(false)).toEqual([
      'android.permission.CAMERA',
      'android.permission.INTERNET',
      'android.permission.VIBRATE',
    ]);
    expect(byNode(true)).toEqual([
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.READ_MEDIA_IMAGES',
      'android.permission.READ_MEDIA_VIDEO',
      'android.permission.READ_MEDIA_VISUAL_USER_SELECTED',
      'android.permission.RECORD_AUDIO',
      'android.permission.SYSTEM_ALERT_WINDOW',
      'android.permission.WRITE_EXTERNAL_STORAGE',
    ]);
  });

  it('leaves the ZXing pod out on iOS', () => {
    expect(native.podfileProperties['expo.camera.barcode-scanner-enabled']).toBe('false');
  });

  // The second text belongs to the development client. Its build step deletes the key from release
  // builds, but only if the text contains "Expo Dev Launcher".
  it('leaves exactly two iOS usage texts, both German', () => {
    expect(usageTexts(native.infoPlist)).toEqual({
      NSCameraUsageDescription: CAMERA_TEXT,
      NSLocalNetworkUsageDescription: expect.stringMatching(
        /^Nur in der Entwicklungsversion: .*Expo Dev Launcher/,
      ),
    });
  });

  it('carries the same camera text in the German locale, for iOS only', async () => {
    const locales = prepared.expo.locales;

    expect(localeDe).toEqual({ ios: { NSCameraUsageDescription: CAMERA_TEXT } });
    expect((await getResolvedLocalesAsync(appRoot(), locales, 'ios')).localesMap).toEqual({
      de: { NSCameraUsageDescription: CAMERA_TEXT },
    });
    expect((await getResolvedLocalesAsync(appRoot(), locales, 'android')).localesMap).toEqual({
      de: {},
    });
  });

  // Prebuild applies both packages' plugins with their defaults when app.json does not list them.
  // This shows that the checks above can fail, and why no build may be made before the entries.
  it('would ask for the microphone and in English without the entries', async () => {
    const plugins = prepared.expo.plugins.slice(0, 4);

    const without = await prebuild({ ...prepared.expo, plugins });

    expect(usageTexts(without.infoPlist)).toHaveProperty(
      'NSMicrophoneUsageDescription',
      'Allow $(PRODUCT_NAME) to access your microphone',
    );
    expect(without.gradleProperties).not.toContainEqual(
      expect.objectContaining({ key: 'expo.camera.document-scanner-enabled' }),
    );
  });
});
