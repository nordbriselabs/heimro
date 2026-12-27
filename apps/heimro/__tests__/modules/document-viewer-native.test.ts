// Guard 6 of ADR-0060 §9, the part of the module: its native files read as text. CI builds neither
// Swift nor Kotlin, so these rules of §5 are checked on the sources: the provider is not exported,
// has its own authority and covers `document-out/` only; the Kotlin code grants read access to one
// URI and nothing else. Each rule is also run on a broken copy, so it is known to catch it.
import { describe, expect, it, jest } from '@jest/globals';

import { DOCUMENT_COPY_BASE_NAMES } from '../../services/documents/document-copies';

/** The parts of Node's `fs` the test uses; the app's types leave Node out (`tsconfig.json`). */
interface NodeFs {
  readdirSync(path: string, options: { recursive: true }): string[];
  readFileSync(path: string, encoding: 'utf8'): string;
}

/** The parts of Node's `path` the test uses. */
interface NodePath {
  dirname(path: string): string;
  join(...paths: string[]): string;
}

const { readdirSync, readFileSync } = jest.requireActual<NodeFs>('node:fs');
const { dirname, join } = jest.requireActual<NodePath>('node:path');

const AUTHORITY = '${applicationId}.documentviewer';

/**
 * The fixed names of ADR-0060 §6 a PDF copy may have, from the app's own list
 * (`document-copies.test.ts` pins it), so a name added there and not in the native code fails.
 */
const PDF_NAMES = DOCUMENT_COPY_BASE_NAMES.map((name) => `${name}.pdf`);

function moduleRoot(): string {
  const testPath = expect.getState().testPath;
  if (testPath === undefined) throw new Error('Jest names no test path');
  return join(dirname(testPath), '..', '..', 'modules', 'document-viewer');
}

const read = (...path: string[]): string => readFileSync(join(moduleRoot(), ...path), 'utf8');
const manifest = (): string => read('android', 'src', 'main', 'AndroidManifest.xml');
const pathsXml = (): string =>
  read('android', 'src', 'main', 'res', 'xml', 'document_viewer_paths.xml');

/** Every Kotlin file of the module, of every build type. */
function kotlinSources(): string[] {
  return readdirSync(join(moduleRoot(), 'android'), { recursive: true })
    .filter((file) => file.endsWith('.kt') || file.endsWith('.java'))
    .map((file) => read('android', file));
}

const withoutXmlComments = (xml: string): string => xml.replace(/<!--[\s\S]*?-->/g, '');

