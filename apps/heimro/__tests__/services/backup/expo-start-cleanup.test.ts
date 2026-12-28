import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import Constants from 'expo-constants';

import { loadBackupExclusion } from '../../../modules/backup-exclusion';
import { revokeGrants } from '../../../modules/document-viewer';
import { loadStoredFileStat } from '../../../modules/stored-file-stat';
import { RESTORE_RECOVERY_GUARD_FILE } from '../../../services/backup/backup-layout';
import {
  createExpoGuardFile,
  installedBuild,
  markFirstScreenShown,
  onInterruptedRestoreNotice,
  recordRestoreMessageShown,
  requestStartCleanup,
} from '../../../services/backup/expo-start-cleanup';
import { raiseInterruptedRestoreNotice } from '../../../services/backup/restore-notice';
import { holdDatabase } from '../../../services/database/live-database-slot';
import { pathToFileUri } from '../../../services/database/paths';
import type { DataFolderCheck } from '../../../services/database/data-folder';
import type { SyncDatabase } from '../../../services/database/start-database';
import type { StartCleanupOutcome } from '../../../services/backup/start-cleanup';
import type { BackupExclusion } from '../../../services/files/backup-exclusion';
import type { ListingFileStat } from '../../../services/files/file-stat';
import {
  createFakeBackupExclusion,
  type FakeBackupExclusion,
} from '../../../test-support/fake-backup-exclusion';
import { withExpoListing } from '../../../test-support/expo-listing';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';

/** The in-memory stand-in for expo-file-system, keyed by `file://` URI. */
interface FakeFileSystem {
  /** A folder is `'directory'`; a file holds its text. */
  readonly tree: Map<string, string>;
  documentUri: string;
  cacheUri: string;
  readonly calls: string[];
}

// No native module in Jest: expo-file-system is replaced by a fake of the classes the wiring
// uses. It does not model links; the fake `FileStat` does, and the tests set up both.
jest.mock('expo-file-system', () => {
  const fake: FakeFileSystem = { tree: new Map(), documentUri: '', cacheUri: '', calls: [] };
  const below = (uri: string): string[] =>
    [...fake.tree.keys()].filter((entry) => entry === uri || entry.startsWith(`${uri}/`));
  // `new File(directory, name)` or `new Directory(uri)`, as the code under test calls them.
  const join = (parts: readonly (string | { uri: string })[]): string =>
    parts
      .map((part) => (typeof part === 'string' ? part : part.uri))
      .join('/')
      .replace(/\/+$/, '');
  class Entry {
    readonly uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(parts);
    }
    get name(): string {
      return decodeURIComponent(this.uri.slice(this.uri.lastIndexOf('/') + 1));
    }
    rename(name: string): void {
      fake.calls.push(`${this.constructor.name}.rename ${this.uri} -> ${name}`);
      const target = `${this.uri.slice(0, this.uri.lastIndexOf('/'))}/${name}`;
      for (const entry of below(this.uri)) {
        const value = fake.tree.get(entry) ?? '';
        fake.tree.delete(entry);
        fake.tree.set(`${target}${entry.slice(this.uri.length)}`, value);
      }
    }
    delete(): void {
      fake.calls.push(`${this.constructor.name}.delete ${this.uri}`);
      if (!fake.tree.has(this.uri)) throw new Error('fake: nothing to delete');
      for (const entry of below(this.uri)) fake.tree.delete(entry);
    }
  }
  class File extends Entry {
    // Like expo-file-system's: false for a folder.
    get exists(): boolean {
      const value = fake.tree.get(this.uri);
      return value !== undefined && value !== 'directory';
    }
    textSync(): string {
      const text = fake.tree.get(this.uri);
      if (text === undefined || text === 'directory') throw new Error('fake: no file');
      return text;
    }
    create(): void {
      fake.calls.push(`File.create ${this.uri}`);
      if (fake.tree.has(this.uri)) throw new Error('fake: exists');
      fake.tree.set(this.uri, '');
    }
    writeSync(text: string): void {
      fake.calls.push(`File.writeSync ${this.uri}`);
      fake.tree.set(this.uri, text);
    }
  }
  class Directory extends Entry {
    list(): Entry[] {
      return [...fake.tree.keys()]
        .filter(
          (uri) => uri.startsWith(`${this.uri}/`) && !uri.slice(this.uri.length + 1).includes('/'),
        )
        .map((uri) => new Entry(uri));
    }
  }
  const Paths = {
    get document(): Directory {
      return new Directory(fake.documentUri);
    },
    get cache(): Directory {
      return new Directory(fake.cacheUri);
    },
    // Follows links like expo-file-system's, which this fake does by not modelling them.
    info: (uri: string) => {
      const value = fake.tree.get(uri);
      if (value === undefined) return { exists: false, isDirectory: null };
      return { exists: true, isDirectory: value === 'directory' };
    },
  };
  return { File, Directory, Paths, FileMode: { ReadOnly: 'r' }, __fake: fake };
});
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1.4.0' } },
}));
// The real loader needs the native module; the fake `FileStat` stands in for it.
jest.mock('../../../modules/stored-file-stat', () => ({ loadStoredFileStat: jest.fn() }));
// The same for the device backup attribute (ADR-0039): a recording fake stands in for the module.
jest.mock('../../../modules/backup-exclusion', () => ({
  loadBackupExclusion: jest.fn(),
  BackupExclusionUnavailableError: class BackupExclusionUnavailableError extends Error {},
}));
// Taking back the read access to document copies; the module is tested in `document-viewer.test.ts`.
jest.mock('../../../modules/document-viewer', () => ({ revokeGrants: jest.fn() }));

const fake = jest.requireMock<{ __fake: FakeFileSystem }>('expo-file-system').__fake;
// The start cleanup uses the module only as a `ListingFileStat`; the fake implements that much.
const mockedLoad = jest.mocked<() => ListingFileStat>(loadStoredFileStat);
const mockedLoadExclusion = jest.mocked<() => BackupExclusion>(loadBackupExclusion);
const constants = Constants as unknown as {
  expoConfig: { version: string } | null;
  platform?: { ios?: { buildNumber: string | null } };
};

