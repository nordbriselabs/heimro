import { beforeEach, describe, expect, it } from '@jest/globals';

import { prepareDataFolder, prepareSnapshotsFolder } from '../../../services/database/data-folder';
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
    ['data.damaged-<ms>/', 'data.damaged-1795107600000'],
  ])('accepts data/ next to a kept %s', (_label, name) => {
    files.addFile(inDocuments('data/home.db'));
    files.addDirectory(inDocuments(name));

    expect(prepareDataFolder(files, layout)).toBe('ready');
  });

  describe('leaves every other state untouched', () => {
    it.each([
      ['restore.json next to data/', ['data/home.db', 'restore.json']],
      ['restore-rollback.json next to data/', ['data/home.db', 'restore-rollback.json']],
      ['restore.json without data/', ['restore.json']],
      ['data.previous/ next to data/', ['data/home.db', 'data.previous/home.db']],
      ['data.failed/ next to data/', ['data/home.db', 'data.failed/home.db']],
      ['data.previous/ without data/', ['data.previous/home.db']],
      ['restore-staging/ without data/', ['restore-staging/home.db']],
      ['data.failed/ without data/', ['data.failed/home.db']],
      ['data.discard/ without data/', ['data.discard/home.db']],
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
