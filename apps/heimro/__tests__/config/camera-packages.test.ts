// Reads the installed `expo-camera` and `expo-image-picker` and fails when an update brings another
// Google library, switch, forced artifact, CameraX version or manifest entry (ADR-0037 §4 points 2
// and 3). A failure means: repeat the ADR's offline check for the new version, then change this
// test. Never widen a list here without that check.
import { describe, expect, it, jest } from '@jest/globals';
import { AndroidConfig, compileModsAsync, type ConfigPlugin } from 'expo/config-plugins';

import packageJson from '../../package.json';

/** The parts of Node's `fs` the test uses; the app's types leave Node out (`tsconfig.json`). */
interface NodeFs {
  existsSync(path: string): boolean;
  readdirSync(path: string, options: { recursive: true; encoding: 'utf8' }): string[];
  readFileSync(path: string, encoding: 'utf8'): string;
}

/** The parts of Node's `path` the test uses. */
interface NodePath {
  basename(path: string): string;
  dirname(path: string): string;
  join(...paths: string[]): string;
  resolve(...paths: string[]): string;
}

const { existsSync, readdirSync, readFileSync } = jest.requireActual<NodeFs>('node:fs');
const { basename, dirname, join, resolve } = jest.requireActual<NodePath>('node:path');
const withCameraOffline = jest.requireActual<ConfigPlugin>('../../plugins/with-camera-offline');

/** The switches the app sets to `false`: the `expo-camera` plugin option and the local plugin. */
const SWITCHES_OFF = [
  'expo.camera.barcode-scanner-enabled',
  'expo.camera.document-scanner-enabled',
];

/** Checked in ADR-0037 "Check: CameraX". */
const CHECKED_CAMERAX_VERSION = '1.6.0';

/** Dependencies `expo-camera` may add without a switch, all checked in ADR-0037. */
const ALLOWED_CAMERA_DEPENDENCIES = [
  /^androidx\.camera:camera-(core|camera2|lifecycle|video|view|extensions):/,
  /^androidx\.core:/,
  /^androidx\.appcompat:/,
  /^androidx\.exifinterface:/,
];

/** `apps/heimro`: two folders above this test file. */
function appRoot(): string {
  const testPath = expect.getState().testPath;
  if (testPath === undefined) throw new Error('Jest names no test path');
  return resolve(dirname(testPath), '..', '..');
}

/** The folder of an installed package, in the app's or the workspace's `node_modules`. */
function packageFolder(name: string): string {
  const app = join(appRoot(), 'node_modules', name);
  return existsSync(app) ? app : join(appRoot(), '..', '..', 'node_modules', name);
}

function readPackageFile(name: string, ...path: string[]): string {
  return readFileSync(join(packageFolder(name), ...path), 'utf8');
}

/** One dependency inside `dependencies {}`; `via` is the switch that decides it, if there is one. */
interface GradleDependency {
  configuration: string;
  coordinate: string;
  via: string | null;
}

interface GradleBuild {
  switches: string[];
  dependencies: GradleDependency[];
  forced: string[];
  /** The value of `camerax_version`, or null if the build file has none. */
  cameraxVersion: string | null;
  /** Lines and coordinates this reader does not understand; any of them fails the test. */
  unknown: string[];
}

const COORDINATE = /["']([\w.-]+:[\w.-]+(?::[^"':\s]+)?)["']/g;

/** The text between the braces that open at the end of `match`, and the text around it. */
function cutBlock(text: string, start: number, bodyStart: number) {
  let depth = 1;
  let end = bodyStart;
  while (end < text.length && depth > 0) {
    // `${…}` in a string opens and closes in pairs, so it does not disturb the count.
    if (text[end] === '{') depth += 1;
    if (text[end] === '}') depth -= 1;
    end += 1;
  }
  return { body: text.slice(bodyStart, end - 1), rest: text.slice(0, start) + text.slice(end) };
}

