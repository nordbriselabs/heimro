// The user's delete of a folder with links in it (#495), over the fake file tree. The same rules over
// real links are in `expo-folder-with-links-removal.test.ts`.
import { beforeEach, describe, expect, it } from '@jest/globals';

import {
  DataFolderProtectedError,
  DirectoryNotEmptyError,
  EntryMissingError,
  EntryTypeRefusedError,
  PathRedirectedError,
  UnexpectedEntryKindError,
} from '../../../services/backup/entry-errors';
import {
  removeFolderWithLinks,
  type FolderWithLinksRemoval,
} from '../../../services/backup/folder-with-links-removal';
import { createFakeFileTree, type FakeFileTree } from '../../../test-support/fake-file-tree';

const DOCUMENTS = '/var/app/Documents';
const DATA = `${DOCUMENTS}/data`;
const FOLDER = `${DOCUMENTS}/data.damaged-1`;
const OTHER = `${DOCUMENTS}/backups`;

let tree: FakeFileTree;

function remove(path: string = FOLDER): FolderWithLinksRemoval {
  return removeFolderWithLinks({ tree, documentDirectory: DOCUMENTS }, path);
}

/** Every stored path below `path`, and `path` itself. */
function stored(path: string): string[] {
  return tree.stat
    .snapshot()
    .map(([entry]) => entry)
    .filter((entry) => entry === path || entry.startsWith(`${path}/`));
}

