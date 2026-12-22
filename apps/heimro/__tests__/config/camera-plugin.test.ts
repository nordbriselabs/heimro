// The local config plugin that turns off the document scanner and removes both Play services
// download requests (ADR-0037 §1 point 2, §4 point 1).
import { describe, expect, it, jest } from '@jest/globals';
import {
  type AndroidConfig,
  compileModsAsync,
  type ConfigPlugin,
  withAndroidManifest,
  withGradleProperties,
} from 'expo/config-plugins';

const withCameraOffline = jest.requireActual<ConfigPlugin>('../../plugins/with-camera-offline');

type AndroidManifest = AndroidConfig.Manifest.AndroidManifest;
type Application = AndroidConfig.Manifest.ManifestApplication;
type GradleProperties = AndroidConfig.Properties.PropertiesItem[];

const SCANNER_KEY = 'expo.camera.document-scanner-enabled';
const SCANNER_OFF = { type: 'property', key: SCANNER_KEY, value: 'false' };
const ML_KIT = 'com.google.mlkit.vision.DEPENDENCIES';
const MODULE_DEPENDENCIES = 'com.google.android.gms.metadata.ModuleDependencies';
const REMOVE_ML_KIT = { $: { 'android:name': ML_KIT, 'tools:node': 'remove' } };
const REMOVE_MODULE_DEPENDENCIES = {
  $: { 'android:name': MODULE_DEPENDENCIES, 'tools:node': 'remove' },
};

/** A manifest without the `tools` namespace, holding `application`. */
function manifestWith(application: Omit<Application, '$'>): AndroidManifest {
  return {
    manifest: {
      $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' },
      queries: [],
      application: [{ $: { 'android:name': '.MainApplication' }, ...application }],
    },
  };
}

/** Runs the plugin `times` times on the given native files and returns what it leaves. */
async function run(
  properties: GradleProperties,
  manifest: AndroidManifest,
  times = 1,
): Promise<{ properties: GradleProperties; manifest: AndroidManifest }> {
  let config: Parameters<ConfigPlugin>[0] = { name: 'Heimro', slug: 'wallory' };
  for (let i = 0; i < times; i += 1) config = withCameraOffline(config);
  // Mods run last in, first out: these two hand the plugin its input files.
  config = withGradleProperties(config, (modConfig) => ({ ...modConfig, modResults: properties }));
  config = withAndroidManifest(config, (modConfig) => ({ ...modConfig, modResults: manifest }));
  const compiled = await compileModsAsync(config, {
    projectRoot: '/no-such-project',
    platforms: ['android'],
    introspect: true,
  });
  const results = compiled._internal?.modResults.android;
  return { properties: results.gradleProperties, manifest: results.manifest };
}

describe('with-camera-offline (ADR-0037 §1)', () => {
  it('turns the document scanner off and keeps every other property, comment and empty line', async () => {
    const others: GradleProperties = [
      { type: 'comment', value: 'Expo' },
      { type: 'property', key: 'expo.camera.barcode-scanner-enabled', value: 'false' },
      { type: 'empty' },
      { type: 'property', key: 'org.gradle.jvmargs', value: '-Xmx2048m' },
    ];

    const { properties } = await run(others, manifestWith({}));

    expect(properties).toEqual([...others, SCANNER_OFF]);
  });

  it('replaces another value of the property, also when it is there twice', async () => {
    const { properties } = await run(
      [
        { type: 'property', key: SCANNER_KEY, value: 'true' },
        { type: 'property', key: 'hermesEnabled', value: 'true' },
        { type: 'property', key: SCANNER_KEY, value: 'true' },
      ],
      manifestWith({}),
    );

    expect(properties).toEqual([
      { type: 'property', key: 'hermesEnabled', value: 'true' },
      SCANNER_OFF,
    ]);
  });

  it('adds both remove entries and declares the tools namespace', async () => {
    const { manifest } = await run([], manifestWith({}));

    const [application] = manifest.manifest.application ?? [];
    expect(application?.['meta-data']).toEqual([REMOVE_ML_KIT]);
    expect(application?.service).toEqual([REMOVE_MODULE_DEPENDENCIES]);
    expect(manifest.manifest.$['xmlns:tools']).toBe('http://schemas.android.com/tools');
  });

  it('keeps other entries and replaces an entry of the same name', async () => {
    const otherMetaData = { $: { 'android:name': 'other', 'android:value': '1' } };
    const otherService = { $: { 'android:name': '.OtherService' } };

    const { manifest } = await run(
      [],
      manifestWith({
        'meta-data': [
          { $: { 'android:name': ML_KIT, 'android:value': 'barcode_ui' } },
          otherMetaData,
        ],
        service: [otherService, { $: { 'android:name': MODULE_DEPENDENCIES } }],
      }),
    );

    const [application] = manifest.manifest.application ?? [];
    expect(application?.['meta-data']).toEqual([otherMetaData, REMOVE_ML_KIT]);
    expect(application?.service).toEqual([otherService, REMOVE_MODULE_DEPENDENCIES]);
  });

  it('changes nothing more when it runs twice, or again on its own output', async () => {
    const once = await run([], manifestWith({}));
    const expected = JSON.stringify(once);

    expect(JSON.stringify(await run([], manifestWith({}), 2))).toBe(expected);
    expect(JSON.stringify(await run(once.properties, once.manifest))).toBe(expected);
  });
});
