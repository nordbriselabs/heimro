// `ACCESS_NETWORK_STATE` is blocked in release builds only (ADR-0045): the local config plugin
// writes the block into the app's release manifest, because the dev launcher of the development
// build needs the permission. These tests run the plugin on a temporary Android project and hold
// the build profiles to what the block relies on.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  AndroidConfig,
  compileModsAsync,
  type ConfigPlugin,
  type ExportedConfig,
  withFinalizedMod,
  withPlugins,
} from 'expo/config-plugins';

import appJson from '../../app.json';
import easJson from '../../eas.json';
import prepared from './app-json-with-camera.json';

type Config = Parameters<ConfigPlugin>[0];

const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } =
  jest.requireActual<{
    existsSync(path: string): boolean;
    mkdirSync(path: string, options: { recursive: true }): void;
    mkdtempSync(prefix: string): string;
    readFileSync(path: string, encoding: 'utf8'): string;
    rmSync(path: string, options: { recursive: true; force: true }): void;
    writeFileSync(path: string, text: string): void;
  }>('node:fs');
const { dirname, join, resolve } = jest.requireActual<{
  dirname(path: string): string;
  join(...paths: string[]): string;
  resolve(...paths: string[]): string;
}>('node:path');
const { tmpdir } = jest.requireActual<{ tmpdir(): string }>('node:os');
const withCameraOffline = jest.requireActual<ConfigPlugin>('../../plugins/with-camera-offline');

const PERMISSION = 'android.permission.ACCESS_NETWORK_STATE';
const REMOVED = { $: { 'android:name': PERMISSION, 'tools:node': 'remove' } };
const ANDROID_NAMESPACE = 'xmlns:android="http://schemas.android.com/apk/res/android"';
const MAIN_MANIFEST = `<manifest ${ANDROID_NAMESPACE}>
  <uses-permission android:name="android.permission.INTERNET"/>
  <application android:name=".MainApplication"/>
</manifest>`;

/** `apps/heimro`: two folders above this test file. */
function appRoot(): string {
  const testPath = expect.getState().testPath;
  if (testPath === undefined) throw new Error('Jest names no test path');
  return resolve(dirname(testPath), '..', '..');
}

describe('the release manifest (ADR-0045)', () => {
  let project: string;
  let mainPath: string;
  let releasePath: string;

  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'heimro-prebuild-'));
    const sources = join(project, 'android', 'app', 'src');
    mainPath = join(sources, 'main', 'AndroidManifest.xml');
    releasePath = join(sources, 'release', 'AndroidManifest.xml');
    mkdirSync(dirname(mainPath), { recursive: true });
    writeFileSync(mainPath, MAIN_MANIFEST);
    writeFileSync(join(project, 'android', 'gradle.properties'), 'hermesEnabled=true\n');
  });

  afterEach(() => {
    rmSync(project, { recursive: true, force: true });
  });

  /** Writes the native files, as a prebuild does. */
  async function prebuild(config: ExportedConfig): Promise<void> {
    await compileModsAsync(config, { projectRoot: project, platforms: ['android'] });
  }

  const withPlugin = () => withCameraOffline({ name: 'Heimro', slug: 'wallory' });
  const readRelease = () => AndroidConfig.Manifest.readAndroidManifestAsync(releasePath);

  function writeRelease(text: string): void {
    mkdirSync(dirname(releasePath), { recursive: true });
    writeFileSync(releasePath, text);
  }

  it('is created and removes the permission, which the main manifest never names', async () => {
    await prebuild(withPlugin());

    const { manifest } = await readRelease();
    expect(manifest['uses-permission']).toEqual([REMOVED]);
    expect(manifest.$).toEqual({
      'xmlns:android': 'http://schemas.android.com/apk/res/android',
      'xmlns:tools': 'http://schemas.android.com/tools',
    });
    const main = readFileSync(mainPath, 'utf8');
    expect(main).toContain('android.permission.INTERNET');
    expect(main).not.toContain('ACCESS_NETWORK_STATE');
  });

  it('keeps the other content of a release manifest and replaces a request for it', async () => {
    writeRelease(`<manifest ${ANDROID_NAMESPACE}>
      <uses-permission android:name="${PERMISSION}"/>
      <uses-permission android:name="android.permission.VIBRATE"/>
      <uses-permission android:name="${PERMISSION}"/>
      <application android:label="release"/>
    </manifest>`);

    await prebuild(withPlugin());

    const { manifest } = await readRelease();
    expect(manifest['uses-permission']).toEqual([
      { $: { 'android:name': 'android.permission.VIBRATE' } },
      REMOVED,
    ]);
    expect(manifest.application).toEqual([{ $: { 'android:label': 'release' } }]);
  });

  it('does not change when the plugin runs twice or the prebuild runs again', async () => {
    await prebuild(withPlugin());
    const once = readFileSync(releasePath, 'utf8');

    await prebuild(withCameraOffline(withPlugin()));

    expect(readFileSync(releasePath, 'utf8')).toBe(once);
  });

  // Finalized mods run after every other kind, and those of later plugins before earlier ones.
  it('is written after the step of a later plugin that replaces the file', async () => {
    const config = withFinalizedMod(withPlugin(), [
      'android',
      (modConfig) => {
        writeRelease(`<manifest ${ANDROID_NAMESPACE}/>`);
        return modConfig;
      },
    ]);

    await prebuild(config);

    expect((await readRelease()).manifest['uses-permission']).toEqual([REMOVED]);
  });

  it.each([
    ['is no XML', 'not xml'],
    ['is empty', ''],
    ['has another root element', '<resources/>'],
  ])('stops the prebuild when the existing file %s', async (_case, text) => {
    writeRelease(text);

    await expect(prebuild(withPlugin())).rejects.toThrow();
    expect(readFileSync(releasePath, 'utf8')).toBe(text);
  });

  it('stops the prebuild when the file cannot be written', async () => {
    writeFileSync(dirname(releasePath), 'a file where the folder belongs');

    await expect(prebuild(withPlugin())).rejects.toThrow();
  });

  // Only the plugin's own step runs here: the other plugins of the text need a whole project.
  it('comes out of the prepared app.json', async () => {
    const { plugins, ...rest } = JSON.parse(JSON.stringify(prepared.expo)) as Config & {
      plugins: (string | [string, unknown])[];
    };
    const config: ExportedConfig = withPlugins(
      { ...rest, _internal: { projectRoot: appRoot() } },
      plugins,
    );
    const finalized = config.mods?.android?.finalized;

    await prebuild({ name: 'Heimro', slug: 'wallory', mods: { android: { finalized } } });

    expect((await readRelease()).manifest['uses-permission']).toEqual([REMOVED]);
  });

  it('is not there without the plugin', async () => {
    await prebuild({ name: 'Heimro', slug: 'wallory' });

    expect(existsSync(releasePath)).toBe(false);
  });
});

