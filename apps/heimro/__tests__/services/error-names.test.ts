import { describe, expect, it, jest } from '@jest/globals';

import { reportBackupInDevelopment } from '../../services/backup/backup-service';
import { InvalidFileUriError } from '../../services/database/paths';
import { KNOWN_ERROR_NAMES, nameOfError } from '../../services/error-names';

/** The parts of Node's `fs` the scan uses; the app's types leave Node out (`tsconfig.json`). */
interface NodeFs {
  readdirSync(
    path: string,
    options: { withFileTypes: true },
  ): { name: string; isDirectory(): boolean }[];
  readFileSync(path: string, encoding: 'utf8'): string;
}

/** The parts of Node's `path` the scan uses. */
interface NodePath {
  dirname(path: string): string;
  join(...paths: string[]): string;
}

const { readdirSync, readFileSync } = jest.requireActual<NodeFs>('node:fs');
const { dirname, join } = jest.requireActual<NodePath>('node:path');

const APP = join(dirname(expect.getState().testPath ?? ''), '..', '..');

/** Folders whose code never runs in the app. */
const NOT_IN_THE_APP: ReadonlySet<string> = new Set([
  '__tests__',
  'coverage',
  'node_modules',
  'test-support',
  'testing',
]);

const ERROR_CLASS = /\bclass (\w+) extends \w*Error\b/g;

const STANDARD_NAMES = [
  'AggregateError',
  'Error',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
];

function errorClassesIn(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return NOT_IN_THE_APP.has(entry.name) ? [] : errorClassesIn(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [...readFileSync(path, 'utf8').matchAll(ERROR_CLASS)].map(([, name = '']) => name);
  });
}

const foreignError = (name: unknown): Error => Object.assign(new Error('fake'), { name });

describe('nameOfError', () => {
  it('names an error of the app and a standard one', () => {
    expect(nameOfError(new InvalidFileUriError())).toBe('InvalidFileUriError');
    expect(nameOfError(new TypeError('fake'))).toBe('TypeError');
  });

  it.each([
    ['a path', '/var/mobile/Containers/secret/home.db'],
    ['a folder name', 'secret'],
    ['a path behind a known name', 'TypeError: /var/secret'],
    ['no text', { path: '/var/secret' }],
  ])('names a foreign error with %s as its name only Error', (_kind, name) => {
    expect(nameOfError(foreignError(name))).toBe('Error');
  });

  it('names a thrown value that is no Error by its type', () => {
    expect(nameOfError('/var/secret')).toBe('string');
  });

  it('keeps a path in the name of a foreign error out of the backup log', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const name = nameOfError(foreignError('/var/secret/home.db'));
      reportBackupInDevelopment({ name, code: 'error', step: 'B9' });

      expect(warn.mock.calls).toEqual([
        ['Backup step reported', { name: 'Error', code: 'error', step: 'B9' }],
      ]);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('KNOWN_ERROR_NAMES', () => {
  // A new error class missing in the list would only be logged as `Error`.
  it('holds the standard names and every error class of the app and home-core, nothing else', () => {
    const own = [APP, join(APP, '..', '..', 'packages', 'home-core', 'src')].flatMap(
      errorClassesIn,
    );

    expect(own).toContain('DatabaseError');
    expect([...KNOWN_ERROR_NAMES].sort()).toEqual([...new Set([...STANDARD_NAMES, ...own])].sort());
  });
});