const DOCUMENTS = '/var/mobile/Documents';
const DOCS = 'file:///var/mobile/Documents';
const DATA = `${DOCUMENTS}/data`;
const GUARD_URI = `${DOCS}/start-cleanup.started`;
const NOTICED_URI = `${DOCS}/restore-interrupted.noticed`;
const CACHES = '/var/mobile/Caches';
const SUPPORT = `${CACHES}/support`;
const SUPPORT_ZIP_NAME = 'Heimro-Supportdaten-kein-Backup.zip';
/** Support data an earlier run left behind, in its random 32-hex folder. */
const LEFT_SUPPORT_ZIP = `${SUPPORT}/${'a'.repeat(32)}/${SUPPORT_ZIP_NAME}`;

let stat: FakeFileStat;
let exclusion: FakeBackupExclusion;

/** Sets `value` at `path` in the expo fake, with every missing folder above it. */
function setInExpo(path: string, value: string): void {
  const segments = path.split('/');
  for (let end = 2; end < segments.length; end += 1) {
    const folder = pathToFileUri(segments.slice(0, end).join('/'));
    if (!fake.tree.has(folder)) fake.tree.set(folder, 'directory');
  }
  fake.tree.set(pathToFileUri(path), value);
}

function addFile(path: string): void {
  setInExpo(path, 'bytes');
  stat.addFile(path, 5);
}

/** expo-file-system follows the link and lists it like its target folder; `lstat` sees the link. */
function addSymlink(path: string, target: string): void {
  setInExpo(path, 'directory');
  stat.addSymlink(path, target);
}

/** expo-file-system follows the link and sees a file; `lstat` sees the link. */
function addFileSymlink(path: string, target: string): void {
  setInExpo(path, 'bytes');
  stat.addSymlink(path, target);
}

/** Holds a started database whose data-folder check returned `dataFolder`. */
function holdStart(dataFolder: DataFolderCheck | null): void {
  holdDatabase({
    status: {
      kind: 'failed',
      reason: 'unexpected',
      restartRequired: false,
      storageFull: false,
      bytesNeeded: null,
    },
    connection: null,
    dataFolder,
  });
}

/** Every entry of the expo fake below `path`. */
function entriesBelow(path: string): string[] {
  const uri = pathToFileUri(path);
  return [...fake.tree.keys()].filter((key) => key === uri || key.startsWith(`${uri}/`)).sort();
}

/** The deletes of the run, without those of its own guard file. */
function leftoverDeletes(): string[] {
  return fake.calls.filter((call) => call.includes('.delete ') && !call.endsWith(GUARD_URI));
}

