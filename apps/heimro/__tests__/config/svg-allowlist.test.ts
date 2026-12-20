// The allowed API of `react-native-svg` (ADR-0042 decision 3): the app may import only the nine
// shape elements, by their own names, from the bare package in a static import, plus type-only
// imports. Everything else that can load the package fails: other names (the loaders such as
// `SvgUri`, `SvgXml` or the `Image` element can reach the network), a namespace import, a renamed
// default import, any subpath, `export … from`, `require`, dynamic `import()`, `import X =
// require(…)`, and as a catch-all every other string literal naming the package or a subpath.
//
// Every source file under `apps/heimro` is parsed with the TypeScript compiler, not matched with
// regular expressions, so comments and multi-line imports neither hide nor fake an import. The
// checker lives in this file on purpose: anywhere outside `__tests__/` its own package name
// literals would fail the catch-all. New names come only through a change to ADR-0042.
import { describe, expect, it, jest } from '@jest/globals';
import ts from 'typescript';

/** The parts of Node's `fs` the scan uses; the app's types leave Node out (`tsconfig.json`). */
interface NodeFs {
  readdirSync(
    path: string,
    options: { withFileTypes: true },
  ): { name: string; isDirectory(): boolean; isFile(): boolean }[];
  readFileSync(path: string, encoding: 'utf8'): string;
}

/** The parts of Node's `path` the scan uses. */
interface NodePath {
  dirname(path: string): string;
  extname(path: string): string;
  join(...paths: string[]): string;
  relative(from: string, to: string): string;
  resolve(...paths: string[]): string;
}

const { readdirSync, readFileSync } = jest.requireActual<NodeFs>('node:fs');
const { dirname, extname, join, relative, resolve } = jest.requireActual<NodePath>('node:path');

/** The package whose use is limited. */
const PACKAGE = 'react-native-svg';

/** The names ADR-0042 allows, checked as the imported name, never as the local alias. */
const ALLOWED_NAMES: ReadonlySet<string> = new Set([
  'Svg',
  'G',
  'Line',
  'Polyline',
  'Path',
  'Circle',
  'Rect',
  'Text',
  'TSpan',
]);

/** The source files the scan parses, with the script kind the compiler parses them as. */
const SCRIPT_KINDS: Readonly<Record<string, ts.ScriptKind>> = {
  '.ts': ts.ScriptKind.TS,
  '.tsx': ts.ScriptKind.TSX,
  '.mts': ts.ScriptKind.TS,
  '.cts': ts.ScriptKind.TS,
  '.js': ts.ScriptKind.JS,
  '.jsx': ts.ScriptKind.JSX,
  '.mjs': ts.ScriptKind.JS,
  '.cjs': ts.ScriptKind.JS,
};

/**
 * Folders directly in `apps/heimro` the scan skips: the tests themselves and the generated,
 * git-ignored output of Expo and turbo. Any folder with these names deeper down is scanned.
 */
const SKIPPED_TOP_LEVEL_FOLDERS: ReadonlySet<string> = new Set(['__tests__', '.expo', '.turbo']);

/** Whether the scan skips the folder `name` at `depth` (0: directly in `apps/heimro`). */
function skipsFolder(name: string, depth: number): boolean {
  if (name === 'node_modules') return true;
  return depth === 0 && SKIPPED_TOP_LEVEL_FOLDERS.has(name);
}

/** Whether `text` names the package or one of its subpaths. */
function namesPackage(text: string): boolean {
  return text === PACKAGE || text.startsWith(`${PACKAGE}/`);
}

/** Why a static import of the package is not allowed, or null if it is. */
function importProblem(node: ts.ImportDeclaration, specifier: string): string | null {
  if (specifier !== PACKAGE) return `import of the subpath '${specifier}'`;
  const clause = node.importClause;
  if (clause === undefined) return 'import for side effects only';
  if (clause.isTypeOnly) return null;
  if (clause.name !== undefined && clause.name.text !== 'Svg') {
    return `default import as '${clause.name.text}' (only 'Svg')`;
  }
  const bindings = clause.namedBindings;
  if (bindings === undefined) return null;
  if (ts.isNamespaceImport(bindings)) return 'namespace import';
  for (const element of bindings.elements) {
    if (element.isTypeOnly) continue;
    const imported = (element.propertyName ?? element.name).text;
    if (!ALLOWED_NAMES.has(imported)) return `import of '${imported}'`;
  }
  return null;
}

