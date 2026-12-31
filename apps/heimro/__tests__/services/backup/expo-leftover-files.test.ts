import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { createDataLock } from '../../../services/backup/data-lock';
import { runDataOperation } from '../../../services/backup/data-operation';
import {
  createExpoLeftoverFiles,
  DataFolderProtectedError,
  DirectoryNotEmptyError,
  EntryTypeRefusedError,
  FileEndUnreadableError,
  PathRedirectedError,
  UnexpectedEntryKindError,
} from '../../../services/backup/expo-leftover-files';
import {
  EntryNotAFileError,
  LeftoverCleanupFailedError,
  runLeftoverCleanup,
} from '../../../services/backup/leftover-cleanup';
import {
  NORMAL_MODE_MARKER_FILE,
  RESTORE_INTERRUPTED_NOTICED_FILE,
  RESTORE_RECOVERY_GUARD_FILE,
} from '../../../services/backup/backup-layout';
import { judgeManualBackupFolders } from '../../../services/backup/manual-backup-folders';
import { START_CLEANUP_GUARD_FILE } from '../../../services/backup/start-cleanup-guard';
import {
  RenameAcrossFoldersError,
  RenameTargetExistsError,
} from '../../../services/database/expo-database-files';
import {
  fileUriToPath,
  InvalidFileUriError,
  pathToFileUri,
} from '../../../services/database/paths';
import { withExpoListing } from '../../../test-support/expo-listing';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

/** The in-memory stand-in for expo-file-system, keyed by `file://` URI. */
interface FakeFileSystem {
  readonly tree: Map<string, 'directory' | Uint8Array>;
  documentUri: string;
  readonly calls: string[];
  /** Bytes per read, to test the read loop; and a size the handle reports instead of the real. */
  readChunk: number;
  reportedSize: number | null | undefined;
  /** Runs before `Directory.list()` returns, so a test can add an entry mid-removal. */
  beforeList: ((uri: string) => void) | null;
  /** Whether `Directory.list()` reports the folder as empty, as on Android after an error (#333). */
  listsAsEmpty: ((uri: string) => boolean) | null;
  /** URIs whose `delete()` throws, as a native delete that fails (EIO, a busy file). */
  readonly failingDeletes: Set<string>;
}

