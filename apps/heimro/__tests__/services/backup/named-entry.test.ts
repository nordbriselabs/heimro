import { beforeEach, describe, expect, it } from '@jest/globals';

import {
  EntryMissingError,
  EntryTypeRefusedError,
  PathRedirectedError,
} from '../../../services/backup/entry-errors';
import {
  confirmBelowDocumentDirectory,
  confirmNamedEntry,
  namedRealPath,
} from '../../../services/backup/named-entry';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';

/** The document directory as the app names it; on iOS it sits behind the `/var` link. */
const DOCUMENTS = '/var/doc';
const REAL_DOCUMENTS = '/private/var/doc';

let stat: FakeFileStat;

function confirm(path: string) {
  return confirmNamedEntry({ fileStat: stat, documentDirectory: DOCUMENTS, path });
}

beforeEach(() => {
  stat = createFakeFileStat();
  stat.addDirectory(REAL_DOCUMENTS);
  stat.addSymlink('/var', '/private/var');
});

describe('confirmNamedEntry', () => {
  it('returns a file with its size or a folder at its named path, behind a platform link', () => {
    stat.addFile(`${REAL_DOCUMENTS}/data/home.db`, 4);

    expect(confirm(`${DOCUMENTS}/data/home.db`)).toEqual({ type: 'file', size: 4 });
    expect(confirm(`${DOCUMENTS}/data`)).toEqual({ type: 'directory' });
  });

  it('refuses a path that is not below the document directory, before any lstat', () => {
    expect(() => confirm('/var/docs-elsewhere/x')).toThrow(PathRedirectedError);
    expect(() => confirm(DOCUMENTS)).toThrow(PathRedirectedError);
    expect(stat.calls).toEqual([]);
  });

  it('throws for a missing entry', () => {
    expect(() => confirm(`${DOCUMENTS}/data`)).toThrow(EntryMissingError);
  });

  it.each([
    ['a link to a folder', () => stat.addSymlink(`${REAL_DOCUMENTS}/data`, `${REAL_DOCUMENTS}/x`)],
    ['a dangling link', () => stat.addSymlink(`${REAL_DOCUMENTS}/data`, '/gone')],
    ['another entry type', () => stat.addOther(`${REAL_DOCUMENTS}/data`)],
  ])('refuses %s at the path itself', (_label, add) => {
    stat.addDirectory(`${REAL_DOCUMENTS}/x`);
    add();

    expect(() => confirm(`${DOCUMENTS}/data`)).toThrow(EntryTypeRefusedError);
  });

  it('refuses an entry reached through a link below the document directory', () => {
    stat.addFile(`${REAL_DOCUMENTS}/elsewhere/home.db`, 4);
    stat.addSymlink(`${REAL_DOCUMENTS}/data`, `${REAL_DOCUMENTS}/elsewhere`);

    expect(() => confirm(`${DOCUMENTS}/data/home.db`)).toThrow(PathRedirectedError);
  });

  it('passes on what the file facts throw', () => {
    stat.addDirectory(`${REAL_DOCUMENTS}/data`);
    stat.failOn('realpath', `${DOCUMENTS}/data`, new Error('EIO'));

    expect(() => confirm(`${DOCUMENTS}/data`)).toThrow('EIO');
  });

  it('holds no path in its errors', () => {
    for (const error of [
      new EntryMissingError(),
      new EntryTypeRefusedError(),
      new PathRedirectedError(),
    ]) {
      expect(error.message).not.toContain('/');
    }
    expect(new EntryMissingError()).toMatchObject({ code: 'entryMissing' });
  });
});

describe('confirmBelowDocumentDirectory', () => {
  it('accepts only a path below the document directory, by name', () => {
    expect(() => confirmBelowDocumentDirectory(DOCUMENTS, `${DOCUMENTS}/a/b`)).not.toThrow();
    expect(() => confirmBelowDocumentDirectory(DOCUMENTS, `${DOCUMENTS}x/a`)).toThrow(
      PathRedirectedError,
    );
    expect(stat.calls).toEqual([]);
  });
});

describe('namedRealPath', () => {
  it('re-roots the path on the real document directory, without looking at the path', () => {
    expect(
      namedRealPath({ fileStat: stat, documentDirectory: DOCUMENTS, path: `${DOCUMENTS}/a` }),
    ).toBe(`${REAL_DOCUMENTS}/a`);
    expect(stat.calls).toEqual([`realpath ${DOCUMENTS}`]);
  });
});
