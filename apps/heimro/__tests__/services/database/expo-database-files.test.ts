import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  createExpoDatabaseFiles,
  NotARegularFileError,
  RenameAcrossFoldersError,
  RenameTargetExistsError,
} from '../../../services/database/expo-database-files';
import { InvalidFileUriError } from '../../../services/database/paths';

/** The in-memory stand-in for expo-file-system, keyed by `file://` URI. */
interface FakeFileSystem {
  readonly tree: Map<string, 'file' | 'directory'>;
  documentUri: string;
  readonly renames: { from: string; name: string }[];
  readonly creates: { uri: string; options: unknown }[];
}

// No native module in Jest: expo-file-system is replaced by a fake of the three classes the
// adapter uses, which records what the adapter asks for.
jest.mock('expo-file-system', () => {
  const fake: FakeFileSystem = { tree: new Map(), documentUri: '', renames: [], creates: [] };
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
      return [...fake.tree.keys()]
        .filter(
          (uri) => uri.startsWith(`${this.uri}/`) && !uri.slice(this.uri.length + 1).includes('/'),
        )
        .map((uri) => new Entry(uri));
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
  return { File, Directory, Paths, __fake: fake };
});

const fake = jest.requireMock<{ __fake: FakeFileSystem }>('expo-file-system').__fake;

describe('createExpoDatabaseFiles', () => {
  beforeEach(() => {
    fake.tree.clear();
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
    ]) {
      expect(error.code).toMatch(/^[a-z][A-Za-z]+$/);
      expect(error.message).not.toContain('/');
    }
  });
});