describe('requestStartCleanup', () => {
  let consoleError: jest.SpiedFunction<typeof console.error>;

  beforeEach(() => {
    jest.clearAllMocks();
    fake.tree.clear();
    fake.calls.length = 0;
    fake.documentUri = DOCS;
    fake.cacheUri = pathToFileUri(CACHES);
    stat = createFakeFileStat();
    mockedLoad.mockImplementation(() => withExpoListing(stat));
    exclusion = createFakeBackupExclusion();
    mockedLoadExclusion.mockImplementation(() => exclusion);
    constants.expoConfig = { version: '1.4.0' };
    delete constants.platform;
    addFile(`${DATA}/home.db`);
    setInExpo(CACHES, 'directory');
    stat.addDirectory(CACHES);
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    delete globalThis.__nordbriseHeimroPickedCopies;
    delete globalThis.__nordbriseHeimroStartCleanup;
    delete globalThis.__nordbriseHeimroRestoreNotice;
    delete globalThis.__nordbriseWalloryDataLock;
    delete globalThis.__nordbriseWalloryCaptureLock;
    delete globalThis.__nordbriseWalloryLiveDatabase;
    consoleError.mockRestore();
  });

  it('removes leftovers with the link-safe adapter after the first screen, on a normal start', async () => {
    holdStart('ready');
    addFile(`${DOCUMENTS}/restore-staging/manifest.json`);

    const run = requestStartCleanup();
    await Promise.resolve();
    expect(mockedLoad).not.toHaveBeenCalled();

    markFirstScreenShown();

    await expect(run).resolves.toBe('done');
    // Once by each of steps 1, 2 and 3, the four folders of step 1a and the three of step 1b.
    expect(mockedLoad).toHaveBeenCalledTimes(10);
    expect(entriesBelow(`${DOCUMENTS}/restore-staging`)).toEqual([]);
    expect(fake.tree.has(GUARD_URI)).toBe(false);
    expect(entriesBelow(DATA)).toEqual([`${DOCS}/data`, `${DOCS}/data/home.db`]);
  });

  it('starts one run per runtime', async () => {
    holdStart('ready');
    markFirstScreenShown();

    const first = requestStartCleanup();

    expect(requestStartCleanup()).toBe(first);
    await first;
    expect(mockedLoad).toHaveBeenCalledTimes(10);
  });

  it.each([
    ['without a restore marker', 'ready', 'done'],
    ['with a restore marker', 'unexpected', 'not-a-normal-start'],
  ] as const)(
    'deletes a shared backup copy at a start %s (ADR-0044)',
    async (_case, state, end) => {
      holdStart(state);
      const folder = `${CACHES}/shared-backup`;
      addFile(`${folder}/${'a'.repeat(32)}/Heimro-Sicherheits-Backup.zip`);
      addFile(`${folder}/${'b'.repeat(32)}/Heimro-Sicherheits-Backup.zip.partial`);
      const pending = `${DOCUMENTS}/backups/safety/pending.zip`;
      if (state !== 'ready') {
        addFile(`${DOCUMENTS}/restore.json`);
        addFile(pending);
      }
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe(end);

      expect(entriesBelow(folder)).toEqual([]);
      expect(fake.tree.has(pathToFileUri(pending))).toBe(state !== 'ready');
      expect(consoleError).not.toHaveBeenCalled();
    },
  );

  describe('the picked files in <cache>/DocumentPicker/ (ADR-0044, step 1b)', () => {
    const NAME = '3b241101-e2bb-4255-8caf-4136c566a962.bin';
    const PICKED = `${CACHES}/DocumentPicker/${NAME}`;

    it.each([
      ['without a restore marker', 'ready', 'done'],
      ['with a restore marker', 'unexpected', 'not-a-normal-start'],
    ] as const)(
      'are deleted at a start %s, also one the process was killed in',
      async (_case, state, end) => {
        holdStart(state);
        // The native module gives a copy its final name from the first byte.
        addFile(PICKED);
        if (state !== 'ready') addFile(`${DOCUMENTS}/restore.json`);
        markFirstScreenShown();

        await expect(requestStartCleanup()).resolves.toBe(end);

        expect(fake.tree.has(pathToFileUri(PICKED))).toBe(false);
        expect(consoleError).not.toHaveBeenCalled();
      },
    );

    it('are never deleted through a link, and the log names no path', async () => {
      holdStart('ready');
      const target = `${DATA}/files/${NAME}`;
      addFile(target);
      addSymlink(`${CACHES}/DocumentPicker`, `${DATA}/files`);
      setInExpo(PICKED, 'bytes');
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe('done');

      expect(fake.tree.has(pathToFileUri(target))).toBe(true);
      expect(leftoverDeletes()).toEqual([]);
      expect(consoleError.mock.calls).toEqual([
        [
          'Start cleanup reported an error',
          {
            name: 'PickedCopiesAtStartError',
            code: 'pickedCopiesAtStartFailed',
            step: 'picked-copies',
          },
        ],
      ]);
    });
  });

  describe('the document copies in <cache>/document-out/ (ADR-0060 §8, step 1b)', () => {
    const COPIES = `${CACHES}/document-out`;
    const COPY = `${COPIES}/${'a'.repeat(32)}/Heimro-Rechnung.pdf`;

    it.each([
      ['without a restore marker', 'ready', 'done'],
      ['with a restore marker', 'unexpected', 'not-a-normal-start'],
    ] as const)('are deleted at a start %s', async (_case, state, end) => {
      holdStart(state);
      addFile(COPY);
      addFile(`${COPIES}/${'b'.repeat(32)}/Heimro-Vertrag.jpg.partial`);
      if (state !== 'ready') addFile(`${DOCUMENTS}/restore.json`);
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe(end);

      expect(entriesBelow(COPIES)).toEqual([]);
      expect(entriesBelow(DATA)).toEqual([`${DOCS}/data`, `${DOCS}/data/home.db`]);
      expect(consoleError).not.toHaveBeenCalled();
    });

    it.each([
      ['without a restore marker', 'ready', 'done'],
      ['with a restore marker', 'unexpected', 'not-a-normal-start'],
    ] as const)(
      'lose the read access of other apps at a start %s, also when none is left',
      async (_case, state, end) => {
        holdStart(state);
        markFirstScreenShown();

        await expect(requestStartCleanup()).resolves.toBe(end);

        expect(revokeGrants).toHaveBeenCalledTimes(1);
        expect(consoleError).not.toHaveBeenCalled();
      },
    );

    it('are deleted when taking back the access fails, and the log names no path', async () => {
      holdStart('ready');
      addFile(COPY);
      jest.mocked(revokeGrants).mockImplementationOnce(() => {
        throw new Error(`content://app.documentviewer${COPY}`);
      });
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe('done');

      expect(entriesBelow(COPIES)).toEqual([]);
      expect(consoleError.mock.calls).toEqual([
        [
          'Start cleanup reported an error',
          {
            name: 'DocumentGrantsRevokeFailedError',
            code: 'documentGrantsRevokeFailed',
            step: 'document-out-grants',
          },
        ],
      ]);
    });

    it('are never deleted through a link, and the log names no path', async () => {
      holdStart('ready');
      const elsewhere = `${DATA}/files/document`;
      const target = `${elsewhere}/${'a'.repeat(32)}/Heimro-Rechnung.pdf`;
      addFile(target);
      addSymlink(COPIES, elsewhere);
      setInExpo(COPY, 'bytes');
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe('done');

      expect(fake.tree.has(pathToFileUri(target))).toBe(true);
      expect(leftoverDeletes()).toEqual([]);
      expect(consoleError.mock.calls).toEqual([
        [
          'Start cleanup reported an error',
          {
            name: 'DocumentCopiesCleanupFailedError',
            code: 'documentCopiesCleanupFailed',
            step: 'document-out',
          },
        ],
      ]);
    });

    it('are kept when FileStat cannot be loaded', async () => {
      holdStart('ready');
      addFile(COPY);
      mockedLoad.mockImplementation(() => {
        throw new Error(`${COPY}: module missing`);
      });
      markFirstScreenShown();

      await requestStartCleanup();

      expect(fake.tree.has(pathToFileUri(COPY))).toBe(true);
      expect(JSON.stringify(consoleError.mock.calls)).toContain('documentCopiesCleanupFailed');
      expect(JSON.stringify(consoleError.mock.calls)).not.toMatch(/\/var|Rechnung|missing/);
    });
  });

  describe('the iOS device backup (ADR-0039 §3, step 3)', () => {
    const BACKUPS = `${DOCUMENTS}/backups`;
    const SNAPSHOTS = `${DOCUMENTS}/snapshots`;

    it('excludes backups/ and snapshots/ and clears data/, loading the module only in the run', async () => {
      holdStart('ready');
      stat.addDirectory(BACKUPS);
      stat.addDirectory(SNAPSHOTS);
      exclusion.excluded.add(DATA);

      const run = requestStartCleanup();
      await Promise.resolve();
      expect(mockedLoadExclusion).not.toHaveBeenCalled();
      markFirstScreenShown();

      await expect(run).resolves.toBe('done');
      expect([...exclusion.excluded].sort()).toEqual([BACKUPS, SNAPSHOTS]);
      expect(exclusion.calls).not.toContain(`set ${DATA} true`);
      expect(consoleError.mock.calls).toEqual([
        [
          'Start cleanup reported an error',
          {
            name: 'DeviceBackupExclusionAtStartError',
            code: 'data-exclusion-cleared',
            step: 'device-backup-data',
          },
        ],
      ]);
    });

    it('runs on a start that is not a normal start too', async () => {
      holdStart('unexpected');
      stat.addDirectory(BACKUPS);
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe('not-a-normal-start');
      expect([...exclusion.excluded]).toEqual([BACKUPS]);
    });

    it('reports a module that cannot be loaded and changes no outcome', async () => {
      holdStart('ready');
      stat.addDirectory(BACKUPS);
      mockedLoadExclusion.mockImplementation(() => {
        throw new Error(`module missing at ${DOCUMENTS}`);
      });
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe('done');
      expect(consoleError.mock.calls).toEqual([
        [
          'Start cleanup reported an error',
          {
            name: 'DeviceBackupExclusionAtStartError',
            code: 'error',
            step: 'device-backup-backups',
          },
        ],
        [
          'Start cleanup reported an error',
          { name: 'DeviceBackupExclusionAtStartError', code: 'error', step: 'device-backup-data' },
        ],
      ]);
    });
  });

  it('never follows a link from a leftover into data/', async () => {
    holdStart('ready');
    addFile(`${DOCUMENTS}/restore-staging/manifest.json`);
    addSymlink(`${DOCUMENTS}/restore-staging/data`, DATA);
    const dataBefore = entriesBelow(DATA);
    markFirstScreenShown();

    // The folder is renamed with the link in it, and nothing looks behind the link.
    await expect(requestStartCleanup()).resolves.toBe('done');

    expect(entriesBelow(`${DOCUMENTS}/restore-staging`)).toEqual([]);
    expect(entriesBelow(DATA)).toEqual(dataBefore);
    expect(leftoverDeletes()).toEqual([]);
    expect(stat.lstat(`${DOCUMENTS}/restore-staging/data`)).toEqual({ type: 'symlink' });
  });

  it('deletes and renames nothing and ends as failed when FileStat cannot be loaded', async () => {
    holdStart('ready');
    addFile(`${DOCUMENTS}/restore-staging/manifest.json`);
    addFile(LEFT_SUPPORT_ZIP);
    const before = [...fake.tree.keys()].sort();
    mockedLoad.mockImplementation(() => {
      throw Object.assign(new Error(`${DOCUMENTS}: module missing`), { code: 'ERR_X' });
    });
    markFirstScreenShown();

    await expect(requestStartCleanup()).resolves.toBe('failed');

    expect(leftoverDeletes()).toEqual([]);
    expect(fake.calls.filter((call) => call.includes('rename'))).toEqual([]);
    expect([...fake.tree.keys()].sort()).toEqual(before);
    expect(consoleError).toHaveBeenCalledWith('Start cleanup reported an error', {
      name: 'SupportDataAtStartError',
      code: 'supportDataAtStartFailed',
      step: 'support-data',
    });
  });

  it.each([
    ['cleans up next to a marker the held start tolerates', ['restore.json'], 'restore-blocked'],
    ['touches nothing next to one it does not', undefined, 'restart-required'],
  ] as const)('%s, and keeps the marker (#430)', async (_label, toleratedMarkers, outcome) => {
    holdStart('ready');
    const held = globalThis.__nordbriseWalloryLiveDatabase;
    if (held === undefined) throw new Error('test: no start');
    globalThis.__nordbriseWalloryLiveDatabase = { ...held, toleratedMarkers };
    addFile(`${DOCUMENTS}/restore.json`);
    addFile(`${DOCUMENTS}/backup-work/database.sqlite`);
    markFirstScreenShown();

    await expect(requestStartCleanup()).resolves.toBe(outcome);

    expect(fake.tree.has(`${DOCS}/restore.json`)).toBe(true);
    const isCleaned = entriesBelow(`${DOCUMENTS}/backup-work`).length === 0;
    expect(isCleaned).toBe(outcome === 'restore-blocked');
  });

  it.each([
    [true, 'restore-blocked'],
    [false, 'done'],
  ] as const)(
    'keeps restore-check.started only while the named connection may be open: %s (#459)',
    async (restartRequired, outcome) => {
      holdStart('ready');
      const held = globalThis.__nordbriseWalloryLiveDatabase;
      if (held?.status.kind !== 'failed') throw new Error('test: no failed start');
      globalThis.__nordbriseWalloryLiveDatabase = {
        ...held,
        status: { ...held.status, restartRequired },
        connection: { database: {} as SyncDatabase, close: () => undefined },
      };
      addFile(`${DOCUMENTS}/restore-check.started`);
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe(outcome);

      expect(fake.tree.has(`${DOCS}/restore-check.started`)).toBe(restartRequired);
    },
  );

  it.each<[string, DataFolderCheck | null | undefined]>([
    ['unexpected (e.g. a restore marker)', 'unexpected'],
    ['a start that ended before the check', null],
    ['no database start at all', undefined],
  ])(
    'touches no leftover but still removes the support data when the data-folder check was %s',
    async (_label, dataFolder) => {
      if (dataFolder !== undefined) holdStart(dataFolder);
      addFile(`${DOCUMENTS}/restore.json`);
      addFile(`${DOCUMENTS}/restore-staging/manifest.json`);
      addFile(LEFT_SUPPORT_ZIP);
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe('not-a-normal-start');

      expect(entriesBelow(SUPPORT)).toEqual([]);
      expect(leftoverDeletes().filter((call) => call.includes('/Documents/'))).toEqual([]);
      expect(entriesBelow(`${DOCUMENTS}/restore-staging`)).toHaveLength(2);
      expect(fake.tree.has(`${DOCS}/restore.json`)).toBe(true);
    },
  );

  describe('the support data in <cache>/support/ (#250, ADR-0025 §1, step 1)', () => {
    it('is removed on a normal start, with the leftovers', async () => {
      holdStart('ready');
      addFile(LEFT_SUPPORT_ZIP);
      addFile(`${SUPPORT}/${'b'.repeat(32)}/${SUPPORT_ZIP_NAME}.partial`);
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe('done');

      expect(entriesBelow(SUPPORT)).toEqual([]);
      expect(consoleError).not.toHaveBeenCalled();
    });

    it('is never deleted through a link, and the leftover cleanup still runs', async () => {
      holdStart('ready');
      addFile(`${DOCUMENTS}/restore-staging/manifest.json`);
      // A file elsewhere named like the support data ZIP, and an empty folder elsewhere.
      const namedLikeSupport = `${DATA}/files/document/${SUPPORT_ZIP_NAME}`;
      const emptyFolder = `${DATA}/files/photo`;
      addFile(namedLikeSupport);
      setInExpo(emptyFolder, 'directory');
      stat.addDirectory(emptyFolder);
      const fileLink = `${SUPPORT}/${'c'.repeat(32)}/${SUPPORT_ZIP_NAME}`;
      const folderLink = `${SUPPORT}/${'d'.repeat(32)}`;
      addFileSymlink(fileLink, namedLikeSupport);
      addSymlink(folderLink, emptyFolder);
      addFile(LEFT_SUPPORT_ZIP);
      const targetsBefore = [...entriesBelow(namedLikeSupport), ...entriesBelow(emptyFolder)];
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe('done');

      expect([...entriesBelow(namedLikeSupport), ...entriesBelow(emptyFolder)]).toEqual(
        targetsBefore,
      );
      expect(stat.lstat(namedLikeSupport)).toEqual({ type: 'file', size: 5 });
      expect(stat.lstat(emptyFolder)).toEqual({ type: 'directory' });
      const supportDeletes = fake.calls.filter((call) => call.includes('/Caches/'));
      expect(supportDeletes.some((call) => call.includes('c'.repeat(32)))).toBe(false);
      expect(supportDeletes.some((call) => call.includes('d'.repeat(32)))).toBe(false);
      // The support data of its own name next to the links is gone all the same.
      expect(fake.tree.has(pathToFileUri(LEFT_SUPPORT_ZIP))).toBe(false);
      // Step 2 ran although step 1 reported an error.
      expect(entriesBelow(`${DOCUMENTS}/restore-staging`)).toEqual([]);
      expect(consoleError).toHaveBeenCalledWith('Start cleanup reported an error', {
        name: 'SupportDataAtStartError',
        code: 'supportDataAtStartFailed',
        step: 'support-data',
      });
      for (const call of consoleError.mock.calls) {
        expect(JSON.stringify(call)).not.toMatch(/\/var|cause|stack|unknown-entry/);
      }
    });

    it('is left in place when <cache>/support itself is a link', async () => {
      holdStart('ready');
      const elsewhere = `${DATA}/files/other`;
      addFile(`${elsewhere}/${'e'.repeat(32)}/${SUPPORT_ZIP_NAME}`);
      addSymlink(SUPPORT, elsewhere);
      setInExpo(`${SUPPORT}/${'e'.repeat(32)}/${SUPPORT_ZIP_NAME}`, 'bytes');
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe('done');

      expect(fake.calls.filter((call) => call.includes('/Caches/'))).toEqual([]);
      expect(
        fake.tree.has(pathToFileUri(`${elsewhere}/${'e'.repeat(32)}/${SUPPORT_ZIP_NAME}`)),
      ).toBe(true);
    });
  });

  describe('the photo pipeline files in <cache>/photo-pipeline/ (ADR-0027 §8, step 1a)', () => {
    const PIPELINE = `${CACHES}/photo-pipeline`;
    const CRASH_ORIGINAL = `${PIPELINE}/3b241101-e2bb-4255-8caf-4136c566a962.heic`;
    const CRASH_OUTPUT = `${PIPELINE}/9f1c2d3e-4a5b-4c6d-8e7f-0123456789ab.jpg`;

    it.each<[string, DataFolderCheck]>([
      ['a normal start', 'ready'],
      ['a start that is not a normal start', 'unexpected'],
    ])('are deleted with their folder on %s, under the capture lock', async (_label, folder) => {
      holdStart(folder);
      addFile(CRASH_ORIGINAL);
      addFile(CRASH_OUTPUT);
      markFirstScreenShown();

      await requestStartCleanup();

      expect(entriesBelow(PIPELINE)).toEqual([]);
      expect(entriesBelow(DATA)).toEqual([`${DOCS}/data`, `${DOCS}/data/home.db`]);
      expect(consoleError).not.toHaveBeenCalled();
      expect(globalThis.__nordbriseWalloryCaptureLock?.isBusy()).toBe(false);
    });

    it("go together with the picker's copies in <cache>/ImagePicker/ (#536)", async () => {
      holdStart('ready');
      const picker = `${CACHES}/ImagePicker`;
      addFile(CRASH_ORIGINAL);
      addFile(`${picker}/3b241101-e2bb-4255-8caf-4136c566a962.jpeg`);
      addFile(`${picker}/9F1C2D3E-4A5B-4C6D-8E7F-0123456789AB.HEIC`);
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe('done');

      expect(entriesBelow(PIPELINE)).toEqual([]);
      expect(entriesBelow(picker)).toEqual([]);
      expect(entriesBelow(DATA)).toEqual([`${DOCS}/data`, `${DOCS}/data/home.db`]);
      expect(consoleError).not.toHaveBeenCalled();
    });

    it('go together with the leftovers of the camera and the manipulator (#542)', async () => {
      holdStart('ready');
      const camera = `${CACHES}/Camera`;
      const manipulator = `${CACHES}/ImageManipulator`;
      addFile(`${camera}/3b241101-e2bb-4255-8caf-4136c566a962.jpg`);
      addFile(`${camera}/9F1C2D3E-4A5B-4C6D-8E7F-0123456789AB.jpg`);
      addFile(`${manipulator}/0a1b2c3d-4e5f-4a6b-9c7d-8e9fa0b1c2d3.jpg`);
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe('done');

      expect(entriesBelow(camera)).toEqual([]);
      expect(entriesBelow(manipulator)).toEqual([]);
      expect(entriesBelow(DATA)).toEqual([`${DOCS}/data`, `${DOCS}/data/home.db`]);
      expect(consoleError).not.toHaveBeenCalled();
    });

    it('keep a foreign entry in <cache>/Camera/ and log only fixed identifiers (#542)', async () => {
      holdStart('ready');
      const camera = `${CACHES}/Camera`;
      addFile(`${camera}/3b241101-e2bb-4255-8caf-4136c566a962.jpg`);
      addFile(`${camera}/IMG_0001.jpg`);
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe('done');

      expect(entriesBelow(camera)).toHaveLength(2);
      expect(consoleError.mock.calls).toEqual([
        [
          'Start cleanup reported an error',
          { name: 'CameraCleanupFailedError', code: 'cameraCleanupFailed', step: 'camera' },
        ],
      ]);
    });

    it('are never deleted through a link at the folder name', async () => {
      holdStart('ready');
      const elsewhere = `${DATA}/files/photo`;
      const target = `${elsewhere}/3b241101-e2bb-4255-8caf-4136c566a962.heic`;
      addFile(target);
      addSymlink(PIPELINE, elsewhere);
      setInExpo(CRASH_ORIGINAL, 'bytes');
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe('done');

      expect(fake.tree.has(pathToFileUri(target))).toBe(true);
      expect(fake.calls.filter((call) => call.includes('/photo'))).toEqual([]);
      expect(consoleError).toHaveBeenCalledWith('Start cleanup reported an error', {
        name: 'PhotoPipelineCleanupFailedError',
        code: 'photoPipelineCleanupFailed',
        step: 'photo-pipeline',
      });
      for (const call of consoleError.mock.calls) {
        expect(JSON.stringify(call)).not.toMatch(/\/var|photo-pipeline\/|heic|cause|stack/);
      }
    });

    it('are kept when FileStat cannot be loaded, and the error names no path', async () => {
      holdStart('ready');
      addFile(CRASH_ORIGINAL);
      mockedLoad.mockImplementation(() => {
        throw new Error(`${CRASH_ORIGINAL}: module missing`);
      });
      markFirstScreenShown();

      await requestStartCleanup();

      expect(fake.tree.has(pathToFileUri(CRASH_ORIGINAL))).toBe(true);
      expect(consoleError).toHaveBeenCalledWith('Start cleanup reported an error', {
        name: 'PhotoPipelineCleanupFailedError',
        code: 'photoPipelineCleanupFailed',
        step: 'photo-pipeline',
      });
      for (const call of consoleError.mock.calls) {
        expect(JSON.stringify(call)).not.toMatch(/\/var|heic|module missing/);
      }
    });

    it('are kept when the crash guard skips the run', async () => {
      holdStart('ready');
      addFile(CRASH_ORIGINAL);
      fake.tree.set(GUARD_URI, JSON.stringify({ build: '1.4.0', attempts: 2 }));
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe('skipped-by-guard');

      expect(fake.tree.has(pathToFileUri(CRASH_ORIGINAL))).toBe(true);
    });
  });

  it('skips the run without loading FileStat after two unfinished runs of this build', async () => {
    holdStart('ready');
    fake.tree.set(GUARD_URI, JSON.stringify({ build: '1.4.0', attempts: 2 }));
    markFirstScreenShown();

    await expect(requestStartCleanup()).resolves.toBe('skipped-by-guard');

    expect(mockedLoad).not.toHaveBeenCalled();
    expect(mockedLoadExclusion).not.toHaveBeenCalled();
    expect(fake.tree.get(GUARD_URI)).toBe(JSON.stringify({ build: '1.4.0', attempts: 2 }));
  });

  it('counts a new iOS build of the same version as a new build for the guard', async () => {
    constants.platform = { ios: { buildNumber: '8' } };
    fake.tree.set(GUARD_URI, JSON.stringify({ build: '1.4.0+7', attempts: 2 }));
    holdStart('ready');
    markFirstScreenShown();

    await expect(requestStartCleanup()).resolves.toBe('done');

    expect(mockedLoad).toHaveBeenCalledTimes(10);
    expect(fake.tree.has(GUARD_URI)).toBe(false);
  });

  it('names a data.discard it cannot confirm as old data with the current time', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_765_000_000_000);
    try {
      holdStart('ready');
      addFile(`${DOCUMENTS}/data.discard/home.db`);
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe('done');

      expect(fake.calls).toContain(
        `Directory.rename ${DOCS}/data.discard -> data.damaged-1765000000000`,
      );
    } finally {
      now.mockRestore();
    }
  });

  it('logs only fixed identifiers in development builds, never a path, cause or message', async () => {
    holdStart('ready');
    addFile(`${DOCUMENTS}/restore-staging/manifest.json`);
    stat.failOn('lstat', `${DOCUMENTS}/restore-staging`, new Error(`EIO ${DOCUMENTS}`));
    markFirstScreenShown();

    await expect(requestStartCleanup()).resolves.toBe('restore-blocked');

    expect(consoleError).toHaveBeenCalledWith('Start cleanup reported an error', {
      name: 'LeftoverCleanupFailedError',
      code: 'leftoverCleanupFailed',
      step: 'restore-staging',
    });
    for (const call of consoleError.mock.calls) {
      expect(JSON.stringify(call)).not.toMatch(/\/var|EIO|cause|stack/);
    }
  });

  describe('the notice about an interrupted restore (ADR-0025 §4)', () => {
    /** A fresh runtime, as after the app was closed and opened again; the files stay. */
    function restartApp(): void {
      delete globalThis.__nordbriseHeimroStartCleanup;
      delete globalThis.__nordbriseHeimroRestoreNotice;
      delete globalThis.__nordbriseWalloryDataLock;
      delete globalThis.__nordbriseWalloryLiveDatabase;
      fake.calls.length = 0;
    }

    /**
     * Rebuilds the fake `FileStat` from the expo fake, so it no longer shows what the last run
     * deleted through expo-file-system. Only for trees without links, which the expo fake lacks.
     */
    function forgetWhatTheExpoFakeDeleted(): void {
      stat = createFakeFileStat();
      for (const [uri, value] of fake.tree) {
        const path = decodeURIComponent(uri.slice('file://'.length));
        if (value === 'directory') stat.addDirectory(path);
        else stat.addFile(path, value.length);
      }
    }

    // The expo fake and the fake `FileStat` are separate; a file the wiring creates through
    // expo-file-system has to show in `lstat` too, as it does on a device.
    const setInTree = fake.tree.set.bind(fake.tree);
    beforeEach(() => {
      jest.spyOn(fake.tree, 'set').mockImplementation((uri, value) => {
        if (uri === NOTICED_URI) stat.addFile(`${DOCUMENTS}/restore-interrupted.noticed`, 0);
        return setInTree(uri, value);
      });
    });

    afterEach(() => {
      jest.mocked(fake.tree.set).mockRestore();
    });

    /** Starts the app: a normal start whose root layout subscribes once it is shown. */
    async function startApp(show: () => void): Promise<StartCleanupOutcome> {
      holdStart('ready');
      const run = requestStartCleanup();
      markFirstScreenShown();
      const unsubscribe = onInterruptedRestoreNotice(show);
      try {
        return await run;
      } finally {
        unsubscribe();
      }
    }

    it('is shown once, and its file is created only after it was shown', async () => {
      addFile(`${DOCUMENTS}/restore-staging/manifest.json`);
      // The cleanup cannot rename restore-staging/, so it is still there at the next start.
      stat.failOn('realpath', `${DOCUMENTS}/restore-staging`, new Error('EIO'));
      const seenFileWhenShown: boolean[] = [];
      const show = jest.fn(() => {
        seenFileWhenShown.push(fake.tree.has(NOTICED_URI));
      });

      await expect(startApp(show)).resolves.toBe('restore-blocked');

      expect(show).toHaveBeenCalledTimes(1);
      expect(seenFileWhenShown).toEqual([false]);
      expect(fake.tree.get(NOTICED_URI)).toBe('');

      restartApp();
      await expect(startApp(show)).resolves.toBe('restore-blocked');

      expect(show).toHaveBeenCalledTimes(1);
    });

    // With real SQLite: `expo-restore-recovery.test.ts`.
    it.each([
      ['no connection is held', false, false, 0],
      ['the connection must not be used any more', true, true, 0],
      ['the header cannot be read', true, false, 1],
    ])(
      'says nothing about the open data if %s (#524)',
      async (_label, isConnected, restartRequired, reports) => {
        addFile(`${DOCUMENTS}/restore-staging/manifest.json`);
        holdStart('ready');
        const held = globalThis.__nordbriseWalloryLiveDatabase;
        if (held?.status.kind !== 'failed') throw new Error('test: no failed start');
        globalThis.__nordbriseWalloryLiveDatabase = {
          ...held,
          status: { ...held.status, restartRequired },
          // Every use of this database throws.
          connection: isConnected ? { database: {} as SyncDatabase, close: () => undefined } : null,
        };
        markFirstScreenShown();
        const show = jest.fn();
        const unsubscribe = onInterruptedRestoreNotice(show);

        await requestStartCleanup();
        unsubscribe();

        expect(show.mock.calls).toEqual([['earlier-entries-aside']]);
        expect(consoleError).toHaveBeenCalledTimes(reports);
      },
    );

    it('is shown again for a new interrupted restore once the cleanup removed the old one', async () => {
      const show = jest.fn();
      addFile(`${DOCUMENTS}/restore-staging/manifest.json`);

      await expect(startApp(show)).resolves.toBe('done');

      expect(show).toHaveBeenCalledTimes(1);
      // The cleanup removed restore-staging/ and the file with it.
      expect(entriesBelow(`${DOCUMENTS}/restore-staging`)).toEqual([]);
      expect(fake.tree.has(NOTICED_URI)).toBe(false);

      restartApp();
      addFile(`${DOCUMENTS}/restore-staging/manifest.json`);
      await startApp(show);

      expect(show).toHaveBeenCalledTimes(2);
    });

    it('is shown when the layout subscribes only after the run, without a file once the folder is gone', async () => {
      addFile(`${DOCUMENTS}/restore-staging/manifest.json`);
      holdStart('ready');
      markFirstScreenShown();
      await expect(requestStartCleanup()).resolves.toBe('done');
      const show = jest.fn();

      onInterruptedRestoreNotice(show)();

      expect(show).toHaveBeenCalledTimes(1);
      expect(fake.tree.has(NOTICED_URI)).toBe(false);

      restartApp();
      forgetWhatTheExpoFakeDeleted();
      await expect(startApp(show)).resolves.toBe('done');

      expect(show).toHaveBeenCalledTimes(1);
      expect(fake.tree.has(NOTICED_URI)).toBe(false);
    });

    it('is not shown when only its file is there without restore-staging/, and the cleanup deletes the file', async () => {
      addFile(`${DOCUMENTS}/restore-interrupted.noticed`);
      const show = jest.fn();

      await expect(startApp(show)).resolves.toBe('done');

      expect(show).not.toHaveBeenCalled();
      expect(fake.tree.has(NOTICED_URI)).toBe(false);
      expect(fake.calls).toContain(`File.delete ${NOTICED_URI}`);
    });

    // The file would outlive its restore and hide the notice of a later one.
    it.each(['unchanged', 'entries-aside'] as const)(
      'creates no file if restore-staging/ was gone before the waiting notice was shown: %s',
      (notice) => {
        const show = jest.fn();
        raiseInterruptedRestoreNotice(notice);

        onInterruptedRestoreNotice(show)();

        expect(show.mock.calls).toEqual([[notice]]);
        expect(fake.tree.has(NOTICED_URI)).toBe(false);
        expect(consoleError).not.toHaveBeenCalled();
      },
    );

    it('is recorded with the result of the repair only while restore-staging/ is there', () => {
      recordRestoreMessageShown();
      expect(fake.tree.has(NOTICED_URI)).toBe(false);

      addFile(`${DOCUMENTS}/restore-staging/manifest.json`);
      recordRestoreMessageShown();
      recordRestoreMessageShown();

      expect(fake.tree.get(NOTICED_URI)).toBe('');
      expect(fake.calls.filter((call) => call.startsWith('File.create'))).toHaveLength(1);
      expect(consoleError).not.toHaveBeenCalled();
    });

    it('is not recorded with the result if the folder cannot be listed, which is only reported', () => {
      const { documentUri } = fake;
      fake.documentUri = 'file:///missing';
      try {
        recordRestoreMessageShown();
      } finally {
        fake.documentUri = documentUri;
      }

      expect(fake.calls).toEqual([]);
      expect(consoleError).toHaveBeenCalledWith('Start cleanup reported an error', {
        name: 'Error',
      });
    });

    it('is not shown on a start that is not a normal start', async () => {
      addFile(`${DOCUMENTS}/restore-staging/manifest.json`);
      const show = jest.fn();
      holdStart('unexpected');
      markFirstScreenShown();
      onInterruptedRestoreNotice(show);

      await expect(requestStartCleanup()).resolves.toBe('not-a-normal-start');

      expect(show).not.toHaveBeenCalled();
    });

    it('reports a file it cannot create with fixed identifiers only, and still shows the notice', async () => {
      addFile(`${DOCUMENTS}/restore-staging/manifest.json`);
      // The cleanup cannot rename restore-staging/, so the file is still owed.
      stat.failOn('realpath', `${DOCUMENTS}/restore-staging`, new Error('EIO'));
      const show = jest.fn();
      holdStart('ready');
      markFirstScreenShown();
      await requestStartCleanup();
      consoleError.mockClear();
      jest.mocked(fake.tree.set).mockImplementationOnce((uri) => {
        throw new Error(`exists: ${uri}`);
      });

      onInterruptedRestoreNotice(show)();

      expect(show).toHaveBeenCalledTimes(1);
      expect(fake.calls).toContain(`File.create ${NOTICED_URI}`);
      expect(fake.tree.has(NOTICED_URI)).toBe(false);
      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(consoleError).toHaveBeenCalledWith('Start cleanup reported an error', {
        name: 'Error',
      });
      for (const call of consoleError.mock.calls) {
        expect(JSON.stringify(call)).not.toMatch(/\/var|exists|noticed|cause|stack/);
      }
    });
  });

  it('logs nothing in a release build', async () => {
    const scope = globalThis as unknown as { __DEV__: boolean };
    const wasDevelopment = scope.__DEV__;
    scope.__DEV__ = false;
    try {
      holdStart('ready');
      mockedLoad.mockImplementation(() => {
        throw new Error('module missing');
      });
      addFile(`${DOCUMENTS}/restore-staging/manifest.json`);
      markFirstScreenShown();

      await expect(requestStartCleanup()).resolves.toBe('failed');

      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      scope.__DEV__ = wasDevelopment;
    }
  });
});