// No native module in Jest: expo-file-system is replaced by a fake of the classes the adapter
// uses, which records what the adapter asks for. It does not model links; the fake `FileStat`
// does, and every test sets both up through the helpers below.
jest.mock('expo-file-system', () => {
  const fake: FakeFileSystem = {
    tree: new Map(),
    documentUri: '',
    calls: [],
    readChunk: Number.MAX_SAFE_INTEGER,
    reportedSize: undefined,
    beforeList: null,
    listsAsEmpty: null,
    failingDeletes: new Set(),
  };
  const nameOf = (uri: string): string => decodeURIComponent(uri.slice(uri.lastIndexOf('/') + 1));
  const below = (uri: string): string[] =>
    [...fake.tree.keys()].filter((entry) => entry === uri || entry.startsWith(`${uri}/`));
  class Entry {
    readonly uri: string;
    constructor(uri: string) {
      this.uri = uri.replace(/\/+$/, '');
    }
    get name(): string {
      return nameOf(this.uri);
    }
    rename(name: string): void {
      fake.calls.push(`${this.constructor.name}.rename ${this.uri} ${name}`);
      const target = `${this.uri.slice(0, this.uri.lastIndexOf('/'))}/${name}`;
      for (const entry of below(this.uri)) {
        const value = fake.tree.get(entry);
        fake.tree.delete(entry);
        if (value !== undefined) fake.tree.set(target + entry.slice(this.uri.length), value);
      }
    }
    delete(): void {
      fake.calls.push(`${this.constructor.name}.delete ${this.uri}`);
      if (fake.failingDeletes.has(this.uri)) throw new Error('fake: delete failed');
      for (const entry of below(this.uri)) fake.tree.delete(entry);
    }
  }
  class File extends Entry {
    open(mode: string) {
      fake.calls.push(`File.open ${this.uri} ${mode}`);
      const bytes = fake.tree.get(this.uri);
      if (!(bytes instanceof Uint8Array)) throw new Error('fake: no file');
      const handle = {
        offset: 0 as number | null,
        size: (fake.reportedSize === undefined ? bytes.length : fake.reportedSize) as number | null,
        readBytesSync(length: number): Uint8Array {
          const start = handle.offset ?? 0;
          const chunk = bytes.slice(start, start + Math.min(length, fake.readChunk));
          handle.offset = start + chunk.length;
          return chunk;
        },
        close(): void {
          fake.calls.push('FileHandle.close');
        },
      };
      return handle;
    }
  }
  class Directory extends Entry {
    list(): Entry[] {
      fake.beforeList?.(this.uri);
      if (fake.listsAsEmpty?.(this.uri) === true) return [];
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
  };
  return { File, Directory, Paths, FileMode: { ReadOnly: 'r' }, __fake: fake };
});

const fake = jest.requireMock<{ __fake: FakeFileSystem }>('expo-file-system').__fake;

const DOCUMENTS = '/var/My App/Documents';
const DOCS = 'file:///var/My%20App/Documents';
const DATA = `${DOCUMENTS}/data`;

let stat: FakeFileStat;

/** Sets `value` at `path` in the expo fake, with every missing folder above it. */
function setInExpo(path: string, value: 'directory' | Uint8Array): void {
  const segments = path.split('/');
  for (let end = 2; end < segments.length; end += 1) {
    const folder = pathToFileUri(segments.slice(0, end).join('/'));
    if (!fake.tree.has(folder)) fake.tree.set(folder, 'directory');
  }
  fake.tree.set(pathToFileUri(path), value);
}

/** Adds a folder to both fakes. */
function addDirectory(path: string): void {
  setInExpo(path, 'directory');
  stat.addDirectory(path);
}

/** Adds a regular file to both fakes. */
function addFile(path: string, bytes: Uint8Array = new Uint8Array()): void {
  setInExpo(path, bytes);
  stat.addFile(path, bytes.length);
}

/**
 * Adds a link. expo-file-system follows it, so it lists the link like the folder it points to;
 * only `lstat` sees the link.
 */
function addSymlink(path: string, target: string): void {
  setInExpo(path, 'directory');
  stat.addSymlink(path, target);
}

/** Every entry of the expo fake below `path`, for "unchanged" checks. */
function entriesBelow(path: string): [string, 'directory' | Uint8Array][] {
  const uri = pathToFileUri(path);
  return [...fake.tree.entries()].filter(([key]) => key === uri || key.startsWith(`${uri}/`));
}

function createFiles(): ReturnType<typeof createExpoLeftoverFiles> {
  return createExpoLeftoverFiles(() => withExpoListing(stat));
}

/**
 * Creates the adapter over a `FileStat` that runs `swap` right before the second `lstat` of
 * `path`: the first is the removal plan, the second the check right before the delete.
 */
function createFilesSwappingAfterPlan(
  path: string,
  swap: () => void,
): ReturnType<typeof createExpoLeftoverFiles> {
  let lstats = 0;
  return createExpoLeftoverFiles(() => ({
    ...withExpoListing(stat),
    lstat: (entry) => {
      if (entry === path) {
        lstats += 1;
        if (lstats === 2) swap();
      }
      return stat.lstat(entry);
    },
  }));
}

describe('createExpoLeftoverFiles', () => {
  beforeEach(() => {
    fake.tree.clear();
    fake.calls.length = 0;
    fake.documentUri = `${DOCS}/`;
    fake.readChunk = Number.MAX_SAFE_INTEGER;
    fake.reportedSize = undefined;
    fake.beforeList = null;
    fake.listsAsEmpty = null;
    fake.failingDeletes.clear();
    stat = createFakeFileStat();
    addDirectory(DOCUMENTS);
    addFile(`${DATA}/home.db`, new Uint8Array([1]));
    addFile(`${DATA}/files/a/photo.jpg`, new Uint8Array([2]));
  });

  it('reports the document directory as a plain path', () => {
    expect(createFiles().documentDirectory).toBe(DOCUMENTS);
  });

  it('throws for a document directory that is no file URI', () => {
    fake.documentUri = 'content://x';

    expect(() => createFiles()).toThrow(InvalidFileUriError);
  });

  it('loads the FileStat on first use, once', () => {
    const load = jest.fn(() => withExpoListing(stat));
    const files = createExpoLeftoverFiles(load);

    expect(load).not.toHaveBeenCalled();
    files.kind(DATA);
    files.kind(DOCUMENTS);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('fails a call when the FileStat cannot be loaded, and deletes nothing', () => {
    addFile(`${DOCUMENTS}/x.partial`);
    const files = createExpoLeftoverFiles(() => {
      throw new Error('module unavailable');
    });

    expect(() => files.removeFile(`${DOCUMENTS}/x.partial`)).toThrow('module unavailable');
    expect(fake.calls).toEqual([]);
  });

  describe('kind', () => {
    it('tells files, directories and missing entries apart by lstat, and lists names', () => {
      addDirectory(`${DOCUMENTS}/backup-work`);
      addFile(`${DOCUMENTS}/restore-check.started`);
      const files = createFiles();

      expect(files.kind(`${DOCUMENTS}/backup-work`)).toBe('directory');
      expect(files.kind(`${DOCUMENTS}/restore-check.started`)).toBe('file');
      expect(files.kind(`${DOCUMENTS}/none`)).toBe('missing');
      expect(stat.calls).toEqual([
        `lstat ${DOCUMENTS}/backup-work`,
        `lstat ${DOCUMENTS}/restore-check.started`,
        `lstat ${DOCUMENTS}/none`,
      ]);
      expect([...files.list(DOCUMENTS)].sort()).toEqual([
        'backup-work',
        'data',
        'restore-check.started',
      ]);
    });

    it.each([
      ['a link to a folder', (path: string) => addSymlink(path, DATA)],
      ['a dangling link', (path: string) => addSymlink(path, `${DOCUMENTS}/gone`)],
      ['another entry type', (path: string) => stat.addOther(path)],
    ])('refuses %s instead of following it', (_label, add) => {
      add(`${DOCUMENTS}/backup-work`);

      expect(() => createFiles().kind(`${DOCUMENTS}/backup-work`)).toThrow(EntryTypeRefusedError);
    });
  });

  describe('size', () => {
    it('reads the size of a file by lstat, also in data/', () => {
      addFile(`${DATA}/home.db-wal`, new Uint8Array());

      expect(createFiles().size(`${DATA}/home.db`)).toBe(1);
      expect(createFiles().size(`${DATA}/home.db-wal`)).toBe(0);
    });

    it('throws for anything but a file, and never answers 0', () => {
      addSymlink(`${DATA}/link`, `${DATA}/home.db`);

      for (const path of [DATA, `${DATA}/none`, `${DATA}/link`]) {
        expect(() => createFiles().size(path)).toThrow(UnexpectedEntryKindError);
      }
    });
  });

  describe('never touches data/', () => {
    it.each([
      ['removeFile', `${DATA}/home.db`],
      ['removeDirectory', DATA],
      ['removeDirectory', `${DATA}/files`],
    ] as const)('refuses %s on %s', (operation, path) => {
      expect(() => createFiles()[operation](path)).toThrow(DataFolderProtectedError);
      expect(fake.calls).toEqual([]);
    });

    it.each([
      [DATA, `${DOCUMENTS}/data.damaged-1`],
      [`${DOCUMENTS}/data.discard`, DATA],
    ])('refuses a rename from %s to %s', (from, to) => {
      addDirectory(`${DOCUMENTS}/data.discard`);

      expect(() => createFiles().rename(from, to)).toThrow(DataFolderProtectedError);
      expect(fake.calls).toEqual([]);
    });

    it('still serves a sibling whose name only starts with data', () => {
      addFile(`${DOCUMENTS}/data.discard/home.db`);

      createFiles().removeDirectory(`${DOCUMENTS}/data.discard`);

      expect(fake.calls).toEqual([
        `NativeUnlink.delete ${DOCS}/data.discard/home.db`,
        `Directory.delete ${DOCS}/data.discard`,
      ]);
      expect(fake.tree.has(`${DOCS}/data/home.db`)).toBe(true);
    });

    it('keeps data/ unchanged when nested links in leftovers point into it, and no backup starts', async () => {
      // Links deep in the trees: on Android `Directory.delete()` would follow them into `data/`.
      const workLink = `${DOCUMENTS}/backup-work/files/a/b/live`;
      const stagingLink = `${DOCUMENTS}/restore-staging/data/home.db`;
      addFile(`${DOCUMENTS}/backup-work/database.sqlite`);
      addFile(`${DOCUMENTS}/backup-work/files/a/old.jpg`);
      addSymlink(workLink, DATA);
      addFile(`${DOCUMENTS}/restore-staging/manifest.json`);
      addSymlink(stagingLink, `${DATA}/home.db`);
      const dataBefore = entriesBelow(DATA);
      const linksBefore = [stat.lstat(workLink), stat.lstat(stagingLink)];
      const operation = jest.fn(async () => 'backed up');

      const outcome = await runDataOperation(
        {
          kind: 'backup',
          lock: createDataLock(),
          heldStart: () => undefined,
          cleanup: {
            files: createFiles(),
            now: () => 7,
            reportError: () => undefined,
            snapshotWritesSettled: () => true,
          },
        },
        operation,
      );

      expect(outcome).toEqual({
        status: 'cleanup-failed',
        code: 'leftoverCleanupFailed',
        // `restore-staging/` is only renamed, with the link in it.
        failedSteps: ['backup-work'],
      });
      expect(fake.calls).toEqual([`Directory.rename ${DOCS}/restore-staging data.damaged-7`]);
      expect(operation).not.toHaveBeenCalled();
      expect(entriesBelow(DATA)).toEqual(dataBefore);
      expect(fake.calls.filter((call) => call.includes('.delete '))).toEqual([]);
      expect([stat.lstat(workLink), stat.lstat(stagingLink)]).toEqual(linksBefore);
      expect(linksBefore).toEqual([{ type: 'symlink' }, { type: 'symlink' }]);
    });

    it.each([
      [START_CLEANUP_GUARD_FILE, 'start-cleanup-guard', 'into data/', `${DATA}/home.db`],
      [START_CLEANUP_GUARD_FILE, 'start-cleanup-guard', 'to a folder', `${DOCUMENTS}/elsewhere`],
      [RESTORE_RECOVERY_GUARD_FILE, 'restore-recovery-guard', 'into data/', `${DATA}/home.db`],
      [
        RESTORE_RECOVERY_GUARD_FILE,
        'restore-recovery-guard',
        'to a folder',
        `${DOCUMENTS}/elsewhere`,
      ],
    ])(
      'never deletes or follows a link at the guard name %s (%s), pointing %s, in B1',
      async (name, step, _case, target) => {
        // ADR-0025 §5, ADR-0046 §3: the guard files are deleted only as single regular files.
        addFile(`${DOCUMENTS}/elsewhere/kept.txt`, new Uint8Array([3]));
        const link = `${DOCUMENTS}/${name}`;
        addSymlink(link, target);
        const before = [...fake.tree.entries()];
        const reported: LeftoverCleanupFailedError[] = [];

        const outcome = await runDataOperation(
          {
            kind: 'backup',
            lock: createDataLock(),
            heldStart: () => undefined,
            cleanup: {
              files: createFiles(),
              now: () => 7,
              reportError: (error) => reported.push(error),
              snapshotWritesSettled: () => true,
            },
          },
          async () => 'backed up',
        );

        expect(outcome).toEqual({ status: 'done', value: 'backed up' });
        expect(fake.calls.filter((call) => call.includes('.delete '))).toEqual([]);
        expect([...fake.tree.entries()]).toEqual(before);
        expect(stat.lstat(link)).toEqual({ type: 'symlink' });
        expect(reported).toEqual([expect.objectContaining({ step })]);
        expect(reported[0]?.cause).toBeInstanceOf(EntryTypeRefusedError);
      },
    );

    it('deletes a regular guard file in R0 as a single file', async () => {
      addFile(`${DOCUMENTS}/${START_CLEANUP_GUARD_FILE}`, new Uint8Array([1]));

      const outcome = await runDataOperation(
        {
          kind: 'restore',
          lock: createDataLock(),
          heldStart: () => undefined,
          cleanup: {
            files: createFiles(),
            now: () => 7,
            reportError: () => undefined,
            snapshotWritesSettled: () => true,
          },
        },
        async () => 'restored',
      );

      expect(outcome).toEqual({ status: 'done', value: 'restored' });
      expect(fake.calls.filter((call) => call.includes('.delete '))).toEqual([
        `NativeUnlink.delete ${DOCS}/${START_CLEANUP_GUARD_FILE}`,
      ]);
    });

    it.each([
      ['backup', 'into data/', `${DATA}/home.db`],
      ['restore', 'into data/', `${DATA}/home.db`],
      ['backup', 'to a folder', `${DOCUMENTS}/elsewhere`],
      ['restore', 'to a folder', `${DOCUMENTS}/elsewhere`],
    ] as const)(
      'never deletes or follows a link at the restore notice name in a %s, pointing %s',
      async (kind, _case, target) => {
        // ADR-0025 §5: the notice file is deleted only as a single regular file.
        addFile(`${DOCUMENTS}/elsewhere/kept.txt`, new Uint8Array([3]));
        const link = `${DOCUMENTS}/${RESTORE_INTERRUPTED_NOTICED_FILE}`;
        addSymlink(link, target);
        const before = [...fake.tree.entries()];
        const reported: LeftoverCleanupFailedError[] = [];
        const operation = jest.fn(async () => 'ran');

        const outcome = await runDataOperation(
          {
            kind,
            lock: createDataLock(),
            heldStart: () => undefined,
            cleanup: {
              files: createFiles(),
              now: () => 7,
              reportError: (error) => reported.push(error),
              snapshotWritesSettled: () => true,
            },
          },
          operation,
        );

        // It is in the way of a restore only (#407).
        expect(outcome).toEqual(
          kind === 'backup'
            ? { status: 'done', value: 'ran' }
            : {
                status: 'cleanup-failed',
                code: 'leftoverCleanupFailed',
                failedSteps: ['restore-staging'],
              },
        );
        expect(operation).toHaveBeenCalledTimes(kind === 'backup' ? 1 : 0);
        expect(fake.calls.filter((call) => call.includes('.delete '))).toEqual([]);
        expect([...fake.tree.entries()]).toEqual(before);
        expect(stat.lstat(link)).toEqual({ type: 'symlink' });
        expect(reported[0]?.cause).toBeInstanceOf(EntryTypeRefusedError);
      },
    );

    it('deletes a regular restore notice file in B1 as a single file', async () => {
      addFile(`${DOCUMENTS}/${RESTORE_INTERRUPTED_NOTICED_FILE}`, new Uint8Array([]));

      const outcome = await runDataOperation(
        {
          kind: 'backup',
          lock: createDataLock(),
          heldStart: () => undefined,
          cleanup: {
            files: createFiles(),
            now: () => 7,
            reportError: () => undefined,
            snapshotWritesSettled: () => true,
          },
        },
        async () => 'backed up',
      );

      expect(outcome).toEqual({ status: 'done', value: 'backed up' });
      expect(fake.calls.filter((call) => call.includes('.delete '))).toEqual([
        `NativeUnlink.delete ${DOCS}/${RESTORE_INTERRUPTED_NOTICED_FILE}`,
      ]);
    });

    it('refuses a directory whose real path is inside data/, through a link on the way', () => {
      // `backups` is a link into `data/`; `lstat` follows it as a folder on the way, `realpath`
      // shows where the entry really is.
      addSymlink(`${DOCUMENTS}/backups`, DATA);

      expect(() => createFiles().removeDirectory(`${DOCUMENTS}/backups/files`)).toThrow(
        DataFolderProtectedError,
      );
      expect(() => createFiles().removeFile(`${DOCUMENTS}/backups/home.db`)).toThrow(
        DataFolderProtectedError,
      );
      expect(fake.calls).toEqual([]);
      expect(fake.tree.has(`${DOCS}/data/home.db`)).toBe(true);
    });

    it('refuses an entry that is the real data folder, through a linked data/', () => {
      // `data/` itself is a link to `live/`; its target is protected as well.
      stat = createFakeFileStat();
      addDirectory(DOCUMENTS);
      addFile(`${DOCUMENTS}/live/home.db`);
      stat.addSymlink(DATA, `${DOCUMENTS}/live`);

      expect(() => createFiles().removeDirectory(`${DOCUMENTS}/live`)).toThrow(
        DataFolderProtectedError,
      );
      expect(fake.calls).toEqual([]);
    });
  });

  describe('a folder that cannot be read (#333)', () => {
    /**
     * The first listing of `unreadable` fails: expo-file-system reports the folder as empty, as on
     * Android, and the native `list` throws. Every later one works, so a delete could go through.
     */
    const createFilesFailingOnce = (unreadable: string) => {
      let failed = false;
      const isFailing = (path: string): boolean => {
        const fails = path === unreadable && !failed;
        failed ||= fails;
        return fails;
      };
      fake.listsAsEmpty = (uri) => isFailing(fileUriToPath(uri));
      const listing = withExpoListing(stat);
      return createExpoLeftoverFiles(() => ({
        ...listing,
        list: (path) => {
          if (isFailing(path)) throw new Error('EIO');
          return listing.list(path);
        },
      }));
    };
    const cleanUp = (files: ReturnType<typeof createExpoLeftoverFiles>) =>
      runLeftoverCleanup({
        files,
        now: () => 7,
        reportError: () => undefined,
        snapshotWritesSettled: () => true,
      });
    const deletes = (): string[] => fake.calls.filter((call) => call.includes('.delete '));

    it('keeps a finished manual backup instead of deleting it as unfinished', () => {
      const folder = `${DOCUMENTS}/backups/manual/1798761600000`;
      addFile(`${folder}/Heimro-Backup.zip`, storedZip());

      // Skipped, not judged (ADR-0054, addendum point 4), so the cleanup goes on without it.
      expect(cleanUp(createFilesFailingOnce(folder))).toBe('done');

      expect(deletes()).toEqual([]);
      expect(fake.tree.has(pathToFileUri(`${folder}/Heimro-Backup.zip`))).toBe(true);
    });

    it('does not miss a restore marker', () => {
      addFile(`${DOCUMENTS}/restore.json`);
      addFile(`${DOCUMENTS}/restore-staging/data/home.db`);

      expect(cleanUp(createFilesFailingOnce(DOCUMENTS))).toBe('failed');

      expect(fake.calls).toEqual([]);
    });

    it('does not delete a folder whose content it cannot check', () => {
      const work = `${DOCUMENTS}/backup-work`;
      addFile(`${work}/database.sqlite`);

      expect(() => createFilesFailingOnce(work).removeDirectory(work)).toThrow('EIO');

      expect(fake.calls).toEqual([]);
    });
  });

  describe('removeFile', () => {
    it('deletes a regular file after checking its real path', () => {
      addFile(`${DOCUMENTS}/x.partial`);

      createFiles().removeFile(`${DOCUMENTS}/x.partial`);

      expect(fake.calls).toEqual([`NativeUnlink.delete ${DOCS}/x.partial`]);
      expect(stat.calls).toContain(`realpath ${DOCUMENTS}/x.partial`);
    });

    it('keeps a folder, also an empty one, that takes the place of the file after the checks', () => {
      const path = `${DOCUMENTS}/x.partial`;
      addFile(path);
      const files = createExpoLeftoverFiles(() => ({
        ...withExpoListing(stat),
        realpath: (entry) => {
          const real = stat.realpath(entry);
          if (entry === path) addDirectory(path);
          return real;
        },
      }));

      expect(() => files.removeFile(path)).toThrow('EISDIR');
      expect(fake.calls).toEqual([]);
      expect(fake.tree.get(pathToFileUri(path))).toBe('directory');
    });

    it('refuses a folder, a missing entry, a link and another entry type', () => {
      addDirectory(`${DOCUMENTS}/backup-work`);
      addSymlink(`${DOCUMENTS}/link.partial`, `${DATA}/home.db`);
      stat.addOther(`${DOCUMENTS}/fifo.partial`);
      const files = createFiles();

      expect(() => files.removeFile(`${DOCUMENTS}/backup-work`)).toThrow(UnexpectedEntryKindError);
      expect(() => files.removeFile(`${DOCUMENTS}/none`)).toThrow(UnexpectedEntryKindError);
      expect(() => files.removeFile(`${DOCUMENTS}/link.partial`)).toThrow(EntryTypeRefusedError);
      expect(() => files.removeFile(`${DOCUMENTS}/fifo.partial`)).toThrow(EntryTypeRefusedError);
      expect(fake.calls).toEqual([]);
    });

    it('refuses a file reached through a link outside data/', () => {
      addFile(`${DOCUMENTS}/elsewhere/pending.zip`);
      addSymlink(`${DOCUMENTS}/backups`, `${DOCUMENTS}/elsewhere`);

      expect(() => createFiles().removeFile(`${DOCUMENTS}/backups/pending.zip`)).toThrow(
        PathRedirectedError,
      );
      expect(fake.calls).toEqual([]);
    });

    it('refuses a path outside the document directory', () => {
      addFile('/var/My App/Other/x.partial');

      expect(() => createFiles().removeFile('/var/My App/Other/x.partial')).toThrow(
        PathRedirectedError,
      );
      expect(fake.calls).toEqual([]);
    });

    it('accepts a document directory below a linked folder, as /var on iOS', () => {
      stat = createFakeFileStat();
      stat.addFile('/private/var/My App/Documents/data/home.db', 1);
      stat.addFile('/private/var/My App/Documents/x.partial', 0);
      stat.addSymlink('/var', '/private/var');
      setInExpo(`${DOCUMENTS}/x.partial`, new Uint8Array());

      createFiles().removeFile(`${DOCUMENTS}/x.partial`);

      expect(fake.calls).toEqual([`NativeUnlink.delete ${DOCS}/x.partial`]);
    });

    it('deletes when data/ is missing, as nothing can be inside it', () => {
      stat = createFakeFileStat();
      addDirectory(DOCUMENTS);
      addFile(`${DOCUMENTS}/x.partial`);

      createFiles().removeFile(`${DOCUMENTS}/x.partial`);

      expect(fake.calls).toEqual([`NativeUnlink.delete ${DOCS}/x.partial`]);
    });

    it('fails without deleting when a real path cannot be read', () => {
      addFile(`${DOCUMENTS}/x.partial`);
      stat.failOn('realpath', `${DOCUMENTS}/x.partial`, new Error('EACCES'));

      expect(() => createFiles().removeFile(`${DOCUMENTS}/x.partial`)).toThrow('EACCES');
      expect(fake.calls).toEqual([]);
    });
  });

  describe('removeDirectory', () => {
    it('deletes bottom-up: every file, then each folder once empty, the root last', () => {
      addFile(`${DOCUMENTS}/backup-work/database.sqlite`);
      addFile(`${DOCUMENTS}/backup-work/files/a/b.jpg`);
      addDirectory(`${DOCUMENTS}/backup-work/empty`);

      createFiles().removeDirectory(`${DOCUMENTS}/backup-work`);

      const deletes = fake.calls.filter((call) => call.includes('.delete '));
      expect(deletes.slice(0, 2).sort()).toEqual([
        `NativeUnlink.delete ${DOCS}/backup-work/database.sqlite`,
        `NativeUnlink.delete ${DOCS}/backup-work/files/a/b.jpg`,
      ]);
      expect(deletes.indexOf(`Directory.delete ${DOCS}/backup-work/files/a`)).toBeLessThan(
        deletes.indexOf(`Directory.delete ${DOCS}/backup-work/files`),
      );
      expect(deletes.at(-1)).toBe(`Directory.delete ${DOCS}/backup-work`);
      expect(deletes).toHaveLength(6);
      expect(entriesBelow(`${DOCUMENTS}/backup-work`)).toEqual([]);
      for (const path of [
        `${DOCUMENTS}/backup-work/database.sqlite`,
        `${DOCUMENTS}/backup-work/files/a/b.jpg`,
        `${DOCUMENTS}/backup-work/files/a`,
      ]) {
        expect(stat.calls).toContain(`lstat ${path}`);
      }
    });

    it.each([
      ['a link to a file in data/', (path: string) => addSymlink(path, `${DATA}/home.db`)],
      ['a dangling link', (path: string) => addSymlink(path, `${DOCUMENTS}/gone`)],
      ['another entry type', (path: string) => stat.addOther(path)],
    ])('deletes nothing, the entry included, when the tree holds %s', (_label, add) => {
      addFile(`${DOCUMENTS}/restore-staging/a.jpg`);
      add(`${DOCUMENTS}/restore-staging/z/entry`);
      setInExpo(`${DOCUMENTS}/restore-staging/z/entry`, new Uint8Array());

      expect(() => createFiles().removeDirectory(`${DOCUMENTS}/restore-staging`)).toThrow(
        EntryTypeRefusedError,
      );
      expect(fake.calls.filter((call) => call.includes('.delete '))).toEqual([]);
      expect(fake.tree.has(pathToFileUri(`${DOCUMENTS}/restore-staging/z/entry`))).toBe(true);
    });

    it('refuses a file, a missing entry and a link at the root', () => {
      addFile(`${DOCUMENTS}/x.partial`);
      addSymlink(`${DOCUMENTS}/backup-work`, DATA);
      const files = createFiles();

      expect(() => files.removeDirectory(`${DOCUMENTS}/x.partial`)).toThrow(
        UnexpectedEntryKindError,
      );
      expect(() => files.removeDirectory(`${DOCUMENTS}/none`)).toThrow(UnexpectedEntryKindError);
      expect(() => files.removeDirectory(`${DOCUMENTS}/backup-work`)).toThrow(
        EntryTypeRefusedError,
      );
      expect(fake.calls).toEqual([]);
    });

    it('skips an entry gone since the listing', () => {
      addFile(`${DOCUMENTS}/backup-work/a.jpg`);
      // Only the first listing shows it; lstat already finds nothing there.
      const gone = pathToFileUri(`${DOCUMENTS}/backup-work/gone.jpg`);
      fake.tree.set(gone, new Uint8Array());
      fake.beforeList = (uri) => {
        if (uri === gone.slice(0, gone.lastIndexOf('/')) && fake.calls.length > 0) {
          fake.tree.delete(gone);
        }
      };

      createFiles().removeDirectory(`${DOCUMENTS}/backup-work`);

      expect(fake.calls).not.toContain(`NativeUnlink.delete ${DOCS}/backup-work/gone.jpg`);
      expect(fake.calls).toContain(`NativeUnlink.delete ${DOCS}/backup-work/a.jpg`);
    });

    it.each([
      ['a file', `${DOCUMENTS}/backup-work/a.jpg`, `${DATA}/home.db`],
      ['a folder', `${DOCUMENTS}/backup-work/sub`, `${DATA}/files`],
    ])(
      'deletes nothing in data/ when %s is swapped for a link into it after the plan',
      (_label, swapped, target) => {
        addFile(`${DOCUMENTS}/backup-work/a.jpg`);
        addFile(`${DOCUMENTS}/backup-work/sub/b.jpg`);
        const dataBefore = entriesBelow(DATA);
        const files = createFilesSwappingAfterPlan(swapped, () => stat.addSymlink(swapped, target));

        expect(() => files.removeDirectory(`${DOCUMENTS}/backup-work`)).toThrow(
          EntryTypeRefusedError,
        );
        expect(fake.calls).not.toContain(`NativeUnlink.delete ${pathToFileUri(swapped)}`);
        expect(fake.calls).not.toContain(`Directory.delete ${pathToFileUri(swapped)}`);
        expect(fake.calls).not.toContain(`Directory.delete ${DOCS}/backup-work`);
        expect(entriesBelow(DATA)).toEqual(dataBefore);
        expect(stat.lstat(swapped)).toEqual({ type: 'symlink' });
      },
    );

    it('deletes nothing in data/ when a folder on the way is swapped for a link after the plan', () => {
      // `lstat` of the file still finds a regular file, through the link; `realpath` shows where.
      const planned = `${DOCUMENTS}/backup-work/sub/photo.jpg`;
      addFile(planned);
      const dataBefore = entriesBelow(DATA);
      const files = createFilesSwappingAfterPlan(planned, () =>
        stat.addSymlink(`${DOCUMENTS}/backup-work/sub`, `${DATA}/files/a`),
      );

      expect(() => files.removeDirectory(`${DOCUMENTS}/backup-work`)).toThrow(
        DataFolderProtectedError,
      );
      expect(fake.calls.filter((call) => call.includes('.delete '))).toEqual([]);
      expect(entriesBelow(DATA)).toEqual(dataBefore);
    });

    it('confirms every entry again right before deleting it', () => {
      addFile(`${DOCUMENTS}/backup-work/sub/b.jpg`);

      createFiles().removeDirectory(`${DOCUMENTS}/backup-work`);

      // Once in the plan (the root: in the check before the plan), once before its delete. The third
      // look at the file is that of the stand-in's `unlink`.
      for (const [path, looks] of [
        [`${DOCUMENTS}/backup-work/sub/b.jpg`, 3],
        [`${DOCUMENTS}/backup-work/sub`, 2],
        [`${DOCUMENTS}/backup-work`, 2],
      ] as const) {
        expect(stat.calls.filter((call) => call === `lstat ${path}`)).toHaveLength(looks);
        expect(stat.calls).toContain(`realpath ${path}`);
      }
    });

    it('keeps a folder that gained an entry during the removal', () => {
      addFile(`${DOCUMENTS}/backup-work/a.jpg`);
      const root = pathToFileUri(`${DOCUMENTS}/backup-work`);
      let listings = 0;
      fake.beforeList = (uri) => {
        if (uri !== root) return;
        listings += 1;
        // The second listing is the check right before the root is deleted.
        if (listings === 2) fake.tree.set(`${root}/new-link`, 'directory');
      };

      expect(() => createFiles().removeDirectory(`${DOCUMENTS}/backup-work`)).toThrow(
        DirectoryNotEmptyError,
      );
      expect(fake.calls).not.toContain(`Directory.delete ${root}`);
      expect(fake.tree.has(`${root}/new-link`)).toBe(true);
    });

    describe('a manual-backup folder (#117)', () => {
      const MANUAL = `${DOCUMENTS}/backups/manual`;
      const FOLDER = `${MANUAL}/1798761600000`;
      const FOLDER_URI = pathToFileUri(FOLDER);
      const ZIP = `${FOLDER}/Wallory-Backup.zip`;

      /** Adds the marker first, so the listing names it before every backup file. */
      const addMarkedFolder = (): void => {
        addFile(`${FOLDER}/${NORMAL_MODE_MARKER_FILE}`);
        addFile(`${FOLDER}/notes.txt`);
        addFile(ZIP, storedZip());
        addFile(`${FOLDER}/Wallory-Backup-2.zip.partial`, cutShortZip());
      };

      it('deletes every ZIP and .partial before normal-mode.mark and the other files', () => {
        addMarkedFolder();

        createFiles().removeDirectory(FOLDER);

        expect(fake.calls.filter((call) => call.includes('.delete '))).toEqual([
          `NativeUnlink.delete ${FOLDER_URI}/Wallory-Backup.zip`,
          `NativeUnlink.delete ${FOLDER_URI}/Wallory-Backup-2.zip.partial`,
          `NativeUnlink.delete ${FOLDER_URI}/${NORMAL_MODE_MARKER_FILE}`,
          `NativeUnlink.delete ${FOLDER_URI}/notes.txt`,
          `Directory.delete ${FOLDER_URI}`,
        ]);
        expect(entriesBelow(FOLDER)).toEqual([]);
      });

      it('keeps the marker when the ZIP cannot be deleted, so the folder is still judged marked', () => {
        addMarkedFolder();
        fake.failingDeletes.add(pathToFileUri(ZIP));
        const files = createFiles();

        expect(() => files.removeDirectory(FOLDER)).toThrow('fake: delete failed');

        expect(fake.calls).not.toContain(
          `NativeUnlink.delete ${FOLDER_URI}/${NORMAL_MODE_MARKER_FILE}`,
        );
        expect(fake.tree.has(`${FOLDER_URI}/${NORMAL_MODE_MARKER_FILE}`)).toBe(true);
        const reportReadError = jest.fn();
        expect(judgeManualBackupFolders({ files, manualFolder: MANUAL, reportReadError })).toEqual([
          {
            path: FOLDER,
            takenAt: 1798761600000,
            marking: 'marked',
            state: { kind: 'intact', zipPath: ZIP },
          },
        ]);
        expect(reportReadError).not.toHaveBeenCalled();
      });

      it('still deletes nothing when the folder holds a link, whatever its name', () => {
        addMarkedFolder();
        addSymlink(`${FOLDER}/linked.zip`, `${DATA}/home.db`);
        const dataBefore = entriesBelow(DATA);

        expect(() => createFiles().removeDirectory(FOLDER)).toThrow(EntryTypeRefusedError);
        expect(fake.calls.filter((call) => call.includes('.delete '))).toEqual([]);
        expect(entriesBelow(DATA)).toEqual(dataBefore);
      });
    });
  });

  describe('clearDirectory', () => {
    const FOLDER = `${DOCUMENTS}/backups/manual/1798761600000`;
    const FOLDER_URI = pathToFileUri(FOLDER);

    /** The `NativeUnlink.delete` and `Directory.delete` calls so far. */
    const deletes = (): string[] => fake.calls.filter((call) => call.includes('.delete '));

    /** The names of the refused entries' errors, sorted, so the listing order does not matter. */
    const refusedNames = (refused: readonly unknown[]): string[] =>
      refused.map((error) => (error instanceof Error ? error.name : typeof error)).sort();

    it('removes the regular ZIP and .partial and keeps a foreign link, its target and the folder', () => {
      addFile(`${FOLDER}/heimro-backup.zip`, new Uint8Array([1]));
      addFile(`${FOLDER}/heimro-backup.zip.partial`, new Uint8Array([2]));
      addFile(`${FOLDER}/normal-mode.mark`);
      addFile(`${DOCUMENTS}/elsewhere/keep.zip`, new Uint8Array([3]));
      addSymlink(`${FOLDER}/foreign`, `${DOCUMENTS}/elsewhere`);
      const targetBefore = entriesBelow(`${DOCUMENTS}/elsewhere`);

      const cleared = createFiles().clearDirectory(FOLDER);

      expect(deletes().sort()).toEqual([
        `NativeUnlink.delete ${FOLDER_URI}/heimro-backup.zip`,
        `NativeUnlink.delete ${FOLDER_URI}/heimro-backup.zip.partial`,
      ]);
      expect(cleared.keptByName).toBe(1);
      expect(refusedNames(cleared.refused)).toEqual(['EntryTypeRefusedError']);
      expect(fake.tree.get(FOLDER_URI)).toBe('directory');
      expect(fake.tree.has(`${FOLDER_URI}/normal-mode.mark`)).toBe(true);
      expect(stat.lstat(`${FOLDER}/foreign`)).toEqual({ type: 'symlink' });
      expect(entriesBelow(`${DOCUMENTS}/elsewhere`)).toEqual(targetBefore);
    });

    it('keeps and reports an x.zip that is a link, a folder or another entry type, and their targets', () => {
      addFile(`${FOLDER}/regular.zip`);
      addSymlink(`${FOLDER}/linked.zip`, `${DATA}/home.db`);
      addSymlink(`${FOLDER}/linked-folder.partial`, `${DATA}/files`);
      addFile(`${FOLDER}/folder.zip/inner.zip`, new Uint8Array([4]));
      stat.addOther(`${FOLDER}/fifo.partial`);
      setInExpo(`${FOLDER}/fifo.partial`, new Uint8Array());
      const dataBefore = entriesBelow(DATA);

      const cleared = createFiles().clearDirectory(FOLDER);

      expect(deletes()).toEqual([`NativeUnlink.delete ${FOLDER_URI}/regular.zip`]);
      expect(cleared.keptByName).toBe(0);
      expect(refusedNames(cleared.refused)).toEqual([
        'EntryNotAFileError',
        'EntryTypeRefusedError',
        'EntryTypeRefusedError',
        'EntryTypeRefusedError',
      ]);
      expect(cleared.refused).toContainEqual(expect.any(EntryNotAFileError));
      expect(fake.tree.has(`${FOLDER_URI}/folder.zip/inner.zip`)).toBe(true);
      expect(fake.tree.has(`${FOLDER_URI}/fifo.partial`)).toBe(true);
      expect(stat.lstat(`${FOLDER}/linked.zip`)).toEqual({ type: 'symlink' });
      expect(entriesBelow(DATA)).toEqual(dataBefore);
      // Nothing inside the folder named x.zip was even looked at: clearing never descends.
      expect(stat.calls).not.toContain(`lstat ${FOLDER}/folder.zip/inner.zip`);
    });

    it('keeps a file whose checks throw, still removes the others and reports the error', () => {
      addFile(`${FOLDER}/a.zip`);
      addFile(`${FOLDER}/b.zip`);
      addFile(`${FOLDER}/c.partial`);
      addFile(`${FOLDER}/d.zip`);
      const realpathFailure = new Error('EIO');
      const lstatFailure = new Error('EACCES');
      stat.failOn('realpath', `${FOLDER}/a.zip`, realpathFailure);
      stat.failOn('lstat', `${FOLDER}/d.zip`, lstatFailure);

      const cleared = createFiles().clearDirectory(FOLDER);

      expect(deletes().sort()).toEqual([
        `NativeUnlink.delete ${FOLDER_URI}/b.zip`,
        `NativeUnlink.delete ${FOLDER_URI}/c.partial`,
      ]);
      expect(fake.tree.has(`${FOLDER_URI}/a.zip`)).toBe(true);
      expect(fake.tree.has(`${FOLDER_URI}/d.zip`)).toBe(true);
      expect(cleared.refused).toHaveLength(2);
      expect(cleared.refused).toContain(realpathFailure);
      expect(cleared.refused).toContain(lstatFailure);
    });

    it('keeps a ZIP swapped for a link into data/ after its first check', () => {
      const swapped = `${FOLDER}/a.zip`;
      addFile(swapped);
      const dataBefore = entriesBelow(DATA);
      // The first lstat is clearing's own check, the second the one right before the delete.
      const files = createFilesSwappingAfterPlan(swapped, () =>
        stat.addSymlink(swapped, `${DATA}/home.db`),
      );

      const cleared = files.clearDirectory(FOLDER);

      expect(deletes()).toEqual([]);
      expect(refusedNames(cleared.refused)).toEqual(['EntryTypeRefusedError']);
      expect(entriesBelow(DATA)).toEqual(dataBefore);
    });

    it('skips an entry gone since the listing without reporting it', () => {
      addFile(`${FOLDER}/a.zip`);
      // Only the expo fake lists it; lstat already finds nothing there.
      fake.tree.set(`${FOLDER_URI}/gone.zip`, new Uint8Array());

      const cleared = createFiles().clearDirectory(FOLDER);

      expect(deletes()).toEqual([`NativeUnlink.delete ${FOLDER_URI}/a.zip`]);
      expect(cleared).toEqual({ keptByName: 0, refused: [] });
    });

    it.each([
      ['a file', () => addFile(FOLDER), UnexpectedEntryKindError],
      ['a missing entry', () => undefined, UnexpectedEntryKindError],
      [
        'a link to a folder',
        () => {
          addFile(`${DOCUMENTS}/elsewhere/a.zip`);
          addSymlink(FOLDER, `${DOCUMENTS}/elsewhere`);
        },
        EntryTypeRefusedError,
      ],
      [
        'a folder reached through a link',
        () => {
          addFile(`${DOCUMENTS}/elsewhere/1798761600000/a.zip`);
          addSymlink(`${DOCUMENTS}/backups/manual`, `${DOCUMENTS}/elsewhere`);
        },
        PathRedirectedError,
      ],
      [
        'a folder whose lstat throws',
        () => {
          addFile(`${FOLDER}/a.zip`);
          stat.failOn('lstat', FOLDER, new Error('EIO'));
        },
        Error,
      ],
    ])('removes nothing when the path is %s', (_label, arrange, expected) => {
      arrange();

      expect(() => createFiles().clearDirectory(FOLDER)).toThrow(expected);
      expect(deletes()).toEqual([]);
    });

    it('removes nothing when the folder cannot be listed', () => {
      addFile(`${FOLDER}/a.zip`);
      fake.beforeList = () => {
        throw new Error('EIO');
      };

      expect(() => createFiles().clearDirectory(FOLDER)).toThrow('EIO');
      expect(deletes()).toEqual([]);
    });

    it('refuses data/ and a folder inside it', () => {
      const files = createFiles();

      expect(() => files.clearDirectory(DATA)).toThrow(DataFolderProtectedError);
      expect(() => files.clearDirectory(`${DATA}/files`)).toThrow(DataFolderProtectedError);
      expect(deletes()).toEqual([]);
    });
  });

  describe('rename', () => {
    it('renames a directory within its folder by name', () => {
      addDirectory(`${DOCUMENTS}/data.discard`);

      createFiles().rename(`${DOCUMENTS}/data.discard`, `${DOCUMENTS}/data.damaged-5`);

      expect(fake.calls).toEqual([`Directory.rename ${DOCS}/data.discard data.damaged-5`]);
      expect(fake.tree.get(`${DOCS}/data.damaged-5`)).toBe('directory');
    });

    it('renames a file by name', () => {
      addFile(`${DOCUMENTS}/data.discard`);

      createFiles().rename(`${DOCUMENTS}/data.discard`, `${DOCUMENTS}/data.damaged-5`);

      expect(fake.calls).toEqual([`File.rename ${DOCS}/data.discard data.damaged-5`]);
    });

    it('refuses an existing target, another folder or a missing source', () => {
      addDirectory(`${DOCUMENTS}/data.discard`);
      addDirectory(`${DOCUMENTS}/data.damaged-5`);
      const files = createFiles();

      expect(() =>
        files.rename(`${DOCUMENTS}/data.discard`, `${DOCUMENTS}/data.damaged-5`),
      ).toThrow(RenameTargetExistsError);
      expect(() =>
        files.rename(`${DOCUMENTS}/data.discard`, '/var/My App/other/data.damaged-6'),
      ).toThrow(RenameAcrossFoldersError);
      expect(() => files.rename(`${DOCUMENTS}/none`, `${DOCUMENTS}/data.damaged-6`)).toThrow(
        UnexpectedEntryKindError,
      );
      expect(fake.calls).toEqual([]);
    });

    it('refuses a link as source or target', () => {
      addSymlink(`${DOCUMENTS}/data.discard`, DATA);
      addSymlink(`${DOCUMENTS}/data.damaged-5`, `${DOCUMENTS}/gone`);
      addDirectory(`${DOCUMENTS}/restore-staging`);
      const files = createFiles();

      expect(() =>
        files.rename(`${DOCUMENTS}/data.discard`, `${DOCUMENTS}/data.damaged-6`),
      ).toThrow(EntryTypeRefusedError);
      expect(() =>
        files.rename(`${DOCUMENTS}/restore-staging`, `${DOCUMENTS}/data.damaged-5`),
      ).toThrow(EntryTypeRefusedError);
      expect(fake.calls).toEqual([]);
    });

    it('refuses a source reached through a linked folder', () => {
      addDirectory(`${DOCUMENTS}/elsewhere/1`);
      addSymlink(`${DOCUMENTS}/manual`, `${DOCUMENTS}/elsewhere`);

      expect(() => createFiles().rename(`${DOCUMENTS}/manual/1`, `${DOCUMENTS}/manual/2`)).toThrow(
        PathRedirectedError,
      );
      expect(fake.calls).toEqual([]);
    });
  });

  describe('readEnd', () => {
    const ZIP = `${DOCS}/backups/safety/safety.zip`;
    const ZIP_PATH = `${DOCUMENTS}/backups/safety/safety.zip`;
    const bytes = Uint8Array.from({ length: 10 }, (_, index) => index);

    it('reads the last bytes read-only and closes the handle', () => {
      fake.tree.set(ZIP, bytes);

      expect(createFiles().readEnd(ZIP_PATH, 4)).toEqual({
        size: 10,
        tail: new Uint8Array([6, 7, 8, 9]),
      });
      expect(fake.calls).toEqual([`File.open ${ZIP} r`, 'FileHandle.close']);
    });

    it('reads a file shorter than the limit whole, in several reads', () => {
      fake.tree.set(ZIP, bytes);
      fake.readChunk = 3;

      expect(createFiles().readEnd(ZIP_PATH, 98)).toEqual({ size: 10, tail: bytes });
    });

    it.each([
      ['the file ends before its reported size', 12],
      ['the handle reports no size', null],
    ])('throws when %s, and closes the handle', (_label, reportedSize) => {
      fake.tree.set(ZIP, bytes);
      fake.reportedSize = reportedSize;

      expect(() => createFiles().readEnd(ZIP_PATH, 98)).toThrow(FileEndUnreadableError);
      expect(fake.calls).toContain('FileHandle.close');
    });
  });

  describe('readStart', () => {
    const DATABASE = `${DOCS}/restore-staging/home.db`;
    const DATABASE_PATH = `${DOCUMENTS}/restore-staging/home.db`;
    const bytes = Uint8Array.from({ length: 10 }, (_, index) => index);

    it('reads the first bytes read-only, in several reads, and closes the handle', () => {
      fake.tree.set(DATABASE, bytes);
      fake.readChunk = 3;

      expect(createFiles().readStart(DATABASE_PATH, 4)).toEqual({
        size: 10,
        start: new Uint8Array([0, 1, 2, 3]),
      });
      expect(fake.calls).toEqual([`File.open ${DATABASE} r`, 'FileHandle.close']);
    });

    it('throws rather than calling a file empty whose size cannot be read', () => {
      fake.tree.set(DATABASE, bytes);
      fake.reportedSize = null;

      expect(() => createFiles().readStart(DATABASE_PATH, 4)).toThrow(FileEndUnreadableError);
      expect(fake.calls).toContain('FileHandle.close');
    });
  });

  it('names its errors by code, without a path', () => {
    for (const error of [
      new DataFolderProtectedError(),
      new UnexpectedEntryKindError('file'),
      new EntryTypeRefusedError(),
      new PathRedirectedError(),
      new DirectoryNotEmptyError(),
      new FileEndUnreadableError(),
    ]) {
      expect(error.code).toMatch(/^[a-z][A-Za-z]+$/);
      expect(error.message).not.toContain('/');
    }
  });
});
