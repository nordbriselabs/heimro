// Who may start a restore (#516): only the backup screen's route, and only through `startLiveRestore`, or
// `startLiveRestoreWithoutData` where there is no data (#518), which show it over the whole app. Everything
// else in `app/` and `features/` may use the types of the restore but nothing that runs one. The file keeps
// its name from before there was a button, since the CI guardrails refuse every deleted test file.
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
const ROUTE = 'app/(tabs)/more/backup.tsx';

/** The end of an import path that leads to the restore, with its closing quote. */
const RESTORE_PATH =
  /\/(?:(?:expo|run)-restore(?:-without-data)?|restore-to-marker|restore-start)['"`]/;
/** An import of types only: it is gone in the app. */
const TYPE_IMPORT = /import type [^;]*;/g;

/** Every file below `folder`, a path from the app's root. */
function filesBelow(folder: string): string[] {
  return readdirSync(`${APP_ROOT}/${folder}`, { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    return entry.isDirectory() ? filesBelow(path) : [path];
  });
}

const codeOf = (file: string): string =>
  readFileSync(`${APP_ROOT}/${file}`, 'utf8').replace(TYPE_IMPORT, '');
const reach = (file: string): boolean => RESTORE_PATH.test(codeOf(file));

describe('the restore in the running app', () => {
  it('is reached by the route of the backup screen alone', () => {
    const files = [...filesBelow('app'), ...filesBelow('features')];

    expect(files).toEqual(expect.arrayContaining([ROUTE, 'features/backup/use-restore.ts']));
    expect(files.filter(reach)).toEqual([ROUTE]);
  });

  it('is started there only through the two that show it over the whole app', () => {
    const imports = codeOf(ROUTE).match(/import [^;]*;/g) ?? [];

    const names = imports
      .filter((line) => RESTORE_PATH.test(line))
      .map((line) => line.match(/\w+(?=,|\s*\})/g));
    expect(names).toEqual([
      ['liveRestoreIsOffered', 'startLiveRestore'],
      ['liveRestoreWithoutDataIsOffered', 'startLiveRestoreWithoutData'],
    ]);
  });

  it('is started by nothing in services/ either', () => {
    const callers = filesBelow('services').filter((file) =>
      /\b(?:startLiveRestore|runLiveRestore|startLiveRestoreWithoutData)\(/.test(codeOf(file)),
    );

    // Where they are defined and call each other.
    expect(callers).toEqual([
      'services/backup/expo-restore-without-data.ts',
      'services/backup/expo-restore.ts',
    ]);
  });

  it('would be found', () => {
    expect(filesBelow('services/backup').filter(reach)).toEqual(
      expect.arrayContaining([
        'services/backup/expo-restore.ts',
        'services/backup/expo-restore-without-data.ts',
      ]),
    );
  });
});
