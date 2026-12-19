import { describe, expect, it } from '@jest/globals';

import {
  deleteStoredFile,
  type StoredFileDeleteResult,
} from '../../../services/files/stored-file-delete';
import { createFakeFileTree, type FakeFileTree } from '../../../test-support/fake-file-tree';

const DATA = '/doc/data';
const FILES = `${DATA}/files`;
const ID = '01890a5d-ac96-774b-bcce-b302099a8057';
const RELATIVE = `photo/${ID}.jpg`;
const PHOTO_FOLDER = `${FILES}/photo`;
const PHOTO = `${FILES}/${RELATIVE}`;
const ELSEWHERE = '/elsewhere';

const CODES: readonly StoredFileDeleteResult[] = [
  'deleted',
  'missing',
  'not-a-file',
  'outside-files',
  'invalid-path',
  'failed',
];

/** A tree with `data/home.db` and the stored photo `photo/<ID>.jpg`. */
function setUp(): FakeFileTree {
  const tree = createFakeFileTree();
  tree.stat.addFile(`${DATA}/home.db`, 4096);
  tree.stat.addFile(PHOTO, 100);
  return tree;
}

/** Runs `swap` once, right before the `nth` call of `operation` on `path` looks at the tree. */
function swapBefore(
  tree: FakeFileTree,
  operation: 'lstat' | 'realpath' | 'unlink',
  path: string,
  nth: number,
  swap: () => void,
): void {
  let seen = 0;
  tree.onCall((called, calledPath) => {
    if (called !== operation || calledPath !== path) return;
    seen += 1;
    if (seen === nth) swap();
  });
}

/** Moves the photo folder to `/elsewhere/photo` and puts a link to it in its place. */
function swapPhotoFolderForLink(tree: FakeFileTree): void {
  tree.stat.addDirectory(ELSEWHERE);
  tree.stat.move(PHOTO_FOLDER, `${ELSEWHERE}/photo`);
  tree.stat.addSymlink(PHOTO_FOLDER, `${ELSEWHERE}/photo`);
}

