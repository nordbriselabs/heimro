import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { prepareDataFolder } from '../../../services/database/data-folder';
import {
  createExpoDatabaseFiles,
  DirectoryListingFailedError,
  FileSizeUnreadableError,
  listDocumentNames,
  NotARegularFileError,
  RenameAcrossFoldersError,
  RenameTargetExistsError,
} from '../../../services/database/expo-database-files';
import {
  databaseLayout,
  InvalidFileUriError,
  pathToFileUri,
} from '../../../services/database/paths';
import { restoreRecoveryNeed } from '../../../services/database/restore-recovery-need';
import { retryCanHelp } from '../../../services/database/safe-mode-message';
import { startDatabase, type StartDatabaseDeps } from '../../../services/database/start-database';

/** The in-memory stand-in for expo-file-system, keyed by `file://` URI. */
interface FakeFileSystem {
  readonly tree: Map<string, 'file' | 'directory'>;
  /** Folders `Directory.list()` reports as empty, as expo-file-system does on Android (#333). */
  readonly unreadable: Set<string>;
  /** Entries `Directory.list()` leaves out although they are there (#335). */
  readonly unlisted: Set<string>;
  /** The sizes of files, 1 if not named; `File.size` answers 0 for the other two (#395). */
  readonly sizes: Map<string, number | 'unreadable' | 'cannot be opened'>;
  /** The files opened, and how many of the handles are still open. */
  readonly opened: string[];
  openHandles: number;
  /** Runs once a listing is taken, before anything is looked up. */
  afterList: () => void;
  documentUri: string;
  readonly renames: { from: string; name: string }[];
  readonly creates: { uri: string; options: unknown }[];
}

// No native module in Jest: expo-file-system is replaced by a fake of the three classes the
// adapter uses, which records what the adapter asks for.
jest.mock('expo-file-system', () => {
  const fake: FakeFileSystem = {
    tree: new Map(),
    unreadable: new Set(),
    unlisted: new Set(),
    sizes: new Map(),
    opened: [],
    openHandles: 0,
    afterList: () => undefined,
    documentUri: '',
    renames: [],
    creates: [],
  };
  const nameOf = (uri: string): string =>
    decodeURIComponent(uri.replace(/\/+$/, '').slice(uri.replace(/\/+$/, '').lastIndexOf('/') + 1));
  class Entry {
    readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    get name(): string {
      return nameOf(this.uri);
    }
  }
  class File extends Entry {
    private get known(): number | 'unreadable' | 'cannot be opened' {
      if (fake.tree.get(this.uri) !== 'file') return 'cannot be opened';
      return fake.sizes.get(this.uri) ?? 1;
    }
    get size(): number {
      return typeof this.known === 'number' ? this.known : 0;
    }
    open(mode: string) {
      if (mode !== 'r') throw new Error('fake: only read');
      const { known } = this;
      if (known === 'cannot be opened') throw new Error('fake: open failed');
      fake.opened.push(this.uri);
      fake.openHandles += 1;
      return {
        size: known === 'unreadable' ? null : known,
        close: () => {
          fake.openHandles -= 1;
        },
      };
    }
    rename(name: string): void {
      fake.renames.push({ from: this.uri, name });
      fake.tree.delete(this.uri);
      fake.tree.set(`${this.uri.slice(0, this.uri.lastIndexOf('/'))}/${name}`, 'file');
    }
    delete(): void {
      fake.tree.delete(this.uri);
    }
  }
  class Directory extends Entry {
    list(): Entry[] {
      if (fake.unreadable.has(this.uri.replace(/\/+$/, ''))) return [];
      const prefix = `${this.uri.replace(/\/+$/, '')}/`;
      const entries = [...fake.tree.keys()]
        .filter((uri) => uri.startsWith(prefix) && !uri.slice(prefix.length).includes('/'))
        .filter((uri) => !fake.unlisted.has(uri))
        .map((uri) => new Entry(uri));
      fake.afterList();
      return entries;
    }
    create(options: unknown): void {
      fake.creates.push({ uri: this.uri, options });
      fake.tree.set(this.uri, 'directory');
    }
  }
  const Paths = {
    get document(): Directory {
      return new Directory(fake.documentUri);
    },
    info(uri: string): { exists: boolean; isDirectory: boolean | null } {
      const kind = fake.tree.get(uri);
      return {
        exists: kind !== undefined,
        isDirectory: kind === undefined ? null : kind === 'directory',
      };
    },
  };
  return { File, Directory, Paths, FileMode: { ReadOnly: 'r' }, __fake: fake };
});