/** The opening tags of `xml` with their attributes, without comments and the XML declaration. */
function elementsOf(xml: string): { name: string; attributes: Record<string, string> }[] {
  return [
    ...withoutXmlComments(xml).matchAll(/<([A-Za-z][\w.:-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/g),
  ].map(([, name = '', text = '']) => ({
    name,
    attributes: Object.fromEntries(
      [...text.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(
        ([, key = '', double, single]) => [key, double ?? single ?? ''],
      ),
    ),
  }));
}

/** What the manifest breaks of ADR-0060 §5. */
function manifestViolations(xml: string): string[] {
  const elements = elementsOf(xml);
  const violations = elements
    .filter(({ name }) => name.startsWith('uses-permission') || name === 'queries')
    .map(({ name }) => name);
  const providers = elements.filter(({ name }) => name === 'provider');
  if (providers.length !== 1) violations.push('not one provider');
  for (const { attributes } of providers) {
    if (attributes['android:exported'] !== 'false') violations.push('exported');
    if (attributes['android:grantUriPermissions'] !== 'true') violations.push('grants');
    if (attributes['android:authorities'] !== AUTHORITY) violations.push('authority');
    // Its own subclass, never the library's class, which would merge with another library's entry.
    if (attributes['android:name'] !== '.DocumentViewerFileProvider') violations.push('class');
  }
  const resources = elements
    .filter(({ name }) => name === 'meta-data')
    .map(({ attributes }) => attributes['android:resource']);
  if (resources.join() !== '@xml/document_viewer_paths') violations.push('paths file');
  return violations;
}

/** Whether the paths XML has exactly one entry: a `<cache-path>` for `document-out/`. */
function isOnlyDocumentOut(xml: string): boolean {
  const [root, entry, ...others] = elementsOf(xml);
  return (
    root?.name === 'paths' &&
    entry?.name === 'cache-path' &&
    entry.attributes.path === 'document-out/' &&
    others.length === 0
  );
}

/** What Kotlin source may not name at all, comments included (ADR-0060 §5). */
const FORBIDDEN_IN_KOTLIN: readonly RegExp[] = [
  /FLAG_GRANT_WRITE_URI_PERMISSION/,
  /FLAG_GRANT_PERSISTABLE_URI_PERMISSION/,
  /FLAG_GRANT_PREFIX_URI_PERMISSION/,
  /ClipData/i,
  /createChooser/,
  /grantUriPermission/,
  /queryIntentActivities|resolveActivity/,
  // Another provider's authority: those of the Expo packages, or any other `<package>.<Name>`.
  /(?:Sharing|FileSystem|ImagePicker)FileProvider/,
  /packageName\s*\}?\.(?!documentviewer")/,
  /packageName\s*\+/,
  /content:\/\//,
];

const kotlinViolations = (source: string): string[] =>
  FORBIDDEN_IN_KOTLIN.filter((pattern) => pattern.test(source)).map(String);

describe('AndroidManifest.xml of document-viewer', () => {
  it('declares one own provider, not exported, under its own authority, and asks for nothing', () => {
    expect(manifestViolations(manifest())).toEqual([]);
  });

  it.each([
    ['an exported provider', 'android:exported="false"', 'android:exported="true"', 'exported'],
    ['no exported attribute', 'android:exported="false"', '', 'exported'],
    [
      'a commented-out attribute',
      'android:exported="false"',
      '><!-- android:exported="false" --',
      'exported',
    ],
    ['another authority', '.documentviewer"', '.SharingFileProvider"', 'authority'],
    ['a second authority', '.documentviewer"', '.documentviewer;other"', 'authority'],
    [
      'the class of the library',
      '.DocumentViewerFileProvider',
      'androidx.core.content.FileProvider',
      'class',
    ],
    [
      'another paths file',
      '@xml/document_viewer_paths',
      '@xml/sharing_provider_paths',
      'paths file',
    ],
    [
      'a permission',
      '<application>',
      '<uses-permission android:name="x"/><application>',
      'uses-permission',
    ],
    [
      'a permission from an SDK on',
      '<application>',
      '<uses-permission-sdk-23 android:name="x"/><application>',
      'uses-permission-sdk-23',
    ],
    ['a query', '<application>', '<queries><intent/></queries><application>', 'queries'],
    ['a second provider', '</application>', '<provider/></application>', 'not one provider'],
  ])('fails on %s', (_case, from, to, violation) => {
    const broken = manifest().replace(from, to);

    expect(broken).not.toBe(manifest());
    expect(manifestViolations(broken)).toContain(violation);
  });
});

describe('the paths XML of document-viewer', () => {
  it('has exactly one entry, a cache-path for document-out/', () => {
    expect(isOnlyDocumentOut(pathsXml())).toBe(true);
  });

  it.each([
    ['the whole cache', 'path="document-out/"', 'path="."'],
    ['another folder type', '<cache-path', '<files-path'],
    ['a second entry', '</paths>', '<files-path name="files" path="."/></paths>'],
    ['no entry', '<cache-path', '<!-- <cache-path'],
  ])('fails on %s', (_case, from, to) => {
    // The last case comments the entry out up to the end of the file's own closing tag.
    const broken = pathsXml()
      .replace(from, to)
      .replace(/(<!-- <cache-path[^>]*>)/, '$1 -->');

    expect(broken).not.toBe(pathsXml());
    expect(isOnlyDocumentOut(broken)).toBe(false);
  });
});

describe('the Kotlin source of document-viewer', () => {
  it('grants read access to its own URI and nothing else', () => {
    const sources = kotlinSources();

    expect(sources.length).toBeGreaterThan(0);
    expect(sources.flatMap(kotlinViolations)).toEqual([]);
    expect(sources.join('\n')).toContain('${context.packageName}.documentviewer"');
  });

  it.each([
    'intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)',
    'intent.addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)',
    'intent.addFlags(Intent.FLAG_GRANT_PREFIX_URI_PERMISSION)',
    'intent.clipData = data',
    'ClipData.newRawUri("", uri)',
    'Intent.createChooser(intent, null)',
    'context.grantUriPermission(name, uri, flag)',
    'context.packageManager.queryIntentActivities(intent, 0)',
    'FileProvider.getUriForFile(context, "${context.packageName}.SharingFileProvider", file)',
    'val authority = "${context.packageName}.other"',
    'val authority = context.packageName + ".other"',
    'Uri.parse("content://other/file")',
  ])('would fail on %s', (code) => {
    expect(kotlinViolations(code)).not.toEqual([]);
  });
});

describe('the native path check of document-viewer', () => {
  it.each([
    [
      'Kotlin',
      [
        'android',
        'src',
        'main',
        'java',
        'expo',
        'modules',
        'documentviewer',
        'DocumentViewerModule.kt',
      ],
    ],
    ['Swift', ['ios', 'DocumentViewerModule.swift']],
  ])('accepts exactly the PDF names of ADR-0060 §6 in %s', (_language, path) => {
    const names = [...read(...path).matchAll(/"([^"]*\.(?:pdf|jpg|partial)[^"]*)"/g)].map(
      ([, name]) => name,
    );

    expect(names).toEqual(PDF_NAMES);
  });
});
