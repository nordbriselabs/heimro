import { beforeEach, describe, expect, it } from '@jest/globals';

import {
  createFakeFileStat,
  FakeFileStatError,
  MAX_LINK_HOPS,
  type FakeFileStat,
} from '../../test-support/fake-file-stat';

let fake: FakeFileStat;

beforeEach(() => {
  fake = createFakeFileStat();
});

function errnoOf(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof FakeFileStatError ? error.errno : 'other';
  }
}

describe('lstat', () => {
  it('reports folders, files with their size, links and other entries, and adds parents', () => {
    fake.addFile('/a/b/c.jpg', 42);
    fake.addSymlink('/a/link', '/a/b');
    fake.addOther('/a/socket');

    expect(fake.lstat('/')).toEqual({ type: 'directory' });
    expect(fake.lstat('/a/b')).toEqual({ type: 'directory' });
    expect(fake.lstat('/a/b/c.jpg')).toEqual({ type: 'file', size: 42 });
    expect(fake.lstat('/a/link')).toEqual({ type: 'symlink' });
    expect(fake.lstat('/a/socket')).toEqual({ type: 'other' });
  });

  it('gives null when there is no entry, also below a missing folder', () => {
    expect(fake.lstat('/none')).toBeNull();
    expect(fake.lstat('/none/deeper')).toBeNull();
  });

  it('follows links in intermediate components but not in the last', () => {
    fake.addFile('/real/dir/x', 3);
    fake.addSymlink('/abs', '/real/dir');
    fake.addSymlink('/real/rel', 'dir');
    fake.addSymlink('/real/dir/up', '../dir/x');
    fake.addSymlink('/top', 'real');

    expect(fake.lstat('/abs/x')).toEqual({ type: 'file', size: 3 });
    expect(fake.lstat('/top/dir/x')).toEqual({ type: 'file', size: 3 });
    expect(fake.lstat('/real/rel/x')).toEqual({ type: 'file', size: 3 });
    expect(fake.lstat('/real/rel/up')).toEqual({ type: 'symlink' });
    expect(fake.lstat('/abs')).toEqual({ type: 'symlink' });
  });

  it('resolves . and .. against the folder a link led to', () => {
    fake.addDirectory('/target/inner');
    fake.addFile('/target/sibling', 1);
    fake.addSymlink('/elsewhere/link', '/target/inner');

    expect(fake.lstat('/elsewhere/link/../sibling')).toEqual({ type: 'file', size: 1 });
    expect(fake.lstat('/target/./sibling')).toEqual({ type: 'file', size: 1 });
    expect(fake.lstat('/..')).toEqual({ type: 'directory' });
  });

  it('gives null below a dangling link', () => {
    fake.addSymlink('/dangling', '/none');

    expect(fake.lstat('/dangling')).toEqual({ type: 'symlink' });
    expect(fake.lstat('/dangling/x')).toBeNull();
  });

  it('throws ENOTDIR below a file, also through a link to a file', () => {
    fake.addFile('/a', 1);
    fake.addSymlink('/to-file', '/a');

    expect(errnoOf(() => fake.lstat('/a/b'))).toBe('ENOTDIR');
    expect(errnoOf(() => fake.lstat('/to-file/b'))).toBe('ENOTDIR');
  });

  it('throws ELOOP below a link loop', () => {
    fake.addSymlink('/loop-a', '/loop-b');
    fake.addSymlink('/loop-b', '/loop-a');

    expect(fake.lstat('/loop-a')).toEqual({ type: 'symlink' });
    expect(errnoOf(() => fake.lstat('/loop-a/x'))).toBe('ELOOP');
  });
});

describe('realpath', () => {
  it('follows every link, the last one included', () => {
    fake.addFile('/private/var/x', 1);
    fake.addSymlink('/var', '/private/var');
    fake.addSymlink('/private/var/y', 'x');

    expect(fake.realpath('/var/x')).toBe('/private/var/x');
    expect(fake.realpath('/var/y')).toBe('/private/var/x');
    expect(fake.realpath('/var')).toBe('/private/var');
    expect(fake.realpath('/')).toBe('/');
  });

  it('throws ENOENT for a missing entry and a dangling link', () => {
    fake.addSymlink('/dangling', '/none');

    expect(errnoOf(() => fake.realpath('/none'))).toBe('ENOENT');
    expect(errnoOf(() => fake.realpath('/dangling'))).toBe('ENOENT');
  });

  it('throws ELOOP for a link loop, a link to itself included', () => {
    fake.addSymlink('/self', '/self');

    expect(errnoOf(() => fake.realpath('/self'))).toBe('ELOOP');
  });

  it(`follows a chain of ${MAX_LINK_HOPS} links but not one more`, () => {
    fake.addFile('/end', 1);
    fake.addSymlink(`/link-${MAX_LINK_HOPS}`, '/end');
    for (let index = MAX_LINK_HOPS - 1; index >= 0; index -= 1) {
      fake.addSymlink(`/link-${index}`, `/link-${index + 1}`);
    }

    expect(fake.realpath('/link-1')).toBe('/end');
    expect(errnoOf(() => fake.realpath('/link-0'))).toBe('ELOOP');
  });

  it('throws ENOTDIR below a file', () => {
    fake.addFile('/a', 1);

    expect(errnoOf(() => fake.realpath('/a/b'))).toBe('ENOTDIR');
  });
});

