import { beforeEach, describe, expect, it } from '@jest/globals';

import {
  dataFolderIsInPlace,
  mayOpenDataFolder,
  prepareDataFolder,
  prepareSnapshotsFolder,
} from '../../../services/database/data-folder';
import { databaseLayout } from '../../../services/database/paths';
import {
  createFakeDatabaseFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeDatabaseFiles,
} from '../../../test-support/fake-database-files';

const layout = databaseLayout(FAKE_DOCUMENT_DIRECTORY);
const inDocuments = (relative: string): string => `${FAKE_DOCUMENT_DIRECTORY}/${relative}`;

describe('prepareDataFolder', () => {
  let files: FakeDatabaseFiles;

  beforeEach(() => {
    files = createFakeDatabaseFiles();
  });

  it('is not open to the leftover cleanup before a first start, and the look creates nothing', () => {
    expect(mayOpenDataFolder(files, layout)).toBe(false);
    expect(files.entries()).toEqual([]);
  });

  it('creates data/ on a first start with an empty document directory', () => {
    expect(prepareDataFolder(files, layout)).toBe('ready');
    expect(files.entries()).toEqual(['data']);
  });

  it('creates data/ on a first start next to unrelated entries', () => {
    files.addDirectory(inDocuments('backups'));

    expect(prepareDataFolder(files, layout)).toBe('ready');
    expect(files.entries()).toEqual(['backups', 'data']);
  });

  it('goes on after a first start that ended at any point', () => {
    // Ended after data/ was created.
    files.addDirectory(inDocuments('data'));
    expect(prepareDataFolder(files, layout)).toBe('ready');

    // Ended after snapshots/ was created, before home.db.
    expect(prepareSnapshotsFolder(files, layout)).toBe('ready');
    expect(files.entries()).toEqual(['data', 'snapshots']);
    expect(prepareDataFolder(files, layout)).toBe('ready');
  });

  // `snapshots/` is created only after `data/`, so this is no first start (ADR-0049).
  describe('with snapshots/ but no data/', () => {
    it.each([
      ['an empty snapshots/', ['snapshots']],
      ['snapshots/ and data.damaged-<ms>/', ['data.damaged-1795107600000', 'snapshots']],
    ])('refuses %s and creates nothing, also if the list lacks both', (_label, folders) => {
      for (const folder of folders) files.addDirectory(inDocuments(folder));
      const incomplete = { ...files, list: () => ['backups'] };

      expect(prepareDataFolder(files, layout)).toBe('unexpected');
      expect(prepareDataFolder(incomplete, layout)).toBe('unexpected');
      expect(files.entries()).toEqual(folders);
    });

    it('refuses a file named snapshots', () => {
      files.addFile(inDocuments('snapshots'));

      expect(prepareDataFolder(files, layout)).toBe('unexpected');
      expect(files.entries()).toEqual(['snapshots']);
    });
  });

  it('opens an existing home.db without changing anything', () => {
    files.addFile(inDocuments('data/home.db'));
    files.addDirectory(inDocuments('data/files'));

    expect(prepareDataFolder(files, layout)).toBe('ready');
    expect(files.entries()).toEqual(['data', 'data/files', 'data/home.db']);
  });

  it('accepts an empty data/, left by a first start that ended before the open', () => {
    files.addDirectory(inDocuments('data'));

    expect(prepareDataFolder(files, layout)).toBe('ready');
  });

  it('accepts a leftover restore-staging/ next to data/ (its cleanup comes with #59)', () => {
    files.addFile(inDocuments('data/home.db'));
    files.addDirectory(inDocuments('restore-staging'));

    expect(prepareDataFolder(files, layout)).toBe('ready');
  });

  it.each([
    ['data.discard/', 'data.discard'],
    // The start repair, which runs first, could not rename it (#407).
    ['data.failed/', 'data.failed'],
    ['data.damaged-<ms>/', 'data.damaged-1795107600000'],
  ])('accepts data/ next to a kept %s', (_label, name) => {
    files.addFile(inDocuments('data/home.db'));
    files.addDirectory(inDocuments(name));

    expect(prepareDataFolder(files, layout)).toBe('ready');
  });

  // The start repair, which runs first, could not delete it (#430).
  describe('with a tolerated restore marker', () => {
    const JSON_MARKER = 'restore.json';
    const ROLLBACK_MARKER = 'restore-rollback.json';

    it.each([[[JSON_MARKER]], [[ROLLBACK_MARKER]], [[JSON_MARKER, ROLLBACK_MARKER]]])(
      'opens data/ next to %s and changes nothing',
      (markers) => {
        for (const name of ['data/home.db', ...markers]) files.addFile(inDocuments(name));
        const before = files.entries();

        expect(prepareDataFolder(files, layout, markers)).toBe('ready');
        expect(files.entries()).toEqual(before);
        expect(prepareDataFolder(files, layout)).toBe('unexpected');
        // A restore never starts next to one.
        expect(dataFolderIsInPlace(files, layout)).toBe(false);
      },
    );

    it.each([[['data.previous']], [['data.previous', JSON_MARKER, ROLLBACK_MARKER]]])(
      'opens data/ next to the tolerated %s and changes nothing',
      (tolerated) => {
        files.addFile(inDocuments('data/home.db'));
        files.addFile(inDocuments('data.previous/home.db'));
        for (const name of tolerated.slice(1)) files.addFile(inDocuments(name));
        const before = files.entries();

        expect(prepareDataFolder(files, layout, tolerated)).toBe('ready');
        expect(prepareDataFolder(files, layout)).toBe('unexpected');
        for (const name of tolerated) {
          const others = tolerated.filter((other) => other !== name);
          expect(prepareDataFolder(files, layout, others)).toBe('unexpected');
        }
        expect(dataFolderIsInPlace(files, layout)).toBe(false);
        expect(mayOpenDataFolder(files, layout, tolerated)).toBe(true);
        expect(mayOpenDataFolder(files, layout)).toBe(false);
        expect(files.entries()).toEqual(before);
      },
    );

    it.each([
      ['data/ is missing', []],
      ['data/ has lost its database', ['data/files/photo.jpg']],
      ['data/ is a file', ['data']],
    ])('stays closed next to a tolerated data.previous/ if %s', (_label, paths) => {
      for (const path of ['data.previous/home.db', ...paths]) files.addFile(inDocuments(path));
      const before = files.entries();

      expect(prepareDataFolder(files, layout, ['data.previous'])).toBe('unexpected');
      expect(files.entries()).toEqual(before);
    });

    it('takes neither an empty data/ nor an empty home.db next to a tolerated data.previous/', () => {
      files.addFile(inDocuments('data.previous/home.db'));
      files.addDirectory(layout.dataDirectory);
      expect(prepareDataFolder(files, layout, ['data.previous'])).toBe('unexpected');

      files.addFile(layout.databasePath, 0);
      expect(prepareDataFolder(files, layout, ['data.previous'])).toBe('unexpected');
    });

    it.each([
      ['the other marker is there', ['data/home.db', ROLLBACK_MARKER]],
      ['both markers are there', ['data/home.db', JSON_MARKER, ROLLBACK_MARKER]],
      ['data.previous/ is there', ['data/home.db', 'data.previous/home.db', JSON_MARKER]],
      ['data/ is missing', [JSON_MARKER]],
      ['data/ has lost its database', ['data/files/photo.jpg', JSON_MARKER]],
    ])('stays closed and changes nothing if %s', (_label, paths) => {
      for (const path of paths) files.addFile(inDocuments(path));
      const before = files.entries();

      expect(prepareDataFolder(files, layout, [JSON_MARKER])).toBe('unexpected');
      expect(files.entries()).toEqual(before);
    });

    // A restore writes a marker only next to data it could back up or keep, so SQLite must not
    // create a new database there.
    it.each([JSON_MARKER, ROLLBACK_MARKER])(
      'takes neither an empty data/ nor an empty home.db next to %s for a first start',
      (marker) => {
        files.addDirectory(layout.dataDirectory);
        files.addFile(inDocuments(marker));
        expect(prepareDataFolder(files, layout, [marker])).toBe('unexpected');

        files.addFile(layout.databasePath, 0);
        const before = files.entries();
        expect(prepareDataFolder(files, layout, [marker])).toBe('unexpected');
        expect(files.entries()).toEqual(before);
      },
    );
  });

  describe('leaves every other state untouched', () => {
    it.each([
      ['restore.json next to data/', ['data/home.db', 'restore.json']],
      ['restore-rollback.json next to data/', ['data/home.db', 'restore-rollback.json']],
      ['restore.json without data/', ['restore.json']],
      ['data.previous/ next to data/', ['data/home.db', 'data.previous/home.db']],
      [
        'data.failed/ next to data/ and data.previous/',
        ['data/home.db', 'data.failed/home.db', 'data.previous/home.db'],
      ],
      ['data.previous/ without data/', ['data.previous/home.db']],
      ['restore-staging/ without data/', ['restore-staging/home.db']],
      ['data.failed/ without data/', ['data.failed/home.db']],
      ['data.discard/ without data/', ['data.discard/home.db']],
      ['data.damaged-<ms>-unused/ without data/', ['data.damaged-1795107600000-unused/home.db']],
      ['a file named data', ['data']],
      ['data/ with files/ but no home.db', ['data/files/photo.jpg']],
      ['data/ with only home.db-wal', ['data/home.db-wal']],
    ])('%s', (_label, paths) => {
      for (const path of paths) files.addFile(inDocuments(path));
      const before = files.entries();

      expect(prepareDataFolder(files, layout)).toBe('unexpected');
      expect(files.entries()).toEqual(before);
    });

    it('a directory named home.db', () => {
      files.addDirectory(inDocuments('data/home.db'));

      expect(prepareDataFolder(files, layout)).toBe('unexpected');
    });
  });

  describe('with an empty home.db (#395)', () => {
    beforeEach(() => files.addFile(inDocuments('data/home.db'), 0));

    const inPlace = (over: Partial<FakeDatabaseFiles> = {}): boolean =>
      dataFolderIsInPlace({ ...files, ...over }, layout);

    it.each<[string, readonly [string, number][]]>([
      ['nothing else', []],
      ['its journal', [['data/home.db-journal', 512]]],
      [
        'an empty WAL and its index',
        [
          ['data/home.db-wal', 0],
          ['data/home.db-shm', 32_768],
        ],
      ],
      // A restore ended early next to it.
      ['restore-staging/', [['restore-staging/home.db', 1]]],
      // The cleanup set two of them aside (#419).
      [
        'data.damaged-<ms>-unused/',
        [
          ['data.damaged-1795107600000-unused/home.db', 1],
          ['data.damaged-1795107600001-unused/home.db', 1],
        ],
      ],
    ])('goes on after a first start that ended early, with %s', (_label, others) => {
      files.addDirectory(layout.snapshotsDirectory);
      for (const [path, size] of others) files.addFile(inDocuments(path), size);
      const before = files.entries();

      expect(prepareDataFolder(files, layout)).toBe('ready');
      expect(inPlace()).toBe(true);
      expect(files.entries()).toEqual(before);
    });

    it.each([
      ['a stored file', 'data/files/photo/a.jpg'],
      ['a WAL with content', 'data/home.db-wal'],
      ['data.damaged-<ms>-unread/', 'data.damaged-1795107600000-unread/home.db'],
      ['a copy before a migration', 'snapshots/pre-migration-1-2-1.db'],
      ['an unfinished copy', 'snapshots/pre-migration-1-2-1.db.partial'],
      ['data.damaged-<ms>/', 'data.damaged-1795107600000/home.db'],
      ['data.discard/', 'data.discard/home.db'],
      ['data.failed/', 'data.failed/home.db'],
    ])('refuses it next to %s and changes nothing', (_label, path) => {
      files.addFile(inDocuments(path));
      const before = files.entries();

      expect(prepareDataFolder(files, layout)).toBe('unexpected');
      expect(inPlace()).toBe(false);
      expect(files.entries()).toEqual(before);
    });

    it.each([
      'data.damaged-1795107600001',
      'data.damaged-unused',
      'data.damaged-01-unused',
      'data.damaged-1-unused-2',
      'data.damaged-1-unused ',
      'data.discard-1-unused',
    ])('refuses it next to %s, also with a data.damaged-<ms>-unused/', (name) => {
      files.addFile(inDocuments('data.damaged-1795107600000-unused/home.db'));
      files.addFile(inDocuments(`${name}/home.db`));

      expect(prepareDataFolder(files, layout)).toBe('unexpected');
      expect(inPlace()).toBe(false);
    });

    it('refuses it next to an empty files/', () => {
      files.addDirectory(inDocuments('data/files'));

      expect(prepareDataFolder(files, layout)).toBe('unexpected');
    });

    it.each(['data/files/a.jpg', 'data/home.db-wal'])(
      'sees %s if only the list or only the lookup finds it',
      (path) => {
        files.addFile(inDocuments(path));
        const unlisted: Partial<FakeDatabaseFiles> = {
          list: (folder) => (folder === layout.dataDirectory ? ['home.db'] : files.list(folder)),
        };
        const notFound: Partial<FakeDatabaseFiles> = {
          kind: (at) =>
            at === layout.dataDirectory || at === layout.databasePath ? files.kind(at) : 'missing',
        };

        expect(prepareDataFolder({ ...files, ...unlisted }, layout)).toBe('unexpected');
        expect(prepareDataFolder({ ...files, ...notFound }, layout)).toBe('unexpected');
      },
    );

    it.each(['home.db', 'home.db-wal'])('lets an unreadable size of %s through', (name) => {
      files.addFile(inDocuments('data/home.db-wal'));
      const size = (path: string): number => {
        if (path.endsWith(`/${name}`)) throw new Error('io');
        return files.size(path);
      };

      expect(() => prepareDataFolder({ ...files, size }, layout)).toThrow('io');
      expect(() => inPlace({ size })).toThrow('io');
    });
  });

  describe('with an empty data/ (#400)', () => {
    beforeEach(() => files.addDirectory(layout.dataDirectory));

    const inPlace = (over: Partial<FakeDatabaseFiles> = {}): boolean =>
      dataFolderIsInPlace({ ...files, ...over }, layout);

    it.each([
      ['nothing else', []],
      ['an empty snapshots/', ['snapshots']],
      // `backups/` does not count for a first start (ADR-0053); ADR-0054 keeps what is in it.
      ['snapshots/ and backups/', ['backups', 'snapshots']],
      // A restore ended early next to it.
      ['restore-staging/', ['restore-staging']],
    ])('goes on after a first start that ended early, with %s', (_label, folders) => {
      for (const folder of folders) files.addDirectory(inDocuments(folder));
      const before = files.entries();

      expect(prepareDataFolder(files, layout)).toBe('ready');
      expect(inPlace()).toBe(true);
      expect(files.entries()).toEqual(before);
    });

    it.each([
      ['a copy before a migration', 'snapshots/pre-migration-1-2-1.db'],
      ['an unfinished copy', 'snapshots/pre-migration-1-2-1.db.partial'],
      ['data.damaged-<ms>/', 'data.damaged-1795107600000/home.db'],
      ['data.discard/', 'data.discard/home.db'],
      ['data.failed/', 'data.failed/home.db'],
    ])('refuses it next to %s and changes nothing', (_label, path) => {
      files.addFile(inDocuments(path));
      const before = files.entries();

      expect(prepareDataFolder(files, layout)).toBe('unexpected');
      expect(inPlace()).toBe(false);
      expect(files.entries()).toEqual(before);
    });

    it.each(['data/files/a.jpg', 'data/home.db-wal'])(
      'refuses it if its list lacks %s and only the lookup finds it',
      (path) => {
        files.addFile(inDocuments(path));
        const list = (folder: string): readonly string[] =>
          folder === layout.dataDirectory ? [] : files.list(folder);

        expect(prepareDataFolder({ ...files, list }, layout)).toBe('unexpected');
        expect(inPlace({ list })).toBe(false);
      },
    );

    it('lets a snapshots/ that cannot be listed through, so nothing is opened', () => {
      files.addDirectory(layout.snapshotsDirectory);
      const list = (folder: string): readonly string[] => {
        if (folder === layout.snapshotsDirectory) throw new Error('io');
        return files.list(folder);
      };

      expect(() => prepareDataFolder({ ...files, list }, layout)).toThrow('io');
      expect(() => inPlace({ list })).toThrow('io');
    });
  });

  describe.each(['data.discard', 'data.failed'])('%s/ that the list lacks (#393)', (folder) => {
    const unlisted = (): FakeDatabaseFiles => ({
      ...files,
      list: (path) => files.list(path).filter((name) => name !== folder),
    });

    beforeEach(() => files.addFile(inDocuments(`${folder}/home.db`)));

    it('is found next to an empty data/ and an empty home.db', () => {
      files.addDirectory(layout.dataDirectory);
      expect(prepareDataFolder(unlisted(), layout)).toBe('unexpected');
      expect(mayOpenDataFolder(unlisted(), layout)).toBe(false);

      files.addFile(layout.databasePath, 0);
      expect(prepareDataFolder(unlisted(), layout)).toBe('unexpected');
      expect(mayOpenDataFolder(unlisted(), layout)).toBe(false);
    });

    it('does not stop the start next to a database', () => {
      files.addFile(layout.databasePath);

      expect(prepareDataFolder(unlisted(), layout)).toBe('ready');
    });
  });

  it('lets a file system error through, so the start reports it', () => {
    const failing = {
      ...files,
      list: () => {
        throw new Error('io');
      },
    };

    expect(() => prepareDataFolder(failing, layout)).toThrow('io');
  });
});

describe('prepareSnapshotsFolder', () => {
  let files: FakeDatabaseFiles;

  beforeEach(() => {
    files = createFakeDatabaseFiles();
  });

  it('creates snapshots/ if missing', () => {
    expect(prepareSnapshotsFolder(files, layout)).toBe('ready');
    expect(files.kind(layout.snapshotsDirectory)).toBe('directory');
  });

  it('keeps an existing snapshots/ and its copies', () => {
    files.addFile(inDocuments('snapshots/pre-migration-0-1-1.db'));

    expect(prepareSnapshotsFolder(files, layout)).toBe('ready');
    expect(files.entries()).toEqual(['snapshots', 'snapshots/pre-migration-0-1-1.db']);
  });

  it('never replaces a file named snapshots', () => {
    files.addFile(inDocuments('snapshots'));

    expect(prepareSnapshotsFolder(files, layout)).toBe('unexpected');
    expect(files.kind(layout.snapshotsDirectory)).toBe('file');
  });
});