/** Reads the parts of a `build.gradle` that decide which libraries are linked. */
function readGradleBuild(source: string): GradleBuild {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
  const unknown: string[] = [];

  // def flag = findProperty('key')
  const propertyOf = new Map<string, string>();
  for (const [, variable = '', key = ''] of text.matchAll(
    /def (\w+) = findProperty\(['"]([^'"]+)['"]\)/g,
  )) {
    propertyOf.set(variable, key);
  }
  const switches = [...propertyOf.values()];
  // Every other way to read a property is a switch this reader would miss.
  const reads = text.match(/\b(findProperty|hasProperty|getProperty|gradleProperty)\b/g) ?? [];
  if (reads.length !== switches.length) unknown.push('another way to read a Gradle property');

  // def isFlagEnabled = (flag ?: "true").toString() != "false"
  const switchOfCondition = new Map<string, string>();
  for (const [, condition = '', variable = ''] of text.matchAll(
    /def (\w+) = \((\w+) \?: "true"\)\.toString\(\) != "false"/g,
  )) {
    const key = propertyOf.get(variable);
    if (key !== undefined) switchOfCondition.set(condition, key);
  }

  const starts = [...text.matchAll(/\bdependencies\s*\{/g)];
  const [first] = starts;
  if (first === undefined || starts.length !== 1) {
    unknown.push(`${starts.length} dependencies blocks`);
  }
  const at = first?.index ?? text.length;
  const { body, rest } = cutBlock(text, at, at + (first?.[0].length ?? 0));

  // Outside the block a coordinate may only be forced.
  const forced = [...rest.matchAll(/resolutionStrategy\.force[ (]+(["'][^\n]*)/g)].flatMap(
    ([, list = '']) => [...list.matchAll(COORDINATE)].map(([, coordinate = '']) => coordinate),
  );
  const outside = [...rest.matchAll(COORDINATE)].map(([, coordinate = '']) => coordinate);
  if (outside.length !== forced.length) unknown.push(`outside dependencies: ${outside.join(', ')}`);
  if (
    (rest.match(/\bforce\b/g) ?? []).length >
    (rest.match(/resolutionStrategy\.force\b/g) ?? []).length
  ) {
    unknown.push('another form of force');
  }
  // Another script can add dependencies this reader never sees.
  if (/\bapply\b[\s({[]*from\b/.test(rest)) unknown.push('apply from another script');

  let cameraxVersion: string | null = null;
  const switchOfConfiguration = new Map<string, string>();
  const dependencies: GradleDependency[] = [];
  for (const line of body.split('\n').map((part) => part.trim())) {
    if (line === '' || line === '}') continue;
    const version = /^def camerax_version = "([^"]+)"$/.exec(line);
    // def configuration = isFlagEnabled ? "implementation" : "compileOnly"
    const choice = /^def (\w+) = (\w+) \? "implementation" : "compileOnly"$/.exec(line);
    const added = /^add\((\w+), "([^"]+)"\)$/.exec(line);
    const plain = /^(\w+)[ (]+["']([^"']+)["']\)?$/.exec(line);
    const key = switchOfCondition.get(choice?.[2] ?? '');
    if (version !== null) {
      cameraxVersion = version[1] ?? null;
    } else if (choice !== null && key !== undefined) {
      switchOfConfiguration.set(choice[1] ?? '', key);
    } else if (added !== null || plain !== null) {
      const [, configuration = '', coordinate = ''] = added ?? plain ?? [];
      const via = added === null ? null : (switchOfConfiguration.get(configuration) ?? null);
      dependencies.push({ configuration, coordinate, via });
    } else if (!/^if \(project\.findProject\(':[\w-]+'\)\) \{$/.test(line) && !isTestLine(line)) {
      unknown.push(line);
    }
  }
  return { switches, dependencies, forced, cameraxVersion, unknown };
}

const TEST_CONFIGURATION = /^(test|androidTest)[A-Z]\w*$/;

/** A dependency of the module's own tests, in any form; it never reaches the app. */
function isTestLine(line: string): boolean {
  return TEST_CONFIGURATION.test(/^\w+/.exec(line)?.[0] ?? '');
}

/** What is wrong with `expo-camera`'s build file; empty for the checked state. */
function cameraBuildProblems(source: string): string[] {
  const build = readGradleBuild(source);
  const problems = build.unknown.map((what) => `not understood: ${what}`);
  for (const key of build.switches) {
    if (!SWITCHES_OFF.includes(key)) problems.push(`switch ${key} is not turned off`);
  }
  for (const { configuration, coordinate, via } of build.dependencies) {
    const allowed =
      TEST_CONFIGURATION.test(configuration) ||
      via !== null ||
      ALLOWED_CAMERA_DEPENDENCIES.some((pattern) => pattern.test(coordinate));
    if (!allowed) problems.push(`${configuration} ${coordinate} has no switch`);
  }
  if (build.cameraxVersion !== CHECKED_CAMERAX_VERSION) {
    problems.push(`CameraX ${build.cameraxVersion ?? 'without a version'} is not checked`);
  }
  for (const { coordinate } of build.dependencies) {
    if (/^androidx\.camera:/.test(coordinate) && !coordinate.endsWith(':${camerax_version}')) {
      problems.push(`${coordinate} has its own version`);
    }
  }
  if (build.forced.join() !== 'com.google.guava:listenablefuture:1.0') {
    problems.push(`forced: ${build.forced.join(', ')}`);
  }
  return problems;
}

/** The runtime dependencies of the prebuilt Android library in `local-maven-repo/`. */
function prebuiltRuntimeDependencies(name: string): string[] {
  const repository = join(packageFolder(name), 'local-maven-repo');
  const files = readdirSync(repository, { recursive: true, encoding: 'utf8' }).filter((path) =>
    path.endsWith('.module'),
  );
  expect(files).toHaveLength(1);
  const metadata = JSON.parse(readFileSync(join(repository, files[0] ?? ''), 'utf8')) as {
    variants: {
      name: string;
      attributes: Record<string, string>;
      dependencies?: { group: string; module: string }[];
    }[];
  };
  const runtime = metadata.variants.filter(
    ({ attributes }) =>
      attributes['org.gradle.usage'] === 'java-runtime' &&
      attributes['org.gradle.category'] === 'library',
  );
  expect(runtime).toHaveLength(1);
  return (runtime[0]?.dependencies ?? []).map(({ group, module }) => `${group}:${module}`);
}

/** An element as `readAndroidManifestAsync` returns it. */
interface XmlElement {
  $?: Record<string, string>;
  [child: string]: unknown;
}

/** Every element below `element`, at any depth, as `[tag, attributes]`. */
function elementsBelow(element: XmlElement): [string, Record<string, string>][] {
  return Object.entries(element).flatMap(([tag, children]) =>
    tag !== '$' && Array.isArray(children)
      ? (children as (XmlElement | string)[]).flatMap((child) =>
          typeof child === 'string'
            ? []
            : [[tag, child.$ ?? {}] as [string, Record<string, string>], ...elementsBelow(child)],
        )
      : [],
  );
}

/** Every element under `<application>` in the package's source manifest. */
async function applicationElements(name: string): Promise<[string, Record<string, string>][]> {
  const manifest = await AndroidConfig.Manifest.readAndroidManifestAsync(
    join(packageFolder(name), 'android', 'src', 'main', 'AndroidManifest.xml'),
  );
  return (manifest.manifest.application ?? []).flatMap((application) =>
    elementsBelow(application as unknown as XmlElement),
  );
}

/**
 * The elements the manifest merger can drop by name. Others, such as the `<action>` of an intent
 * filter, go with the element that holds them.
 */
const COMPONENT_TAGS = [
  'service',
  'meta-data',
  'activity',
  'activity-alias',
  'receiver',
  'provider',
];

/** The components of `elements` with a `com.google.` name, as `<tag> <name>`. */
function googleEntries(elements: [string, Record<string, string>][]): string[] {
  return elements
    .filter(([tag]) => COMPONENT_TAGS.includes(tag))
    .map(([tag, attributes]) => `${tag} ${attributes['android:name'] ?? ''}`)
    .filter((entry) => entry.includes(' com.google.'));
}

/** The entries the local plugin removes from the merged manifest, as `<tag> <name>`. */
async function removedEntries(): Promise<string[]> {
  const compiled = await compileModsAsync(withCameraOffline({ name: 'Heimro', slug: 'wallory' }), {
    projectRoot: '/no-such-project',
    platforms: ['android'],
    introspect: true,
  });
  const manifest: AndroidConfig.Manifest.AndroidManifest =
    compiled._internal?.modResults.android.manifest;
  const [application] = manifest.manifest.application ?? [];
  return elementsBelow(application as unknown as XmlElement)
    .filter(([, attributes]) => attributes['tools:node'] === 'remove')
    .map(([tag, attributes]) => `${tag} ${attributes['android:name'] ?? ''}`);
}

/** Whether one entry of `patterns` fully matches the name, as Kotlin's `Regex.matches` does. */
function buildsFromSource(patterns: string[], name: string): boolean {
  return patterns.some((entry) => new RegExp(`^(?:${entry})$`).test(name));
}

describe('expo-camera is built from source (ADR-0037 §1 point 3)', () => {
  const { android, ios } = packageJson.expo.autolinking;

  it('has a prebuilt Android library that links the scanners, so the source build is needed', () => {
    expect(
      prebuiltRuntimeDependencies('expo-camera').filter((name) => name.startsWith('com.google.')),
    ).toEqual([
      'com.google.android.gms:play-services-code-scanner',
      'com.google.mlkit:barcode-scanning',
      'com.google.android.gms:play-services-mlkit-document-scanner',
    ]);
  });

  // The Gradle project name is the package folder's name (`convertPackageToProjectName`), as long
  // as the package names no projects of its own.
  it('matches the Gradle project name and the iOS package name', () => {
    const projectName = basename(packageFolder('expo-camera'));
    const moduleConfig = JSON.parse(readPackageFile('expo-camera', 'expo-module.config.json')) as {
      android: Record<string, unknown>;
    };

    expect(Object.keys(moduleConfig.android).sort()).toEqual(['modules', 'publication']);
    expect(existsSync(join(packageFolder('expo-camera'), 'android', 'build.gradle'))).toBe(true);
    expect(buildsFromSource(android.buildFromSource, projectName)).toBe(true);
    expect(buildsFromSource(ios.buildFromSource, projectName)).toBe(true);
  });

  // `expo-modules-autolinking` takes an `apple` key instead of `ios`.
  it('has no apple key that would replace the iOS list', () => {
    expect(packageJson.expo.autolinking).not.toHaveProperty('apple');
  });

  it('would notice an entry that does not match', () => {
    expect(buildsFromSource(['camera', 'expo-camera-x', 'expo-sharing'], 'expo-camera')).toBe(
      false,
    );
    expect(buildsFromSource(['expo-sharing', 'expo-.*'], 'expo-camera')).toBe(true);
  });
});

describe('build.gradle of expo-camera (ADR-0037 §4 point 3)', () => {
  const source = readPackageFile('expo-camera', 'android', 'build.gradle');

  it('links only checked libraries, everything from Google behind a switch that is off', () => {
    expect(cameraBuildProblems(source)).toEqual([]);

    const build = readGradleBuild(source);
    expect([...build.switches].sort()).toEqual(SWITCHES_OFF);
    expect(build.dependencies.filter(({ via }) => via !== null)).toHaveLength(4);
  });

  const inDependencies = (line: string) =>
    source.replace('dependencies {', `dependencies {\n  ${line}`);
  const outside = (line: string) => `${source}\n${line}\n`;

  it.each([
    ['a library without a switch', inDependencies('implementation "com.google.zxing:core:3.5.3"')],
    ['a call with parentheses', inDependencies("api('com.google.mlkit:common:18.0.0')")],
    ['an unknown configuration', inDependencies('add(other, "com.google.mlkit:common:18.0.0")')],
    ['a form it cannot read', inDependencies('implementation libs.mlkit')],
    ['a multi-line form', inDependencies('implementation(\n"com.google.mlkit:common:18.0.0"\n)')],
    ['a new CameraX artifact', inDependencies('api "androidx.camera:camera-x:${camerax_version}"')],
    [
      'a CameraX artifact of its own version',
      inDependencies('api "androidx.camera:camera-core:2"'),
    ],
    ['another CameraX version', source.replace('"1.6.0"', '"1.7.0"')],
    ['no CameraX version', source.replace('def camerax_version', 'def other_version')],
    ['a new switch', outside("def x = findProperty('expo.camera.text-scanner-enabled')")],
    ['another way to read a switch', outside("def x = project.hasProperty('expo.camera.x')")],
    ['a switch that no longer decides', source.replaceAll('!= "false"', '!= "off"')],
    ['a second forced artifact', outside('resolutionStrategy.force "com.google.a:b:1.0"')],
    ['a force block', outside('resolutionStrategy { force "com.google.a:b:1.0" }')],
    ['a second dependencies block', outside('dependencies {\n  implementation "a:b:1"\n}')],
    ['another script', outside("apply from: 'x.gradle'")],
    ['another script in a call', outside("apply(from: 'x.gradle')")],
    ['another script in a block', outside("apply {\n  from 'x.gradle'\n}")],
    ['no dependencies block', source.replace('dependencies {', 'other {')],
    ['no forced artifact', source.replace('resolutionStrategy.force', 'println')],
  ])('fails on %s', (_case, changed) => {
    expect(changed).not.toBe(source);
    expect(cameraBuildProblems(changed).length).toBeGreaterThan(0);
  });

  it('ignores comments and test dependencies', () => {
    const changed = inDependencies(
      '// implementation "com.google.a:b:1"\n/* api "com.google.a:b:1" */\ntestImplementation libs.x',
    );

    expect(cameraBuildProblems(changed)).toEqual([]);
  });
});

describe('expo-image-picker has no Google library (ADR-0037 §4 point 3)', () => {
  it('neither in build.gradle nor in the prebuilt library', () => {
    const build = readGradleBuild(readPackageFile('expo-image-picker', 'android', 'build.gradle'));
    const fromSource = build.dependencies.map(({ coordinate }) => coordinate);
    const prebuilt = prebuiltRuntimeDependencies('expo-image-picker');

    expect(build).toMatchObject({ unknown: [], switches: [], forced: [] });
    expect(fromSource).toContain('com.vanniktech:android-image-cropper:4.7.0');
    expect(prebuilt).toContain('com.vanniktech:android-image-cropper');
    expect([...fromSource, ...prebuilt].filter((name) => name.startsWith('com.google.'))).toEqual(
      [],
    );
  });
});

describe('source manifests (ADR-0037 §4 point 3)', () => {
  it('have exactly the known Google entries, and the local plugin removes each', async () => {
    const camera = googleEntries(await applicationElements('expo-camera'));
    const picker = googleEntries(await applicationElements('expo-image-picker'));

    expect(camera).toEqual(['meta-data com.google.mlkit.vision.DEPENDENCIES']);
    expect(picker).toEqual(['service com.google.android.gms.metadata.ModuleDependencies']);
    expect(await removedEntries()).toEqual(expect.arrayContaining([...camera, ...picker]));
  });

  it('finds nested entries too', () => {
    const meta = { $: { 'android:name': 'com.google.nested' } };
    const service = { $: { 'android:name': '.Own' }, 'meta-data': [meta], label: ['text'] };

    expect(googleEntries(elementsBelow({ service: [service] }))).toEqual([
      'meta-data com.google.nested',
    ]);
  });

  it('keep the crop activities of the picker closed to other apps', async () => {
    const elements = await applicationElements('expo-image-picker');

    for (const name of [
      'com.canhub.cropper.CropImageActivity',
      'expo.modules.imagepicker.ExpoCropImageActivity',
    ]) {
      const activity = elements.find(
        ([tag, attributes]) => tag === 'activity' && attributes['android:name'] === name,
      );
      expect(activity?.[1]).toMatchObject({
        'android:exported': 'false',
        'tools:replace': 'android:exported',
      });
    }
  });
});