// The start's listing must load no native module of ours (ADR-0046 §1): importing one fails here.
jest.mock('../../../modules/stored-file-stat', () => {
  throw new Error('stored-file-stat loaded');
});
jest.mock('../../../modules/backup-exclusion', () => {
  throw new Error('backup-exclusion loaded');
});

const fake = jest.requireMock<{ __fake: FakeFileSystem }>('expo-file-system').__fake;

describe('createExpoDatabaseFiles', () => {
  beforeEach(() => {
    fake.tree.clear();
    fake.unreadable.clear();
    fake.unlisted.clear();
    fake.sizes.clear();
    fake.opened.length = 0;
    fake.openHandles = 0;
    fake.afterList = () => undefined;
    fake.renames.length = 0;
    fake.creates.length = 0;
    fake.documentUri = 'file:///var/My%20App/Documents/';
  });

  it('reports the document directory as a plain path', () => {
    expect(createExpoDatabaseFiles().documentDirectory).toBe('/var/My App/Documents');
  });

  it('throws for a document directory that is no file URI', () => {
    fake.documentUri = 'content://x';

    expect(() => createExpoDatabaseFiles().documentDirectory).toThrow(InvalidFileUriError);
  });

  it('tells files, directories and missing entries apart, by encoded URI', () => {
    fake.tree.set('file:///var/My%20App/a.db', 'file');
    fake.tree.set('file:///var/My%20App/dir', 'directory');
    const files = createExpoDatabaseFiles();

    expect(files.kind('/var/My App/a.db')).toBe('file');
    expect(files.kind('/var/My App/dir')).toBe('directory');
    expect(files.kind('/var/My App/none')).toBe('missing');
    expect(files.exists('/var/My App/a.db')).toBe(true);
    expect(files.exists('/var/My App/dir')).toBe(true);
    expect(files.exists('/var/My App/none')).toBe(false);
  });

  it('lists the names inside a directory', () => {
    fake.tree.set('file:///docs/data', 'directory');
    fake.tree.set('file:///docs/restore.json', 'file');
    fake.tree.set('file:///docs/data/home.db', 'file');

    expect([...createExpoDatabaseFiles().list('/docs')].sort()).toEqual(['data', 'restore.json']);
  });

  describe('size', () => {
    const URI = 'file:///docs/data/home.db';
    const size = (): number => createExpoDatabaseFiles().size('/docs/data/home.db');

    it('answers without opening the file if it has content', () => {
      fake.tree.set(URI, 'file');
      fake.sizes.set(URI, 4096);

      expect(size()).toBe(4096);
      expect(fake.opened).toEqual([]);
    });

    it('answers 0 only if an open handle says so, and closes it', () => {
      fake.tree.set(URI, 'file');
      fake.sizes.set(URI, 0);

      expect(size()).toBe(0);
      expect(fake.opened).toEqual([URI]);
      expect(fake.openHandles).toBe(0);
    });

    it('throws if the size cannot be read, and closes the handle', () => {
      fake.tree.set(URI, 'file');
      fake.sizes.set(URI, 'unreadable');

      expect(size).toThrow(FileSizeUnreadableError);
      expect(fake.openHandles).toBe(0);
    });

    it('throws if the file is missing or cannot be opened', () => {
      expect(size).toThrow('open failed');
      fake.tree.set(URI, 'file');
      fake.sizes.set(URI, 'cannot be opened');
      expect(size).toThrow('open failed');
    });

    it.each(['home.db', 'home.db-wal'])(
      'opens no database while the size of %s cannot be read, and offers the retry',
      (name) => {
        for (const folder of ['file:///docs', 'file:///docs/data']) {
          fake.tree.set(folder, 'directory');
        }
        fake.tree.set(URI, 'file');
        fake.tree.set(`${URI}-wal`, 'file');
        fake.sizes.set(URI, 0);
        fake.sizes.set(`file:///docs/data/${name}`, 'unreadable');
        fake.documentUri = 'file:///docs/';
        const before = [...fake.tree];
        const open = jest.fn<StartDatabaseDeps['open']>();

        const { status, connection, dataFolder } = startDatabase({
          open,
          files: createExpoDatabaseFiles(),
          syncDeps: { clock: { now: () => new Date(0) }, newId: () => 'id' },
          reportError: () => undefined,
        });

        expect(status).toMatchObject({ kind: 'failed', reason: 'unexpected' });
        expect(status.kind === 'failed' && retryCanHelp(status)).toBe(true);
        expect([connection, dataFolder]).toEqual([null, null]);
        expect(open).not.toHaveBeenCalled();
        expect([...fake.tree]).toEqual(before);
      },
    );
  });

  // On Android, expo-file-system reports a folder it could not read as empty (#333).
  describe('with a folder that is listed as empty or incompletely', () => {
    const DOCUMENTS = '/var/My App/Documents';
    const LAYOUT = databaseLayout(DOCUMENTS);

    /** Adds `relativePath`, a folder if it ends in `/`, and the folders above it. */
    const add = (relativePath: string): void => {
      const segments = `${DOCUMENTS}/${relativePath}`.split('/').filter((name) => name !== '');
      const isDirectory = relativePath === '' || relativePath.endsWith('/');
      for (let end = 1; end <= segments.length; end += 1) {
        const kind = end < segments.length || isDirectory ? 'directory' : 'file';
        fake.tree.set(pathToFileUri(`/${segments.slice(0, end).join('/')}`), kind);
      }
    };
    const markUnreadable = (path: string): void => {
      fake.unreadable.add(pathToFileUri(path));
    };

    beforeEach(() => add(''));

    it.each([
      ['a restore marker', ['restore.json', 'data/home.db']],
      ['a rollback marker', ['restore-rollback.json', 'data/home.db']],
      ['a started restore check', ['restore-check.started', 'data/home.db']],
      ['the old data of a swap, without data/', ['data.previous/home.db']],
      ['the failed data of a swap, without data/', ['data.failed/home.db']],
      ['a staged restore, without data/', ['restore-staging/home.db']],
      ['kept old data, without data/', ['data.discard/home.db']],
      ['only the guard file of the start repair', ['restore-recovery.started']],
      ['only the copies an earlier start took', ['snapshots/']],
      ['only the crash guard of the start cleanup', ['start-cleanup.started']],
      ['only a half-written restore marker', ['restore.json.partial']],
      ['the database', ['data/home.db']],
    ])('refuses the document directory over %s and changes nothing', (_label, paths) => {
      for (const path of paths) add(path);
      markUnreadable(DOCUMENTS);
      const before = [...fake.tree];
      const files = createExpoDatabaseFiles();

      expect(() => listDocumentNames()).toThrow(DirectoryListingFailedError);
      expect(() => prepareDataFolder(files, LAYOUT)).toThrow(DirectoryListingFailedError);
      expect(restoreRecoveryNeed({ files, reportError: () => undefined })).toBe('unknown');
      expect([...fake.tree]).toEqual(before);
      expect(fake.creates).toEqual([]);
    });

    it.each(['data/files/photo/a.jpg', 'data/home.db-wal', 'data/home.db-journal'])(
      'refuses a data/ without home.db over %s',
      (path) => {
        add(path);
        markUnreadable(LAYOUT.dataDirectory);

        expect(() => prepareDataFolder(createExpoDatabaseFiles(), LAYOUT)).toThrow(
          DirectoryListingFailedError,
        );
      },
    );

    // A read error in the middle of a listing may end it early, without an error (#335).
    it.each([
      ['restore.json', ['data/home.db', 'restore.json', 'snapshots/']],
      ['restore-rollback.json', ['data/home.db', 'restore-rollback.json', 'snapshots/']],
      ['restore-check.started', ['data/home.db', 'restore-check.started', 'snapshots/']],
      ['data.previous', ['data.previous/home.db', 'snapshots/']],
      ['data.failed', ['data.failed/home.db', 'snapshots/']],
      ['data.discard', ['data.discard/home.db', 'snapshots/']],
      ['restore-staging', ['restore-staging/home.db', 'snapshots/']],
      ['data', ['data/home.db', 'snapshots/']],
    ])('refuses a document list that lacks %s, and changes nothing', (name, paths) => {
      for (const path of paths) add(path);
      fake.unlisted.add(pathToFileUri(`${DOCUMENTS}/${name}`));
      const before = [...fake.tree];
      const files = createExpoDatabaseFiles();

      expect(() => listDocumentNames()).toThrow(DirectoryListingFailedError);
      expect(() => prepareDataFolder(files, LAYOUT)).toThrow(DirectoryListingFailedError);
      expect(restoreRecoveryNeed({ files, reportError: () => undefined })).toBe('unknown');
      expect([...fake.tree]).toEqual(before);
      expect(fake.creates).toEqual([]);
    });

    it('refuses the list of data/ if it lacks home.db', () => {
      add('data/home.db');
      add('data/files/');
      fake.unlisted.add(pathToFileUri(`${LAYOUT.dataDirectory}/home.db`));

      expect(() => createExpoDatabaseFiles().list(LAYOUT.dataDirectory)).toThrow(
        DirectoryListingFailedError,
      );
    });

    it.each([
      [
        DOCUMENTS,
        ['data'],
        [
          'snapshots/',
          'backups/',
          'backup-work/',
          'restore.json.partial',
          'restore-interrupted.noticed',
          'start-cleanup.started',
          'restore-recovery.started',
        ],
      ],
      [
        LAYOUT.dataDirectory,
        ['home.db'],
        ['data/home.db-wal', 'data/home.db-shm', 'data/home.db-journal', 'data/files/'],
      ],
    ])('goes on if other entries appear in %s after the listing', (folder, listed, appearing) => {
      add('data/home.db');
      fake.afterList = () => appearing.forEach(add);

      expect(createExpoDatabaseFiles().list(folder)).toEqual(listed);
    });

    it('goes on if a listed entry is gone before it is looked up', () => {
      add('data/home.db');
      add('restore-staging/');
      fake.afterList = () => {
        fake.tree.delete(pathToFileUri(`${DOCUMENTS}/restore-staging`));
      };

      expect(listDocumentNames()).toEqual(['data', 'restore-staging']);
    });

    it('starts normally with every entry a normal start can find', () => {
      for (const path of [
        'data/home.db',
        'data/home.db-wal',
        'data/files/',
        'snapshots/',
        'backups/',
        'backup-work/',
        'restore-staging/',
        'data.discard/',
        'data.damaged-1795107600000/',
        'start-cleanup.started',
      ]) {
        add(path);
      }
      const files = createExpoDatabaseFiles();

      expect(restoreRecoveryNeed({ files, reportError: () => undefined })).toBe('not-needed');
      expect(prepareDataFolder(files, LAYOUT)).toBe('ready');
      expect(fake.creates).toEqual([]);
    });

    it('refuses a folder that is missing or a file', () => {
      add('file');

      for (const name of ['missing', 'file']) {
        expect(() => createExpoDatabaseFiles().list(`${DOCUMENTS}/${name}`)).toThrow(
          DirectoryListingFailedError,
        );
      }
    });

    it('opens nothing and offers the retry, which works once the folder can be read', () => {
      add('data/home.db');
      add('restore.json');
      markUnreadable(DOCUMENTS);
      const open = jest.fn<StartDatabaseDeps['open']>(() => {
        throw new Error('test: opened');
      });
      const reportError = jest.fn();
      const start = () =>
        startDatabase({
          open,
          files: createExpoDatabaseFiles(),
          syncDeps: { clock: { now: () => new Date(0) }, newId: () => 'id' },
          reportError,
        });

      const failed = start();

      expect(failed).toMatchObject({
        status: { kind: 'failed', reason: 'unexpected', restartRequired: false },
        connection: null,
        dataFolder: null,
      });
      expect(failed.status.kind === 'failed' && retryCanHelp(failed.status)).toBe(true);
      expect(reportError).toHaveBeenCalledWith(expect.any(DirectoryListingFailedError));

      fake.unreadable.clear();
      expect(start().status).toMatchObject({ reason: 'data-folder-unexpected' });
      expect(open).not.toHaveBeenCalled();
    });

    it.each([
      ['an empty document directory', []],
      ['unrelated entries only', ['profileInstalled']],
    ])('still creates data/ on a first start with %s', (_label, paths) => {
      for (const path of paths) add(path);

      expect(prepareDataFolder(createExpoDatabaseFiles(), LAYOUT)).toBe('ready');
      expect(fake.creates.map(({ uri }) => uri)).toEqual([pathToFileUri(LAYOUT.dataDirectory)]);
    });

    it.each([
      ['data/', ['data/']],
      ['data/ and snapshots/', ['data/', 'snapshots/']],
    ])('still accepts an empty data/ of a first start that ended after %s', (_label, paths) => {
      for (const path of paths) add(path);

      expect(prepareDataFolder(createExpoDatabaseFiles(), LAYOUT)).toBe('ready');
      expect(fake.creates).toEqual([]);
    });

    it.each(['snapshots/pre-migration-1-2-1.db', 'data.damaged-1795107600000/home.db'])(
      'refuses an empty data/ next to %s (#400)',
      (path) => {
        for (const entry of ['data/', 'snapshots/', path]) add(entry);

        expect(prepareDataFolder(createExpoDatabaseFiles(), LAYOUT)).toBe('unexpected');
        expect(fake.creates).toEqual([]);
      },
    );

    it('refuses a list that lacks the empty data/ of a first start that ended early', () => {
      add('data/');
      add('snapshots/');
      fake.unlisted.add(pathToFileUri(LAYOUT.dataDirectory));

      expect(() => prepareDataFolder(createExpoDatabaseFiles(), LAYOUT)).toThrow(
        DirectoryListingFailedError,
      );
      expect(fake.creates).toEqual([]);
    });

    // `data.damaged-<ms>/` cannot be looked up, but `snapshots/` next to it can (ADR-0049).
    it.each([
      ['complete', []],
      ['without data.damaged-<ms>/', ['data.damaged-1795107600000']],
      ['without data.damaged-<ms>/ and snapshots/', ['data.damaged-1795107600000', 'snapshots']],
    ])('never opens a new database over kept old data, with a list %s', (_label, unlisted) => {
      for (const path of ['backups/', 'data.damaged-1795107600000/home.db', 'snapshots/']) {
        add(path);
      }
      for (const name of unlisted) fake.unlisted.add(pathToFileUri(`${DOCUMENTS}/${name}`));
      const before = [...fake.tree];
      const files = createExpoDatabaseFiles();
      const open = jest.fn<StartDatabaseDeps['open']>();

      const { status, dataFolder } = startDatabase({
        open,
        files,
        syncDeps: { clock: { now: () => new Date(0) }, newId: () => 'id' },
        reportError: () => undefined,
      });

      expect(restoreRecoveryNeed({ files, reportError: () => undefined })).toBe('not-needed');
      expect(status).toMatchObject({ kind: 'failed', reason: 'data-folder-unexpected' });
      expect(dataFolder).toBe('unexpected');
      expect(open).not.toHaveBeenCalled();
      expect([...fake.tree]).toEqual(before);
    });
  });

  it('creates a directory without intermediates and never idempotently', () => {
    createExpoDatabaseFiles().createDirectory('/docs/data');

    expect(fake.creates).toEqual([
      { uri: 'file:///docs/data', options: { intermediates: false, idempotent: false } },
    ]);
  });

  describe('rename', () => {
    it('renames within the folder by name, never by a move', () => {
      fake.tree.set('file:///s/copy.db.partial', 'file');

      createExpoDatabaseFiles().rename('/s/copy.db.partial', '/s/copy.db');

      expect(fake.renames).toEqual([{ from: 'file:///s/copy.db.partial', name: 'copy.db' }]);
      expect(fake.tree.get('file:///s/copy.db')).toBe('file');
    });

    it('refuses a target in another folder and renames nothing', () => {
      fake.tree.set('file:///s/copy.db.partial', 'file');

      expect(() => createExpoDatabaseFiles().rename('/s/copy.db.partial', '/t/copy.db')).toThrow(
        RenameAcrossFoldersError,
      );
      expect(fake.renames).toEqual([]);
    });

    it('refuses an existing target and moves nothing', () => {
      fake.tree.set('file:///s/copy.db.partial', 'file');
      fake.tree.set('file:///s/copy.db', 'file');

      expect(() => createExpoDatabaseFiles().rename('/s/copy.db.partial', '/s/copy.db')).toThrow(
        RenameTargetExistsError,
      );
      expect(fake.renames).toEqual([]);
      expect(fake.tree.get('file:///s/copy.db.partial')).toBe('file');
    });
  });

  describe('remove', () => {
    it('deletes a regular file', () => {
      fake.tree.set('file:///s/copy.db', 'file');

      createExpoDatabaseFiles().remove('/s/copy.db');

      expect(fake.tree.has('file:///s/copy.db')).toBe(false);
    });

    it.each([
      ['a directory', 'directory' as const],
      ['a missing entry', undefined],
    ])('refuses %s and deletes nothing', (_label, kind) => {
      if (kind !== undefined) fake.tree.set('file:///s/x', kind);

      expect(() => createExpoDatabaseFiles().remove('/s/x')).toThrow(NotARegularFileError);
      expect(fake.tree.get('file:///s/x')).toBe(kind);
    });
  });

  it('names its errors by code, without a path', () => {
    for (const error of [
      new RenameTargetExistsError(),
      new RenameAcrossFoldersError(),
      new NotARegularFileError(),
      new DirectoryListingFailedError(),
      new FileSizeUnreadableError(),
    ]) {
      expect(error.code).toMatch(/^[a-z][A-Za-z]+$/);
      expect(error.message).not.toContain('/');
    }
  });
});
