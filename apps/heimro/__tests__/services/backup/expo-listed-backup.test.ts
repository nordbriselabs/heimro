// A backup of the lists as the source of a restore (#517), as it is wired for the device, over real files
// and links in a temp folder. What must never happen: another file is opened than the one the user chose, or
// the source is changed. The whole restore from one is in `backup-restore-round-trip.test.ts`.
// Synthetic data.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { ReadableFile } from '../../../services/backup/backup-archive';
import { readFileChunks } from '../../../services/backup/file-digest';
import type { ListedBackup } from '../../../services/backup/listed-backup';
import type { PickedBackupFile } from '../../../services/backup/restore-staging';
import {
  makeFolder,
  makeLink,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

type Platform = typeof import('../../../test-support/node-expo-platform');

const mockCurrent: { container: NodeContainer | null } = { container: null };

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name !== 'StoredFileStat') return actual.requireNativeModule(name);
      const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
      if (mockCurrent.container === null) throw new Error('test: no container');
      return platform.createNodeNativeModules(mockCurrent.container)(name);
    },
  };
});
jest.mock('expo-file-system', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  return platform.createNodeFileSystem(mockCurrent.container);
});

const { takeLiveListedBackup } = jest.requireActual<
  typeof import('../../../services/backup/expo-listed-backup')
>('../../../services/backup/expo-listed-backup');
const { liveSafetyBackups } = jest.requireActual<
  typeof import('../../../services/backup/expo-safety-backup-list')
>('../../../services/backup/expo-safety-backup-list');

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const TAKEN_AT = 1_796_126_400_000;
const ZIP = storedZip({ createdAt: TAKEN_AT });
const OTHER = storedZip({ createdAt: TAKEN_AT + 1 });
const inBackups = (path: string): string => `${container().documents}/backups/${path}`;
const MANUAL = `manual/${TAKEN_AT}/Heimro-Backup.zip`;
const manual = (path = inBackups(MANUAL)): ListedBackup => ({
  kind: 'manual',
  takenAt: TAKEN_AT,
  zipPath: path,
});

/** The entry of the list for the ZIP that has the name `safety.zip` or `kept-<ms>.zip` now. */
async function shownSafety(index = 0): Promise<ListedBackup> {
  const list = await liveSafetyBackups();
  const entry = list.status === 'read' ? list.entries[index] : undefined;
  if (entry === undefined) throw new Error('test: no safety backup');
  return { kind: 'safety', entry };
}

/** Puts `bytes` in the place of the file `path`. */
function replace(path: string, bytes: Uint8Array): void {
  removeTree(path);
  writeBytes(path, bytes);
}

async function bytesFrom(file: ReadableFile): Promise<Uint8Array> {
  const bytes: number[] = [];
  try {
    await readFileChunks(file, async (chunk) => void bytes.push(...chunk));
  } finally {
    file.close();
  }
  return Uint8Array.from(bytes);
}

let logged: unknown[][];

beforeEach(() => {
  logged = [];
  for (const method of ['warn', 'error'] as const) {
    jest.spyOn(console, method).mockImplementation((...line: unknown[]) => void logged.push(line));
  }
  for (const folder of ['', 'manual', `manual/${TAKEN_AT}`, 'safety'])
    makeFolder(inBackups(folder));
  writeBytes(inBackups(MANUAL), ZIP);
  writeBytes(inBackups('safety/safety.zip'), ZIP);
  writeBytes(inBackups(`safety/kept-${TAKEN_AT}.zip`), OTHER);
});

afterEach(() => {
  container().beforeCall = () => undefined;
  for (const name of container().documentEntries()) {
    if (!name.includes('/')) removeTree(`${container().documents}/${name}`);
  }
  // Every error the platform can give holds a path; the log never does.
  expect(JSON.stringify(logged)).not.toMatch(/backups|Heimro-Backup|secret/);
  jest.restoreAllMocks();
});

afterAll(() => container().remove());

