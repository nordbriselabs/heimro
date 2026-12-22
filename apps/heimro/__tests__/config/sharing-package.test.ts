// Guards 1 to 3 of ADR-0044 for `expo-sharing`: only the one adapter imports it, and only the two
// calls that open no connection; it is built from source, its config plugin stays unused; and the
// installed version is the one whose sources were read. A failure of the version check means:
// repeat "What was checked" for the new version and record it, then change this test.
//
// Every source file under `apps/heimro` is parsed with the TypeScript compiler, as in
// `svg-allowlist.test.ts`, so comments and multi-line imports neither hide nor fake an import.
import { describe, expect, it, jest } from '@jest/globals';
import ts from 'typescript';

import appJson from '../../app.json';
import packageJson from '../../package.json';

/** The parts of Node's `fs` the test uses; the app's types leave Node out (`tsconfig.json`). */
interface NodeFs {
  readdirSync(
    path: string,
    options: { withFileTypes: true },
  ): { name: string; isDirectory(): boolean; isFile(): boolean }[];
  readFileSync(path: string, encoding: 'utf8'): string;
}

/** The parts of Node's `path` the test uses. */
interface NodePath {
  dirname(path: string): string;
  extname(path: string): string;
  join(...paths: string[]): string;
  relative(from: string, to: string): string;
  resolve(...paths: string[]): string;
}

const { readdirSync, readFileSync } = jest.requireActual<NodeFs>('node:fs');
const { dirname, extname, join, relative, resolve } = jest.requireActual<NodePath>('node:path');

const PACKAGE = 'expo-sharing';

/** Checked in ADR-0044 "What was checked". */
const CHECKED_VERSION = '58.0.24';

/** The one file that may import the package. */
const ADAPTER = join('services', 'backup', 'expo-share-zip.ts');

/** The calls without network code (ADR-0044 decision 2). */
const ALLOWED_NAMES: ReadonlySet<string> = new Set(['shareAsync', 'isAvailableAsync']);

const SOURCE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
]);

/** Folders directly in `apps/heimro` the scan skips: the tests and generated output. */
const SKIPPED_TOP_LEVEL_FOLDERS: ReadonlySet<string> = new Set(['__tests__', '.expo', '.turbo']);

const namesPackage = (text: string): boolean => text === PACKAGE || text.startsWith(`${PACKAGE}/`);

/** Whether `node` is a static import of the package with allowed names only, or of types only. */
function isAllowedImport(node: ts.ImportDeclaration, specifier: string): boolean {
  const clause = node.importClause;
  if (specifier !== PACKAGE || clause === undefined) return false;
  if (clause.isTypeOnly) return true;
  const bindings = clause.namedBindings;
  if (clause.name !== undefined || bindings === undefined || !ts.isNamedImports(bindings)) {
    return false;
  }
  return bindings.elements.every(
    (element) =>
      element.isTypeOnly || ALLOWED_NAMES.has((element.propertyName ?? element.name).text),
  );
}

/** How many uses of the package `text` holds, and how many of them are forbidden anywhere. */
function usesOf(fileName: string, text: string): { all: number; forbidden: number } {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const allowed = new Set<ts.Node>();
  const uses = { all: 0, forbidden: 0 };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const { moduleSpecifier } = node;
      if (isAllowedImport(node, moduleSpecifier.text)) allowed.add(moduleSpecifier);
    }
    if (ts.isStringLiteralLike(node) && namesPackage(node.text)) {
      uses.all += 1;
      if (!allowed.has(node)) uses.forbidden += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return uses;
}

function sourceFiles(folder: string, depth = 0): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      const skipped =
        entry.name === 'node_modules' || (depth === 0 && SKIPPED_TOP_LEVEL_FOLDERS.has(entry.name));
      return skipped ? [] : sourceFiles(path, depth + 1);
    }
    return entry.isFile() && SOURCE_EXTENSIONS.has(extname(entry.name)) ? [path] : [];
  });
}

/** `apps/heimro`: two folders above this test file. */
function appRoot(): string {
  const testPath = expect.getState().testPath;
  if (testPath === undefined) throw new Error('Jest names no test path');
  return resolve(dirname(testPath), '..', '..');
}

describe('the API of expo-sharing (ADR-0044, guard 1)', () => {
  it('is imported by the share adapter only, and only the allowed calls', () => {
    const root = appRoot();
    const uses = sourceFiles(root)
      .map((file) => ({
        file: relative(root, file),
        ...usesOf(file, readFileSync(file, 'utf8')),
      }))
      .filter(({ all }) => all > 0);

    expect(uses).toEqual([{ file: ADAPTER, all: 1, forbidden: 0 }]);
  });

  it.each([
    `import { shareAsync, isAvailableAsync } from '${PACKAGE}';`,
    `import { shareAsync as share } from '${PACKAGE}';`,
    `import type { SharingOptions } from '${PACKAGE}';`,
    `import { shareAsync, type SharingOptions } from '${PACKAGE}';`,
    `// import * as Sharing from '${PACKAGE}';`,
  ])('allows %s', (code) => {
    expect(usesOf('fixture.ts', code).forbidden).toBe(0);
  });

  it.each([
    `import { getResolvedSharedPayloadsAsync } from '${PACKAGE}';`,
    `import { useIncomingShare as shareAsync } from '${PACKAGE}';`,
    `import * as Sharing from '${PACKAGE}';`,
    `import Sharing from '${PACKAGE}';`,
    `import '${PACKAGE}';`,
    `import { shareAsync } from '${PACKAGE}/build/Sharing';`,
    `export { shareAsync } from '${PACKAGE}';`,
    `export * from '${PACKAGE}';`,
    `const sharing = require('${PACKAGE}');`,
    `const sharing = import('${PACKAGE}');`,
    'const sharing = import(`' + PACKAGE + '`);',
    `const name = '${PACKAGE}';`,
  ])('fails on %s', (code) => {
    expect(usesOf('fixture.ts', code).forbidden).toBe(1);
  });
});

describe('the configuration of expo-sharing (ADR-0044, guard 2)', () => {
  const { autolinking } = packageJson.expo;

  it('is built from source on Android and iOS', () => {
    const matches = (patterns: string[]): boolean =>
      patterns.some((entry) => new RegExp(`^(?:${entry})$`).test(PACKAGE));

    expect(matches(autolinking.android.buildFromSource)).toBe(true);
    expect(matches(autolinking.ios.buildFromSource)).toBe(true);
    // An `apple` key would replace the `ios` one.
    expect(autolinking).not.toHaveProperty('apple');
  });

  it('has no config plugin in app.json, which could turn on its receiving side', () => {
    const plugins = (appJson.expo.plugins as readonly unknown[]).map((plugin) =>
      Array.isArray(plugin) ? (plugin as unknown[])[0] : plugin,
    );

    expect(plugins).not.toContain(PACKAGE);
    expect(appJson.expo.ios).not.toHaveProperty('usesIcloudStorage');
  });
});

describe('the version of expo-sharing (ADR-0044, guard 3)', () => {
  it('is the checked one and fits what the Expo SDK asks for', () => {
    const modules = resolve(appRoot(), '..', '..', 'node_modules');
    const read = (...path: string[]): Record<string, string> =>
      JSON.parse(readFileSync(join(modules, ...path), 'utf8')) as Record<string, string>;
    const range = read('expo', 'bundledNativeModules.json')[PACKAGE];

    expect(read(PACKAGE, 'package.json').version).toBe(CHECKED_VERSION);
    expect(range).toBe(`~${CHECKED_VERSION}`);
    expect(packageJson.dependencies[PACKAGE]).toBe(range);
  });
});