/** How a forbidden string literal naming the package is used, for the message. */
function literalUse(literal: ts.Node): string {
  const parent = literal.parent;
  if (ts.isExportDeclaration(parent)) return 're-export';
  if (ts.isExternalModuleReference(parent)) return 'import = require(…)';
  if (ts.isCallExpression(parent)) {
    if (parent.expression.kind === ts.SyntaxKind.ImportKeyword) return 'dynamic import()';
    if (ts.isIdentifier(parent.expression) && parent.expression.text === 'require') {
      return 'require(…)';
    }
  }
  return 'string literal';
}

/** Every use of the package in `text` that ADR-0042 does not allow; empty if there is none. */
function svgImportProblems(fileName: string, text: string): string[] {
  const kind = SCRIPT_KINDS[extname(fileName)] ?? ts.ScriptKind.TS;
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
  const judgedSpecifiers = new Set<ts.Node>();
  const problems: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      namesPackage(node.moduleSpecifier.text)
    ) {
      const problem = importProblem(node, node.moduleSpecifier.text);
      if (problem !== null) problems.push(problem);
      // Judged here, allowed or not; the catch-all below must not judge the specifier again.
      judgedSpecifiers.add(node.moduleSpecifier);
    } else if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      namesPackage(node.text) &&
      !judgedSpecifiers.has(node)
    ) {
      problems.push(literalUse(node));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return problems;
}

/** Every source file below `folder`, skipping the folders of `skipsFolder`. */
function sourceFiles(
  folder: string,
  readdir: NodeFs['readdirSync'] = readdirSync,
  depth = 0,
): string[] {
  return readdir(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      return skipsFolder(entry.name, depth) ? [] : sourceFiles(path, readdir, depth + 1);
    }
    return entry.isFile() && extname(entry.name) in SCRIPT_KINDS ? [path] : [];
  });
}

/** A `readdirSync` over a fake folder tree: a string is a file, an object a folder. */
function fakeReaddir(tree: FakeTree): NodeFs['readdirSync'] {
  return (path) => {
    let folder: FakeTree = { root: tree };
    for (const part of path.split('/')) {
      const next = folder[part];
      if (next === undefined || typeof next === 'string') throw new Error(`no folder ${path}`);
      folder = next;
    }
    return Object.entries(folder).map(([name, value]) => ({
      name,
      isDirectory: () => typeof value !== 'string',
      isFile: () => typeof value === 'string',
    }));
  };
}

interface FakeTree {
  [name: string]: FakeTree | string;
}

/** `apps/heimro`: two folders above this test file. */
function appRoot(): string {
  const testPath = expect.getState().testPath;
  if (testPath === undefined) throw new Error('Jest names no test path');
  return resolve(dirname(testPath), '..', '..');
}