describe('deleteStoredFile', () => {
  it('deletes a regular stored file', () => {
    const tree = setUp();

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('deleted');

    expect(tree.unlinked).toEqual([PHOTO]);
    expect(tree.stat.lstat(PHOTO)).toBeNull();
    expect(tree.stat.lstat(PHOTO_FOLDER)).toEqual({ type: 'directory' });
    expect(tree.stat.lstat(`${DATA}/home.db`)).toEqual({ type: 'file', size: 4096 });
  });

  it('checks every folder and the file again right before the unlink', () => {
    const tree = setUp();

    deleteStoredFile(tree, DATA, RELATIVE);

    expect(tree.calls.slice(-4)).toEqual([
      `lstat ${FILES}`,
      `lstat ${PHOTO_FOLDER}`,
      `lstat ${PHOTO}`,
      `unlink ${PHOTO}`,
    ]);
  });

  it('unlinks the stored relative path, never the path realpath returned', () => {
    const tree = createFakeFileTree();
    tree.stat.addFile(`/real/doc/data/files/${RELATIVE}`, 100);
    tree.stat.addSymlink('/doc', '/real/doc');

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('deleted');

    expect(tree.calls).toContain(`realpath ${PHOTO}`);
    expect(tree.calls.filter((call) => call.startsWith('unlink'))).toEqual([`unlink ${PHOTO}`]);
    expect(tree.stat.lstat(`/real/doc/data/files/${RELATIVE}`)).toBeNull();
  });

  it('never deletes a folder in the place of the file', () => {
    const tree = setUp();
    tree.stat.remove(PHOTO);
    tree.stat.addDirectory(PHOTO);

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('not-a-file');

    expect(tree.calls.some((call) => call.startsWith('unlink'))).toBe(false);
    expect(tree.stat.lstat(PHOTO)).toEqual({ type: 'directory' });
  });

  it('never deletes a link in the place of the file, nor its target', () => {
    const tree = setUp();
    tree.stat.addFile(`${FILES}/photo/target.jpg`, 7);
    tree.stat.remove(PHOTO);
    tree.stat.addSymlink(PHOTO, `${FILES}/photo/target.jpg`);

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('not-a-file');

    expect(tree.calls.some((call) => call.startsWith('unlink'))).toBe(false);
    expect(tree.stat.lstat(PHOTO)).toEqual({ type: 'symlink' });
    expect(tree.stat.lstat(`${FILES}/photo/target.jpg`)).toEqual({ type: 'file', size: 7 });
  });

  it('never deletes another entry type in the place of the file', () => {
    const tree = setUp();
    tree.stat.remove(PHOTO);
    tree.stat.addOther(PHOTO);

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('not-a-file');
    expect(tree.calls.some((call) => call.startsWith('unlink'))).toBe(false);
  });

  it('deletes nothing when a parent folder is a link', () => {
    const tree = setUp();
    swapPhotoFolderForLink(tree);

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('not-a-file');

    expect(tree.calls.some((call) => call.startsWith('unlink'))).toBe(false);
    expect(tree.stat.lstat(`${ELSEWHERE}/photo/${ID}.jpg`)).toEqual({ type: 'file', size: 100 });
  });

  it('deletes nothing when a parent folder becomes a link between the check and the delete', () => {
    const tree = setUp();
    // The second `lstat` of the photo folder is the re-check right before the unlink.
    swapBefore(tree, 'lstat', PHOTO_FOLDER, 2, () => swapPhotoFolderForLink(tree));

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('not-a-file');

    expect(tree.calls.some((call) => call.startsWith('unlink'))).toBe(false);
    expect(tree.stat.lstat(`${ELSEWHERE}/photo/${ID}.jpg`)).toEqual({ type: 'file', size: 100 });
  });

  it('deletes nothing when the file becomes a link between the check and the delete', () => {
    const tree = setUp();
    tree.stat.addFile(`${ELSEWHERE}/keep.jpg`, 3);
    swapBefore(tree, 'lstat', PHOTO, 2, () => {
      tree.stat.remove(PHOTO);
      tree.stat.addSymlink(PHOTO, `${ELSEWHERE}/keep.jpg`);
    });

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('not-a-file');

    expect(tree.calls.some((call) => call.startsWith('unlink'))).toBe(false);
    expect(tree.stat.lstat(`${ELSEWHERE}/keep.jpg`)).toEqual({ type: 'file', size: 3 });
  });

  it('reports outside-files when the file resolves outside files/ by realpath', () => {
    const tree = setUp();
    // The link appears after the first walk, so only the realpath containment sees it.
    swapBefore(tree, 'realpath', PHOTO, 1, () => swapPhotoFolderForLink(tree));

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('outside-files');

    expect(tree.calls.some((call) => call.startsWith('unlink'))).toBe(false);
    expect(tree.stat.lstat(`${ELSEWHERE}/photo/${ID}.jpg`)).toEqual({ type: 'file', size: 100 });
  });

  it('reports outside-files when files/ itself is a link', () => {
    const tree = createFakeFileTree();
    tree.stat.addFile(`${ELSEWHERE}/files/${RELATIVE}`, 100);
    tree.stat.addSymlink(FILES, `${ELSEWHERE}/files`);

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('outside-files');

    expect(tree.calls.some((call) => call.startsWith('unlink'))).toBe(false);
    expect(tree.stat.lstat(`${ELSEWHERE}/files/${RELATIVE}`)).toEqual({ type: 'file', size: 100 });
  });

  it('reports outside-files when files/ is a file', () => {
    const tree = createFakeFileTree();
    tree.stat.addFile(FILES, 10);

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('outside-files');
    expect(tree.calls.some((call) => call.startsWith('unlink'))).toBe(false);
  });

  it('reports not-a-file when a folder on the way is a file', () => {
    const tree = createFakeFileTree();
    tree.stat.addFile(PHOTO_FOLDER, 10);

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('not-a-file');
    expect(tree.stat.lstat(PHOTO_FOLDER)).toEqual({ type: 'file', size: 10 });
  });

  it('reports failed when unlink of a folder throws, and leaves the folder', () => {
    const tree = setUp();
    // The file turns into a folder after the last check; the unlink must refuse it.
    swapBefore(tree, 'unlink', PHOTO, 1, () => {
      tree.stat.remove(PHOTO);
      tree.stat.addDirectory(PHOTO);
      tree.stat.addFile(`${PHOTO}/inner.jpg`, 5);
    });

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('failed');

    expect(tree.unlinked).toEqual([]);
    expect(tree.stat.lstat(PHOTO)).toEqual({ type: 'directory' });
    expect(tree.stat.lstat(`${PHOTO}/inner.jpg`)).toEqual({ type: 'file', size: 5 });
  });

  it('reports failed when unlink throws for any other reason', () => {
    const tree = setUp();
    tree.failUnlink(PHOTO, new Error(`EACCES ${PHOTO}`));

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('failed');
    expect(tree.stat.lstat(PHOTO)).toEqual({ type: 'file', size: 100 });
  });

  it('reports failed when lstat throws', () => {
    const tree = setUp();
    tree.stat.failOn('lstat', PHOTO_FOLDER, new Error(`EIO ${PHOTO_FOLDER}`));

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('failed');
    expect(tree.calls.some((call) => call.startsWith('unlink'))).toBe(false);
  });

  it('reports failed when realpath throws', () => {
    const tree = setUp();
    tree.stat.failOn('realpath', PHOTO, new Error(`EACCES ${PHOTO}`));

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('failed');
    expect(tree.stat.lstat(PHOTO)).toEqual({ type: 'file', size: 100 });
  });

  it('reports missing for a missing file', () => {
    const tree = setUp();
    tree.stat.remove(PHOTO);

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('missing');
    expect(tree.calls.some((call) => call.startsWith('unlink'))).toBe(false);
  });

  it('reports missing for a missing folder on the way', () => {
    const tree = setUp();
    tree.stat.remove(PHOTO_FOLDER);

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('missing');
  });

  it('reports missing when files/ does not exist', () => {
    const tree = createFakeFileTree();
    tree.stat.addDirectory(DATA);

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('missing');
  });

  it('reports missing when the file vanishes between the check and the delete', () => {
    const tree = setUp();
    swapBefore(tree, 'lstat', PHOTO, 2, () => tree.stat.remove(PHOTO));

    expect(deleteStoredFile(tree, DATA, RELATIVE)).toBe('missing');
    expect(tree.calls.some((call) => call.startsWith('unlink'))).toBe(false);
  });

  it('resolves only against files/, so home.db in data/ is never deleted', () => {
    const tree = setUp();

    expect(deleteStoredFile(tree, DATA, 'home.db')).toBe('missing');

    expect(tree.stat.lstat(`${DATA}/home.db`)).toEqual({ type: 'file', size: 4096 });
    expect(tree.calls.every((call) => !call.endsWith(`${DATA}/home.db`))).toBe(true);
  });

  it.each([
    ['a parent segment', '../home.db'],
    ['an absolute path', PHOTO],
    ['an empty path', ''],
    ['a dot segment', `photo/./${ID}.jpg`],
    ['a trailing slash', 'photo/'],
    ['an upper case name', `photo/${ID.toUpperCase()}.jpg`],
    ['no string', 42],
    ['null', null],
  ])('reports invalid-path for %s without touching any file', (_label, value: unknown) => {
    const tree = setUp();

    expect(deleteStoredFile(tree, DATA, value)).toBe('invalid-path');

    expect(tree.calls).toEqual([]);
    expect(tree.stat.lstat(PHOTO)).toEqual({ type: 'file', size: 100 });
  });

  it('returns only a code, never a path or a platform message', () => {
    const tree = setUp();
    tree.failUnlink(PHOTO, new Error(`EACCES ${PHOTO}`));

    const result = deleteStoredFile(tree, DATA, RELATIVE);

    expect(CODES).toContain(result);
    expect(JSON.stringify(result)).not.toContain('/');
  });
});
