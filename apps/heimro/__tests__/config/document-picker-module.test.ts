// Guard of ADR-0044 for its fallback: at most one file, the adapter, reaches the local module
// `document-picker` (#510, shared by #477), and nothing uses the npm package
// `expo-document-picker`, whose open condition is not met. The dev-menu check in the module's own
// folder may be loaded only inside `if (__DEV__)`, which Metro drops from release bundles.
//
// Every source file is parsed with the TypeScript compiler, as in `document-viewer-module.test.ts`,
// so comments neither hide nor fake a use.
import { describe, expect, it, jest } from '@jest/globals';
import ts from 'typescript';

/** The parts of Node's `fs` the scan uses; the app's types leave Node out (`tsconfig.json`). */
interface NodeFs {
  readdirSync(
    path: string,
    options: { withFileTypes: true },
  ): { name: string; isDirectory(): boolean }[];
  readFileSync(path: string, encoding: 'utf8'): string;
}

const { readdirSync, readFileSync } = jest.requireActual<NodeFs>('node:fs');

declare const __dirname: string;
const APP_ROOT = `${__dirname}/../..`;

/** The one file that may import the module. */
const ADAPTER = 'services/files/expo-document-picker.ts';
const MODULE_FOLDER = 'modules/document-picker/';

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
/** Folders the scan skips: packages, the tests and generated output. */
const SKIPPED: ReadonlySet<string> = new Set(['node_modules', '__tests__', '.expo', '.turbo']);

/** A path to the module or a file in it, or the name its native part registers under. */
const NAMES_MODULE = /(?:^|\/)document-picker(?:\/|$)|^DocumentPicker$/;
const NAMES_CHECK_MENU = /\/document-picker\/check-menu$/;
/** The npm package, not a relative path to the adapter. */
const NAMES_PACKAGE = /^expo-document-picker(?:\/|$)/;

/** The folder in the cache has the name of the native module; this file only names the folder. */
const NAMES_THE_FOLDER_ONLY = 'services/files/picked-copies.ts';

/** Whether `node` is in the part of an `if (__DEV__)` that runs in development builds only. */
function isInDevBlock(node: ts.Node): boolean {
  for (let child = node; !ts.isSourceFile(child); child = child.parent) {
    const { parent } = child;
    if (ts.isIfStatement(parent) && parent.thenStatement === child) {
      if (parent.expression.getText() === '__DEV__') return true;
    }
  }
  return false;
}

/** The strings in `text` that name the module or the package, without the check in `__DEV__`. */
function usesIn(text: string): string[] {
  const source = ts.createSourceFile('source.tsx', text, ts.ScriptTarget.Latest, true);
  const uses: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node)) {
      const isNamed = NAMES_MODULE.test(node.text) || NAMES_PACKAGE.test(node.text);
      if (isNamed && !(NAMES_CHECK_MENU.test(node.text) && isInDevBlock(node))) {
        uses.push(node.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return uses;
}

/** Every source file of the app below `folder`, as a path from the app's root. */
function sourceFiles(folder = ''): string[] {
  return readdirSync(`${APP_ROOT}/${folder}`, { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}${entry.name}`;
    if (entry.isDirectory()) return SKIPPED.has(entry.name) ? [] : sourceFiles(`${path}/`);
    return SOURCE_FILE.test(entry.name) ? [path] : [];
  });
}

const read = (file: string): string => readFileSync(`${APP_ROOT}/${file}`, 'utf8');

describe('the module document-picker (ADR-0044)', () => {
  it('is reached by no file but the adapter', () => {
    const files = sourceFiles();
    expect(files).toEqual(expect.arrayContaining(['app/_layout.tsx', `${MODULE_FOLDER}index.ts`]));

    const using = files
      .filter((file) => !file.startsWith(MODULE_FOLDER) && file !== ADAPTER)
      .filter((file) => usesIn(read(file)).length > 0);

    expect(using).toEqual([NAMES_THE_FOLDER_ONLY]);
    expect(usesIn(read(ADAPTER))).toEqual(['../../modules/document-picker']);
    expect(usesIn(read(NAMES_THE_FOLDER_ONLY))).toEqual(['DocumentPicker']);
  });

  it('takes the place of the npm package, and app.json knows neither', () => {
    expect(read('package.json')).not.toContain('document-picker');
    expect(read('app.json')).not.toMatch(/document-?picker|usesIcloudStorage/i);
  });

  it.each([
    "import { pickDocument } from '../modules/document-picker';",
    "import type { DocumentPickerFailure } from '../../modules/document-picker';",
    "export * from '../modules/document-picker/index';",
    "const picker = require('../modules/document-picker');",
    "const picker = import('../modules/document-picker');",
    "const picker = requireNativeModule('DocumentPicker');",
    "import { getDocumentAsync } from 'expo-document-picker';",
    "import { pickAndLog } from '../modules/document-picker/check-menu';",
    "if (!__DEV__) require('../modules/document-picker/check-menu');",
    "if (__DEV__) {} else require('../modules/document-picker/check-menu');",
    "if (__DEV__) require('../modules/document-picker');",
  ])('would be found in %s', (code) => {
    expect(usesIn(code)).toHaveLength(1);
  });

  it.each([
    "// import { pickDocument } from '../modules/document-picker';",
    "import { pickBackup } from '../files/expo-document-picker';",
    "if (__DEV__) { const check = require('../modules/document-picker/check-menu'); }",
  ])('allows %s', (code) => {
    expect(usesIn(code)).toEqual([]);
  });
});