describe('remove and move', () => {
  it('removes an entry with everything below it, and nothing else', () => {
    fake.addFile('/a/b/c.jpg', 1);
    fake.addFile('/a/bc', 2);

    fake.remove('/a/b');

    expect(fake.lstat('/a/b')).toBeNull();
    expect(fake.lstat('/a/b/c.jpg')).toBeNull();
    expect(fake.lstat('/a/bc')).toEqual({ type: 'file', size: 2 });
  });

  it('moves an entry with everything below it, and nothing else', () => {
    fake.addFile('/a/b/c.jpg', 1);
    fake.addFile('/a/bc', 2);

    fake.move('/a/b', '/a/d');

    expect(fake.lstat('/a/b')).toBeNull();
    expect(fake.lstat('/a/d/c.jpg')).toEqual({ type: 'file', size: 1 });
    expect(fake.lstat('/a/bc')).toEqual({ type: 'file', size: 2 });
  });

  it('throws ENOENT for a path that is not stored, and for the root', () => {
    fake.addSymlink('/link', '/a');
    fake.addFile('/a/b', 1);

    expect(errnoOf(() => fake.remove('/none'))).toBe('ENOENT');
    expect(errnoOf(() => fake.move('/link/b', '/c'))).toBe('ENOENT');
    expect(errnoOf(() => fake.remove('/'))).toBe('ENOENT');
  });
});

describe('the text of a file', () => {
  it('sets the size, and moves, stays in a snapshot and goes with the file', () => {
    fake.addTextFile('/a', 'one');
    expect(fake.lstat('/a')).toEqual({ type: 'file', size: 3 });
    expect(fake.textAt('/a')).toBe('one');

    fake.move('/a', '/b');
    const snapshot = fake.snapshot();
    fake.addTextFile('/b', '');
    expect(fake.textAt('/b')).toBe('');
    expect(fake.lstat('/b')).toEqual({ type: 'file', size: 0 });

    fake.restore(snapshot);
    expect(fake.textAt('/b')).toBe('one');
    fake.remove('/b');
    expect(fake.textAt('/b')).toBeNull();
  });

  it('is null for a file added by its size, and for any other entry', () => {
    fake.addFile('/a', 3);
    fake.addSymlink('/link', '/a');

    expect(['/a', '/link', '/', '/none'].map((path) => fake.textAt(path))).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });
});

describe('the tag of an entry', () => {
  it('moves with the entry, survives a new content, and is no part of lstat', () => {
    fake.addDirectory('/a');
    fake.addFile('/a/file', 1);
    fake.setTag('/a', { id: 'folder' });
    fake.setTag('/a/file', { restoreNumber: 7 });

    fake.move('/a', '/b');
    fake.addFile('/b/file', 2);

    expect([fake.tagAt('/b'), fake.tagAt('/b/file')]).toEqual([
      { id: 'folder' },
      { restoreNumber: 7 },
    ]);
    expect(fake.lstat('/b/file')).toEqual({ type: 'file', size: 2 });
    fake.setTag('/b/file', {});
    expect(fake.tagAt('/b/file')).toEqual({});
  });

  it('goes with the entry: a new one at its name has none', () => {
    fake.addFile('/a', 1);
    fake.setTag('/a', { id: 'one' });
    fake.remove('/a');
    fake.addFile('/a', 1);

    expect(fake.tagAt('/a')).toEqual({});
  });

  it('is only for files and folders that are there', () => {
    fake.addSymlink('/link', '/');

    for (const path of ['/none', '/link']) {
      expect(errnoOf(() => fake.setTag(path, { id: 'x' }))).toBe('ENOENT');
      expect(fake.tagAt(path)).toEqual({});
    }
  });
});

describe('calls and failures', () => {
  it('records every call in order', () => {
    fake.addDirectory('/a');
    fake.lstat('/a');
    fake.realpath('/a');
    fake.lstat('/b');

    expect(fake.calls).toEqual(['lstat /a', 'realpath /a', 'lstat /b']);
  });

  it('throws an injected error for exactly that operation and path', () => {
    fake.addFile('/a', 1);
    const error = new Error('EIO');
    fake.failOn('lstat', '/a', error);

    expect(() => fake.lstat('/a')).toThrow(error);
    expect(fake.realpath('/a')).toBe('/a');
    expect(fake.lstat('/b')).toBeNull();
  });

  it('refuses a relative path', () => {
    expect(() => fake.lstat('a')).toThrow('not absolute');
    expect(() => fake.realpath('a')).toThrow('not absolute');
    expect(() => fake.addFile('a', 1)).toThrow('not absolute');
  });
});
