/**
 * Fails while home-core's source reaches Drizzle's `get` (#127, `packages/home-core/CLAUDE.md`):
 * on expo-sqlite, `db.get(sql)` steps its statement once and leaves it active, which fails
 * `VACUUM INTO`, every `COMMIT` after an active `PRAGMA journal_mode = WAL`, and `DROP TABLE`.
 * better-sqlite3 resets after `.get()`, so no other test sees it.
 *
 * The scan is type-aware: it builds the TypeScript program of `tsconfig.json` (the source, without
 * tests and `src/testing/`) and resolves every `.get` and `['get']` to where it is declared. A
 * `get` declared in `drizzle-orm` is a finding, whichever object it is read from; `Map.get`,
 * `Reflect.get` and any other `get` are not. So no allow-list has to name them.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** TypeScript writes paths with `/` on every platform. */
const portable = (path: string): string => path.replaceAll('\\', '/');

const SOURCE_ROOT = `${portable(PACKAGE_ROOT)}/src/`;

/** A declaration in Drizzle's package, wherever the package manager put it. */
const DRIZZLE_DECLARATION = /\/node_modules\/drizzle-orm\//;

/** Building the program reads all of Drizzle's types; about a second locally. */
const PROGRAM_TIMEOUT_MS = 60_000;

/**
 * A file the scan reads besides the source, never written to disk. Lines 5 to 8 reach Drizzle's
 * `get`; the lines after them do not.
 */
const FIXTURE_PATH = `${SOURCE_ROOT}no-drizzle-get-fixture.ts`;
const FIXTURE_SOURCE = [
  "import { sql } from 'drizzle-orm';",
  "import type { SyncDatabase } from './database/types';",
  "import { deviceLocal } from './schema/device-local';",
  'export const reads = (db: SyncDatabase): unknown[] => [',
  '  db.get(sql`SELECT 1`),',
  '  db.select().from(deviceLocal).get(),',
  '  db.get,',
  "  db['get'](sql`SELECT 1`),",
  "  new Map<string, number>().get('key'),",
  "  Reflect.get(db, 'get'),",
  '  db.select().from(deviceLocal).all()[0],',
  '];',
].join('\n');
const FIXTURE_FINDING_LINES = [5, 6, 7, 8];

/** Where a source file reaches Drizzle's `get`: its path below `src/` and its 1-based line. */
interface Finding {
  readonly file: string;
  readonly line: number;
}

/** The program of `tsconfig.json`, plus the fixture, served from memory. */
function createSourceProgram(): ts.Program {
  const configPath = join(PACKAGE_ROOT, 'tsconfig.json');
  const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile);
  if (error !== undefined) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, ' '));
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, PACKAGE_ROOT);
  const host = ts.createCompilerHost(parsed.options);
  const readSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, ...rest) =>
    portable(fileName) === FIXTURE_PATH
      ? ts.createSourceFile(fileName, FIXTURE_SOURCE, languageVersion)
      : readSourceFile(fileName, languageVersion, ...rest);
  return ts.createProgram({
    rootNames: [...parsed.fileNames, FIXTURE_PATH],
    options: parsed.options,
    host,
  });
}

/** The files of `program` below `src/`: the source and the fixture. */
const ownFiles = (program: ts.Program): readonly ts.SourceFile[] =>
  program.getSourceFiles().filter((file) => portable(file.fileName).startsWith(SOURCE_ROOT));

/** The node that names `get` in `node.get` or `node['get']`, else undefined. */
function getName(node: ts.Node): ts.Node | undefined {
  if (ts.isPropertyAccessExpression(node) && node.name.text === 'get') return node.name;
  if (!ts.isElementAccessExpression(node)) return undefined;
  const key = node.argumentExpression;
  return ts.isStringLiteralLike(key) && key.text === 'get' ? key : undefined;
}

/** True if `name` resolves to a declaration in `drizzle-orm`. */
function isDrizzleGet(checker: ts.TypeChecker, name: ts.Node): boolean {
  const declarations = checker.getSymbolAtLocation(name)?.declarations ?? [];
  return declarations.some((declaration) =>
    DRIZZLE_DECLARATION.test(portable(declaration.getSourceFile().fileName)),
  );
}

/** Every place in `file` that reaches Drizzle's `get`. */
function drizzleGets(checker: ts.TypeChecker, file: ts.SourceFile): Finding[] {
  const findings: Finding[] = [];
  const visit = (node: ts.Node): void => {
    const name = getName(node);
    if (name !== undefined && isDrizzleGet(checker, name)) {
      const { line } = file.getLineAndCharacterOfPosition(name.getStart(file));
      findings.push({ file: portable(file.fileName).slice(SOURCE_ROOT.length), line: line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return findings;
}

describe('no Drizzle get in home-core (#127)', () => {
  let scanned: readonly string[];
  let sourceFindings: readonly Finding[];
  let fixtureFindings: readonly Finding[];

  beforeAll(() => {
    const program = createSourceProgram();
    const checker = program.getTypeChecker();
    const files = ownFiles(program);
    scanned = files.map((file) => portable(file.fileName).slice(SOURCE_ROOT.length));
    const findings = files.flatMap((file) => drizzleGets(checker, file));
    const isFixture = (finding: Finding) => `${SOURCE_ROOT}${finding.file}` === FIXTURE_PATH;
    sourceFindings = findings.filter((finding) => !isFixture(finding));
    fixtureFindings = findings.filter(isFixture);
  }, PROGRAM_TIMEOUT_MS);

  it('finds none in the source', () => {
    expect(
      sourceFindings,
      'Read one row with .all() and take [0], a written row with .returning().all() ' +
        '(packages/home-core/CLAUDE.md, #127).',
    ).toEqual([]);
  });

  it('scans the source, and neither tests nor src/testing/', () => {
    expect(scanned).toContain('database/connection.ts');
    expect(scanned).toContain('store/entity-writes.ts');
    expect(
      scanned.filter((file) => file.endsWith('.test.ts') || file.startsWith('testing/')),
    ).toEqual([]);
  });

  it("flags Drizzle's get called, referenced or indexed, but not Map.get or Reflect.get", () => {
    expect(fixtureFindings.map((finding) => finding.line)).toEqual(FIXTURE_FINDING_LINES);
  });
});