describe('removeFolderWithLinks', () => {
  beforeEach(() => {
    tree = createFakeFileTree();
    tree.stat.addFile(`${DATA}/home.db`, 1);
    tree.stat.addFile(`${DATA}/files/a/photo.jpg`, 2);
    tree.stat.addFile(`${OTHER}/manual/5/backup.zip`, 3);
    tree.stat.addFile(`${FOLDER}/home.db`, 4);
    tree.stat.addFile(`${FOLDER}/files/a/photo.jpg`, 5);
  });

  it('deletes a folder without links, each folder only once it is empty', () => {
    expect(remove()).toEqual({ status: 'removed' });

    expect(stored(FOLDER)).toEqual([]);
    expect(tree.removedDirectories).toEqual([`${FOLDER}/files/a`, `${FOLDER}/files`, FOLDER]);
  });

  it('deletes an empty folder', () => {
    tree.stat.addDirectory(`${DOCUMENTS}/empty`);

    expect(remove(`${DOCUMENTS}/empty`)).toEqual({ status: 'removed' });
    expect(stored(`${DOCUMENTS}/empty`)).toEqual([]);
  });

  it.each([
    ['data/', DATA],
    ['a file in data/', `${DATA}/home.db`],
    ['another folder of the app', OTHER],
    ['nothing (a broken link)', `${DOCUMENTS}/gone`],
    ['its own folder', FOLDER],
    ['itself', `${FOLDER}/files/link`],
  ])('removes a link to %s, also in a subfolder, and never its target', (_label, target) => {
    tree.stat.addSymlink(`${FOLDER}/link`, target);
    tree.stat.addSymlink(`${FOLDER}/files/link`, target);
    const outside = [...stored(DATA), ...stored(OTHER)];

    expect(remove()).toEqual({ status: 'removed' });

    expect(stored(FOLDER)).toEqual([]);
    expect([...stored(DATA), ...stored(OTHER)]).toEqual(outside);
    // Neither the links nor anything through them was read or listed: only `lstat` and `unlink`.
    const throughLink = tree.calls.filter((call) => call.includes('/link'));
    expect(throughLink.every((call) => /^(lstat|unlink) .*\/link$/.test(call))).toBe(true);
    expect(tree.calls.filter((call) => call.startsWith(`list ${DATA}/`))).toEqual([]);
    expect(tree.calls).not.toContain(`list ${DATA}`);
    expect(tree.calls).not.toContain(`list ${OTHER}`);
  });

  it('decides by lstat right before each unlink, after the real path of the parent folder', () => {
    remove();

    for (const [index, call] of tree.calls.entries()) {
      if (!call.startsWith('unlink ')) continue;
      const path = call.slice('unlink '.length);
      expect(tree.calls[index - 1]).toBe(`lstat ${path}`);
      expect(tree.calls.slice(index - 5, index)).toContain(
        `realpath ${path.slice(0, path.lastIndexOf('/'))}`,
      );
    }
  });

  describe('refuses, and deletes nothing', () => {
    const refusals: [string, () => string, new (expected: 'directory') => Error][] = [
      ['data/', () => DATA, DataFolderProtectedError],
      ['a folder in data/', () => `${DATA}/files`, DataFolderProtectedError],
      ['a missing folder', () => `${DOCUMENTS}/none`, EntryMissingError],
      ['a file', () => `${FOLDER}/home.db`, UnexpectedEntryKindError],
      ['the document directory', () => DOCUMENTS, PathRedirectedError],
      ['a folder outside the document directory', () => '/var/app', PathRedirectedError],
      [
        'a link to a folder',
        () => {
          tree.stat.addSymlink(`${DOCUMENTS}/link`, FOLDER);
          return `${DOCUMENTS}/link`;
        },
        EntryTypeRefusedError,
      ],
      [
        'a broken link',
        () => {
          tree.stat.addSymlink(`${DOCUMENTS}/link`, `${DOCUMENTS}/gone`);
          return `${DOCUMENTS}/link`;
        },
        EntryTypeRefusedError,
      ],
      [
        'a special entry',
        () => {
          tree.stat.addOther(`${DOCUMENTS}/socket`);
          return `${DOCUMENTS}/socket`;
        },
        EntryTypeRefusedError,
      ],
      [
        'a folder behind a link',
        () => {
          tree.stat.addSymlink(`${DOCUMENTS}/link`, FOLDER);
          return `${DOCUMENTS}/link/files`;
        },
        PathRedirectedError,
      ],
      [
        'a folder of data/ behind a link',
        () => {
          tree.stat.addSymlink(`${DOCUMENTS}/link`, DATA);
          return `${DOCUMENTS}/link/files`;
        },
        DataFolderProtectedError,
      ],
      [
        'the folder a linked data/ leads to',
        () => {
          tree.stat.remove(DATA);
          tree.stat.addSymlink(DATA, FOLDER);
          return FOLDER;
        },
        DataFolderProtectedError,
      ],
      [
        'a folder that holds the target of a linked data/',
        () => {
          tree.stat.remove(DATA);
          tree.stat.addSymlink(DATA, `${FOLDER}/files`);
          return FOLDER;
        },
        DataFolderProtectedError,
      ],
      [
        'a folder inside the target of a linked data/',
        () => {
          tree.stat.remove(DATA);
          tree.stat.addSymlink(DATA, FOLDER);
          return `${FOLDER}/files`;
        },
        DataFolderProtectedError,
      ],
    ];

    it.each(refusals)('for %s', (_label, setUp, expected) => {
      const path = setUp();
      const before = tree.stat.snapshot();

      expect(() => remove(path)).toThrow(expected);

      expect(tree.stat.snapshot()).toEqual(before);
      expect(tree.unlinked).toEqual([]);
      expect(tree.removedDirectories).toEqual([]);
    });
  });

  it('works without a data/ and below a document directory reached through a link', () => {
    tree = createFakeFileTree();
    tree.stat.addFile('/private/app/Documents/data.damaged-1/home.db', 1);
    tree.stat.addSymlink('/var', '/private');

    expect(remove()).toEqual({ status: 'removed' });
    expect(stored('/private/app/Documents')).toEqual(['/private/app/Documents']);
  });

  it('keeps special entries with the folders that hold them, deletes the rest and counts them', () => {
    tree.stat.addOther(`${FOLDER}/files/a/socket`);
    tree.stat.addOther(`${FOLDER}/pipe`);
    tree.stat.addFile(`${FOLDER}/files/b/photo.jpg`, 1);
    tree.stat.addSymlink(`${FOLDER}/files/a/link`, DATA);

    expect(remove()).toEqual({ status: 'special-entries-left', count: 2 });

    expect(stored(FOLDER)).toEqual([
      FOLDER,
      `${FOLDER}/files`,
      `${FOLDER}/files/a`,
      `${FOLDER}/files/a/socket`,
      `${FOLDER}/pipe`,
    ]);
    // A second try finds the same and does no harm.
    expect(remove()).toEqual({ status: 'special-entries-left', count: 2 });
  });

  describe('entries that change during the delete', () => {
    /** Runs `change` once, right before the first call `call`. */
    function before(call: string, change: () => void): void {
      let isDone = false;
      tree.onCall((operation, path) => {
        if (isDone || `${operation} ${path}` !== call) return;
        isDone = true;
        change();
      });
    }

    it('skips an entry gone since the listing', () => {
      before(`lstat ${FOLDER}/home.db`, () => tree.stat.remove(`${FOLDER}/home.db`));

      expect(remove()).toEqual({ status: 'removed' });
    });

    it('stops when a parent folder becomes a link to data/ after it was listed', () => {
      // The same name is in both folders, so only the check of the parent keeps the live photo.
      let realpaths = 0;
      tree.onCall((operation, path) => {
        if (operation !== 'realpath' || path !== `${FOLDER}/files/a`) return;
        realpaths += 1;
        if (realpaths !== 2) return;
        tree.stat.remove(`${FOLDER}/files/a`);
        tree.stat.addSymlink(`${FOLDER}/files/a`, `${DATA}/files/a`);
      });
      const data = stored(DATA);

      expect(() => remove()).toThrow(DataFolderProtectedError);
      expect(stored(DATA)).toEqual(data);
    });

    it('stops when a parent folder becomes a link to another folder', () => {
      before(`realpath ${FOLDER}/files/a`, () => {
        tree.stat.remove(`${FOLDER}/files/a`);
        tree.stat.addSymlink(`${FOLDER}/files/a`, `${OTHER}/manual/5`);
      });
      const other = stored(OTHER);

      expect(() => remove()).toThrow(PathRedirectedError);
      expect(stored(OTHER)).toEqual(other);
    });

    it('never deletes a folder that became a link right before its last listing', () => {
      let listings = 0;
      tree.onCall((operation, path) => {
        if (operation !== 'list' || path !== `${FOLDER}/files/a`) return;
        listings += 1;
        if (listings !== 2) return;
        tree.stat.remove(path);
        tree.stat.addSymlink(path, `${DATA}/files/a`);
      });
      const data = stored(DATA);

      expect(() => remove()).toThrow('ENOTDIR');
      expect(tree.removedDirectories).toEqual([]);
      expect(stored(DATA)).toEqual(data);
    });

    it('keeps a folder that became a link while it was emptied', () => {
      let isEmptied = false;
      tree.onCall((operation, path) => {
        if (operation === 'unlink') isEmptied = path === `${FOLDER}/files/a/photo.jpg`;
        if (operation !== 'lstat' || !isEmptied || path !== `${FOLDER}/files/a`) return;
        isEmptied = false;
        tree.stat.remove(path);
        tree.stat.addSymlink(path, `${DATA}/files/a`);
      });
      const data = stored(DATA);

      expect(() => remove()).toThrow(EntryTypeRefusedError);
      expect(tree.removedDirectories).toEqual([]);
      expect(stored(DATA)).toEqual(data);
    });

    it('keeps a folder that gained an entry', () => {
      let listings = 0;
      tree.onCall((operation, path) => {
        if (operation !== 'list' || path !== `${FOLDER}/files/a`) return;
        listings += 1;
        if (listings === 2) tree.stat.addFile(`${FOLDER}/files/a/new.jpg`, 1);
      });

      expect(() => remove()).toThrow(DirectoryNotEmptyError);
      expect(stored(FOLDER)).toContain(`${FOLDER}/files/a/new.jpg`);
      expect(tree.removedDirectories).toEqual([]);
    });

    it('keeps a folder with its entries when it is filled right before its delete (#572)', () => {
      before(`removeEmptyDirectory ${FOLDER}/files/a`, () =>
        tree.stat.addFile(`${FOLDER}/files/a/sub/new.jpg`, 1),
      );

      expect(() => remove()).toThrow('ENOTEMPTY');
      expect(stored(FOLDER)).toContain(`${FOLDER}/files/a/sub/new.jpg`);
      expect(tree.removedDirectories).toEqual([]);
    });

    it('stops at a folder that becomes a link to data/ right before its delete (#572)', () => {
      const folder = `${FOLDER}/files/a`;
      before(`removeEmptyDirectory ${folder}`, () => {
        tree.stat.remove(folder);
        tree.stat.addSymlink(folder, DATA);
      });
      const data = stored(DATA);

      expect(() => remove()).toThrow('ENOTDIR');
      expect(tree.stat.lstat(folder)).toEqual({ type: 'symlink' });
      expect(stored(DATA)).toEqual(data);
    });

    it('loses at most the link itself where the system removes one, as Android may (#572)', () => {
      // `Os.remove` after the native type check: a link swapped in between goes like by `unlink`.
      const folder = `${FOLDER}/files/a`;
      const fake = tree;
      tree = {
        ...fake,
        removeEmptyDirectory: (path) => {
          if (path !== folder) return fake.removeEmptyDirectory(path);
          fake.stat.remove(path);
          fake.stat.addSymlink(path, DATA);
          fake.unlink(path);
        },
      };
      const data = stored(DATA);

      expect(remove()).toEqual({ status: 'removed' });
      expect(stored(FOLDER)).toEqual([]);
      expect(stored(DATA)).toEqual(data);
    });
  });

  it('stops at a failed unlink, leaves the rest under its name and finishes on the next try', () => {
    const failed = new Error('EIO');
    tree.failUnlink(`${FOLDER}/files/a/photo.jpg`, failed);

    expect(() => remove()).toThrow(failed);
    expect(stored(FOLDER)).toContain(`${FOLDER}/files/a/photo.jpg`);

    const rest = tree.stat.snapshot();
    tree = createFakeFileTree();
    tree.stat.restore(rest);
    expect(remove()).toEqual({ status: 'removed' });
    expect(stored(FOLDER)).toEqual([]);
  });
});
