import { describe, expect, it } from '@jest/globals';

import {
  databaseLayout,
  fileUriToPath,
  holdsCharacterExpoSqliteMisreads,
  InvalidFileUriError,
  joinPath,
  nameOf,
  parentOf,
  parseSnapshotName,
  pathToFileUri,
  snapshotPath,
} from '../../../services/database/paths';

describe('fileUriToPath', () => {
  it('drops the scheme and the trailing slash of a directory URI', () => {
    expect(fileUriToPath('file:///data/user/0/de.nordbriselabs.wallory/files/')).toBe(
      '/data/user/0/de.nordbriselabs.wallory/files',
    );
  });

  it('decodes percent escapes, as iOS uses them in container paths', () => {
    expect(fileUriToPath('file:///var/mobile/My%20App/Documents%23/')).toBe(
      '/var/mobile/My App/Documents#',
    );
  });

  it('keeps the root as a slash', () => {
    expect(fileUriToPath('file:///')).toBe('/');
  });

  it.each(['content://media/1', '/plain/path', 'file://host/path', 'FILE:///x'])(
    'rejects %s, which is no local file URI',
    (uri) => {
      expect(() => fileUriToPath(uri)).toThrow(InvalidFileUriError);
    },
  );

  it('rejects a malformed percent escape instead of guessing', () => {
    expect(() => fileUriToPath('file:///bad%E0%A4%A')).toThrow(URIError);
  });
});

describe('pathToFileUri', () => {
  it('encodes each segment, so special characters stay part of the name', () => {
    expect(pathToFileUri('/var/My App/a#b?c%d.db')).toBe('file:///var/My%20App/a%23b%3Fc%25d.db');
  });

  it('round-trips with fileUriToPath', () => {
    const path = '/var/mobile/Ä Ö/home.db';
    expect(fileUriToPath(pathToFileUri(path))).toBe(path);
  });

  it('rejects a relative path', () => {
    expect(() => pathToFileUri('data/home.db')).toThrow(InvalidFileUriError);
  });

  it('carries a code, and its message never names the path', () => {
    let thrown: unknown;
    try {
      pathToFileUri('relative/secret-name.db');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: 'invalidFileUri' });
    expect(String(thrown)).not.toContain('secret-name');
  });
});

describe('holdsCharacterExpoSqliteMisreads', () => {
  it.each(['%', '#', '?'])('is true for a path with %s anywhere', (character) => {
    expect(holdsCharacterExpoSqliteMisreads(`/doc/backup${character}work/home.db`)).toBe(true);
    expect(holdsCharacterExpoSqliteMisreads(`/doc/home.db${character}`)).toBe(true);
  });

  it('is false for a path with spaces, dots and dashes', () => {
    expect(holdsCharacterExpoSqliteMisreads('/doc/backup work/home-copy.v2.db')).toBe(false);
  });
});

describe('databaseLayout', () => {
  it('puts home.db into data/ and the copies into snapshots/ next to it', () => {
    expect(databaseLayout('/docs')).toEqual({
      documentDirectory: '/docs',
      dataDirectory: '/docs/data',
      databasePath: '/docs/data/home.db',
      snapshotsDirectory: '/docs/snapshots',
    });
  });

  it('joins with a single slash', () => {
    expect(joinPath('/docs', 'data')).toBe('/docs/data');
  });
});

describe('parentOf and nameOf', () => {
  it('split a path into its folder and its last segment', () => {
    expect(parentOf('/docs/snapshots/copy.db')).toBe('/docs/snapshots');
    expect(nameOf('/docs/snapshots/copy.db')).toBe('copy.db');
  });

  it('give the empty root folder for an entry directly below /', () => {
    expect(parentOf('/home.db')).toBe('');
    expect(nameOf('/home.db')).toBe('home.db');
  });

  it.each(['/docs/snapshots/', '/', 'docs/copy.db'])(
    'reject %s (a trailing slash or a relative path) instead of normalizing it',
    (path) => {
      expect(() => parentOf(path)).toThrow(InvalidFileUriError);
      expect(() => nameOf(path)).toThrow(InvalidFileUriError);
    },
  );
});

describe('snapshotPath', () => {
  it('names the copy pre-migration-<from>-<to>-<ms>.db', () => {
    expect(snapshotPath('/docs/snapshots', { fromVersion: 0, toVersion: 3 }, 1795107600000)).toBe(
      '/docs/snapshots/pre-migration-0-3-1795107600000.db',
    );
  });
});

describe('parseSnapshotName', () => {
  it('reads back what snapshotPath builds', () => {
    const path = snapshotPath('/docs/snapshots', { fromVersion: 2, toVersion: 5 }, 1795107600000);

    expect(parseSnapshotName(nameOf(path))).toEqual({
      fromVersion: 2,
      toVersion: 5,
      takenAt: 1795107600000,
    });
  });

  it('accepts version 0 and time 0', () => {
    expect(parseSnapshotName('pre-migration-0-1-0.db')).toEqual({
      fromVersion: 0,
      toVersion: 1,
      takenAt: 0,
    });
  });

  it('accepts 16-digit numbers that are safe integers', () => {
    expect(parseSnapshotName('pre-migration-1-2-9007199254740991.db')).toMatchObject({
      takenAt: Number.MAX_SAFE_INTEGER,
    });
  });

  it.each([
    ['a partial copy', 'pre-migration-1-2-1795107600000.db.partial'],
    ['a WAL file', 'pre-migration-1-2-1795107600000.db-wal'],
    ['a shared-memory file', 'pre-migration-1-2-1795107600000.db-shm'],
    ['a journal file', 'pre-migration-1-2-1795107600000.db-journal'],
    ['a leading zero in the version', 'pre-migration-01-2-1795107600000.db'],
    ['a leading zero in the time', 'pre-migration-1-2-01795107600000.db'],
    ['uppercase', 'PRE-MIGRATION-1-2-1795107600000.DB'],
    ['an extra segment', 'pre-migration-1-2-3-1795107600000.db'],
    ['a missing segment', 'pre-migration-1-1795107600000.db'],
    ['leading whitespace', ' pre-migration-1-2-1795107600000.db'],
    ['trailing whitespace', 'pre-migration-1-2-1795107600000.db '],
    ['a negative time', 'pre-migration-1-2--1795107600000.db'],
    ['a plus sign', 'pre-migration-1-2-+1795107600000.db'],
    ['equal versions', 'pre-migration-2-2-1795107600000.db'],
    ['falling versions', 'pre-migration-3-2-1795107600000.db'],
    ['17 digits', 'pre-migration-1-2-12345678901234567.db'],
    ['a 16-digit unsafe integer', 'pre-migration-1-2-9007199254740992.db'],
    ['a slash', 'pre-migration-1-2/1795107600000.db'],
    ['a path', '/docs/snapshots/pre-migration-1-2-1795107600000.db'],
    ['another file', 'home.db'],
    ['the empty string', ''],
  ])('rejects %s', (_label, name) => {
    expect(parseSnapshotName(name)).toBeNull();
  });
});
