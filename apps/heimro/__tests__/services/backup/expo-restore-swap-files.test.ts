import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  createExpoLeftoverFiles,
  EntryTypeRefusedError,
  PathRedirectedError,
  UnexpectedEntryKindError,
} from '../../../services/backup/expo-leftover-files';
import {
  createExpoRestoreSwapFiles,
  CreateTargetExistsError,
} from '../../../services/backup/expo-restore-swap-files';
import { EntryMissingError } from '../../../services/backup/entry-errors';
import {
  RenameAcrossFoldersError,
  RenameTargetExistsError,
} from '../../../services/database/expo-database-files';
import { InvalidFileUriError, pathToFileUri } from '../../../services/database/paths';
import { withExpoListing } from '../../../test-support/expo-listing';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';

/** The in-memory stand-in for expo-file-system, keyed by `file://` URI. */
interface FakeFileSystem {
  readonly tree: Map<string, 'directory' | 'file'>;
  documentUri: string;
  readonly calls: string[];
  /** If set, `rename` and `create` throw it, as the platform does for a failed call. */
  failure: Error | null;
}

// No native module in Jest: expo-file-system is replaced by a fake of the classes the adapter and
// the leftover adapter use, which records what they ask for. It does not model links; the fake
// `FileStat` does, and every test sets both up through the helpers below.
jest.mock('expo-file-system', () => {
  const fake: FakeFileSystem = { tree: new Map(), documentUri: '', calls: [], failure: null };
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
      if (fake.failure !== null) throw fake.failure;
      const target = `${this.uri.slice(0, this.uri.lastIndexOf('/'))}/${name}`;
      for (const entry of below(this.uri)) {
        const value = fake.tree.get(entry);
        fake.tree.delete(entry);
        if (value !== undefined) fake.tree.set(target + entry.slice(this.uri.length), value);
      }
    }
    delete(): void {
      fake.calls.push(`${this.constructor.name}.delete ${this.uri}`);
      for (const entry of below(this.uri)) fake.tree.delete(entry);
    }
  }
  class File extends Entry {
    create(options?: unknown): void {
      fake.calls.push(`File.create ${this.uri} ${JSON.stringify(options ?? null)}`);
      if (fake.failure !== null) throw fake.failure;
      fake.tree.set(this.uri, 'file');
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
  };
  return { File, Directory, Paths, FileMode: {}, __fake: fake };
});

const fake = jest.requireMock<{ __fake: FakeFileSystem }>('expo-file-system').__fake;

const DOCUMENTS = '/doc';
const DATA = `${DOCUMENTS}/data`;
const PREVIOUS = `${DOCUMENTS}/data.previous`;
const STAGING = `${DOCUMENTS}/restore-staging`;
const CHECK_STARTED = `${DOCUMENTS}/restore-check.started`;

let stat: FakeFileStat;

/** Adds a folder to both fakes. */
function addDirectory(path: string): void {
  fake.tree.set(pathToFileUri(path), 'directory');
  stat.addDirectory(path);
}

/** Adds a regular file to both fakes. */
function addFile(path: string): void {
  fake.tree.set(pathToFileUri(path), 'file');
  stat.addFile(path, 1);
}

/** Adds a link. expo-file-system follows it; only `lstat` sees the link. */
function addSymlink(path: string, target: string): void {
  fake.tree.set(pathToFileUri(path), 'directory');
  stat.addSymlink(path, target);
}

/** Adds an entry of another type; expo-file-system lists it like a file. */
function addOther(path: string): void {
  fake.tree.set(pathToFileUri(path), 'file');
  stat.addOther(path);
}

/** The adapter over the fake file facts and the real link-safe deletes of the leftover cleanup. */
function createFiles() {
  return createExpoRestoreSwapFiles(
    stat,
    createExpoLeftoverFiles(() => withExpoListing(stat)),
  );
}

/** The expo fake's entries, sorted, for "unchanged" checks. */
function expoTree(): string[] {
  return [...fake.tree.keys()].sort();
}

beforeEach(() => {
  fake.tree.clear();
  fake.calls.length = 0;
  fake.documentUri = `file://${DOCUMENTS}/`;
  fake.failure = null;
  stat = createFakeFileStat();
  addDirectory(DOCUMENTS);
  addDirectory(DATA);
  addFile(`${DATA}/home.db`);
});