describe('a backup that is still the one of the list', () => {
  it.each<[string, () => ListedBackup | Promise<ListedBackup>, string, Uint8Array]>([
    ['a manual one', () => manual(), MANUAL, ZIP],
    ['safety.zip', () => shownSafety(), 'safety/safety.zip', ZIP],
    ['one set aside', () => shownSafety(1), `safety/kept-${TAKEN_AT}.zip`, OTHER],
  ])('is read where it lies, and nothing else is done to it: %s', async (_, listed, path, zip) => {
    const file = takeLiveListedBackup(await listed());
    const calls: string[] = [];
    const before = container().documentEntries();
    container().beforeCall = (call) => calls.push(call);
    let read: Uint8Array | null = null;

    const result = await file?.restore(
      async (picked) => {
        read = await bytesFrom(picked.open());
        return 'ended';
      },
      // For a picked file this would delete the copy.
      () => false,
    );

    expect(result).toBe('ended');
    expect(read).toEqual(zip);
    expect(readBytesOf(inBackups(path))).toEqual(zip);
    expect(container().documentEntries()).toEqual(before);
    expect(calls.filter((call) => !/^(?:lstat|realpath) /.test(call))).toEqual([]);
    expect(logged).toEqual([]);
  });

  it('can be restored from again, and tells that nothing started', () => {
    const file = takeLiveListedBackup(manual());

    expect(
      file?.restore(
        () => null,
        () => false,
      ),
    ).toBeNull();
    expect(
      file?.restore(
        () => null,
        () => false,
      ),
    ).toBeNull();
  });

  it('holds no path in the error if it cannot be opened', () => {
    let error: unknown;
    void takeLiveListedBackup(manual())?.restore(
      (picked) => {
        const { File } =
          jest.requireMock<ReturnType<Platform['createNodeFileSystem']>>('expo-file-system');
        const open = File.prototype.open;
        let opens = 0;
        // The first two look at the start and the end.
        jest.spyOn(File.prototype, 'open').mockImplementation(function (this: never, ...args) {
          opens += 1;
          if (opens > 2) throw new Error(`/secret ${inBackups(MANUAL)}`);
          return open.apply(this, args);
        });
        try {
          picked.open();
        } catch (caught) {
          error = caught;
        }
        return null;
      },
      () => false,
    );

    expect(error).toMatchObject({ code: 'pickedBackupUnreadable' });
    expect(String(error)).not.toMatch(/secret|backups/);
  });
});

describe('a backup that is no longer the one of the list', () => {
  const changes: [string, () => void][] = [
    ['gone', () => removeTree(inBackups('safety/safety.zip'))],
    ['another one', () => replace(inBackups('safety/safety.zip'), OTHER)],
    ['cut short', () => replace(inBackups('safety/safety.zip'), cutShortZip())],
    [
      'a link to the same ZIP',
      () => {
        removeTree(inBackups('safety/safety.zip'));
        makeLink(inBackups('safety/safety.zip'), inBackups(MANUAL));
      },
    ],
    [
      'in a folder that is a link',
      () => {
        makeFolder(inBackups('elsewhere'));
        writeBytes(inBackups('elsewhere/safety.zip'), ZIP);
        removeTree(inBackups('safety'));
        makeLink(inBackups('safety'), inBackups('elsewhere'));
      },
    ],
    [
      'a folder',
      () => {
        removeTree(inBackups('safety/safety.zip'));
        makeFolder(inBackups('safety/safety.zip'));
      },
    ],
  ];

  it.each(changes)('is not taken: %s', async (_, change) => {
    const listed = await shownSafety();
    change();

    expect(takeLiveListedBackup(listed)).toBeNull();
  });

  it.each(changes)('starts nothing after the question: %s', async (_, change) => {
    const file = takeLiveListedBackup(await shownSafety());
    const run = jest.fn(() => null);
    change();

    expect(() => file?.restore(run, () => true)).toThrow(
      expect.objectContaining({ code: 'listedBackupChanged' }),
    );
    expect(run).not.toHaveBeenCalled();
  });

  // The restore may wait for the data lock in between.
  it.each(changes)('is not opened by a restore that waited: %s', async (_, change) => {
    const file = takeLiveListedBackup(await shownSafety());
    const picks: PickedBackupFile[] = [];
    void file?.restore(
      (picked) => {
        picks.push(picked);
        return null;
      },
      () => true,
    );
    change();

    expect(picks).toHaveLength(1);
    expect(() => picks[0]?.open()).toThrow(
      expect.objectContaining({ code: 'pickedBackupUnreadable' }),
    );
  });

  it('is not taken if a manual one is cut short or gone', () => {
    replace(inBackups(MANUAL), cutShortZip());
    expect(takeLiveListedBackup(manual())).toBeNull();

    removeTree(inBackups(`manual/${TAKEN_AT}`));
    expect(takeLiveListedBackup(manual())).toBeNull();
  });

  it.each(['safety/safety.zip', `manual/${TAKEN_AT}/../../safety/safety.zip`, 'manual/1.zip'])(
    'never takes a manual one from another place: %s',
    (path) => {
      expect(takeLiveListedBackup(manual(inBackups(path)))).toBeNull();
    },
  );

  it('never takes a manual file that is no ZIP by its name', () => {
    const partial = inBackups(`${MANUAL}.partial`);
    writeBytes(partial, ZIP);

    expect(takeLiveListedBackup(manual(partial))).toBeNull();
  });
});