describe('installedBuild', () => {
  beforeEach(() => {
    delete constants.platform;
  });

  it('is the app version of the embedded app config on Android, which has no build number', () => {
    constants.expoConfig = { version: '2.0.1' };
    constants.platform = {};

    expect(installedBuild()).toBe('2.0.1');
  });

  it('is the app version plus the native build number on iOS', () => {
    constants.expoConfig = { version: '2.0.1' };
    constants.platform = { ios: { buildNumber: '37' } };

    expect(installedBuild()).toBe('2.0.1+37');
  });

  it.each([null, ''])('is the app version alone when iOS gives no build number (%p)', (number) => {
    constants.expoConfig = { version: '2.0.1' };
    constants.platform = { ios: { buildNumber: number } };

    expect(installedBuild()).toBe('2.0.1');
  });

  it('is a fixed placeholder without an app config', () => {
    constants.expoConfig = null;

    expect(installedBuild()).toBe('unknown');
  });
});

describe('createExpoGuardFile for the start repair (ADR-0046 §3)', () => {
  const RECOVERY_URI = `${DOCS}/restore-recovery.started`;
  const guard = createExpoGuardFile(RESTORE_RECOVERY_GUARD_FILE);

  beforeEach(() => {
    fake.tree.clear();
    fake.calls.length = 0;
    fake.documentUri = DOCS;
  });

  it('writes, reads and deletes only its own single file', () => {
    fake.tree.set(GUARD_URI, 'cleanup');

    guard.create('text');
    expect(guard.read()).toBe('text');
    guard.remove();
    guard.remove();

    expect(fake.calls).toEqual([
      `File.create ${RECOVERY_URI}`,
      `File.writeSync ${RECOVERY_URI}`,
      `File.delete ${RECOVERY_URI}`,
    ]);
    expect([...fake.tree]).toEqual([[GUARD_URI, 'cleanup']]);
  });

  it('never writes to or deletes a folder at its name', () => {
    fake.tree.set(RECOVERY_URI, 'directory');

    expect(guard.read()).toBeNull();
    expect(() => guard.create('text')).toThrow();
    guard.remove();

    expect([...fake.tree]).toEqual([[RECOVERY_URI, 'directory']]);
  });
});

