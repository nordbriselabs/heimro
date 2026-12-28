// The restore in the running app is wired (#366) but has no screen yet: nothing in `app/` or
// `features/` may reach it before #289 adds the confirmations and the messages. #289 deletes this file.
import { describe, expect, it, jest } from '@jest/globals';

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

/** The end of an import path that leads to the restore, with its closing quote. */
const RESTORE_IMPORT =
  /\/(?:(?:expo|run)-restore(?:-without-data)?|restore-to-marker|restore-start)['"`]/;

/** Every file below `folder`, a path from the app's root. */
function filesBelow(folder: string): string[] {
  return readdirSync(`${APP_ROOT}/${folder}`, { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    return entry.isDirectory() ? filesBelow(path) : [path];
  });
}

const callers = (files: readonly string[]): string[] =>
  files.filter((file) => RESTORE_IMPORT.test(readFileSync(`${APP_ROOT}/${file}`, 'utf8')));

describe('the restore in the running app', () => {
  it.each([
    ['app', 'app/_layout.tsx'],
    ['features', 'features/backup/backup-screen.tsx'],
  ])('is called by nothing in %s/', (folder, known) => {
    const files = filesBelow(folder);

    expect(files).toContain(known);
    expect(callers(files)).toEqual([]);
  });

  it('would be found', () => {
    expect(callers(filesBelow('services/backup'))).toEqual(
      expect.arrayContaining([
        'services/backup/expo-restore.ts',
        'services/backup/expo-restore-without-data.ts',
      ]),
    );
  });
});