describe('app.json (ADR-0045)', () => {
  // A block here lands in the main manifest and hits the development build too. The app.json text
  // of #307 still had it.
  it.each([
    ['app.json', appJson],
    ['the prepared app.json', prepared],
  ])('does not name the permission in %s', (_name, config) => {
    expect(JSON.stringify(config)).not.toContain('ACCESS_NETWORK_STATE');
  });
});

/** The parts of an EAS build profile that decide the build type. */
interface BuildProfile {
  extends?: string;
  distribution?: string;
  autoIncrement?: boolean;
  developmentClient?: boolean;
  config?: string;
  env?: Record<string, string>;
  android?: Omit<BuildProfile, 'extends' | 'android'> & {
    buildType?: string;
    gradleCommand?: string;
  };
}

/** Why the Android build of a profile may not be a release build without the dev launcher. */
function releaseProblems(profiles: Record<string, BuildProfile>, name: string): string[] {
  const profile = profiles[name];
  if (profile === undefined) return [`no profile ${name}`];
  const { android = {} } = profile;
  const problems: string[] = [];
  if (profile.developmentClient === true || android.developmentClient === true) {
    problems.push('developmentClient');
  }
  if (/debug|development/i.test(android.buildType ?? '')) problems.push('buildType');
  if (android.gradleCommand !== undefined && !/Release\b/.test(android.gradleCommand)) {
    problems.push('gradleCommand');
  }
  // A custom build runs its own commands, which this check cannot read.
  if (profile.config !== undefined || android.config !== undefined) problems.push('config');
  if (/configureInRelease/.test(JSON.stringify([profile.env, android.env]))) problems.push('env');
  return profile.extends === undefined
    ? problems
    : [...problems, ...releaseProblems(profiles, profile.extends)];
}

describe('preview and production are release builds without the dev launcher (ADR-0045)', () => {
  it.each(['preview', 'production'])('%s in eas.json', (name) => {
    expect(releaseProblems(easJson.build, name)).toEqual([]);
  });

  it.each<[string, BuildProfile]>([
    ['developmentClient', { developmentClient: true }],
    ['developmentClient', { android: { developmentClient: true } }],
    ['developmentClient', { extends: 'development' }],
    ['buildType', { android: { buildType: 'debug' } }],
    ['gradleCommand', { android: { gradleCommand: ':app:assembleDebug' } }],
    ['gradleCommand', { android: { gradleCommand: ':app:assembleDebugOptimized' } }],
    ['config', { config: 'custom.yml' }],
    ['env', { env: { 'ORG_GRADLE_PROJECT_expo.devlauncher.configureInRelease': 'true' } }],
    ['no profile missing', { extends: 'missing' }],
  ])('would notice %s in %j', (problem, profile) => {
    const profiles = { development: { developmentClient: true }, preview: profile };

    expect(releaseProblems(profiles, 'preview')).toEqual([problem]);
  });

  it('allows an explicit release build', () => {
    const android = { buildType: 'apk', gradleCommand: ':app:assembleRelease' };

    expect(releaseProblems({ preview: { android } }, 'preview')).toEqual([]);
  });

  // `expo.devlauncher.configureInRelease=true` puts the dev launcher's code into release builds.
  it('no config file or plugin turns the dev launcher on in release builds', () => {
    for (const path of ['app.json', 'eas.json', 'package.json', 'plugins/with-camera-offline.js']) {
      expect(readFileSync(join(appRoot(), path), 'utf8')).not.toContain('configureInRelease');
    }
    expect(JSON.stringify(prepared)).not.toContain('configureInRelease');
  });
});