describe('createExpoGuardFile', () => {
  beforeEach(() => {
    fake.tree.clear();
    fake.calls.length = 0;
    fake.documentUri = DOCS;
  });

  it('reads null while no file is there, and the text once created', () => {
    const guard = createExpoGuardFile();

    expect(guard.read()).toBeNull();
    guard.create('{"build":"1.4.0","attempts":1}');

    expect(guard.read()).toBe('{"build":"1.4.0","attempts":1}');
    expect(fake.calls).toEqual([`File.create ${GUARD_URI}`, `File.writeSync ${GUARD_URI}`]);
  });

  it('never creates over an existing entry', () => {
    fake.tree.set(GUARD_URI, 'old');

    expect(() => createExpoGuardFile().create('new')).toThrow();
    expect(fake.tree.get(GUARD_URI)).toBe('old');
  });

  it('deletes only its own single file, and nothing when it is absent', () => {
    const guard = createExpoGuardFile();
    fake.tree.set(GUARD_URI, 'x');
    fake.tree.set(`${DOCS}/other`, 'y');

    guard.remove();
    guard.remove();

    expect(fake.calls).toEqual([`File.delete ${GUARD_URI}`]);
    expect([...fake.tree.keys()]).toEqual([`${DOCS}/other`]);
  });

  it('reads a folder at its name as absent, whose create then fails, so the run is skipped', () => {
    fake.tree.set(GUARD_URI, 'directory');
    const guard = createExpoGuardFile();

    expect(guard.read()).toBeNull();
    expect(() => guard.create('{}')).toThrow();
    guard.remove();
    expect(fake.tree.get(GUARD_URI)).toBe('directory');
  });
});