describe('createExpoRestoreSwapFiles', () => {
  it('names the document directory as a plain path and passes the file facts on', () => {
    const files = createFiles();

    expect(files.documentDirectory).toBe(DOCUMENTS);
    expect(files.fileStat).toBe(stat);
  });

  it('refuses a document directory that is no file URI', () => {
    fake.documentUri = 'content://doc';

    expect(() => createFiles()).toThrow(InvalidFileUriError);
  });

  describe('rename', () => {
    it('renames data/ as a folder, with a real rename', () => {
      createFiles().rename(DATA, PREVIOUS);

      expect(fake.calls).toEqual([`Directory.rename file://${DATA} data.previous`]);
      expect(expoTree()).toEqual([
        `file://${DOCUMENTS}`,
        `file://${PREVIOUS}`,
        `file://${PREVIOUS}/home.db`,
      ]);
    });

    it('renames a file as a file', () => {
      addFile(`${DOCUMENTS}/restore.json`);

      createFiles().rename(`${DOCUMENTS}/restore.json`, `${DOCUMENTS}/restore-rollback.json`);

      expect(fake.calls).toEqual([
        `File.rename file://${DOCUMENTS}/restore.json restore-rollback.json`,
      ]);
    });

    it('checks the entry and the target right before it renames', () => {
      addDirectory(STAGING);

      createFiles().rename(STAGING, `${DOCUMENTS}/data.next`);

      expect(stat.calls).toEqual([
        `lstat ${STAGING}`,
        `realpath ${DOCUMENTS}`,
        `realpath ${STAGING}`,
        `lstat ${DOCUMENTS}/data.next`,
      ]);
    });

    it.each([
      ['a folder', () => addDirectory(PREVIOUS)],
      ['a file', () => addFile(PREVIOUS)],
      ['a link', () => addSymlink(PREVIOUS, `${DOCUMENTS}/elsewhere`)],
      ['a dangling link', () => stat.addSymlink(PREVIOUS, '/gone')],
    ])('refuses a target that holds %s, and renames nothing', (_label, add) => {
      add();
      const before = expoTree();

      expect(() => createFiles().rename(DATA, PREVIOUS)).toThrow(RenameTargetExistsError);
      expect(fake.calls).toEqual([]);
      expect(expoTree()).toEqual(before);
    });

    it.each([
      ['a link to a folder', () => addSymlink(STAGING, DATA), EntryTypeRefusedError],
      ['another entry type', () => stat.addOther(STAGING), EntryTypeRefusedError],
      ['nothing', () => undefined, EntryMissingError],
    ])('refuses to rename %s, and renames nothing', (_label, add, error) => {
      add();

      expect(() => createFiles().rename(STAGING, `${DOCUMENTS}/data.next`)).toThrow(error);
      expect(fake.calls).toEqual([]);
    });

    it('refuses an entry reached through a link below the document directory', () => {
      addDirectory(`${DOCUMENTS}/elsewhere/staging`);
      addSymlink(`${DOCUMENTS}/via`, `${DOCUMENTS}/elsewhere`);

      expect(() => createFiles().rename(`${DOCUMENTS}/via/staging`, `${DOCUMENTS}/via/x`)).toThrow(
        PathRedirectedError,
      );
      expect(fake.calls).toEqual([]);
    });

    it('refuses a rename into another folder or outside the document directory', () => {
      addDirectory('/elsewhere/data');

      expect(() => createFiles().rename(DATA, `${DOCUMENTS}/backups/data`)).toThrow(
        RenameAcrossFoldersError,
      );
      expect(() => createFiles().rename('/elsewhere/data', '/elsewhere/data.previous')).toThrow(
        PathRedirectedError,
      );
      expect(fake.calls).toEqual([]);
    });

    it('passes on a failed platform rename', () => {
      fake.failure = new Error('EIO');

      expect(() => createFiles().rename(DATA, PREVIOUS)).toThrow('EIO');
    });
  });

  describe('createEmptyFile', () => {
    it('creates a new file without overwrite, after finding nothing at the path', () => {
      createFiles().createEmptyFile(CHECK_STARTED);

      expect(fake.calls).toEqual([`File.create file://${CHECK_STARTED} null`]);
      expect(stat.calls).toEqual([`lstat ${CHECK_STARTED}`]);
    });

    it('confirms a folder other than the document directory before it creates in it', () => {
      addDirectory(`${DOCUMENTS}/backups`);

      createFiles().createEmptyFile(`${DOCUMENTS}/backups/x`);

      expect(stat.calls).toEqual([
        `lstat ${DOCUMENTS}/backups`,
        `realpath ${DOCUMENTS}`,
        `realpath ${DOCUMENTS}/backups`,
        `lstat ${DOCUMENTS}/backups/x`,
      ]);
      expect(fake.calls).toEqual([`File.create file://${DOCUMENTS}/backups/x null`]);
    });

    it.each([
      ['a file', () => addFile(CHECK_STARTED)],
      ['a folder', () => addDirectory(CHECK_STARTED)],
      ['a dangling link', () => stat.addSymlink(CHECK_STARTED, '/gone')],
    ])('refuses a path that holds %s, and creates nothing', (_label, add) => {
      add();

      expect(() => createFiles().createEmptyFile(CHECK_STARTED)).toThrow(CreateTargetExistsError);
      expect(fake.calls).toEqual([]);
    });

    it.each([
      ['a link', () => addSymlink(`${DOCUMENTS}/via`, DATA), EntryTypeRefusedError],
      ['a file', () => addFile(`${DOCUMENTS}/via`), UnexpectedEntryKindError],
      ['nothing', () => undefined, EntryMissingError],
    ])('refuses a folder that is %s, and creates nothing', (_label, add, error) => {
      add();

      expect(() => createFiles().createEmptyFile(`${DOCUMENTS}/via/x`)).toThrow(error);
      expect(fake.calls).toEqual([]);
    });

    it('refuses a path outside the document directory, and creates nothing', () => {
      addDirectory('/elsewhere');

      expect(() => createFiles().createEmptyFile('/elsewhere/x')).toThrow(PathRedirectedError);
      expect(fake.calls).toEqual([]);
    });

    it('passes on a failed platform create', () => {
      fake.failure = new Error('ENOSPC');

      expect(() => createFiles().createEmptyFile(CHECK_STARTED)).toThrow('ENOSPC');
    });
  });

  describe('removeFile and removeDirectory', () => {
    it('hands both to the link-safe deletes it was given', () => {
      const calls: string[] = [];
      const files = createExpoRestoreSwapFiles(stat, {
        removeFile: (path) => calls.push(`removeFile ${path}`),
        removeDirectory: (path) => calls.push(`removeDirectory ${path}`),
      });

      files.removeFile(CHECK_STARTED);
      files.removeDirectory(`${DOCUMENTS}/data.failed`);

      expect(calls).toEqual([
        `removeFile ${CHECK_STARTED}`,
        `removeDirectory ${DOCUMENTS}/data.failed`,
      ]);
    });

    it('deletes data.failed/ with everything inside, bottom-up', () => {
      const failed = `${DOCUMENTS}/data.failed`;
      addDirectory(failed);
      addFile(`${failed}/home.db`);
      addFile(`${failed}/files/a/photo.jpg`);
      addDirectory(`${failed}/files`);
      addDirectory(`${failed}/files/a`);

      createFiles().removeDirectory(failed);

      expect(expoTree()).toEqual([
        `file://${DOCUMENTS}`,
        `file://${DATA}`,
        `file://${DATA}/home.db`,
      ]);
    });

    it.each([
      ['a link', (path: string) => addSymlink(path, DATA)],
      ['another entry type', (path: string) => addOther(path)],
    ])('deletes nothing when %s sits anywhere inside the folder', (_label, add) => {
      const failed = `${DOCUMENTS}/data.failed`;
      addDirectory(failed);
      addFile(`${failed}/home.db`);
      addDirectory(`${failed}/files`);
      add(`${failed}/files/link`);
      const before = expoTree();

      expect(() => createFiles().removeDirectory(failed)).toThrow(EntryTypeRefusedError);
      expect(fake.calls.filter((call) => call.includes('.delete'))).toEqual([]);
      expect(expoTree()).toEqual(before);
    });

    it('refuses to delete a link in place of a file, and deletes nothing', () => {
      addSymlink(CHECK_STARTED, `${DATA}/home.db`);

      expect(() => createFiles().removeFile(CHECK_STARTED)).toThrow(EntryTypeRefusedError);
      expect(fake.calls).toEqual([]);
    });

    it('refuses to delete a folder in place of a file', () => {
      addDirectory(CHECK_STARTED);

      expect(() => createFiles().removeFile(CHECK_STARTED)).toThrow(UnexpectedEntryKindError);
      expect(fake.calls).toEqual([]);
    });
  });

  it('holds no path in its error', () => {
    const error = new CreateTargetExistsError();
    expect(error).toMatchObject({ name: 'CreateTargetExistsError', code: 'createTargetExists' });
    expect(error.message).not.toContain('/');
  });
});
