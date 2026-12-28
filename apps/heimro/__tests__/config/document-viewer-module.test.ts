// Guard 6 of ADR-0060 §9: exactly one file, the adapter, reaches the local module `document-viewer`,
// and only it uses up the confirmation that Android needs. The dev-menu check in the module's own
// folder opens a synthetic PDF without the notice, so it may be loaded only inside `if (__DEV__)`,
// which Metro drops from release bundles.
//
// Every source file is parsed with the TypeScript compiler, as in `sharing-package.test.ts`, so
// comments neither hide nor fake a use.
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

const ADAPTER = 'services/documents/expo-document-viewer.ts';
const MODULE_FOLDER = 'modules/document-viewer/';

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
/** The one file that shows the notice and asks for the confirmation. */
const NOTICE = 'features/documents/use-open-pdf.ts';

/** Folders directly in `apps/heimro` the scan skips: the tests and generated output. */
const SKIPPED_TOP_LEVEL_FOLDERS: ReadonlySet<string> = new Set(['__tests__', '.expo', '.turbo']);

/** Whether the scan skips the folder `name` in `parent`; packages are skipped at every depth. */
const isSkipped = (parent: string, name: string): boolean =>
  name === 'node_modules' || (parent === '' && SKIPPED_TOP_LEVEL_FOLDERS.has(name));

/** A path to the module or a file in it, or the name its native part registers under. */
const NAMES_MODULE = /(?:^|\/)document-viewer(?:\/|$)|^DocumentViewer$/;
const NAMES_CHECK_MENU = /\/document-viewer\/check-menu$/;
const NAMES_CONFIRMATION = /(?:^|\/)document-open-confirmation$/;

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

/** The strings in `text` that `pattern` matches, without the dev-menu check inside `__DEV__`. */
function usesIn(text: string, pattern: RegExp): string[] {
  const source = ts.createSourceFile('source.tsx', text, ts.ScriptTarget.Latest, true);
  const uses: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) && pattern.test(node.text)) {
      if (!(NAMES_CHECK_MENU.test(node.text) && isInDevBlock(node))) uses.push(node.text);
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
    if (entry.isDirectory()) return isSkipped(folder, entry.name) ? [] : sourceFiles(`${path}/`);
    return SOURCE_FILE.test(entry.name) ? [path] : [];
  });
}

/** The files outside the module's own folder with a string that `pattern` matches. */
const filesNaming = (pattern: RegExp): string[] =>
  sourceFiles()
    .filter((file) => !file.startsWith(MODULE_FOLDER))
    .filter((file) => usesIn(readFileSync(`${APP_ROOT}/${file}`, 'utf8'), pattern).length > 0);

describe('the module document-viewer (ADR-0060, guard 6)', () => {
  it('is reached by the adapter only', () => {
    expect(sourceFiles()).toEqual(
      expect.arrayContaining(['app/_layout.tsx', `${MODULE_FOLDER}index.ts`]),
    );
    expect(filesNaming(NAMES_MODULE)).toEqual([ADAPTER]);
  });

  it('asks for a confirmation that only the file with the notice handles besides it', () => {
    expect(filesNaming(NAMES_CONFIRMATION).sort()).toEqual([NOTICE, ADAPTER]);
  });

  it('skips the tests and generated output at the top only, packages everywhere', () => {
    expect(isSkipped('', '__tests__')).toBe(true);
    expect(isSkipped('features/', '__tests__')).toBe(false);
    expect(isSkipped('features/', '.expo')).toBe(false);
    expect(isSkipped('features/', 'node_modules')).toBe(true);
  });

  it.each([
    "import { openPdf } from '../modules/document-viewer';",
    "import type { DocumentViewerFailure } from '../../modules/document-viewer';",
    "export * from '../modules/document-viewer/index';",
    "const viewer = require('../modules/document-viewer');",
    "const viewer = import('../modules/document-viewer');",
    "const viewer = requireNativeModule('DocumentViewer');",
    "import { openSyntheticPdfAndLog } from '../modules/document-viewer/check-menu';",
    "if (!__DEV__) require('../modules/document-viewer/check-menu');",
    "if (__DEV__) {} else require('../modules/document-viewer/check-menu');",
    "if (__DEV__) require('../modules/document-viewer');",
  ])('would be found in %s', (code) => {
    expect(usesIn(code, NAMES_MODULE)).toHaveLength(1);
  });

  it.each([
    "// import { openPdf } from '../modules/document-viewer';",
    "import { openPdfCopy } from './expo-document-viewer';",
    "if (__DEV__) { const check = require('../modules/document-viewer/check-menu'); }",
  ])('allows %s', (code) => {
    expect(usesIn(code, NAMES_MODULE)).toEqual([]);
  });
});