describe('react-native-svg allowlist (ADR-0042 decision 3)', () => {
  it('finds no forbidden use of the package in any source file of the app', () => {
    const root = appRoot();
    const files = sourceFiles(root);
    const found = files.flatMap((file) =>
      svgImportProblems(file, readFileSync(file, 'utf8')).map(
        (problem) => `${relative(root, file)}: ${problem}`,
      ),
    );

    expect(found).toEqual([]);
    // The scan reaches the drawing layer, so it scans where the package is used.
    expect(files.map((file) => relative(root, file))).toContain(
      join('features', 'photo-editor', 'marking-layer.tsx'),
    );
  });

  it('scans hidden and nested test folders, and skips only the listed top-level folders', () => {
    const tree: FakeTree = {
      'index.ts': '',
      features: {
        '.svg': { 'loader.ts': '' },
        __tests__: { 'helper.ts': '' },
        '.expo': { 'types.ts': '' },
        node_modules: { 'dep.js': '' },
      },
      '.hidden': { 'hidden.tsx': '' },
      __tests__: { 'a.test.ts': '' },
      '.expo': { 'router.d.ts': '' },
      '.turbo': { 'cache.js': '' },
      node_modules: { 'dep.js': '' },
      'notes.md': '',
    };

    expect(sourceFiles('root', fakeReaddir(tree)).sort()).toEqual([
      'root/.hidden/hidden.tsx',
      'root/features/.expo/types.ts',
      'root/features/.svg/loader.ts',
      'root/features/__tests__/helper.ts',
      'root/index.ts',
    ]);
  });

  it.each([
    ['named imports of allowed names', `import { Svg, Line, Text as SvgText } from '${PACKAGE}';`],
    [
      'a multi-line import with comments',
      `import {\n  // the layer\n  Circle,\n  G, /* groups */\n  Polyline,\n} from '${PACKAGE}';`,
    ],
    ['the default import as Svg', `import Svg, { Path } from '${PACKAGE}';`],
    ['a type-only import', `import type { SvgProps, NumberProp } from '${PACKAGE}';`],
    ['type-only names in a named import', `import { Rect, type SvgProps } from '${PACKAGE}';`],
    ['a type-only namespace import', `import type * as Types from '${PACKAGE}';`],
    ['the name in a comment', `// ${PACKAGE}/lib/SvgUri\nconst x = 1;`],
    ['another package', `import { SvgUri } from 'react-native-svg-other';`],
  ])('allows %s', (_case, code) => {
    expect(svgImportProblems('fixture.tsx', code)).toEqual([]);
  });

  it.each([
    ['a loader by name', `import { SvgUri } from '${PACKAGE}';`],
    ['a forbidden name behind an allowed alias', `import { SvgUri as Svg } from '${PACKAGE}';`],
    ['the Image element', `import { Image } from '${PACKAGE}';`],
    ['a loader among allowed names', `import {\n  Line,\n  SvgXml,\n} from '${PACKAGE}';`],
    ['a namespace import', `import * as All from '${PACKAGE}';`],
    ['a default import under another name', `import Drawing from '${PACKAGE}';`],
    ['an import for side effects only', `import '${PACKAGE}';`],
    ['a subpath import', `import { Svg } from '${PACKAGE}/src';`],
    ['a type-only subpath import', `import type { SvgProps } from '${PACKAGE}/lib/typescript';`],
    ['a named re-export', `export { Svg } from '${PACKAGE}';`],
    ['a star re-export', `export * from '${PACKAGE}';`],
    ['require', `const svg = require('${PACKAGE}');`],
    ['require of a subpath', `const svg = require('${PACKAGE}/lib/commonjs');`],
    ['a dynamic import', `const svg = import('${PACKAGE}');`],
    ['a dynamic import with a template literal', 'const svg = import(`' + PACKAGE + '`);'],
    ['import = require', `import Svg = require('${PACKAGE}');`],
    ['jest.requireActual', `jest.requireActual('${PACKAGE}');`],
    ['require.resolve', `require.resolve('${PACKAGE}');`],
    ['module.require', `module.require('${PACKAGE}');`],
    ['an aliased require', `const load = require;\nload('${PACKAGE}');`],
    ['the name in a constant', `const name = '${PACKAGE}';`],
  ])('fails on %s', (_case, code) => {
    expect(svgImportProblems('fixture.tsx', code).length).toBeGreaterThan(0);
  });

  it('parses JavaScript files as JavaScript', () => {
    expect(svgImportProblems('fixture.js', `module.exports = require('${PACKAGE}');`)).toEqual([
      'require(…)',
    ]);
  });

  it('names the form it found', () => {
    expect(svgImportProblems('fixture.ts', `export * from '${PACKAGE}';`)).toEqual(['re-export']);
    expect(svgImportProblems('fixture.ts', `import X = require('${PACKAGE}');`)).toEqual([
      'import = require(…)',
    ]);
    expect(svgImportProblems('fixture.ts', `void import('${PACKAGE}');`)).toEqual([
      'dynamic import()',
    ]);
    expect(svgImportProblems('fixture.ts', `import { SvgCss } from '${PACKAGE}';`)).toEqual([
      "import of 'SvgCss'",
    ]);
  });
});
